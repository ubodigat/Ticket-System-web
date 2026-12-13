import Fastify from 'fastify';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { X509Certificate, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config/env.js';
import { createServerRuntime, type ServerRuntime } from '../src/domain/serverRuntime.js';
import { registerServerRoutes } from '../src/http/routes/server.js';

const memory = vi.hoisted(() => ({ free: 8000 as number | null }));
vi.mock('../src/domain/serverMemory.js', () => ({ availableMemoryMb: async () => memory.free }));
vi.mock('argon2', () => ({ verify: async (_hash: string, password: string) => password === 'correct-password' }));

const cleanups: Array<() => unknown> = [];
afterEach(async () => { memory.free = 8000; while (cleanups.length) await cleanups.pop()!(); });

async function setup(options: { stored?: unknown; reject?: (caddyfile: string) => unknown; env?: Partial<Env> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'server-data-'));
  if (options.stored !== undefined) await writeFile(join(dir, 'server.json'), typeof options.stored === 'string' ? options.stored : JSON.stringify(options.stored));
  const env = { DATA_DIR: dir, LISTEN_SOCKET: '/run/app.sock', HTTPS_PORT: 443, SERVER_ADDRESSES: '192.0.2.10,bad', EDGE_SUBNET: '172.30.250.0/24', INSTALLATION_ID: 'test', ...options.env } as Env;
  const loaded: string[] = [];
  const sent: unknown[] = [];
  let listener: (message: unknown) => void = () => undefined;
  const runtime = createServerRuntime({
    env, pollMs: 10, link: { send: message => sent.push(message), onMessage: fn => { listener = fn; } },
    loadConfig: async text => { const error = options.reject?.(text); if (error) throw error; loaded.push(text); }
  });
  cleanups.push(async () => { runtime.stop(); await rm(dir, { recursive: true, force: true }); });
  return { dir, env, runtime, loaded, sent, emit: (message: unknown) => listener(message), stored: async () => JSON.parse(await readFile(join(dir, 'server.json'), 'utf8')) };
}
const rejected = { statusCode: 422, message: 'web_config_rejected' };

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
    const f = await setup({ reject: text => text.includes('broken.example.test') && rejected });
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
    const f = await setup({ reject: text => text.includes('broken.example.test') && rejected });
    await f.runtime.start();
    const files = ['local-ca.json', 'local-cert.pem', 'local-key.pem'];
    const before = await Promise.all(files.map(name => file(f.dir, name)));
    await expect(f.runtime.setWeb({ config: { certificate: 'internal', address: 'broken.example.test' } })).rejects.toMatchObject(rejected);
    expect(await Promise.all(files.map(name => file(f.dir, name)))).toEqual(before);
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
    expect((await call(f.runtime, 'superadmin', 'GET', '/api/v2/server')).response.json().web).toMatchObject({ address: 'a.example.test', certificate: 'internal' });
  });
  it('meldet ausserhalb des Containers, dass die Einstellungen nicht verfuegbar sind', async () => {
    const runtime = createServerRuntime({ env: { HTTPS_PORT: 443, PUBLIC_BASE_URL: 'https://dev.example.test' } as Env });
    expect((await call(runtime, 'superadmin', 'GET', '/api/v2/server')).response.json()).toMatchObject({ available: false, web: { url: 'https://dev.example.test' } });
    expect((await call(runtime, 'superadmin', 'PUT', '/api/v2/server/web', { password: 'correct-password', config })).response.statusCode).toBe(503);
    expect((await call(runtime, null, 'GET', '/ticket-system-ca.crt')).response.statusCode).toBe(404);
  });
});
