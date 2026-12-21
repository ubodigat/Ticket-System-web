import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { registerSecretRoutes, MAX_ACTIVE_PER_USER } from '../src/http/routes/secrets.js';
import { runSecretCleanup } from '../src/jobs/maintenance.js';
import { mysqlTimestamp } from '../src/db/date.js';
import { memoryDb } from './helpers/memoryDb.js';
// @ts-ignore -- Browsermodul ohne Typen
import { accessProof, openSecret, passwordProof, sealSecret } from '../../web/js/secret-crypto.js';

const uid = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
// Zugangsnachweis fuer Routentests mit erfundenen Nachrichten (echte Nachrichten: accessProof).
const ACCESS = 'a'.repeat(43);
const ACCESS_HASH = createHash('sha256').update(Buffer.from(ACCESS, 'base64url')).digest('hex');

async function fixture({ enabled = true, permitted = true } = {}) {
  const tables: Record<string, any[]> = {
    app_settings: [{ id: 1, config_json: JSON.stringify({ modules: { secrets: enabled } }) }],
    users: [{ id: uid, role: 'admin', username: 'admin', permissions_json: JSON.stringify({ secrets: permitted }) },
      { id: other, role: 'admin', username: 'other', permissions_json: JSON.stringify({ secrets: true }) }],
    secrets: [], global_audit_log: []
  };
  const app = Fastify();
  app.decorate('db', memoryDb(tables) as any);
  const actor: { uid: string; role: string; username: string } | { none: true } = { uid, role: 'admin', username: 'admin' };
  let session: any = actor;
  app.addHook('onRequest', async req => { (req as any).ticketSession = session; });
  registerSecretRoutes(app);
  return { app, tables, as: (value: any) => { session = value; },
    create: (payload: any) => app.inject({ method: 'POST', url: '/api/v2/secrets', payload }),
    open: (id: string, payload: any = {}) => app.inject({ method: 'POST', url: `/api/v2/secrets/${id}/open`, payload: { access: ACCESS, ...payload } }) };
}

describe('secret crypto', () => {
  it('round-trips with and without password and refuses any tampering', async () => {
    const plain = await sealSecret('Zugang: äöü 🔑', { expiry: '1h' });
    const data = { ...plain.payload, has_password: false };
    expect(await openSecret({ id: plain.id, linkKey: plain.linkKey, data })).toBe('Zugang: äöü 🔑');
    expect(plain.payload.auth_hash).toBeNull();
    expect(plain.payload.once).toBe(true);
    expect(plain.payload.access_hash).toBe(createHash('sha256').update(Buffer.from(await accessProof(plain.linkKey, plain.id), 'base64url')).digest('hex'));
    expect(JSON.stringify(plain.payload)).not.toContain('Zugang');

    const other = await sealSecret('x', { expiry: '1h' });
    const fails = [
      { id: plain.id, linkKey: other.linkKey, data },                       // falscher Schluessel
      { id: other.id, linkKey: plain.linkKey, data },                       // andere Kennung (AAD)
      { id: plain.id, linkKey: plain.linkKey, data: { ...data, expiry: '7d' } },          // Ablauf ausgetauscht
      { id: plain.id, linkKey: plain.linkKey, data: { ...data, has_password: true } },    // Passwort-Flag
      { id: plain.id, linkKey: plain.linkKey, data: { ...data, ciphertext: other.payload.ciphertext } },
      { id: plain.id, linkKey: plain.linkKey, data: { ...data, once: !data.once } }                // "einmalig" umgestellt
    ];
    for (const input of fails) await expect(openSecret(input)).rejects.toThrow('decrypt_failed');

    const locked = await sealSecret('geheim', { expiry: '10m', password: 'Pa55wort' });
    const lockedData = { ...locked.payload, has_password: true };
    expect(locked.payload.auth_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await openSecret({ id: locked.id, linkKey: locked.linkKey, password: 'Pa55wort', data: lockedData })).toBe('geheim');
    await expect(openSecret({ id: locked.id, linkKey: locked.linkKey, password: 'falsch', data: lockedData })).rejects.toThrow('decrypt_failed');
    await expect(openSecret({ id: locked.id, linkKey: locked.linkKey, data: { ...lockedData, has_password: false } })).rejects.toThrow('decrypt_failed');
  }, 60_000);
});

describe('secret routes', () => {
  const payload = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, ciphertext: 'A'.repeat(40), iv: 'B'.repeat(16), salt: 'C'.repeat(22), expiry: '1h', auth_hash: null, access_hash: ACCESS_HASH, once: false, ...extra });
  const idOf = (n: number) => `${String(n).padStart(2, '0')}${'x'.repeat(20)}`;

  it('needs module, permission and a strict body', async () => {
    const off = await fixture({ enabled: false });
    expect((await off.create(payload(idOf(1)))).statusCode).toBe(403);
    expect((await off.open(idOf(1))).statusCode).toBe(404);
    const denied = await fixture({ permitted: false });
    expect((await denied.create(payload(idOf(1)))).statusCode).toBe(403);
    denied.as({ uid, role: 'user', username: 'u' });
    expect((await denied.create(payload(idOf(1)))).statusCode).toBe(403);

    const f = await fixture();
    for (const bad of [payload('kurz'), payload(idOf(1), { expiry: '30d' }), payload(idOf(1), { text: 'Klartext' }),
      payload(idOf(1), { ciphertext: 'A'.repeat(90_001) }), payload(idOf(1), { auth_hash: 'xyz' }), payload(idOf(1), { iv: 'B'.repeat(17) }), payload(idOf(1), { access_hash: undefined }),
      payload(idOf(1), { once: 'ja' })]) {
      expect((await f.create(bad)).statusCode).toBe(400);
    }
    expect(f.tables.secrets).toHaveLength(0);
    expect((await f.create(payload(idOf(1)))).statusCode).toBe(201);
    expect(f.tables.global_audit_log[0]).toMatchObject({ action: 'secret.created', target_id: idOf(1), detail_json: null });
  });

  it('limits active messages per person and lets only owner or superadmin delete', async () => {
    const f = await fixture();
    for (let i = 0; i < MAX_ACTIVE_PER_USER; i++) expect((await f.create(payload(idOf(i)))).statusCode).toBe(201);
    expect((await f.create(payload('zz' + 'y'.repeat(20)))).statusCode).toBe(429);
    expect((await f.app.inject('/api/v2/secrets')).json().secrets).toHaveLength(MAX_ACTIVE_PER_USER);
    f.as({ uid: other, role: 'admin', username: 'other' });
    expect((await f.app.inject({ method: 'DELETE', url: `/api/v2/secrets/${idOf(0)}` })).statusCode).toBe(404);
    expect((await f.app.inject('/api/v2/secrets')).json().secrets).toHaveLength(0);
    f.as({ uid: other, role: 'superadmin', username: 'root' });
    expect((await f.app.inject({ method: 'DELETE', url: `/api/v2/secrets/${idOf(0)}` })).statusCode).toBe(200);
  });

  it('answers unknown, expired, deleted and malformed ids identically and without cookies', async () => {
    const f = await fixture();
    await f.create(payload(idOf(1)));
    f.as(null);
    const ok = await f.open(idOf(1));
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(Object.keys(ok.json()).sort()).toEqual(['ciphertext', 'expires_at', 'expiry', 'has_password', 'iv', 'once', 'salt']);
    f.tables.secrets[0].expires_at = mysqlTimestamp(new Date(Date.now() - 1000));
    const answers = await Promise.all([f.open(idOf(1)), f.open(idOf(2)), f.open('ungueltig'), f.open(idOf(1), { auth: 'x', extra: 1 })]);
    // Ohne vollstaendigen Link (Zugangsnachweis fehlt oder falsch): dieselbe Antwort.
    f.tables.secrets[0].expires_at = mysqlTimestamp(new Date(Date.now() + 60_000));
    answers.push(await f.open(idOf(1), { access: 'b'.repeat(43) }), await f.app.inject({ method: 'POST', url: `/api/v2/secrets/${idOf(1)}/open`, payload: {} }));
    f.tables.secrets[0].expires_at = mysqlTimestamp(new Date(Date.now() - 1000));
    for (const answer of answers) {
      expect(answer.statusCode).toBe(404);
      expect(answer.body).toBe('{"error":"not_found"}');
    }
    expect(await runSecretCleanup({ db: f.app.db })).toBe(1);
    expect(f.tables.secrets).toHaveLength(0);
  });

  it('releases ciphertext only with the password proof and deletes after five failures, also in parallel', async () => {
    const f = await fixture();
    const sealed = await sealSecret('geheim', { expiry: '1h', password: 'richtig', once: false });
    expect((await f.create(sealed.payload)).statusCode).toBe(201);
    f.as(null);
    const access = await accessProof(sealed.linkKey, sealed.id);
    // Nur mit der Kennung (ohne Link-Schluessel) kein Passwortversuch: der Zaehler bleibt unberuehrt.
    for (let i = 0; i < 8; i++) expect((await f.open(sealed.id, { auth: 'w'.repeat(43) })).statusCode).toBe(404);
    expect(f.tables.secrets[0].failed_attempts).toBe(0);
    const first = await f.open(sealed.id, { access });
    expect(first.statusCode).toBe(401);
    expect(first.json()).toEqual({ error: 'password_required', salt: sealed.payload.salt, remaining: 5 });
    const good = await passwordProof('richtig', first.json().salt, sealed.id);
    const right = await f.open(sealed.id, { access, auth: good });
    expect(right.statusCode).toBe(200);
    expect(await openSecret({ id: sealed.id, linkKey: sealed.linkKey, password: 'richtig', data: right.json() })).toBe('geheim');
    expect(f.tables.secrets[0].failed_attempts).toBe(0);

    // 20 parallele Fehlversuche: hoechstens fuenf werden geprueft, danach ist die Nachricht weg.
    const wrong = 'w'.repeat(43);
    const answers = await Promise.all(Array.from({ length: 20 }, () => f.open(sealed.id, { access, auth: wrong })));
    expect(answers.filter(answer => answer.statusCode === 401)).toHaveLength(5);
    expect(answers.filter(answer => answer.statusCode === 404)).toHaveLength(15);
    expect(f.tables.secrets).toHaveLength(0);
    expect((await f.open(sealed.id, { access, auth: good })).statusCode).toBe(404);
  }, 60_000);

  it('hands out a one-time message exactly once, also in parallel', async () => {
    const f = await fixture();
    const sealed = await sealSecret('einmal', { expiry: '1d' });
    expect((await f.create(sealed.payload)).statusCode).toBe(201);
    f.as(null);
    const access = await accessProof(sealed.linkKey, sealed.id);
    const answers = await Promise.all(Array.from({ length: 10 }, () => f.open(sealed.id, { access })));
    const ok = answers.filter(answer => answer.statusCode === 200);
    expect(ok).toHaveLength(1);
    expect(answers.filter(answer => answer.statusCode === 404)).toHaveLength(9);
    expect(ok[0]!.json().once).toBe(true);
    expect(await openSecret({ id: sealed.id, linkKey: sealed.linkKey, data: ok[0]!.json() })).toBe('einmal');
    expect(f.tables.secrets).toHaveLength(0);
  });
});
