import Fastify from 'fastify';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildApplyRequest, confirmCodeMatches, hashConfirmCode, normalizeCustomCertificate, predictedUrl, publicApplyState, publicCurrentState, webAccessSchema
} from '../src/domain/webAccess.js';
import { registerWebAccessRoutes } from '../src/http/routes/webAccess.js';
import type { Env } from '../src/config/env.js';

vi.mock('argon2', () => ({ verify: async (_hash: string, password: string) => password === 'correct-password' }));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

// Testzertifikate zur Laufzeit erzeugen (keine privaten Schluessel im Repository).
let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { hasOpenssl = false; }
const pki: Record<string, string> = {};
beforeAll(async () => {
  if (!hasOpenssl) return;
  const dir = await mkdtemp(join(tmpdir(), 'web-access-pki-'));
  const run = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  run('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '3650',
    '-subj', '/CN=helpdesk.example.test', '-addext', 'subjectAltName=DNS:helpdesk.example.test,IP:192.0.2.10');
  run('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'other-key.pem', '-out', 'other.pem', '-days', '3650',
    '-subj', '/CN=other.example.test');
  run('pkey', '-in', 'key.pem', '-aes256', '-passout', 'pass:secret', '-out', 'enc.pem');
  for (const name of ['cert', 'key', 'other-key', 'other', 'enc']) pki[name] = await readFile(join(dir, `${name}.pem`), 'utf8');
  await rm(dir, { recursive: true, force: true });
});
const now = () => new Date(Date.now() + 60_000);

describe('web access input (setup and Domain & HTTPS)', () => {
  const ok = (value: unknown) => webAccessSchema.safeParse(value).success;
  it('accepts every variant with its required fields', () => {
    expect(ok({ variant: 'ip', address: '192.0.2.10', httpsPort: 8443, office: { enabled: true, mode: 'port', port: 9443 }, antivirus: true })).toBe(true);
    expect(ok({ variant: 'dns', domain: 'Helpdesk.Example.Test' })).toBe(true);
    expect(ok({ variant: 'mdns', domain: 'helpdesk.local' })).toBe(true);
    expect(ok({ variant: 'dns-custom', domain: 'helpdesk.example.test', certificate: 'x', privateKey: 'y' })).toBe(true);
    expect(ok({ variant: 'company-nat', domain: 'support.example.com', email: 'it@example.com' })).toBe(true);
    expect(ok({ variant: 'internet', domain: 'support.example.com', email: 'it@example.com', office: { enabled: true, mode: 'subdomain', domain: 'office.example.com' } })).toBe(true);
    expect(ok({ variant: 'company-proxy', domain: 'support.example.com', trustedProxy: '192.0.2.5', httpsPort: 9443 })).toBe(true);
    expect(ok({ variant: 'company-proxy', domain: 'support.example.com', trustedProxy: 'local' })).toBe(true);
    expect(ok({ variant: 'company-tunnel', domain: 'support.example.com', tunnelToken: 'A'.repeat(80) })).toBe(true);
    expect(webAccessSchema.parse({ variant: 'dns', domain: 'Helpdesk.Example.Test' }).domain).toBe('helpdesk.example.test');
  });
  it('rejects missing fields, wrong combinations and injected values', () => {
    for (const bad of [
      { variant: 'ip' }, { variant: 'ip', address: '256.0.0.1' }, { variant: 'dns' }, { variant: 'dns', domain: 'helpdesk.local' },
      { variant: 'mdns', domain: 'helpdesk.example.test' }, { variant: 'mdns', domain: 'help.desk.local' },
      { variant: 'dns', domain: 'https://helpdesk.example.test' }, { variant: 'dns', domain: 'helpdesk.example.test:8443' },
      { variant: 'dns', domain: 'helpdesk.example.test\nend=ok' }, { variant: 'dns', domain: '192.0.2.10' },
      { variant: 'internet', domain: 'support.example.com' }, { variant: 'company-proxy', domain: 'support.example.com' },
      { variant: 'company-proxy', domain: 'support.example.com', trustedProxy: '10.0.0.0/8' },
      { variant: 'dns-custom', domain: 'helpdesk.example.test' }, { variant: 'dns', domain: 'a.example.test', certificate: 'x', privateKey: 'y' },
      { variant: 'dns', domain: 'a.example.test', tunnelToken: 'A'.repeat(80) }, { variant: 'company-tunnel', domain: 'a.example.test', tunnelToken: 'bad token' },
      { variant: 'dns', domain: 'a.example.test', httpsPort: 70000 },
      // Nur HTTPS: Let's Encrypt prueft nur ueber Port 443; der Tunnel hat keinen Port nach aussen.
      { variant: 'internet', domain: 'a.example.com', email: 'it@example.com', httpsPort: 8443 },
      { variant: 'company-nat', domain: 'a.example.com', email: 'it@example.com', httpsPort: 8443 },
      { variant: 'company-tunnel', domain: 'a.example.test', tunnelToken: 'A'.repeat(80), httpsPort: 8443 },
      { variant: 'dns', domain: 'a.example.test', office: { enabled: true, mode: 'port', port: 443 } },
      { variant: 'ip', address: '192.0.2.10', office: { enabled: true, mode: 'subdomain', domain: 'office.example.test' } },
      { variant: 'company-tunnel', domain: 'a.example.test', office: { enabled: true, mode: 'port', port: 9443 } },
      { variant: 'internet', domain: 'a.example.com', email: 'it@example.com', office: { enabled: true, mode: 'subdomain', domain: 'a.example.com' } },
      { variant: 'nope', domain: 'a.example.test' }
    ]) expect(ok(bad), JSON.stringify(bad)).toBe(false);
  });
  it('predicts the new address including a non-standard HTTPS port', () => {
    expect(predictedUrl(webAccessSchema.parse({ variant: 'ip', address: '192.0.2.10' }))).toBe('https://192.0.2.10');
    expect(predictedUrl(webAccessSchema.parse({ variant: 'mdns', domain: 'helpdesk.local', httpsPort: 8443 }))).toBe('https://helpdesk.local:8443');
    expect(predictedUrl(webAccessSchema.parse({ variant: 'company-proxy', domain: 'support.example.com', trustedProxy: 'local', httpsPort: 9443 }))).toBe('https://support.example.com');
    // Einen HTTP-Port gibt es nicht; ein solches Feld wird nie weitergegeben.
    expect(buildApplyRequest('a'.repeat(32), webAccessSchema.parse({ variant: 'dns', domain: 'a.example.test', httpPort: 80 }), 'b'.repeat(64))).not.toContain('http_port');
  });
  it('builds a request with known keys only, secrets as base64 and a closing line', () => {
    const text = buildApplyRequest('a'.repeat(32), webAccessSchema.parse({ variant: 'company-tunnel', domain: 'support.example.com', tunnelToken: 'T'.repeat(80),
      office: { enabled: true, mode: 'subdomain', domain: 'office.example.com' }, antivirus: false }), 'b'.repeat(64));
    const lines = text.trim().split('\n');
    expect(lines[0]).toBe(`apply ${'a'.repeat(32)}`);
    expect(lines.at(-1)).toBe('end=ok');
    expect(lines).toContain(`token_b64=${Buffer.from('T'.repeat(80)).toString('base64')}`);
    expect(lines).toContain('office=on');
    expect(lines).toContain('office_domain=office.example.com');
    expect(lines).toContain('antivirus=off');
    expect(text).not.toContain('T'.repeat(80));
    for (const line of lines.slice(1)) expect(line).toMatch(/^[a-z][a-z0-9_]*=[^\s]+$/);
  });
  it('compares the confirmation code in constant time against the stored hash only', () => {
    const hash = hashConfirmCode('the-code-0123456789abc');
    expect(confirmCodeMatches('the-code-0123456789abc', hash)).toBe(true);
    expect(confirmCodeMatches('other-code-0123456789ab', hash)).toBe(false);
    expect(confirmCodeMatches('the-code-0123456789abc', undefined)).toBe(false);
    expect(confirmCodeMatches('the-code-0123456789abc', 'zz')).toBe(false);
  });
  it('exposes only harmless state values to the interface', () => {
    const current = publicCurrentState({ WEB_VARIANT: 'evil', PUBLIC_URL: 'https://a.example.test', ADDRESSES: '192.0.2.10,bad,10.0.0.5', HTTPS_PORT: '443x',
      CA_SHA256: 'not-a-fingerprint', ACME_EMAIL: 'admin@example.invalid', DB_PASSWORD: 'secret' });
    expect(current).toMatchObject({ variant: null, addresses: ['192.0.2.10', '10.0.0.5'], httpsPort: null, caFingerprint: null, email: null });
    expect(JSON.stringify(current)).not.toContain('secret');
    expect(publicApplyState({ status: 'pending', url: 'https://a.example.test:8443/x?y', message: '<script>', step: 'apply' }))
      .toMatchObject({ status: 'pending', url: 'https://a.example.test:8443', message: null, step: 'apply' });
  });
});

describe.skipIf(!hasOpenssl)('own certificate check', () => {
  it('accepts a matching certificate and key and passes on only the PEM blocks', () => {
    const result = normalizeCustomCertificate(`Kommentar\n${pki.cert}`, `Bag Attributes\n${pki.key}`, 'helpdesk.example.test', now());
    expect('error' in result).toBe(false);
    if ('error' in result) return;
    expect(result.certificate.startsWith('-----BEGIN CERTIFICATE-----')).toBe(true);
    expect(result.privateKey).not.toContain('Bag Attributes');
    expect('error' in normalizeCustomCertificate(pki.cert!, pki.key!, '192.0.2.10', now())).toBe(false);
  });
  it('rejects wrong names, foreign or encrypted keys, expired certificates and garbage', () => {
    expect(normalizeCustomCertificate(pki.cert!, pki.key!, 'other.example.test', now())).toEqual({ error: 'certificate_host_mismatch' });
    expect(normalizeCustomCertificate(pki.cert!, pki['other-key']!, 'helpdesk.example.test', now())).toEqual({ error: 'key_mismatch' });
    expect(normalizeCustomCertificate(pki.cert!, pki.enc!, 'helpdesk.example.test', now())).toEqual({ error: 'key_encrypted' });
    expect(normalizeCustomCertificate(pki.cert!, pki.key!, 'helpdesk.example.test', new Date('2040-01-01'))).toEqual({ error: 'certificate_expired' });
    expect(normalizeCustomCertificate('not a certificate', pki.key!, 'helpdesk.example.test', now())).toEqual({ error: 'certificate_invalid' });
    expect(normalizeCustomCertificate(pki.cert!, 'no key', 'helpdesk.example.test', now())).toEqual({ error: 'key_invalid' });
  });
});

// Host-Dienst-Attrappe: beantwortet Anfragen in requests/ ueber state/accepted.env.
async function fakeHost(answer: (line: string) => string = () => 'started', state: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'web-bridge-'));
  await mkdir(join(dir, 'requests')); await mkdir(join(dir, 'state'));
  for (const [file, content] of Object.entries(state)) await writeFile(join(dir, 'state', file), content);
  const handled: string[] = [];
  const timer = setInterval(async () => {
    for (const name of (await readdir(join(dir, 'requests'))).filter(file => file.endsWith('.req'))) {
      const text = await readFile(join(dir, 'requests', name), 'utf8');
      await rm(join(dir, 'requests', name));
      handled.push(text);
      const [first] = text.split('\n');
      const nonce = first!.split(' ')[1];
      await writeFile(join(dir, 'state', 'accepted.env'), `nonce=${nonce}\nresult=${answer(first!)}\n`);
    }
  }, 20);
  cleanups.push(async () => { clearInterval(timer); await rm(dir, { recursive: true, force: true }); });
  return { dir, handled };
}
function buildDb() {
  const audit: any[] = [];
  const db: any = {
    selectFrom: () => { const chain: any = { select: () => chain, where: () => chain, forUpdate: () => chain,
      executeTakeFirstOrThrow: async () => ({ password_hash: 'x', totp_enabled: false, totp_secret_enc: null }), executeTakeFirst: async () => undefined }; return chain; },
    insertInto: (table: string) => ({ values: (value: unknown) => ({ execute: async () => { if (table === 'global_audit_log') audit.push(value); } }) }),
    updateTable: () => { const update: any = { set: () => update, where: () => update, execute: async () => [] }; return update; },
    transaction: () => ({ execute: (callback: any) => callback(db) })
  };
  return { db, audit };
}
async function call(dir: string | undefined, options: { role?: 'superadmin' | 'user' | null; method: 'GET' | 'POST'; url: string; payload?: unknown; host?: string }) {
  const app = Fastify();
  const { db, audit } = buildDb();
  app.decorate('db', db);
  app.addHook('onRequest', async req => { if (options.role) req.ticketSession = { uid: 'u1', username: 'admin', role: options.role }; });
  registerWebAccessRoutes(app, { env: { INSTALLATION_ID: 'test', WEB_BRIDGE_DIR: dir } as Env, keyProvider: {} as any });
  try {
    const response = await app.inject({ method: options.method, url: options.url, payload: options.payload as any, headers: options.host ? { host: options.host } : {} });
    return { response, audit };
  } finally { await app.close(); }
}

describe('web access routes', () => {
  const config = { variant: 'dns', domain: 'helpdesk.example.test', httpsPort: 8443, office: { enabled: true, mode: 'port', port: 9443 } };

  it('lets only superadmins see and change the reachability', async () => {
    const host = await fakeHost();
    expect((await call(host.dir, { role: 'user', method: 'GET', url: '/api/v2/web-access' })).response.statusCode).toBe(403);
    expect((await call(host.dir, { role: null, method: 'GET', url: '/api/v2/web-access' })).response.statusCode).toBe(401);
    expect((await call(host.dir, { role: 'user', method: 'POST', url: '/api/v2/web-access/apply', payload: { password: 'correct-password', config } })).response.statusCode).toBe(403);
    expect(host.handled).toEqual([]);
  });

  it('needs the step-up password and valid input before anything reaches the host', async () => {
    const host = await fakeHost();
    expect((await call(host.dir, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/apply', payload: { password: 'wrong', config } })).response.statusCode).toBe(401);
    const invalid = await call(host.dir, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/apply', payload: { password: 'correct-password', config: { variant: 'dns' } } });
    expect(invalid.response.statusCode).toBe(400);
    expect(invalid.response.json().fields[0].code).toBe('domain_required');
    expect(host.handled).toEqual([]);
  });

  it('sends the checked change and returns a confirmation link with the code only in the fragment', async () => {
    const host = await fakeHost();
    const { response, audit } = await call(host.dir, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/apply', payload: { password: 'correct-password', config } });
    expect(response.statusCode).toBe(202);
    const body = response.json();
    expect(body.url).toBe('https://helpdesk.example.test:8443');
    const [base, code] = body.confirmUrl.split('#');
    expect(base).toBe('https://helpdesk.example.test:8443/web-access/confirm');
    const request = host.handled[0]!;
    expect(request).toMatch(/^apply [0-9a-f]{32}\nvariant=dns\ndomain=helpdesk\.example\.test\nhttps_port=8443\noffice=on\noffice_mode=port\noffice_port=9443\nconfirm_hash=[0-9a-f]{64}\nend=ok\n$/);
    expect(request).toContain(`confirm_hash=${hashConfirmCode(code)}`);
    expect(request).not.toContain(code);
    expect(audit.map(row => row.action)).toEqual(['web_access.apply']);
    expect(JSON.stringify(audit)).not.toContain('correct-password');
  });

  it('passes on that a change is already running', async () => {
    const host = await fakeHost(() => 'web_change_in_progress');
    const { response } = await call(host.dir, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/apply', payload: { password: 'correct-password', config } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('web_change_in_progress');
  });

  it('confirms only with the right code and only through the new address', async () => {
    const nonce = 'c'.repeat(32);
    const code = 'Confirm-Code_0123456789abcdef';
    const pending = `nonce=${nonce}\nstatus=pending\nurl=https://helpdesk.example.test:8443\nconfirmHash=${hashConfirmCode(code)}\n`;
    const host = await fakeHost(line => (line === `confirm ${nonce}` ? 'confirmed' : 'nothing_pending'), { 'apply.env': pending });
    const confirm = (payload: unknown, hostHeader: string) => call(host.dir, { role: null, method: 'POST', url: '/api/v1/web-access/confirm', payload, host: hostHeader });
    expect((await confirm({ code: 'Wrong-Code_0123456789abcdef' }, 'helpdesk.example.test:8443')).response.statusCode).toBe(403);
    expect((await confirm({ code: 'x' }, 'helpdesk.example.test:8443')).response.statusCode).toBe(400);
    const wrongHost = await confirm({ code }, '192.0.2.10');
    expect(wrongHost.response.statusCode).toBe(409);
    expect(wrongHost.response.json().error).toBe('wrong_address');
    expect(host.handled).toEqual([]);
    const ok = await confirm({ code }, 'helpdesk.example.test:8443');
    expect(ok.response.statusCode).toBe(200);
    expect(host.handled).toEqual([`confirm ${nonce}\n`]);
    const page = await call(host.dir, { role: null, method: 'GET', url: '/web-access/confirm' });
    expect(page.response.headers['content-type']).toContain('text/html');
  });

  it('reverts a pending change on request and refuses when nothing is pending', async () => {
    const nonce = 'd'.repeat(32);
    const host = await fakeHost(() => 'started', { 'apply.env': `nonce=${nonce}\nstatus=pending\nurl=https://a.example.test\n` });
    expect((await call(host.dir, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/revert', payload: {} })).response.statusCode).toBe(202);
    expect(host.handled).toEqual([`revert ${nonce}\n`]);
    const idle = await fakeHost(() => 'started', { 'apply.env': `nonce=${nonce}\nstatus=ok\n` });
    expect((await call(idle.dir, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/revert', payload: {} })).response.statusCode).toBe(409);
    expect((await call(idle.dir, { role: 'user', method: 'POST', url: '/api/v2/web-access/revert', payload: {} })).response.statusCode).toBe(403);
  });

  it('serves only a well-formed public CA certificate', async () => {
    const pem = '-----BEGIN CERTIFICATE-----\nMIIBAQ==\n-----END CERTIFICATE-----\n';
    const host = await fakeHost(() => 'started', { 'ca.crt': pem });
    const ca = await call(host.dir, { role: null, method: 'GET', url: '/ticket-system-ca.crt' });
    expect(ca.response.statusCode).toBe(200);
    expect(ca.response.body).toBe(pem);
    expect(ca.response.headers['content-disposition']).toContain('attachment');
    const bad = await fakeHost(() => 'started', { 'ca.crt': `${pem}-----BEGIN PRIVATE KEY-----\nX\n-----END PRIVATE KEY-----\n` });
    expect((await call(bad.dir, { role: null, method: 'GET', url: '/ticket-system-ca.crt' })).response.statusCode).toBe(404);
    expect((await call(undefined, { role: null, method: 'GET', url: '/ticket-system-ca.crt' })).response.statusCode).toBe(404);
  });

  it('reports a missing host service instead of failing', async () => {
    const status = await call(undefined, { role: 'superadmin', method: 'GET', url: '/api/v2/web-access' });
    expect(status.response.json()).toMatchObject({ available: false, current: null });
    const apply = await call(undefined, { role: 'superadmin', method: 'POST', url: '/api/v2/web-access/apply', payload: { password: 'correct-password', config } });
    expect(apply.response.statusCode).toBe(503);
  });
});

describe('setup: reachability status only with the setup token', () => {
  it('rejects a wrong token and closes a day after the setup', async () => {
    const { registerSetupRoutes } = await import('../src/http/routes/setup.js');
    const host = await fakeHost(() => 'started', { 'current.env': 'PUBLIC_URL=https://192.0.2.10\nADDRESSES=192.0.2.10\nMDNS_AVAILABLE=true\n' });
    const run = async (token: string | undefined, completedAt: Date | null) => {
      const app = Fastify();
      const chain: any = { select: () => chain, where: () => chain, executeTakeFirst: async () => ({ setup_completed_at: completedAt }) };
      app.decorate('db', { selectFrom: () => chain } as any);
      registerSetupRoutes(app, { env: { INSTALLATION_ID: 'test', NODE_ENV: 'production', SETUP_TOKEN: 'a'.repeat(64), WEB_BRIDGE_DIR: host.dir } as Env, keyProvider: {} as any });
      try { return await app.inject({ method: 'GET', url: '/api/v1/setup/web-access-status', headers: token ? { 'x-setup-token': token } : {} }); } finally { await app.close(); }
    };
    expect((await run(undefined, null)).statusCode).toBe(403);
    expect((await run('b'.repeat(64), null)).statusCode).toBe(403);
    const ok = await run('a'.repeat(64), null);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ available: true, current: { addresses: ['192.0.2.10'], mdnsAvailable: true } });
    expect((await run('a'.repeat(64), new Date(Date.now() - 2 * 86400000))).statusCode).toBe(409);
  });
});
