// Uebernahme eines Zertifikats vom Server aus (cli/server.js certificate, app/scripts/import-certificate.sh).
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/config/env.js';
import { createLocalCa, issueLocalCertificate } from '../src/domain/localCertificates.js';
import { createServerControl, requestImport, splitPem } from '../src/domain/serverControl.js';
import { createServerRuntime } from '../src/domain/serverRuntime.js';
import { DIRECTORIES, CONTROL_SOCKET, SERVICE_USERS, appEnvironment, baseEnvironment } from '../src/supervisor/services.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const pem = (name: string) => { const cert = issueLocalCertificate(createLocalCa([name]), [name]); return { certificatePem: cert.certificate, privateKeyPem: cert.privateKey }; };

async function setup(serves = true) {
  const dir = await mkdtemp(join(tmpdir(), 'server-control-'));
  const runtime = createServerRuntime({
    env: { DATA_DIR: dir, LISTEN_SOCKET: '/run/app.sock', HTTPS_PORT: 443, SERVER_ADDRESSES: '192.0.2.10', EDGE_SUBNET: '172.30.250.0/24', INSTALLATION_ID: 'test' } as Env,
    pollMs: 5, servesCertificate: async () => serves, loadConfig: async () => undefined
  });
  await runtime.start();
  const imported: unknown[] = [];
  const control = createServerControl({ server: runtime, onImported: async detail => imported.push(detail) });
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\control-${randomUUID()}` : join(dir, 'control.sock');
  await new Promise<void>(resolve => control.listen(socket, resolve));
  cleanups.push(async () => { runtime.stop(); control.closeAllConnections(); await new Promise(resolve => control.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  return { runtime, socket, imported, web: async () => JSON.parse(await readFile(join(dir, 'server.json'), 'utf8').catch(() => '{}')).web, stored: () => readFile(join(dir, 'cert.pem'), 'utf8').catch(() => null) };
}

describe('Zertifikat vom Server uebernehmen', () => {
  it('stellt Adresse und Zertifikat ein und behaelt den Proxy', async () => {
    const f = await setup();
    await f.runtime.setWeb({ config: { certificate: 'internal', address: 'alt.example.test', proxy: '192.0.2.5' } });
    const cert = pem('a.example.test');
    await expect(requestImport(f.socket, { address: 'a.example.test', ...cert })).resolves.toMatchObject({ url: 'https://a.example.test' });
    expect(await f.web()).toEqual({ certificate: 'custom', address: 'a.example.test', proxy: '192.0.2.5' });
    expect((await f.stored())?.trim()).toBe(cert.certificatePem.trim());
    expect(f.imported).toEqual([{ address: 'a.example.test' }]);
  });
  it('tauscht bei einer Erneuerung nur das benutzte Zertifikat aus', async () => {
    const f = await setup();
    // Nicht benutzt: Die Auswahl "selbst signiert" bleibt.
    await expect(requestImport(f.socket, pem('a.example.test'))).resolves.toEqual({ skipped: 'not_in_use' });
    expect(await f.stored()).toBeNull();
    await requestImport(f.socket, { address: 'a.example.test', ...pem('a.example.test') });
    const before = await f.stored();
    // Auf demselben Server kann certbot auch Zertifikate fuer andere Dienste erneuern.
    await expect(requestImport(f.socket, pem('mail.example.test'))).resolves.toEqual({ skipped: 'other_certificate' });
    expect(await f.stored()).toBe(before);
    await expect(requestImport(f.socket, pem('a.example.test'))).resolves.toMatchObject({ url: 'https://a.example.test' });
    expect(await f.stored()).not.toBe(before);
    expect(f.imported).toHaveLength(2);
  });
  it('lehnt Unpassendes ab, ohne etwas zu aendern', async () => {
    const f = await setup();
    await requestImport(f.socket, { address: 'a.example.test', ...pem('a.example.test') });
    const before = [await f.web(), await f.stored()];
    const good = pem('b.example.test');
    for (const [body, error] of [
      [{ address: 'c.example.test', ...good }, 'certificate_host_mismatch'], [{ address: 'b.example.test', ...good, privateKeyPem: pem('b.example.test').privateKeyPem }, 'key_mismatch'],
      [{ address: 'b.example.test', ...good, privateKeyPem: '' }, 'key_invalid'], [{ address: 'a.example.test', certificatePem: '', privateKeyPem: '' }, 'certificate_invalid'],
      [{ address: 'x {', ...good }, 'invalid_address'], [{ address: '', ...good }, 'invalid_address'], [{ address: 'b.example.test', ...good, extra: 1 }, 'invalid_body']
    ] as const) await expect(requestImport(f.socket, body as Parameters<typeof requestImport>[1]), error).rejects.toThrow(error);
    expect([await f.web(), await f.stored()]).toEqual(before);
    expect(f.imported).toHaveLength(1);
  });
  it('stellt zurueck, wenn das Zertifikat nicht ausgeliefert wird', async () => {
    const f = await setup(false);
    await expect(requestImport(f.socket, { address: 'a.example.test', ...pem('a.example.test') })).rejects.toThrow('certificate_not_served');
    expect(await f.stored()).toBeNull();
    expect((await f.runtime.status()).web.certificate).toBe('internal');
    expect(f.imported).toEqual([]);
  });
  it('kennt nur diesen einen Befehl und begrenzt die Groesse', async () => {
    const f = await setup();
    const call = (method: string, path: string, body = '') => new Promise<number>((resolve, reject) => {
      const req = request({ socketPath: f.socket, method, path, agent: false }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
      req.on('error', reject); req.end(body);
    });
    expect(await call('GET', '/certificate')).toBe(404);
    expect(await call('POST', '/web')).toBe(404);
    expect(await call('POST', '/certificate', '{kaputt')).toBe(400);
    expect(await call('POST', '/certificate', 'x'.repeat(200_000))).toBe(413);
  });
  it('meldet eine nicht laufende App verstaendlich', async () => {
    await expect(requestImport(join(tmpdir(), `fehlt-${randomUUID()}.sock`), pem('a.example.test'))).rejects.toThrow('app_unreachable');
  });
  it('trennt Kette und Schluessel in jeder Reihenfolge', () => {
    const [a, b] = [pem('a.example.test'), pem('b.example.test')];
    const chain = `${a.certificatePem.trim()}\n${b.certificatePem.trim()}`;
    for (const text of [`${chain}\n\n${a.privateKeyPem}`, `${a.privateKeyPem}\n${chain}`]) expect(splitPem(text)).toEqual({ certificatePem: chain, privateKeyPem: a.privateKeyPem.trim() });
    expect(splitPem('')).toEqual({ certificatePem: '', privateKeyPem: '' });
  });
  it('ist fuer keinen anderen Dienst im Container erreichbar', () => {
    const dir = DIRECTORIES.find(entry => CONTROL_SOCKET.startsWith(`${entry.path}/`))!;
    expect(dir).toMatchObject({ uid: SERVICE_USERS.app, gid: SERVICE_USERS.app, mode: 0o700 });
    expect(appEnvironment({}).CONTROL_SOCKET).toBe(CONTROL_SOCKET);
    expect(baseEnvironment({}).CONTROL_SOCKET).toBeUndefined();
  });
});
