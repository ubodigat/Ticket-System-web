// Geraetegebundene Mobil-Sitzungen, Web Push, Passkey-Herkunft der Apps und Offline-Richtlinie (routes/mobile.ts).
// Berechtigungs-, Sicherheits- und Integrationstests gegen die Routen mit dem In-Memory-Doppel der Datenbank.
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { LdapResult } from '../src/auth/ldap.js';

// Security-Audit R-51: Die Verlaengerung fragt bei LDAP-Konten das Verzeichnis. Hier steht statt eines Servers eine
// steuerbare Antwort; alles andere aus auth/ldap.ts bleibt echt.
let directoryAnswer: LdapResult = 'ok';
vi.mock('../src/auth/ldap.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/auth/ldap.js')>()),
  checkLdapAccountActive: async () => directoryAnswer
}));
import { createDecipheriv, createECDH, createPublicKey, generateKeyPairSync, hkdfSync, sign, verify, type KeyObject } from 'node:crypto';
import { registerMobileRoutes } from '../src/http/routes/mobile.js';
import { appFeatures } from '../src/http/routes/appInfo.js';
import { memoryDb } from './helpers/memoryDb.js';
import {
  MOBILE_DEVICE_LIMIT, credentialVersion, deviceUsable, parseDevicePublicKey, renewalMessage, revokeUserMobileDevices, signingContext, verifyRenewalSignature
} from '../src/domain/mobileDevices.js';
import {
  encryptPushPayload, resetPushCoalescing, validateSubscriptionKeys, vapidAuthorization, wakeUserDevices, type PushTransport
} from '../src/domain/webPush.js';
import { androidPasskeyOrigins, appleAppSiteAssociation, assetLinks } from '../src/domain/mobilePasskeys.js';
import { loadMobileSyncPolicy } from '../src/domain/mobileSync.js';
import { IDEMPOTENT_ROUTES } from '../src/http/idempotency.js';

const uid = '11111111-1111-4111-8111-111111111111';
const otherUid = '22222222-2222-4222-8222-222222222222';
const adminUid = '33333333-3333-4333-8333-333333333333';
const sid = '44444444-4444-4444-8444-444444444444';
const APP_UA = 'ubodigat-Ticket-App/1.2.0 (Android)';
const secret = 'test-cookie-secret-'.repeat(4);
const publicResolver = async () => [{ address: '93.184.216.34', family: 4 }];
const internalResolver = async () => [{ address: '10.0.0.5', family: 4 }];

function deviceKey() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = (pair.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url');
  return { ...pair, spki };
}
const signChallenge = (privateKey: KeyObject, deviceId: string, challenge: string, installation = 'test') =>
  sign('sha256', renewalMessage(installation, deviceId, challenge), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');

async function fixture(options: { sessionAgeMs?: number; config?: Record<string, unknown>; env?: Record<string, unknown> } = {}) {
  const tables: Record<string, any[]> = {
    users: [
      { id: uid, username: 'mia', role: 'user', password_hash: 'hash-1', account_archived: false, locked_permanent: false, locked_until: null, account_valid_until: null, permissions_json: '{}' },
      { id: otherUid, username: 'ben', role: 'user', password_hash: 'hash-2', account_archived: false, locked_permanent: false, locked_until: null, account_valid_until: null, permissions_json: '{}' },
      { id: adminUid, username: 'admin', role: 'admin', password_hash: 'hash-3', account_archived: false, locked_permanent: false, locked_until: null, account_valid_until: null, permissions_json: '{}' }
    ],
    sessions: [{ id: sid, user_id: uid, created_at: new Date(Date.now() - (options.sessionAgeMs ?? 1000)), mobile_device_id: null, revoked_at: null }],
    app_settings: [{ id: 1, config_json: JSON.stringify(options.config ?? {}) }],
    mobile_devices: [], mobile_push_endpoints: [], global_audit_log: [], user_passkeys: []
  };
  const app = Fastify();
  await app.register(cookie, { secret });
  const db = memoryDb(tables);
  app.decorate('db', db);
  const actor: any = { uid, username: 'mia', role: 'user', client: 'mobile', sid, mobileDeviceId: null };
  let authenticated = true;
  app.addHook('onRequest', async req => { req.ticketSession = authenticated ? actor : null; });
  const env = { INSTALLATION_ID: 'test', COOKIE_SECRET: secret, WEBAUTHN_ORIGIN: 'https://tickets.example.com', ...(options.env ?? {}) } as any;
  const keyProvider = { currentKekVersion: async () => 1, wrapDek: async (value: Buffer) => value, unwrapDek: async (value: Buffer) => value } as any;
  registerMobileRoutes(app, { env, keyProvider, resolveHost: publicResolver });
  const inject = (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: method as any, url, ...(payload === undefined ? {} : { payload: payload as any }), headers: { 'user-agent': APP_UA, ...headers } });
  const register = async (key = deviceKey(), label = 'Pixel') => {
    const response = await inject('POST', '/api/v2/mobile/devices', { public_key: key.spki, platform: 'android', label });
    return { response, key, id: response.json().device?.id as string };
  };
  return { app, db, tables, actor, env, keyProvider, inject, register, anonymous: () => { authenticated = false; } };
}

describe('device-bound mobile sessions', () => {
  it('binds a fresh app session to a P-256 key without exposing key material', async () => {
    const f = await fixture();
    try {
      const { response, id } = await f.register();
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json()).toMatchObject({ device: { platform: 'android', label: 'Pixel', current: true }, idle_days: 30, max_days: 180 });
      expect(JSON.stringify(response.json())).not.toMatch(/public_key|credential_version|challenge/);
      expect(f.tables.sessions![0].mobile_device_id).toBe(id);
      expect(f.tables.mobile_devices![0].credential_version).toBe(credentialVersion('hash-1'));
      expect(f.tables.mobile_devices![0].credential_version).not.toContain('hash-1');
      expect(f.tables.global_audit_log).toEqual([expect.objectContaining({ action: 'mobile_device.registered', target_id: id })]);
      // Eine Sitzung kann nur einmal gebunden werden.
      expect((await f.register()).response.json()).toEqual({ error: 'session_already_bound' });
    } finally { await f.app.close(); }
  });

  it('refuses browsers, stale logins, foreign key types, reused keys and more than the device limit', async () => {
    const stale = await fixture({ sessionAgeMs: 11 * 60 * 1000 });
    try {
      const { response } = await stale.register();
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: 'fresh_login_required' });
      stale.actor.client = 'web';
      expect((await stale.register()).response.json()).toEqual({ error: 'mobile_client_required' });
      stale.anonymous();
      expect((await stale.register()).response.statusCode).toBe(401);
    } finally { await stale.app.close(); }

    const f = await fixture();
    try {
      const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const rsaSpki = (rsa.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url');
      expect((await f.inject('POST', '/api/v2/mobile/devices', { public_key: rsaSpki.slice(0, 260), platform: 'android', label: 'x' })).statusCode).toBe(400);
      const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
      const p384Spki = (p384.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url');
      expect((await f.inject('POST', '/api/v2/mobile/devices', { public_key: p384Spki, platform: 'android', label: 'x' })).json()).toEqual({ error: 'unsupported_key_type' });
      expect((await f.inject('POST', '/api/v2/mobile/devices', { public_key: 'A'.repeat(80), platform: 'android', label: 'x' })).json()).toEqual({ error: 'invalid_public_key' });
      expect((await f.inject('POST', '/api/v2/mobile/devices', { public_key: deviceKey().spki, platform: 'windows', label: 'x' })).statusCode).toBe(400);
      expect((await f.inject('POST', '/api/v2/mobile/devices', { public_key: deviceKey().spki, platform: 'ios', label: 'x\u0000' })).statusCode).toBe(400);
      expect((await f.inject('POST', '/api/v2/mobile/devices', { public_key: deviceKey().spki, platform: 'ios', label: 'x', user_id: otherUid })).statusCode).toBe(400);

      const first = await f.register();
      expect(first.response.statusCode).toBe(201);
      // Derselbe Schluessel auf einer neuen Sitzung (auch fuer eine andere Person) wird abgelehnt.
      f.tables.sessions!.push({ id: 'second-session', user_id: uid, created_at: new Date(), mobile_device_id: null, revoked_at: null });
      f.actor.sid = 'second-session';
      expect((await f.register(first.key)).response.json()).toEqual({ error: 'key_already_registered' });

      // Geraetegrenze: nur nicht widerrufene, nicht abgelaufene Geraete zaehlen.
      for (let index = 1; index < MOBILE_DEVICE_LIMIT; index++) {
        f.tables.mobile_devices!.push({ id: `dev-${index}`, user_id: uid, key_thumbprint: `t${index}`, revoked_at: null, created_at: new Date(), last_renewed_at: new Date() });
      }
      expect((await f.register()).response.json()).toEqual({ error: 'device_limit_reached' });
      f.tables.mobile_devices![1].last_renewed_at = new Date(Date.now() - 31 * 86_400_000);
      expect((await f.register()).response.statusCode).toBe(201);
    } finally { await f.app.close(); }
  });

  it('renews a session only with a fresh, single-use challenge signed by the bound key', async () => {
    const f = await fixture();
    try {
      const { id, key, response: registration } = await f.register();
      // Die App kennt nur, was die Registrierung liefert -- daraus baut sie die Nachricht selbst (wie Android/iOS).
      const { signing_context: context, signature: scheme } = registration.json();
      expect(scheme).toEqual({ algorithm: 'ES256', encoding: 'der', prefix: 'ubodigat-ticket-mobile-session-v1' });
      expect(context).toMatch(/^[0-9a-f]{32}$/);
      f.anonymous();
      const challenge = (await f.inject('POST', '/api/mobile/session/challenge', { device_id: id })).json();
      expect(challenge).toEqual({ challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expires_in: 120 });
      expect(f.tables.mobile_devices![0].challenge_hash).not.toBe(challenge.challenge);

      const appMessage = Buffer.from(`${scheme.prefix}\n${context}\n${id}\n${challenge.challenge}`, 'utf8');
      const appSignature = sign('sha256', appMessage, { key: key.privateKey, dsaEncoding: 'der' }).toString('base64url');
      const renewed = await f.inject('POST', '/api/mobile/session/renew', { device_id: id, challenge: challenge.challenge, signature: appSignature });
      expect(renewed.statusCode, renewed.body).toBe(200);
      expect(renewed.json()).toMatchObject({ success: true, device: { id, current: true } });
      expect(String(renewed.headers['set-cookie'])).toContain('ticket_session');
      const fresh = f.tables.sessions!.find(row => row.id !== sid)!;
      expect(fresh).toMatchObject({ user_id: uid, mobile_device_id: id, revoked_at: null });
      // Rotation: die alte, an das Geraet gebundene Sitzung endet.
      expect(f.tables.sessions!.find(row => row.id === sid)!.revoked_at).toBeInstanceOf(Date);
      expect(f.tables.global_audit_log!.map(row => row.action)).toContain('login.device_renewal');

      // Wiederholung derselben Challenge (Replay) scheitert.
      const replay = await f.inject('POST', '/api/mobile/session/renew', { device_id: id, challenge: challenge.challenge, signature: signChallenge(key.privateKey, id, challenge.challenge) });
      expect(replay.statusCode).toBe(401);
      expect(replay.json()).toEqual({ error: 'device_session_invalid' });
    } finally { await f.app.close(); }
  });

  it('rejects foreign keys, other installations, browsers and expired challenges with one uniform error', async () => {
    const f = await fixture();
    try {
      const { id, key } = await f.register();
      f.anonymous();
      const attempt = async (sign: (challenge: string) => string, headers: Record<string, string> = {}) => {
        const { challenge } = (await f.inject('POST', '/api/mobile/session/challenge', { device_id: id })).json();
        return f.inject('POST', '/api/mobile/session/renew', { device_id: id, challenge, signature: sign(challenge) }, headers);
      };
      const attacker = deviceKey();
      // Browser-Kennung wird vor jeder Pruefung abgewiesen; danach drei falsche Signaturen.
      for (const response of [
        await attempt(challenge => signChallenge(key.privateKey, id, challenge), { 'user-agent': 'Mozilla/5.0' }),
        await attempt(challenge => signChallenge(attacker.privateKey, id, challenge)),
        await attempt(challenge => signChallenge(key.privateKey, id, challenge, 'other-installation')),
        await attempt(challenge => signChallenge(key.privateKey, 'another-device', challenge))
      ]) {
        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: 'device_session_invalid' });
      }
      // Eine falsche Signatur verbraucht die Challenge (kein Durchprobieren).
      expect(f.tables.mobile_devices![0].challenge_hash).toBeNull();
      expect(f.tables.global_audit_log!.filter(row => row.action === 'mobile_device.renewal_failed').length).toBeGreaterThanOrEqual(3);
      const { challenge } = (await f.inject('POST', '/api/mobile/session/challenge', { device_id: id })).json();
      f.tables.mobile_devices![0].challenge_expires_at = new Date(Date.now() - 1);
      expect((await f.inject('POST', '/api/mobile/session/renew', { device_id: id, challenge, signature: signChallenge(key.privateKey, id, challenge) })).statusCode).toBe(401);
      // Unbekannte Geraete sind von bekannten nicht unterscheidbar.
      const unknown = await f.inject('POST', '/api/mobile/session/challenge', { device_id: '55555555-5555-4555-8555-555555555555' });
      expect(unknown.statusCode).toBe(200);
      expect(Object.keys(unknown.json()).sort()).toEqual(['challenge', 'expires_in']);
      expect(f.tables.sessions!.filter(row => row.revoked_at === null && row.id !== sid)).toEqual([]);
    } finally { await f.app.close(); }
  });

  it('revokes the device when the password changed, the account is locked or the device expired', async () => {
    for (const change of [
      (t: Record<string, any[]>) => { t.users![0].password_hash = 'hash-changed'; },
      (t: Record<string, any[]>) => { t.users![0].locked_permanent = true; },
      (t: Record<string, any[]>) => { t.users![0].account_archived = true; },
      (t: Record<string, any[]>) => { t.mobile_devices![0].created_at = new Date(Date.now() - 181 * 86_400_000); }
    ]) {
      const f = await fixture();
      try {
        const { id, key } = await f.register();
        f.anonymous();
        change(f.tables);
        const { challenge } = (await f.inject('POST', '/api/mobile/session/challenge', { device_id: id })).json();
        const response = await f.inject('POST', '/api/mobile/session/renew', { device_id: id, challenge, signature: signChallenge(key.privateKey, id, challenge) });
        expect(response.statusCode).toBe(401);
        expect(f.tables.sessions!.filter(row => row.id !== sid)).toEqual([]);
      } finally { await f.app.close(); }
    }
  });

  it('lists and revokes only own devices and signs the bound sessions out', async () => {
    const f = await fixture();
    try {
      const { id } = await f.register();
      f.actor.mobileDeviceId = id;
      f.tables.mobile_devices!.push({ id: 'foreign', user_id: otherUid, platform: 'ios', label: 'Fremd', key_thumbprint: 'x', revoked_at: null, created_at: new Date(), last_renewed_at: new Date() });
      const list = (await f.inject('GET', '/api/v2/mobile/devices')).json().devices;
      expect(list).toEqual([expect.objectContaining({ id, current: true })]);
      expect((await f.inject('DELETE', '/api/v2/mobile/devices/foreign')).statusCode).toBe(404);
      expect(f.tables.mobile_devices!.find(row => row.id === 'foreign')!.revoked_at).toBeNull();
      const removed = await f.inject('DELETE', `/api/v2/mobile/devices/${id}`);
      expect(removed.json()).toEqual({ success: true, signed_out: true });
      expect(f.tables.sessions![0].revoked_at).toBeInstanceOf(Date);
      expect((await f.inject('GET', '/api/v2/mobile/devices')).json().devices).toEqual([]);
    } finally { await f.app.close(); }
  });

  it('lets only superadmins or 2FA managers see and revoke devices of other people', async () => {
    const f = await fixture();
    try {
      const { id } = await f.register();
      const url = `/api/v2/users/${uid}/mobile-devices`;
      expect((await f.inject('GET', url)).statusCode).toBe(403); // normale Person
      Object.assign(f.actor, { uid: adminUid, username: 'admin', role: 'admin', client: 'web' });
      expect((await f.inject('GET', url)).statusCode).toBe(403); // Admin ohne Recht
      f.tables.users![2].permissions_json = JSON.stringify({ canManage2FA: true });
      expect((await f.inject('GET', url)).json().devices).toEqual([expect.objectContaining({ id, current: false })]);
      // Fremde Admin-Konten bleiben Superadmins vorbehalten.
      f.tables.users![1].role = 'admin';
      expect((await f.inject('GET', `/api/v2/users/${otherUid}/mobile-devices`)).statusCode).toBe(403);
      expect((await f.inject('DELETE', `${url}/${id}`)).json()).toEqual({ success: true });
      expect(f.tables.mobile_devices![0].revoked_at).toBeInstanceOf(Date);
      expect(f.tables.global_audit_log!.at(-1)).toMatchObject({ action: 'mobile_device.revoked', actor_user_id: adminUid });
      f.actor.role = 'superadmin';
      expect((await f.inject('GET', `/api/v2/users/${otherUid}/mobile-devices`)).statusCode).toBe(200);
      expect((await f.inject('DELETE', `${url}/does-not-exist`)).statusCode).toBe(404);
    } finally { await f.app.close(); }
  });

  it('revokes all devices and push subscriptions of a person (password/MFA reset, rescue, expiry)', async () => {
    const tables: Record<string, any[]> = {
      mobile_devices: [{ id: 'a', user_id: uid, revoked_at: null }, { id: 'b', user_id: otherUid, revoked_at: null }],
      mobile_push_endpoints: [{ device_id: 'a', user_id: uid }, { device_id: 'b', user_id: otherUid }]
    };
    await revokeUserMobileDevices(memoryDb(tables), uid);
    expect(tables.mobile_devices![0].revoked_at).toBeInstanceOf(Date);
    expect(tables.mobile_devices![1].revoked_at).toBeNull();
    expect(tables.mobile_push_endpoints).toEqual([{ device_id: 'b', user_id: otherUid }]);
  });

  it('verifies only DER ECDSA signatures over the exact context string', () => {
    const key = deviceKey();
    const parsed = parseDevicePublicKey(key.spki);
    const message = renewalMessage('inst', 'dev', 'chal');
    expect(message.toString()).toBe(`ubodigat-ticket-mobile-session-v1\n${signingContext('inst')}\ndev\nchal`);
    // Abgeleitet, nicht die Installationskennung selbst (die auch AAD der Feldverschluesselung ist).
    expect(signingContext('inst')).toMatch(/^[0-9a-f]{32}$/);
    expect(signingContext('inst')).not.toBe(signingContext('other'));
    const der = sign('sha256', message, { key: key.privateKey, dsaEncoding: 'der' }).toString('base64url');
    const raw = sign('sha256', message, { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    expect(verifyRenewalSignature(parsed.der, message, der)).toBe(true);
    expect(verifyRenewalSignature(parsed.der, renewalMessage('inst', 'dev', 'other'), der)).toBe(false);
    expect(verifyRenewalSignature(parsed.der, message, raw)).toBe(false);
    expect(verifyRenewalSignature(parsed.der, message, 'not a signature')).toBe(false);
    expect(deviceUsable({ revoked_at: null, created_at: new Date(), last_renewed_at: new Date() })).toBe(true);
    expect(deviceUsable({ revoked_at: new Date(), created_at: new Date(), last_renewed_at: new Date() })).toBe(false);
  });
});

// RFC 8291 Empfaengerseite, unabhaengig von der Senderimplementierung -- prueft das Format Byte fuer Byte.
function decryptPush(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const idLength = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  expect(recordSize).toBe(4096);
  const ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(uaPrivate);
  const shared = ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(-16));
  const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
  expect(plain.at(-1)).toBe(2); // Trennbyte des letzten Datensatzes
  return plain.subarray(0, -1);
}

function pushClient() {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = Buffer.alloc(16, 7);
  return { ecdh, p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url'), authSecret: auth };
}

describe('web push wake-ups', () => {
  beforeEach(() => resetPushCoalescing());

  it('matches the RFC 8291 appendix A test vector', () => {
    const b = (value: string) => Buffer.from(value, 'base64url');
    const body = encryptPushPayload(Buffer.from('When I grow up, I want to be a watermelon'),
      b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), b('BTBZMqHH6r4Tts7J_aSIgg'),
      { asPrivate: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b('DGv6ra1nlYgDCS1FRnbzlw') });
    expect(body.toString('base64url')).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  });

  it('validates subscription keys strictly', () => {
    const client = pushClient();
    expect(() => validateSubscriptionKeys(client.p256dh, client.auth)).not.toThrow();
    expect(() => validateSubscriptionKeys(client.p256dh.slice(0, -2) + 'AA', client.auth)).toThrow();
    expect(() => validateSubscriptionKeys(Buffer.alloc(65, 4).toString('base64url'), client.auth)).toThrow();
    expect(() => validateSubscriptionKeys(client.p256dh, 'short')).toThrow();
  });

  it('stores subscriptions encrypted, only for bound app sessions and only for public HTTPS targets', async () => {
    const f = await fixture();
    try {
      const client = pushClient();
      const payload = { endpoint: 'https://push.example.net/up/abcdef', p256dh: client.p256dh, auth: client.auth };
      expect((await f.inject('PUT', '/api/v2/mobile/devices/current/push', payload)).json()).toEqual({ error: 'device_binding_required' });
      const { id } = await f.register();
      f.actor.mobileDeviceId = id;
      expect((await f.inject('PUT', '/api/v2/mobile/devices/current/push', { ...payload, endpoint: 'http://push.example.net/up' })).json()).toEqual({ error: 'invalid_endpoint' });
      expect((await f.inject('PUT', '/api/v2/mobile/devices/current/push', { ...payload, endpoint: 'https://user:pw@push.example.net/up' })).statusCode).toBe(400);
      expect((await f.inject('PUT', '/api/v2/mobile/devices/current/push', { ...payload, auth: 'AAAA' })).json()).toEqual({ error: 'invalid_keys' });
      const ok = await f.inject('PUT', '/api/v2/mobile/devices/current/push', payload);
      expect(ok.statusCode, ok.body).toBe(200);
      const stored = f.tables.mobile_push_endpoints![0];
      expect(stored).toMatchObject({ device_id: id, user_id: uid, failure_count: 0 });
      expect(Buffer.from(stored.subscription_enc).toString('latin1')).not.toContain('push.example.net');
      expect(Buffer.from(stored.subscription_enc).toString('latin1')).not.toContain(client.p256dh);
      // Ersetzen statt anhaengen; Abmelden loescht.
      await f.inject('PUT', '/api/v2/mobile/devices/current/push', payload);
      expect(f.tables.mobile_push_endpoints).toHaveLength(1);
      expect((await f.inject('DELETE', '/api/v2/mobile/devices/current/push')).json()).toEqual({ success: true });
      expect(f.tables.mobile_push_endpoints).toEqual([]);
      // Browser-Sitzungen koennen kein Abonnement anlegen.
      f.actor.client = 'web';
      expect((await f.inject('PUT', '/api/v2/mobile/devices/current/push', payload)).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });

  it('rejects push endpoints that resolve to internal networks (SSRF)', async () => {
    const tables: Record<string, any[]> = {};
    const app = Fastify(); await app.register(cookie, { secret }); app.decorate('db', memoryDb({
      users: [{ id: uid, username: 'mia', role: 'user', password_hash: 'h' }],
      sessions: [{ id: sid, user_id: uid, created_at: new Date(), mobile_device_id: 'dev', revoked_at: null }],
      mobile_devices: [{ id: 'dev', user_id: uid, revoked_at: null, created_at: new Date(), last_renewed_at: new Date() }],
      mobile_push_endpoints: [], global_audit_log: [], ...tables
    }));
    app.addHook('onRequest', async req => { req.ticketSession = { uid, username: 'mia', role: 'user', client: 'mobile', sid, mobileDeviceId: 'dev' } as any; });
    registerMobileRoutes(app, { env: { INSTALLATION_ID: 'test' } as any, keyProvider: {} as any, resolveHost: internalResolver });
    try {
      const client = pushClient();
      for (const endpoint of ['https://push.internal.example/up', 'https://127.0.0.1/up', 'https://[::1]/up', 'https://169.254.169.254/latest']) {
        const response = await app.inject({ method: 'PUT', url: '/api/v2/mobile/devices/current/push', headers: { 'user-agent': APP_UA },
          payload: { endpoint, p256dh: client.p256dh, auth: client.auth } });
        expect(response.statusCode, endpoint).toBe(400);
        expect(['internal_target', 'invalid_endpoint']).toContain(response.json().error);
      }
    } finally { await app.close(); }
  });

  it('wakes other bound devices with an encrypted, content-free payload and a valid VAPID token', async () => {
    const f = await fixture();
    try {
      const client = pushClient();
      const own = await f.register();
      f.actor.mobileDeviceId = own.id;
      await f.inject('PUT', '/api/v2/mobile/devices/current/push', { endpoint: 'https://push.example.net/up/own', p256dh: pushClient().p256dh, auth: pushClient().auth });
      // Zweites Geraet derselben Person.
      f.tables.sessions!.push({ id: 's2', user_id: uid, created_at: new Date(), mobile_device_id: null, revoked_at: null });
      Object.assign(f.actor, { sid: 's2', mobileDeviceId: null });
      const other = await f.register(deviceKey(), 'Tablet');
      f.actor.mobileDeviceId = other.id;
      await f.inject('PUT', '/api/v2/mobile/devices/current/push', { endpoint: 'https://push.example.net/up/tablet', p256dh: client.p256dh, auth: client.auth });

      const config = (await f.inject('GET', '/api/v2/mobile/push/config')).json();
      expect(config).toMatchObject({ protocol: 'webpush', encoding: 'aes128gcm', payload: 'wake-only' });
      const vapidPublic = Buffer.from(config.vapid_public_key, 'base64url');
      expect(vapidPublic).toHaveLength(65);
      expect(Buffer.from(f.tables.push_vapid_keys![0].private_key_enc).toString('latin1')).not.toMatch(/MIG/);

      const sent: Array<{ url: string; body: Buffer; headers: Record<string, string> }> = [];
      const transport: PushTransport = async (target, body, headers) => { sent.push({ url: target.url.href, body, headers }); return { status: 201, error: null }; };
      const deps = { db: f.db, env: f.env, keyProvider: f.keyProvider };
      expect(await wakeUserDevices(deps, uid, 'timer', { excludeDeviceId: own.id, transport, resolve: publicResolver })).toBe(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe('https://push.example.net/up/tablet');
      expect(sent[0]!.headers).toMatchObject({ 'content-encoding': 'aes128gcm', ttl: '14400', urgency: 'high', topic: 'ticket-timer' });
      const plain = decryptPush(sent[0]!.body, client.ecdh.getPrivateKey(), client.ecdh.getPublicKey(), client.authSecret);
      expect(JSON.parse(plain.toString())).toEqual({ v: 1, reason: 'timer' });

      const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(sent[0]!.headers.authorization!)!;
      expect(key).toBe(config.vapid_public_key);
      const [header, claims, signature] = token!.split('.');
      expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({ aud: 'https://push.example.net', sub: 'https://tickets.example.com' });
      const jwk = { kty: 'EC', crv: 'P-256', x: vapidPublic.subarray(1, 33).toString('base64url'), y: vapidPublic.subarray(33).toString('base64url') };
      expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature!, 'base64url'))).toBe(true);

      // Mehrere Ereignisse in kurzer Folge: ein Wecksignal je Geraet.
      expect(await wakeUserDevices(deps, uid, 'notifications', { excludeDeviceId: own.id, transport, resolve: publicResolver })).toBe(0);
      // Erloschene Abonnements (410) werden entfernt; widerrufene Geraete werden nie geweckt.
      resetPushCoalescing();
      const gone: PushTransport = async () => ({ status: 410, error: 'HTTP 410' });
      await wakeUserDevices(deps, uid, 'sync', { excludeDeviceId: own.id, transport: gone, resolve: publicResolver });
      expect(f.tables.mobile_push_endpoints!.map(row => row.device_id)).toEqual([own.id]);
      resetPushCoalescing();
      f.tables.mobile_devices!.find(row => row.id === own.id)!.revoked_at = new Date();
      expect(await wakeUserDevices(deps, uid, 'sync', { transport, resolve: publicResolver })).toBe(0);
      // Fehler im Versand erreichen den Aufrufer nie.
      await expect(wakeUserDevices({ ...deps, db: { selectFrom: () => { throw new Error('db down'); } } as any }, uid, 'timer')).resolves.toBe(0);
    } finally { await f.app.close(); }
  });

  it('signs VAPID tokens for the push service origin only', () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const header = vapidAuthorization('https://up.example.org:8443/a/b?c', pair.privateKey, Buffer.alloc(65, 4), 'https://tickets.example.com', 0);
    const claims = JSON.parse(Buffer.from(header.split(' ')[1]!.slice(2).split('.')[1]!, 'base64url').toString());
    expect(claims).toEqual({ aud: 'https://up.example.org:8443', exp: 12 * 3600, sub: 'https://tickets.example.com' });
  });
});

describe('passkeys in the apps', () => {
  const fingerprint = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0').toUpperCase()).join(':');
  it('derives the Android origin from the signing certificate and serves Digital Asset Links', async () => {
    const env = { WEBAUTHN_ORIGIN: 'https://tickets.example.com', MOBILE_ANDROID_PACKAGE: 'com.ubodigat.ticketsystem', MOBILE_ANDROID_CERT_SHA256: fingerprint } as any;
    const expected = Buffer.from(fingerprint.replace(/:/g, ''), 'hex').toString('base64url');
    expect(androidPasskeyOrigins(env)).toEqual([`android:apk-key-hash:${expected}`]);
    expect(assetLinks(env)).toEqual([{ relation: expect.arrayContaining(['delegate_permission/common.get_login_creds']),
      target: { namespace: 'android_app', package_name: 'com.ubodigat.ticketsystem', sha256_cert_fingerprints: [fingerprint] } }]);
    expect(appleAppSiteAssociation(env)).toBeNull();
    expect(appFeatures(env)).toContain('passkeys_android');
    expect(appFeatures(env)).not.toContain('passkeys_ios');
    expect(appFeatures({ WEBAUTHN_ORIGIN: 'https://tickets.example.com' } as any)).not.toContain('passkeys_android');
    const f = await fixture({ env });
    try {
      const links = await f.inject('GET', '/.well-known/assetlinks.json');
      expect(links.statusCode).toBe(200);
      expect(links.headers['content-type']).toContain('application/json');
      expect((await f.inject('GET', '/.well-known/apple-app-site-association')).statusCode).toBe(404);
    } finally { await f.app.close(); }
  });
  it('serves nothing while the apps are not configured and only well-formed values when they are', async () => {
    const f = await fixture();
    try {
      expect((await f.inject('GET', '/.well-known/assetlinks.json')).statusCode).toBe(404);
      expect((await f.inject('GET', '/.well-known/apple-app-site-association')).statusCode).toBe(404);
    } finally { await f.app.close(); }
    const ios = { WEBAUTHN_ORIGIN: 'https://tickets.example.com', MOBILE_IOS_APP_IDS: 'ABCDE12345.com.ubodigat.ticketsystem' } as any;
    expect(appleAppSiteAssociation(ios)).toEqual({ webcredentials: { apps: ['ABCDE12345.com.ubodigat.ticketsystem'] } });
    expect(appFeatures(ios)).toContain('passkeys_ios');
  });
});

describe('offline sync policy', () => {
  it('keeps offline writes off by default and bounds the queue by the idempotency lifetime', async () => {
    const defaults = await loadMobileSyncPolicy(memoryDb({ app_settings: [{ id: 1, config_json: '{}' }] }));
    expect(defaults).toMatchObject({ offline_writes: false, max_queue_age_hours: 12, offline_read_cache_hours: 24, idempotency_ttl_hours: 24, conflict_status: 412 });
    expect(defaults.idempotent_routes).toEqual(expect.arrayContaining(['POST /api/v2/work-timer', 'POST /api/v2/work-timer/:id/stop', 'POST /api/v2/tickets']));
    expect(defaults.conditional_routes).toContain('PATCH /api/v2/tickets/:id');
    const custom = await loadMobileSyncPolicy(memoryDb({ app_settings: [{ id: 1, config_json: JSON.stringify({ mobileSyncConfig: { offlineWrites: true, maxQueueAgeHours: 99, offlineReadCacheHours: 1000 } }) }] }));
    expect(custom).toMatchObject({ offline_writes: true, max_queue_age_hours: 24, offline_read_cache_hours: 168 });
    expect((await loadMobileSyncPolicy(memoryDb({ app_settings: [{ id: 1, config_json: '{broken' }] }))).offline_writes).toBe(false);
    expect([...IDEMPOTENT_ROUTES]).toContain('POST /api/v2/work-timer/:id/complete');
  });
  it('serves the policy only to signed-in clients', async () => {
    const f = await fixture({ config: { mobileSyncConfig: { offlineWrites: true } } });
    try {
      expect((await f.inject('GET', '/api/v2/mobile/sync-policy')).json().policy.offline_writes).toBe(true);
      f.anonymous();
      expect((await f.inject('GET', '/api/v2/mobile/sync-policy')).statusCode).toBe(401);
      expect((await f.inject('GET', '/api/v2/mobile/push/config')).statusCode).toBe(401);
      expect((await f.inject('GET', '/api/v2/mobile/devices')).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
});

// Security-Audit R-51 (31.12.2026): Die Geraete-Verlaengerung beachtete weder eine spaeter eingefuehrte 2FA-Pflicht
// noch das Verzeichnis. Wer das Unternehmen verliess und nur im AD gesperrt wurde, behielt den Zugang bis zu 180 Tage.
describe('R-51: Verlaengerung beachtet die Anmelderegeln', () => {
  const MFA_FOR_ALL = { securityConfig: { mfaMode: 'either', mfaRoles: 'all' } };
  const renew = async (f: Awaited<ReturnType<typeof fixture>>, id: string, key: ReturnType<typeof deviceKey>) => {
    const { challenge } = (await f.inject('POST', '/api/mobile/session/challenge', { device_id: id })).json();
    return f.inject('POST', '/api/mobile/session/renew', { device_id: id, challenge, signature: signChallenge(key.privateKey, id, challenge) });
  };

  it('haelt ein ohne zweiten Faktor gebundenes Geraet an, sobald 2FA Pflicht wird', async () => {
    const f = await fixture();
    try {
      const { id, key } = await f.register();
      expect(f.tables.mobile_devices![0].registered_with_mfa).toBeFalsy();
      f.anonymous();
      // Nachgestellt wie im Bericht: Pflicht erst nach der Registrierung -- vorher kam hier 200 zurueck.
      f.tables.app_settings![0].config_json = JSON.stringify(MFA_FOR_ALL);
      const response = await renew(f, id, key);
      expect(response.statusCode, response.body).toBe(401);
      expect(f.tables.mobile_devices![0].revoked_at, 'Geraet muss enden').toBeTruthy();
      expect(f.tables.global_audit_log!.some(row => row.action === 'mobile_device.renewal_failed'
        && JSON.parse(row.detail_json).reason === 'mfa_required')).toBe(true);
    } finally { await f.app.close(); }
  });

  it('verlaengert weiter, wenn das Konto beim Binden und jetzt einen zweiten Faktor hat', async () => {
    const f = await fixture();
    try {
      f.tables.users![0].totp_enabled = true;
      const { id, key } = await f.register();
      expect(f.tables.mobile_devices![0].registered_with_mfa).toBe(true);
      f.anonymous();
      f.tables.app_settings![0].config_json = JSON.stringify(MFA_FOR_ALL);
      expect((await renew(f, id, key)).statusCode).toBe(200);
      // Faellt der zweite Faktor spaeter weg, endet auch das Geraet.
      f.tables.users![0].totp_enabled = false;
      expect((await renew(f, id, key)).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });

  it('fragt bei LDAP-Konten das Verzeichnis und beendet gesperrte Konten dort', async () => {
    const f = await fixture();
    try {
      f.tables.users![0].ldap_login_enabled = true;
      const { id, key } = await f.register();
      expect(f.tables.mobile_devices![0].auth_source).toBe('ldap');
      f.anonymous();
      directoryAnswer = 'ok';
      expect((await renew(f, id, key)).statusCode).toBe(200);
      // Verzeichnis nicht erreichbar: diesmal nicht verlaengern, aber das Geraet behalten.
      directoryAnswer = 'connection';
      expect((await renew(f, id, key)).statusCode).toBe(401);
      expect(f.tables.mobile_devices![0].revoked_at ?? null, 'Ausfall darf nicht aussperren').toBeNull();
      // Im Verzeichnis deaktiviert: Geraet beenden.
      directoryAnswer = 'user_bind';
      expect((await renew(f, id, key)).statusCode).toBe(401);
      expect(f.tables.mobile_devices![0].revoked_at).toBeTruthy();
    } finally { directoryAnswer = 'ok'; await f.app.close(); }
  });

  it('laesst rein lokale Konten ohne Verzeichnisabfrage verlaengern', async () => {
    const f = await fixture();
    try {
      const { id, key } = await f.register();
      expect(f.tables.mobile_devices![0].auth_source).toBe('local');
      f.anonymous();
      directoryAnswer = 'user_not_found'; // wuerde ein LDAP-Konto beenden, darf hier nichts bewirken
      expect((await renew(f, id, key)).statusCode).toBe(200);
    } finally { directoryAnswer = 'ok'; await f.app.close(); }
  });
});
