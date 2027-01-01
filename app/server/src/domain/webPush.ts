/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Web Push fuer die Mobil-App (RFC 8030 Zustellung, RFC 8291 Verschluesselung, RFC 8292 VAPID) -- ohne Drittbibliothek
// und ohne Google-/Apple-Konto: Android empfaengt ueber UnifiedPush (z. B. ntfy oder ein eigener Verteiler), der Server
// kennt nur die vom Verteiler vergebene HTTPS-Adresse. Gesendet wird ausschliesslich ein inhaltsleeres Wecksignal
// ({"v":1,"reason":"..."}); die App laedt Benachrichtigungen und Timerstand danach angemeldet ueber die API nach.
// Damit sieht weder der Verteiler noch ein Zwischenspeicher Ticketinhalte, Namen oder Texte.
// APNs (iOS) ist hier bewusst nicht angebunden: es setzt eine kostenpflichtige Apple-Mitgliedschaft voraus.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import { resolveTarget, WebhookError, type ResolvedTarget } from './webhooks.js';
import { deviceUsable } from './mobileDevices.js';

export interface PushDeps { db: Kysely<Database>; env: Env; keyProvider: KeyProvider }
export interface PushSubscription { endpoint: string; p256dh: string; auth: string }
export type WakeReason = 'notifications' | 'timer' | 'sync';
export interface PushLog { warn: (obj: unknown, msg: string) => void }

export const PUSH_TTL_SECONDS = 4 * 60 * 60;
// Mehrere Ereignisse kurz hintereinander (z. B. Sammelbenachrichtigung) loesen nur ein Wecksignal je Geraet aus.
export const PUSH_COALESCE_MS = 5_000;
const RECORD_SIZE = 4096;
const VAPID_PURPOSE = 'push_vapid_keys.private_key';
const SUBSCRIPTION_PURPOSE = 'mobile_push_endpoints.subscription';

export class PushSubscriptionError extends Error {
  constructor(readonly code: 'invalid_endpoint' | 'internal_target' | 'invalid_keys') { super(code); }
}

const b64url = (value: Buffer) => value.toString('base64url');

/** Prueft die Schluessel des Abonnements: P-256-Punkt (unkomprimiert, 65 Byte) und 16 Byte Auth-Geheimnis. */
export function validateSubscriptionKeys(p256dh: string, auth: string): { uaPublic: Buffer; authSecret: Buffer } {
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{20,24}$/.test(auth)) throw new PushSubscriptionError('invalid_keys');
  const uaPublic = Buffer.from(p256dh, 'base64url');
  const authSecret = Buffer.from(auth, 'base64url');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) throw new PushSubscriptionError('invalid_keys');
  // Punkt muss auf der Kurve liegen: Probe-Schluesselaustausch mit einem Wegwerf-Schluessel.
  try { const probe = createECDH('prime256v1'); probe.generateKeys(); probe.computeSecret(uaPublic); } catch { throw new PushSubscriptionError('invalid_keys'); }
  return { uaPublic, authSecret };
}

/** Nur oeffentliche HTTPS-Ziele ohne Zugangsdaten in der Adresse (gleicher SSRF-Schutz wie bei Webhooks). */
export async function validateEndpoint(endpoint: string,
  resolve?: (host: string) => Promise<Array<{ address: string; family: number }>>): Promise<ResolvedTarget> {
  if (endpoint.length > 1024 || !endpoint.startsWith('https://')) throw new PushSubscriptionError('invalid_endpoint');
  try {
    return await resolveTarget(endpoint, 'generic', false, resolve);
  } catch (error) {
    if (error instanceof WebhookError && error.code === 'internal_target') throw new PushSubscriptionError('internal_target');
    throw new PushSubscriptionError('invalid_endpoint');
  }
}

/**
 * RFC 8291 (aes128gcm, ein Datensatz). asKeys/salt nur fuer Testvektoren; im Betrieb je Nachricht neu und zufaellig.
 */
export function encryptPushPayload(payload: Buffer, uaPublic: Buffer, authSecret: Buffer,
  fixed?: { asPrivate: Buffer; salt: Buffer }): Buffer {
  const ecdh = createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = fixed?.salt ?? randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));
  // Ein einziger (letzter) Datensatz: Klartext + Trennbyte 0x02, ohne Auffuellung.
  if (payload.length + 1 + 16 > RECORD_SIZE) throw new Error('push_payload_too_large');
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** VAPID-Token (ES256) fuer genau den Push-Dienst des Endpunkts. */
export function vapidAuthorization(endpoint: string, privateKey: KeyObject, publicKey: Buffer, subject: string, now = Date.now()): string {
  const audience = new URL(endpoint).origin;
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: subject })));
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${b64url(publicKey)}`;
}

function vapidSubject(env: Env): string {
  const base = env.PUBLIC_BASE_URL ?? env.WEBAUTHN_ORIGIN;
  try { if (base && new URL(base).protocol === 'https:') return new URL(base).origin; } catch { /* unten */ }
  return 'https://localhost';
}

const vapidContext = (env: Env) => ({ installationId: env.INSTALLATION_ID, tableName: 'push_vapid_keys', recordId: '1', fieldName: 'private_key' });

/** Liefert das VAPID-Schluesselpaar; legt es beim ersten Bedarf an (privater Teil verschluesselt). */
export async function vapidKeys(deps: PushDeps): Promise<{ publicKey: Buffer; privateKey: KeyObject }> {
  const dek = await ensureDek(deps.db, deps.keyProvider, VAPID_PURPOSE);
  let row = await deps.db.selectFrom('push_vapid_keys').selectAll().where('id', '=', 1).executeTakeFirst();
  if (!row) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = pair.publicKey.export({ format: 'jwk' });
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
    const pkcs8 = (pair.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64');
    try {
      await deps.db.insertInto('push_vapid_keys').values({ id: 1, public_key: publicKey,
        private_key_enc: fieldCipher.encryptField(pkcs8, dek, vapidContext(deps.env)) }).execute();
    } catch { /* gleichzeitig angelegt -- unten erneut lesen */ }
    row = await deps.db.selectFrom('push_vapid_keys').selectAll().where('id', '=', 1).executeTakeFirstOrThrow();
  }
  const der = Buffer.from(fieldCipher.decryptField(Buffer.from(row.private_key_enc), dek, vapidContext(deps.env)), 'base64');
  return { publicKey: Buffer.from(row.public_key), privateKey: createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }) };
}

const subscriptionContext = (env: Env, deviceId: string) =>
  ({ installationId: env.INSTALLATION_ID, tableName: 'mobile_push_endpoints', recordId: deviceId, fieldName: 'subscription' });

export async function sealSubscription(deps: PushDeps, deviceId: string, subscription: PushSubscription): Promise<Buffer> {
  const dek = await ensureDek(deps.db, deps.keyProvider, SUBSCRIPTION_PURPOSE);
  return fieldCipher.encryptField(JSON.stringify(subscription), dek, subscriptionContext(deps.env, deviceId));
}

async function openSubscription(deps: PushDeps, deviceId: string, sealed: Buffer): Promise<PushSubscription> {
  const dek = await ensureDek(deps.db, deps.keyProvider, SUBSCRIPTION_PURPOSE);
  return JSON.parse(fieldCipher.decryptField(Buffer.from(sealed), dek, subscriptionContext(deps.env, deviceId))) as PushSubscription;
}

export interface PushSendResult { status: number; error: string | null }
export type PushTransport = (target: ResolvedTarget, body: Buffer, headers: Record<string, string>) => Promise<PushSendResult>;

/** Sendet an genau die vorher gepruefte Adresse (kein zweites DNS-Aufloesen), mit Gesamtzeitlimit. */
export const httpsPushTransport: PushTransport = (target, body, headers) => new Promise(settle => {
  let done = false;
  const finish = (result: PushSendResult) => { if (done) return; done = true; clearTimeout(deadline); settle(result); };
  const { url, address, family } = target;
  const req = httpsRequest({
    hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, path: `${url.pathname}${url.search}`,
    method: 'POST', agent: false, timeout: 10_000,
    headers: { 'content-length': String(body.length), 'user-agent': 'Ticket-System-Push/1', ...headers },
    lookup: ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) =>
      options?.all ? callback(null, [{ address, family }]) : callback(null, address, family)) as never
  }, res => {
    res.resume();
    res.on('end', () => finish({ status: res.statusCode ?? 0, error: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300 ? null : `HTTP ${res.statusCode}` }));
    res.on('error', () => finish({ status: 0, error: 'connection_failed' }));
  });
  const deadline = setTimeout(() => { req.destroy(new Error('timeout')); finish({ status: 0, error: 'timeout' }); }, 15_000);
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', error => finish({ status: 0, error: error.message === 'timeout' ? 'timeout' : 'connection_failed' }));
  req.end(body);
});

const lastWake = new Map<string, number>();

/** Nur fuer Tests: Zusammenfassen mehrerer Wecksignale zuruecksetzen. */
export function resetPushCoalescing(): void { lastWake.clear(); }

/**
 * Weckt alle aktiven, gebundenen Geraete einer Person (ausser dem ausloesenden). Fehler werden protokolliert und nie
 * an den ausloesenden Vorgang weitergegeben. Endpunkte, die der Dienst als erloschen meldet (404/410), werden geloescht.
 */
export async function wakeUserDevices(deps: PushDeps, userId: string, reason: WakeReason,
  options: { excludeDeviceId?: string | null | undefined; transport?: PushTransport | undefined; log?: PushLog | undefined;
    resolve?: ((host: string) => Promise<Array<{ address: string; family: number }>>) | undefined } = {}): Promise<number> {
  let sent = 0;
  try {
    const rows = await deps.db.selectFrom('mobile_push_endpoints as p')
      .innerJoin('mobile_devices as d', 'd.id', 'p.device_id')
      .select(['p.device_id', 'p.subscription_enc', 'p.failure_count', 'd.revoked_at', 'd.created_at', 'd.last_renewed_at'])
      .where('p.user_id', '=', userId).execute();
    const active = rows.filter(row => row.device_id !== options.excludeDeviceId && deviceUsable(row));
    if (!active.length) return 0;
    const vapid = await vapidKeys(deps);
    const payload = Buffer.from(JSON.stringify({ v: 1, reason }), 'utf8');
    const transport = options.transport ?? httpsPushTransport;
    for (const row of active) {
      const now = Date.now();
      if (now - (lastWake.get(row.device_id) ?? 0) < PUSH_COALESCE_MS) continue;
      lastWake.set(row.device_id, now);
      try {
        const subscription = await openSubscription(deps, row.device_id, row.subscription_enc);
        const { uaPublic, authSecret } = validateSubscriptionKeys(subscription.p256dh, subscription.auth);
        // Bei jedem Versand erneut aufloesen und pruefen (DNS kann sich seit der Registrierung geaendert haben).
        const target = await validateEndpoint(subscription.endpoint, options.resolve);
        const result = await transport(target, encryptPushPayload(payload, uaPublic, authSecret), {
          'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: String(PUSH_TTL_SECONDS),
          urgency: reason === 'timer' ? 'high' : 'normal', topic: `ticket-${reason}`,
          authorization: vapidAuthorization(subscription.endpoint, vapid.privateKey, vapid.publicKey, vapidSubject(deps.env))
        });
        if (result.status === 404 || result.status === 410) {
          await deps.db.deleteFrom('mobile_push_endpoints').where('device_id', '=', row.device_id).execute();
        } else if (result.error) {
          await deps.db.updateTable('mobile_push_endpoints').set({ failure_count: Number(row.failure_count ?? 0) + 1 })
            .where('device_id', '=', row.device_id).execute();
        } else {
          sent++;
          await deps.db.updateTable('mobile_push_endpoints').set({ last_success_at: new Date(), failure_count: 0 })
            .where('device_id', '=', row.device_id).execute();
        }
      } catch (err) {
        options.log?.warn({ err, deviceId: row.device_id }, 'Push-Wecksignal konnte nicht gesendet werden');
      }
    }
  } catch (err) {
    options.log?.warn({ err }, 'Push-Wecksignale konnten nicht vorbereitet werden');
  }
  return sent;
}

/** Fire-and-forget fuer Routen: blockiert die Antwort nicht. */
export function wakeUserDevicesLater(deps: PushDeps, userId: string, reason: WakeReason,
  options: { excludeDeviceId?: string | null | undefined; log?: PushLog | undefined } = {}): void {
  setImmediate(() => { void wakeUserDevices(deps, userId, reason, options); });
}
