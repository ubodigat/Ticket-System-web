import Fastify from 'fastify';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { X509Certificate, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config/env.js';
import { createLocalCa, issueLocalCertificate } from '../src/domain/localCertificates.js';
import { createServerRuntime, type ServerRuntime } from '../src/domain/serverRuntime.js';
import { registerServerRoutes } from '../src/http/routes/server.js';
import { appendKekVersion, createFileKeyProvider, generateNewKekMaterial, retireKekVersions } from '../src/crypto/keyProvider.js';
import { rewrapDnsToken } from '../src/domain/dnsToken.js';

const memory = vi.hoisted(() => ({ free: 8000 as number | null }));
vi.mock('../src/domain/serverMemory.js', () => ({ availableMemoryMb: async () => memory.free }));
vi.mock('argon2', () => ({ verify: async (_hash: string, password: string) => password === 'correct-password' }));

const cleanups: Array<() => unknown> = [];
afterEach(async () => { memory.free = 8000; while (cleanups.length) await cleanups.pop()!(); });

async function setup(options: { stored?: unknown; reject?: (caddyfile: string) => unknown; env?: Partial<Env>; serves?: (pem: string, name: string) => boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'server-data-'));
  if (options.stored !== undefined) await writeFile(join(dir, 'server.json'), typeof options.stored === 'string' ? options.stored : JSON.stringify(options.stored));
  const env = { DATA_DIR: dir, LISTEN_SOCKET: '/run/app.sock', HTTPS_PORT: 443, SERVER_ADDRESSES: '192.0.2.10,bad', EDGE_SUBNET: '172.30.250.0/24', INSTALLATION_ID: 'test', ...options.env } as Env;
  const loaded: string[] = [];
  const sent: unknown[] = [];
  let listener: (message: unknown) => void = () => undefined;
  const runtime = createServerRuntime({
    env, pollMs: 10, ...(options.serves ? { servesCertificate: async (pem: string, name: string) => options.serves!(pem, name) } : {}), link: { send: message => sent.push(message), onMessage: fn => { listener = fn; } },
    loadConfig: async text => { const error = options.reject?.(text); if (error) throw error; loaded.push(text); }
  });
  cleanups.push(async () => { runtime.stop(); await rm(dir, { recursive: true, force: true }); });
  return { dir, env, runtime, loaded, sent, emit: (message: unknown) => listener(message), stored: async () => JSON.parse(await readFile(join(dir, 'server.json'), 'utf8')) };
}
const rejected = { statusCode: 422, message: 'web_config_rejected' };
// Webserver lehnt die Konfiguration ab, sobald sie eine Seite mit genau diesem Namen enthaelt.
const rejectSite = (name: string) => (caddyfile: string) =>
  caddyfile.split('\n').some(line => line.endsWith(' {') && line.slice(0, -2).split(', ').some(site => site === name)) && rejected;

describe('Servereinstellungen: Adresse & HTTPS', () => {
  it('startet ohne Einstellungen ueber die IP-Adresse', async () => {
    const f = await setup();
    await f.runtime.start();
    expect(f.env.PUBLIC_BASE_URL).toBe('https://192.0.2.10');
    expect(f.env.WEBAUTHN_ORIGIN).toBe('https://192.0.2.10');
    expect(f.loaded).toHaveLength(1);
    expect((await f.runtime.status()).web.served).toEqual({ issuer: 'Ticketsystem (selbst signiert)', validTo: expect.any(String) });
  });
  it('wendet eine Aenderung sofort an und merkt sie sich', async () => {
    const f = await setup();
    await f.runtime.start();
    await expect(f.runtime.setWeb({ config: { certificate: 'internal', address: 'a.example.test', proxy: '192.0.2.5' } })).resolves.toEqual({ url: 'https://a.example.test', newCa: true });
    expect(f.env.PUBLIC_BASE_URL).toBe('https://a.example.test');
    expect(f.runtime.webProxy()).toBe('192.0.2.5');
    expect((await f.stored()).web).toEqual({ certificate: 'internal', address: 'a.example.test', proxy: '192.0.2.5' });
  });
  it('laesst bei einer Ablehnung alles beim Alten', async () => {
    const f = await setup({ reject: rejectSite('broken.example.test') });
    await f.runtime.start();
    await f.runtime.setWeb({ config: { certificate: 'internal', address: 'a.example.test' } });
    await expect(f.runtime.setWeb({ config: { certificate: 'internal', address: 'broken.example.test' } })).rejects.toMatchObject(rejected);
    expect(f.env.PUBLIC_BASE_URL).toBe('https://a.example.test');
    expect(f.loaded.at(-1)).toContain('a.example.test');
    expect((await f.stored()).web.address).toBe('a.example.test');
  });
  it('faellt beim Start auf die IP-Adresse zurueck, wenn die gespeicherte Einstellung nicht geht', async () => {
    const f = await setup({ stored: { web: { certificate: 'internal', address: 'broken.example.test' } }, reject: text => text.includes('broken') && rejected });
    await f.runtime.start();
    expect(f.loaded).toHaveLength(1);
    expect((await f.runtime.status()).web.error).toBe('web_config_rejected');
  });
  it.each(['{kaputt', { web: { certificate: 'internal', address: 'x {' } }, { web: null }, 'null'])('startet auch mit unlesbaren Einstellungen (%#)', async stored => {
    const f = await setup({ stored });
    await f.runtime.start();
    expect(f.env.PUBLIC_BASE_URL).toBe('https://192.0.2.10');
  });
  it("verlangt fuer Let's Encrypt Port 443", async () => {
    const f = await setup({ env: { HTTPS_PORT: 8443 } as Partial<Env> });
    await f.runtime.start();
    const config = { certificate: 'letsencrypt' as const, address: 'a.example.com', email: 'it@example.com' };
    await expect(f.runtime.setWeb({ config })).rejects.toMatchObject({ message: 'acme_needs_443' });
  });
  it('lehnt ein eigenes Zertifikat ohne Dateien ab', async () => {
    const f = await setup();
    await f.runtime.start();
    await expect(f.runtime.setWeb({ config: { certificate: 'custom', address: 'a.example.test' } })).rejects.toMatchObject({ message: 'certificate_invalid' });
    expect(f.env.PUBLIC_BASE_URL).toBe('https://192.0.2.10');
  });
});

describe('Servereinstellungen: selbst signiertes Zertifikat (Security-Audit R-35)', () => {
  const file = (dir: string, name: string) => readFile(join(dir, name), 'utf8');
  const names = async (dir: string) => new X509Certificate(await file(dir, 'local-cert.pem')).subjectAltName;

  it('liegt vor dem ersten Laden bereit und bleibt ueber Neustarts gleich', async () => {
    const f = await setup();
    await f.runtime.start();
    expect(f.loaded[0]).toContain('local-cert.pem');
    expect(await names(f.dir)).toBe('IP Address:192.0.2.10, DNS:localhost, IP Address:127.0.0.1');
    const before = [await file(f.dir, 'local-cert.pem'), (await f.runtime.ca())!.fingerprint];
    f.runtime.stop();
    await f.runtime.start();
    await f.runtime.renewLocalCertificate();
    expect([await file(f.dir, 'local-cert.pem'), (await f.runtime.ca())!.fingerprint]).toEqual(before);
    expect(f.loaded).toHaveLength(2);
    if (process.platform !== 'win32') expect((await stat(join(f.dir, 'local-ca.json'))).mode & 0o777).toBe(0o600);
  });
  it('behaelt das Stammzertifikat, solange es die Adressen abdeckt', async () => {
    const f = await setup();
    await f.runtime.start();
    await expect(f.runtime.setWeb({ config: { certificate: 'internal', address: 'a.example.test' } })).resolves.toMatchObject({ newCa: true });
    const ca = (await f.runtime.ca())!.fingerprint;
    await expect(f.runtime.setWeb({ config: { certificate: 'internal' } })).resolves.toMatchObject({ newCa: false });
    await expect(f.runtime.setWeb({ config: { certificate: 'internal', address: 'a.example.test', proxy: '192.0.2.5' } })).resolves.toMatchObject({ newCa: false });
    expect((await f.runtime.ca())!.fingerprint).toBe(ca);
  });
  it('stellt bei einer Ablehnung Stammzertifikat und Zertifikat wieder her', async () => {
    const f = await setup({ reject: rejectSite('broken.example.test') });
    await f.runtime.start();
    const files = ['local-ca.json', 'local-cert.pem', 'local-key.pem'];
    const before = await Promise.all(files.map(name => file(f.dir, name)));
    await expect(f.runtime.setWeb({ config: { certificate: 'internal', address: 'broken.example.test' } })).rejects.toMatchObject(rejected);
    expect(await Promise.all(files.map(name => file(f.dir, name)))).toEqual(before);
  });
  // Der gemeldete Fall: erst selbst signiert unter diesem Namen, dann ein eigenes Zertifikat dafuer hochgeladen.
  const own = () => { const cert = issueLocalCertificate(createLocalCa(['a.example.test']), ['a.example.test']); return { certificatePem: cert.certificate, privateKeyPem: cert.privateKey }; };
  it('gibt einen Namen frei, sobald er ein anderes Zertifikat hat', async () => {
    const served: string[] = [];
    const f = await setup({ serves: (pem, name) => { served.push(name); return pem.includes('BEGIN'); } });
    await f.runtime.start();
    await f.runtime.setWeb({ config: { certificate: 'internal', address: 'a.example.test' } });
    expect(await names(f.dir)).toContain('a.example.test');
    const ca = (await f.runtime.ca())!.fingerprint;
    await expect(f.runtime.setWeb({ config: { certificate: 'custom', address: 'a.example.test' }, ...own() })).resolves.toMatchObject({ newCa: false });
    expect(await names(f.dir)).toBe('IP Address:192.0.2.10, DNS:localhost, IP Address:127.0.0.1');
    expect((await f.runtime.ca())!.fingerprint).toBe(ca);
    expect(served).toEqual(['a.example.test']);
    expect((await f.runtime.status()).web.delivery).toMatchObject({ active: true });
  });
  it('nimmt ein Zertifikat zurueck, das der Webserver nicht ausliefert', async () => {
    const f = await setup({ serves: () => false });
    await f.runtime.start();
    await f.runtime.setWeb({ config: { certificate: 'internal', address: 'a.example.test' } });
    await expect(f.runtime.setWeb({ config: { certificate: 'custom', address: 'a.example.test' }, ...own() })).rejects.toMatchObject({ statusCode: 422, message: 'certificate_not_served' });
    expect((await f.stored()).web.certificate).toBe('internal');
    expect(await names(f.dir)).toContain('a.example.test');
    expect(f.loaded.at(-1)).not.toMatch(/[\\/]cert\.pem/);
    await expect(stat(join(f.dir, 'key.pem'))).rejects.toThrow();
  });
  it('ersetzt ein beschaedigtes oder fehlendes Zertifikat und laedt es sofort', async () => {
    const f = await setup();
    await f.runtime.start();
    const ca = (await f.runtime.ca())!.fingerprint;
    await writeFile(join(f.dir, 'local-cert.pem'), 'kaputt');
    await f.runtime.renewLocalCertificate();
    expect(await names(f.dir)).toContain('192.0.2.10');
    expect(f.loaded).toHaveLength(2);
    expect((await f.runtime.ca())!.fingerprint).toBe(ca);
  });
});

describe("Servereinstellungen: Let's Encrypt per DNS-Bestaetigung", () => {
  const TOKEN = 'A'.repeat(40);
  const OTHER = `cfut_${'b'.repeat(48)}`;
  const ZONE = 'a'.repeat(32);
  const config = { certificate: 'letsencrypt_dns' as const, address: 'ticket.example.com', email: 'it@example.com' };
  // Nachgebildete Cloudflare-Schnittstelle: kennt genau eine Domain und ein Token je Verhalten.
  function cloudflare(answer: { tokens?: string[]; zone?: string; records?: number; down?: boolean } = {}) {
    const urls: string[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      urls.push(url);
      if (answer.down) throw new Error('offline');
      if (init.redirect !== 'error') throw new Error('redirect');
      const token = (init.headers as Record<string, string>).authorization!.replace('Bearer ', '');
      if (!(answer.tokens ?? [TOKEN, OTHER]).includes(token)) return Response.json({ success: false }, { status: 403 });
      if (url.includes('/dns_records')) return Response.json({ result: [] }, { status: answer.records ?? 200 });
      return Response.json({ result: new URL(url).searchParams.get('name') === (answer.zone ?? 'example.com') ? [{ id: ZONE }] : [] });
    }) as unknown as typeof fetch;
    return { fetcher, urls };
  }
  async function dnsSetup(api = cloudflare(), reject?: (text: string) => unknown) {
    const keys = await mkdtemp(join(tmpdir(), 'server-kek-'));
    cleanups.push(() => rm(keys, { recursive: true, force: true }));
    const kek = join(keys, 'app.kek');
    const tokenFile = join(keys, 'dns-token');
    await writeFile(kek, generateNewKekMaterial(), { mode: 0o600 });
    const seen: Array<string | null> = [];
    const f = await setup({ env: { DNS_TOKEN_FILE: '/run/ticket/app/dns-token', HTTPS_PORT: 8443 } as Partial<Env>, ...(reject ? { reject } : {}) });
    f.runtime.stop();
    // Der Pfad in der Konfiguration ist ein Linux-Pfad; unter Windows liegt die Datei im Testverzeichnis.
    const env = { ...f.env, DNS_TOKEN_FILE: process.platform === 'win32' ? tokenFile.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/') : tokenFile } as Env;
    const loaded: string[] = [];
    const create = () => createServerRuntime({ env, keyProvider: createFileKeyProvider(kek), fetcher: api.fetcher, pollMs: 10,
      loadConfig: async text => { const error = reject?.(text); if (error) throw error; loaded.push(text); seen.push(await readFile(tokenFile, 'utf8').catch(() => null)); } });
    const runtime = create();
    cleanups.push(() => runtime.stop());
    await runtime.start();
    return { ...f, env, runtime, create, loaded, seen, kek, tokenFile, sealed: () => readFile(join(f.dir, 'dns-token.json'), 'utf8').catch(() => null) };
  }

  it('prueft das Token, speichert es nur verschluesselt und legt es vor dem Laden bereit', async () => {
    const api = cloudflare();
    const f = await dnsSetup(api);
    await f.runtime.setWeb({ config, dnsToken: ` ${TOKEN}\n` });
    expect(api.urls.map(url => url.replace('https://api.cloudflare.com/client/v4', ''))).toEqual(['/zones?name=ticket.example.com', '/zones?name=example.com', `/zones/${ZONE}/dns_records?per_page=1`]);
    expect(f.seen.at(-1)).toBe(TOKEN);
    for (const text of [await f.sealed(), await readFile(join(f.dir, 'server.json'), 'utf8'), f.loaded.join(), JSON.stringify(await f.runtime.status())]) expect(text).not.toContain(TOKEN);
    expect((await f.runtime.status()).web).toMatchObject({ certificate: 'letsencrypt_dns', dnsToken: true });
    if (process.platform !== 'win32') {
      expect((await stat(join(f.dir, 'dns-token.json'))).mode & 0o777).toBe(0o600);
      expect((await stat(f.tokenFile)).mode & 0o777).toBe(0o640);
    }
  });
  it('holt das Token nach einem Neustart wieder hervor, auch nach einer KEK-Rotation', async () => {
    const f = await dnsSetup();
    await f.runtime.setWeb({ config, dnsToken: TOKEN });
    f.runtime.stop();
    const version = await appendKekVersion(f.kek);
    expect(await rewrapDnsToken(createFileKeyProvider(f.kek), join(f.dir, 'dns-token.json'))).toBe(true);
    await retireKekVersions(f.kek, new Set([version]));
    await rm(f.tokenFile, { force: true });
    const restarted = f.create();
    cleanups.push(() => restarted.stop());
    await restarted.start();
    expect(f.seen.at(-1)).toBe(TOKEN);
    expect(f.loaded.at(-1)).toContain('dns cloudflare');
  });
  it('behaelt das Token ohne neue Eingabe und prueft es nur fuer eine neue Adresse erneut', async () => {
    const api = cloudflare();
    const f = await dnsSetup(api);
    await expect(f.runtime.setWeb({ config })).rejects.toMatchObject({ statusCode: 400, message: 'dns_token_required' });
    await f.runtime.setWeb({ config, dnsToken: TOKEN });
    const before = api.urls.length;
    await f.runtime.setWeb({ config: { ...config, email: 'admin@example.com' } });
    expect(api.urls).toHaveLength(before);
    await f.runtime.setWeb({ config: { ...config, address: 'support.example.com' } });
    expect(api.urls.length).toBeGreaterThan(before);
    await expect(f.runtime.setWeb({ config: { ...config, address: 'ticket.example.net' } })).rejects.toMatchObject({ message: 'dns_zone_not_found' });
    expect(f.seen.at(-1)).toBe(TOKEN);
  });
  it.each([
    ['dns_token_invalid', 400, {}, 'kurz'], ['dns_token_invalid', 400, {}, `${TOKEN}} evil`], ['dns_token_rejected', 400, { tokens: [] }, TOKEN],
    ['dns_zone_not_found', 400, { zone: 'example.net' }, TOKEN], ['dns_token_no_access', 400, { records: 403 }, TOKEN], ['dns_provider_unreachable', 503, { down: true }, TOKEN]
  ] as const)('speichert nichts bei %s', async (message, statusCode, answer, dnsToken) => {
    const f = await dnsSetup(cloudflare({ ...answer } as Parameters<typeof cloudflare>[0]));
    await expect(f.runtime.setWeb({ config, dnsToken })).rejects.toMatchObject({ statusCode, message });
    expect(await f.sealed()).toBeNull();
    expect(f.loaded).toHaveLength(1);
  });
  it('stellt bei einer Ablehnung das bisherige Token wieder her', async () => {
    const f = await dnsSetup(cloudflare(), rejectSite('broken.example.com'));
    await f.runtime.setWeb({ config, dnsToken: TOKEN });
    await expect(f.runtime.setWeb({ config: { ...config, address: 'broken.example.com' }, dnsToken: OTHER })).rejects.toMatchObject(rejected);
    expect(f.seen.at(-1)).toBe(TOKEN);
    expect(f.loaded.at(-1)).toContain('ticket.example.com');
  });
  it('loescht das Token, sobald ein anderes Zertifikat gewaehlt ist', async () => {
    const f = await dnsSetup();
    await f.runtime.setWeb({ config, dnsToken: TOKEN });
    await f.runtime.setWeb({ config: { certificate: 'internal' } });
    expect(await f.sealed()).toBeNull();
    expect(await readFile(f.tokenFile, 'utf8').catch(() => null)).toBeNull();
  });
  it('startet mit unlesbarem Token ueber die IP-Adresse statt gar nicht', async () => {
    const f = await dnsSetup();
    await f.runtime.setWeb({ config, dnsToken: TOKEN });
    f.runtime.stop();
    await writeFile(join(f.dir, 'dns-token.json'), '{"kekVersion":1,"token":"AAAA"}');
    const restarted = f.create();
    cleanups.push(() => restarted.stop());
    await restarted.start();
    expect(f.loaded.at(-1)).not.toContain('cloudflare');
    expect((await restarted.status()).web.error).toBe('web_config_rejected');
  });
});

describe('Servereinstellungen: Virenscanner', () => {
  it('wird bei zu wenig Arbeitsspeicher nicht eingeschaltet', async () => {
    const f = await setup();
    await f.runtime.start();
    memory.free = 900;
    await expect(f.runtime.setAntivirus(true)).rejects.toMatchObject({ statusCode: 409, message: 'antivirus_not_enough_memory' });
    expect(f.sent).toEqual([]);
    expect((await f.runtime.status()).antivirus).toMatchObject({ enabled: false, state: 'off', freeMb: 900 });
  });
  it('ist erst ab der ersten Bereitschaft Pflicht, danach immer', async () => {
    const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\clamd-${randomUUID()}` : join(tmpdir(), `clamd-${randomUUID()}.sock`);
    const f = await setup({ env: { CLAMAV_SOCKET_PATH: pipe } as Partial<Env> });
    await f.runtime.start();
    await f.runtime.setAntivirus(true);
    expect(f.sent).toEqual([{ type: 'antivirus', enabled: true }]);
    // Waehrend der Vorbereitung laufen Uploads normal weiter.
    expect(f.env.CLAMAV_SOCKET).toBeUndefined();
    const clamd = createServer(socket => { socket.on('error', () => undefined); socket.on('data', () => socket.end('PONG\0')); });
    await new Promise<void>(resolve => clamd.listen(pipe, resolve));
    await vi.waitFor(() => expect(f.env.CLAMAV_SOCKET).toBe(pipe));
    expect((await f.runtime.status()).antivirus.state).toBe('ready');
    await new Promise(resolve => clamd.close(resolve));
    await vi.waitFor(async () => expect((await f.runtime.status()).antivirus.state).toBe('preparing'));
    expect(f.env.CLAMAV_SOCKET).toBe(pipe);
    await f.runtime.setAntivirus(false);
    expect(f.env.CLAMAV_SOCKET).toBeUndefined();
  });
  it('meldet einen Fehler des Scanners, ohne die Oberflaeche zu beeinflussen', async () => {
    const f = await setup({ stored: { web: { certificate: 'internal' }, antivirus: { enabled: true, activated: false } } });
    await f.runtime.start();
    expect(f.sent).toEqual([{ type: 'antivirus', enabled: true }]);
    f.emit({ type: 'antivirus', state: 'failed' });
    expect((await f.runtime.status()).antivirus.state).toBe('failed');
    expect(f.env.CLAMAV_SOCKET).toBeUndefined();
  });
});

describe('Servereinstellungen: Schnittstelle', () => {
  async function call(runtime: ServerRuntime, role: 'superadmin' | 'admin' | 'user' | null, method: 'GET' | 'PUT', url: string, payload?: object) {
    const audit: any[] = [];
    const chain: any = { select: () => chain, where: () => chain, forUpdate: () => chain, set: () => chain, execute: async () => [],
      executeTakeFirstOrThrow: async () => ({ password_hash: 'x', totp_enabled: false, totp_secret_enc: null }), executeTakeFirst: async () => undefined };
    const db: any = { selectFrom: () => chain, updateTable: () => chain, transaction: () => ({ execute: (fn: any) => fn(db) }),
      insertInto: (table: string) => ({ values: (value: unknown) => ({ execute: async () => { if (table === 'global_audit_log') audit.push(value); } }) }) };
    const app = Fastify();
    app.decorate('db', db);
    app.addHook('onRequest', async req => { if (role) req.ticketSession = { uid: 'u1', username: 'admin', role }; });
    registerServerRoutes(app, { env: { INSTALLATION_ID: 'test' } as Env, keyProvider: {} as any, server: runtime });
    try { return { response: await app.inject({ method, url, ...(payload ? { payload } : {}) }), audit }; } finally { await app.close(); }
  }
  const config = { certificate: 'internal', address: 'a.example.test' };

  it('ist nur fuer Superadmins mit Passwortbestaetigung', async () => {
    const f = await setup();
    await f.runtime.start();
    for (const [role, status] of [['admin', 403], ['user', 403], [null, 401]] as const) {
      expect((await call(f.runtime, role, 'GET', '/api/v2/server')).response.statusCode).toBe(status);
      expect((await call(f.runtime, role, 'PUT', '/api/v2/server/web', { password: 'correct-password', config })).response.statusCode).toBe(status);
      expect((await call(f.runtime, role, 'PUT', '/api/v2/server/antivirus', { password: 'correct-password', enabled: true })).response.statusCode).toBe(status);
    }
    expect((await call(f.runtime, 'superadmin', 'PUT', '/api/v2/server/web', { password: 'wrong', config })).response.statusCode).toBe(401);
    expect(f.loaded).toHaveLength(1);
    expect(f.sent).toEqual([]);
  });
  it('nennt ungueltige Felder und protokolliert Aenderungen ohne Geheimnisse', async () => {
    const f = await setup();
    await f.runtime.start();
    const invalid = await call(f.runtime, 'superadmin', 'PUT', '/api/v2/server/web', { password: 'correct-password', config: { certificate: 'letsencrypt' } });
    expect(invalid.response.statusCode).toBe(400);
    expect(invalid.response.json().fields).toEqual([{ path: 'config.address', code: 'domain_required' }, { path: 'config.email', code: 'email_required' }]);
    const ok = await call(f.runtime, 'superadmin', 'PUT', '/api/v2/server/web', { password: 'correct-password', config });
    expect(ok.response.json()).toEqual({ url: 'https://a.example.test', newCa: true });
    expect(ok.audit.map(row => row.action)).toEqual(['server.web']);
    expect(JSON.stringify(ok.audit)).not.toContain('correct-password');
    const token = 'T'.repeat(40);
    const withToken = await call(f.runtime, 'superadmin', 'PUT', '/api/v2/server/web', { password: 'correct-password', config, dnsToken: token });
    expect(withToken.response.statusCode).toBe(200);
    expect(JSON.stringify(withToken.audit) + withToken.response.body).not.toContain(token);
    expect((await call(f.runtime, 'superadmin', 'GET', '/api/v2/server')).response.json().web).toMatchObject({ address: 'a.example.test', certificate: 'internal' });
  });
  it('meldet ausserhalb des Containers, dass die Einstellungen nicht verfuegbar sind', async () => {
    const runtime = createServerRuntime({ env: { HTTPS_PORT: 443, PUBLIC_BASE_URL: 'https://dev.example.test' } as Env });
    expect((await call(runtime, 'superadmin', 'GET', '/api/v2/server')).response.json()).toMatchObject({ available: false, web: { url: 'https://dev.example.test' } });
    expect((await call(runtime, 'superadmin', 'PUT', '/api/v2/server/web', { password: 'correct-password', config })).response.statusCode).toBe(503);
    expect((await call(runtime, null, 'GET', '/ticket-system-ca.crt')).response.statusCode).toBe(404);
  });
});
