/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Schnittstellen nur fuer die Mobil-App (Vertrag: app/docs/MOBILE_API.md):
//  - geraetegebundene Sitzungen (Registrierung, Challenge, Verlaengerung, Liste, Widerruf -- auch durch Admins),
//  - Web-Push-Abonnement je Geraet (inhaltsloses Wecksignal),
//  - Offline-Richtlinie,
//  - Digital Asset Links / apple-app-site-association fuer Passkeys in den Apps.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Kysely } from 'kysely';
import type { Database } from '../../db/types.js';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { requireAdmin, requireSession, type SessionContext } from './session.js';
import { routeError } from './routeError.js';
import { loadSecurityPolicy, mfaStrength } from '../../domain/securityPolicy.js';
import { checkLdapAccountActive, type LdapResult } from '../../auth/ldap.js';
import { isAccountExpired } from '../../domain/accountValidity.js';
import {
  MOBILE_CHALLENGE_TTL_MS, MOBILE_DEVICE_IDLE_DAYS, MOBILE_DEVICE_LIMIT, MOBILE_DEVICE_MAX_DAYS, MOBILE_PLATFORMS, MOBILE_REGISTRATION_WINDOW_MS,
  MobileKeyError, credentialVersion, deviceUsable, deviceView, newChallenge, parseDevicePublicKey, renewalMessage, revokeMobileDevice,
  sha256Hex, signingContext, verifyRenewalSignature
} from '../../domain/mobileDevices.js';
import { PushSubscriptionError, sealSubscription, validateEndpoint, validateSubscriptionKeys, vapidKeys } from '../../domain/webPush.js';
import { loadMobileSyncPolicy } from '../../domain/mobileSync.js';
import { appleAppSiteAssociation, assetLinks } from '../../domain/mobilePasskeys.js';
import { issueSession } from './auth.js';

export interface MobileRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
  // Nur Tests: DNS-Aufloesung der Push-Adresse ersetzen.
  resolveHost?: (host: string) => Promise<Array<{ address: string; family: number }>>;
}

const MOBILE_UA = /^ubodigat-Ticket-App\/[^\s]+ \((Android|iOS)\)$/;

const registerBody = z.object({
  public_key: z.string().min(40).max(260),
  platform: z.enum(MOBILE_PLATFORMS),
  label: z.string().trim().min(1).max(100).regex(/^[^\u0000-\u001f\u007f]+$/)
}).strict();
const challengeBody = z.object({ device_id: z.uuid() }).strict();
const renewBody = z.object({
  device_id: z.uuid(),
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  signature: z.string().min(40).max(200)
}).strict();
const pushBody = z.object({
  endpoint: z.string().max(1024),
  p256dh: z.string().max(100),
  auth: z.string().max(24)
}).strict();

const millis = (value: Date | string | null | undefined) => value ? new Date(value).getTime() : 0;

// Security-Audit R-51: Verlangt die aktuelle Richtlinie fuer diese Rolle einen zweiten Faktor? Beruecksichtigt beide
// Schalter (force2FA und mfaMode/mfaRoles), damit die Verlaengerung dieselbe Antwort gibt wie der Login.
async function secondFactorRequired(db: Kysely<Database>, role: string): Promise<boolean> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  let sec: Record<string, unknown> | undefined;
  try { sec = JSON.parse(row?.config_json || '{}')?.securityConfig; } catch { sec = undefined; }
  return mfaStrength(sec)[role === 'user' ? 'user' : 'admin'] > 0;
}

export function registerMobileRoutes(app: FastifyInstance, deps: MobileRouteDeps): void {
  const pushDeps = () => ({ db: app.db, env: deps.env, keyProvider: deps.keyProvider });
  const audit = (actor: { uid: string | null; username: string }, action: string, targetId: string | null, detail?: Record<string, unknown>) =>
    app.db.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: actor.uid, actor_username: actor.username.slice(0, 64),
      action, target_type: 'mobile_device', target_id: targetId, detail_json: detail ? JSON.stringify(detail) : null }).execute();

  // Nur die App selbst (User-Agent der Sitzung) darf ein Geraet binden oder Push registrieren.
  function requireMobileSession(req: FastifyRequest): SessionContext {
    const session = requireSession(req);
    if (session.client !== 'mobile') throw { statusCode: 403, message: 'mobile_client_required' };
    return session;
  }

  // --- Geraet binden --------------------------------------------------------------------------------------------
  app.post('/api/v2/mobile/devices', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const session = requireMobileSession(req);
      const parsed = registerBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const key = parseDevicePublicKey(parsed.data.public_key);
      const sid = session.sid;
      if (!sid) return reply.code(401).send({ error: 'unauthorized' });
      const result = await app.db.transaction().execute(async trx => {
        const user = await trx.selectFrom('users').select(['id', 'password_hash', 'totp_enabled', 'ldap_login_enabled']).where('id', '=', session.uid).forUpdate().executeTakeFirst();
        const row = await trx.selectFrom('sessions').select(['created_at', 'mobile_device_id']).where('id', '=', sid).where('user_id', '=', session.uid).executeTakeFirst();
        if (!user || !row) return { error: 401 as const, code: 'unauthorized' };
        if (row.mobile_device_id) return { error: 409 as const, code: 'session_already_bound' };
        // Nur direkt nach einer vollstaendigen Anmeldung (Passwort + MFA) -- nicht mit einem alten, evtl. kopierten Cookie.
        if (Date.now() - millis(row.created_at) > MOBILE_REGISTRATION_WINDOW_MS) return { error: 403 as const, code: 'fresh_login_required' };
        const existing = await trx.selectFrom('mobile_devices').select(['id', 'user_id', 'revoked_at']).where('key_thumbprint', '=', key.thumbprint).executeTakeFirst();
        if (existing) return { error: 409 as const, code: 'key_already_registered' };
        const active = (await trx.selectFrom('mobile_devices').select(['id', 'revoked_at', 'created_at', 'last_renewed_at'])
          .where('user_id', '=', session.uid).where('revoked_at', 'is', null).execute()).filter(device => deviceUsable(device));
        if (active.length >= MOBILE_DEVICE_LIMIT) return { error: 409 as const, code: 'device_limit_reached' };
        const now = new Date();
        const device = { id: randomUUID(), user_id: session.uid, public_key: key.der, key_thumbprint: key.thumbprint, platform: parsed.data.platform,
          label: parsed.data.label, credential_version: credentialVersion(user.password_hash), challenge_hash: null, challenge_expires_at: null,
          // Security-Audit R-51: Anmeldelage festhalten. Ein zweiter Faktor am Konto bedeutet, dass die Sitzung, die
          // dieses Geraet bindet, mit ihm zustande kam -- der Login laesst es ohne ihn nicht zu.
          registered_with_mfa: user.totp_enabled || !!(await trx.selectFrom('user_passkeys').select('id').where('user_id', '=', session.uid).limit(1).execute()).length,
          auth_source: user.ldap_login_enabled ? 'ldap' : 'local',
          created_at: now, last_renewed_at: now, revoked_at: null };
        await trx.insertInto('mobile_devices').values(device).execute();
        await trx.updateTable('sessions').set({ mobile_device_id: device.id }).where('id', '=', sid).execute();
        return { device };
      });
      if ('error' in result) return reply.code(result.error).send({ error: result.code });
      await audit({ uid: session.uid, username: session.username }, 'mobile_device.registered', result.device.id, { platform: result.device.platform });
      // signing_context: Teil der zu signierenden Nachricht (renewalMessage); die App speichert ihn zum Schluessel.
      return reply.code(201).send({ device: deviceView(result.device, result.device.id), idle_days: MOBILE_DEVICE_IDLE_DAYS, max_days: MOBILE_DEVICE_MAX_DAYS,
        signing_context: signingContext(deps.env.INSTALLATION_ID), signature: { algorithm: 'ES256', encoding: 'der', prefix: 'ubodigat-ticket-mobile-session-v1' } });
    } catch (error) {
      if (error instanceof MobileKeyError) return reply.code(400).send({ error: error.code });
      return routeError(app, reply, error);
    }
  });

  app.get('/api/v2/mobile/devices', async (req, reply) => {
    try {
      const session = requireSession(req);
      const rows = await app.db.selectFrom('mobile_devices').select(['id', 'platform', 'label', 'created_at', 'last_renewed_at', 'revoked_at'])
        .where('user_id', '=', session.uid).where('revoked_at', 'is', null).orderBy('created_at', 'desc').limit(MOBILE_DEVICE_LIMIT * 2).execute();
      return { devices: rows.filter(row => deviceUsable(row)).map(row => deviceView(row, session.mobileDeviceId)) };
    } catch (error) { return routeError(app, reply, error); }
  });

  app.delete('/api/v2/mobile/devices/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const device = await app.db.selectFrom('mobile_devices').select(['id', 'revoked_at']).where('id', '=', id).where('user_id', '=', session.uid).executeTakeFirst();
      if (!device) return reply.code(404).send({ error: 'not_found' });
      await app.db.transaction().execute(trx => revokeMobileDevice(trx, id));
      await audit({ uid: session.uid, username: session.username }, 'mobile_device.revoked', id, { by: 'owner' });
      return { success: true, signed_out: session.mobileDeviceId === id };
    } catch (error) { return routeError(app, reply, error); }
  });

  // --- Verlaengerung per Geraeteschluessel (ohne gueltige Sitzung) ---------------------------------------------
  app.post('/api/mobile/session/challenge', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const parsed = challengeBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const challenge = newChallenge();
      const expiresAt = new Date(Date.now() + MOBILE_CHALLENGE_TTL_MS);
      // Unbekannte oder widerrufene Geraete bekommen dieselbe Antwort -- es laesst sich nicht erkennen, welche Kennung gilt.
      await app.db.updateTable('mobile_devices').set({ challenge_hash: sha256Hex(challenge), challenge_expires_at: expiresAt })
        .where('id', '=', parsed.data.device_id).where('revoked_at', 'is', null).execute();
      reply.header('cache-control', 'no-store');
      return { challenge, expires_in: Math.floor(MOBILE_CHALLENGE_TTL_MS / 1000) };
    } catch (error) { return routeError(app, reply, error); }
  });

  app.post('/api/mobile/session/renew', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const invalid = () => reply.code(401).send({ error: 'device_session_invalid' });
    try {
      const parsed = renewBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const { device_id: deviceId, challenge, signature } = parsed.data;
      const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
      if (!MOBILE_UA.test(ua)) return invalid();
      // Challenge zuerst verbrauchen (einmalig, auch bei falscher Signatur), dann pruefen.
      const consumed = await app.db.updateTable('mobile_devices').set({ challenge_hash: null, challenge_expires_at: null })
        .where('id', '=', deviceId).where('challenge_hash', '=', sha256Hex(challenge)).where('challenge_expires_at', '>', new Date())
        .where('revoked_at', 'is', null).executeTakeFirst();
      if (Number(consumed.numUpdatedRows) !== 1) return invalid();
      const device = await app.db.selectFrom('mobile_devices').selectAll().where('id', '=', deviceId).executeTakeFirst();
      if (!device || !deviceUsable(device)) return invalid();
      if (!verifyRenewalSignature(Buffer.from(device.public_key), renewalMessage(deps.env.INSTALLATION_ID, deviceId, challenge), signature)) {
        await audit({ uid: device.user_id, username: '-' }, 'mobile_device.renewal_failed', deviceId, { reason: 'signature', ip: req.ip });
        return invalid();
      }
      // Security-Audit R-51: Das Verzeichnis vor der Transaktion fragen (Netzwerkzugriff). Ein dort geloeschtes oder
      // deaktiviertes Konto bliebe sonst bis zu MOBILE_DEVICE_MAX_DAYS am Geraet angemeldet.
      let directory: LdapResult | null = null;
      if (device.auth_source === 'ldap') {
        const owner = await app.db.selectFrom('users').select(['username', 'ldap_login_enabled']).where('id', '=', device.user_id).executeTakeFirst();
        if (owner?.ldap_login_enabled) directory = await checkLdapAccountActive({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, owner.username);
      }
      const policy = await loadSecurityPolicy(app.db);
      // Security-Audit R-51: Pruefen und Ausstellen gemeinsam, mit gesperrter Benutzerzeile -- eine Verlaengerung im
      // selben Moment wie ein Passwortwechsel oder eine Sperre darf keine gueltige Sitzung hinterlassen.
      const outcome = await app.db.transaction().execute(async trx => {
        const user = await trx.selectFrom('users')
          .select(['id', 'username', 'role', 'password_hash', 'account_archived', 'locked_permanent', 'locked_until', 'account_valid_until', 'totp_enabled', 'ldap_login_enabled'])
          .where('id', '=', device.user_id).forUpdate().executeTakeFirst();
        const live = await trx.selectFrom('mobile_devices').select(['revoked_at', 'credential_version', 'auth_source', 'registered_with_mfa'])
          .where('id', '=', deviceId).forUpdate().executeTakeFirst();
        const locked = !!user && (user.locked_permanent || millis(user.locked_until) > Date.now());
        if (!user || !live || live.revoked_at || user.account_archived || locked || isAccountExpired(user.account_valid_until)
          || live.credential_version !== credentialVersion(user.password_hash)) return { revoke: true, reason: 'account' as const };
        // Dieselbe Regel wie beim Login: Ohne zweiten Faktor kein Zugang, sobald die Richtlinie ihn verlangt. Das gilt
        // auch, wenn die Pflicht erst nach dem Binden kam oder das Konto inzwischen Admin ist.
        if (await secondFactorRequired(trx, user.role)) {
          const passkeys = await trx.selectFrom('user_passkeys').select('id').where('user_id', '=', user.id).limit(1).execute();
          if (!live.registered_with_mfa || (!user.totp_enabled && !passkeys.length)) return { revoke: true, reason: 'mfa_required' as const };
        }
        // Im Verzeichnis geloescht oder deaktiviert: Geraet widerrufen. Verzeichnis nicht erreichbar: diesmal nicht
        // verlaengern, aber das Geraet behalten -- die Person kann sich mit Passwort anmelden, ein Ausfall sperrt nicht aus.
        if (live.auth_source === 'ldap' && user.ldap_login_enabled && directory !== 'not_configured') {
          if (directory === 'user_not_found' || directory === 'user_bind') return { revoke: true, reason: 'directory' as const };
          if (directory !== 'ok') return { revoke: false, reason: 'directory_unavailable' as const };
        }
        const session = await issueSession({ db: trx }, deps, req, reply, user, policy, { mobileDeviceId: deviceId });
        // Rotation: alle frueheren Sitzungen dieses Geraets enden mit der neuen.
        await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('mobile_device_id', '=', deviceId)
          .where('id', '!=', session.sid).where('revoked_at', 'is', null).execute();
        await trx.updateTable('mobile_devices').set({ last_renewed_at: new Date() }).where('id', '=', deviceId).execute();
        return { session, username: user.username };
      });
      if (!('session' in outcome)) {
        if (outcome.revoke) await app.db.transaction().execute(trx => revokeMobileDevice(trx, deviceId));
        await audit({ uid: device.user_id, username: '-' }, 'mobile_device.renewal_failed', deviceId, { reason: outcome.reason, ip: req.ip });
        return invalid();
      }
      reply.header('cache-control', 'no-store');
      return { success: true, session_expires_at: outcome.session.expiresAt, device: deviceView({ ...device, last_renewed_at: new Date() }, deviceId) };
    } catch (error) { return routeError(app, reply, error); }
  });

  // --- Admin: Geraete einer Person einsehen und widerrufen (verlorenes Handy) ---------------------------------------
  async function mayManageDevicesOf(session: SessionContext, targetUserId: string): Promise<boolean> {
    if (session.role === 'superadmin') return true;
    if (session.role !== 'admin') return false;
    const [actor, target] = await Promise.all([
      app.db.selectFrom('users').select('permissions_json').where('id', '=', session.uid).executeTakeFirst(),
      app.db.selectFrom('users').select('role').where('id', '=', targetUserId).executeTakeFirst()
    ]);
    // Wie beim MFA-Reset: fremde Admin-Konten nur durch Superadmins.
    if (!target || target.role === 'admin' || target.role === 'superadmin') return targetUserId === session.uid;
    try { return JSON.parse(actor?.permissions_json || '{}').canManage2FA === true; } catch { return false; }
  }

  app.get('/api/v2/users/:id/mobile-devices', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      if (!(await mayManageDevicesOf(session, id))) return reply.code(403).send({ error: 'forbidden' });
      const rows = await app.db.selectFrom('mobile_devices').select(['id', 'platform', 'label', 'created_at', 'last_renewed_at', 'revoked_at'])
        .where('user_id', '=', id).where('revoked_at', 'is', null).orderBy('created_at', 'desc').limit(MOBILE_DEVICE_LIMIT * 2).execute();
      return { devices: rows.filter(row => deviceUsable(row)).map(row => deviceView(row)) };
    } catch (error) { return routeError(app, reply, error); }
  });

  app.delete('/api/v2/users/:id/mobile-devices/:deviceId', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id, deviceId } = req.params as { id: string; deviceId: string };
      if (!(await mayManageDevicesOf(session, id))) return reply.code(403).send({ error: 'forbidden' });
      const device = await app.db.selectFrom('mobile_devices').select('id').where('id', '=', deviceId).where('user_id', '=', id).executeTakeFirst();
      if (!device) return reply.code(404).send({ error: 'not_found' });
      await app.db.transaction().execute(trx => revokeMobileDevice(trx, deviceId));
      await audit({ uid: session.uid, username: session.username }, 'mobile_device.revoked', deviceId, { by: 'admin', user: id });
      return { success: true };
    } catch (error) { return routeError(app, reply, error); }
  });

  // --- Push -----------------------------------------------------------------------------------------------------
  app.get('/api/v2/mobile/push/config', async (req, reply) => {
    try {
      requireSession(req);
      const { publicKey } = await vapidKeys(pushDeps());
      return { protocol: 'webpush', encoding: 'aes128gcm', vapid_public_key: publicKey.toString('base64url'), payload: 'wake-only',
        reasons: ['notifications', 'timer', 'sync'] };
    } catch (error) { return routeError(app, reply, error); }
  });

  // Nur ueber eine an genau dieses Geraet gebundene Sitzung: ein Abonnement gehoert immer zu einem Geraeteschluessel.
  async function currentDevice(req: FastifyRequest, reply: FastifyReply) {
    const session = requireMobileSession(req);
    if (!session.mobileDeviceId) { reply.code(409).send({ error: 'device_binding_required' }); return null; }
    const device = await app.db.selectFrom('mobile_devices').select(['id', 'user_id', 'revoked_at', 'created_at', 'last_renewed_at'])
      .where('id', '=', session.mobileDeviceId).where('user_id', '=', session.uid).executeTakeFirst();
    if (!device || !deviceUsable(device)) { reply.code(401).send({ error: 'device_session_invalid' }); return null; }
    return { session, device };
  }

  app.put('/api/v2/mobile/devices/current/push', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const current = await currentDevice(req, reply);
      if (!current) return reply;
      const parsed = pushBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      validateSubscriptionKeys(parsed.data.p256dh, parsed.data.auth);
      await validateEndpoint(parsed.data.endpoint, deps.resolveHost);
      const sealed = await sealSubscription(pushDeps(), current.device.id, parsed.data);
      await app.db.transaction().execute(async trx => {
        await trx.deleteFrom('mobile_push_endpoints').where('device_id', '=', current.device.id).execute();
        await trx.insertInto('mobile_push_endpoints').values({ device_id: current.device.id, user_id: current.session.uid, subscription_enc: sealed,
          last_success_at: null, failure_count: 0 }).execute();
      });
      await audit({ uid: current.session.uid, username: current.session.username }, 'mobile_device.push_registered', current.device.id,
        { host: new URL(parsed.data.endpoint).hostname });
      return { success: true };
    } catch (error) {
      if (error instanceof PushSubscriptionError) return reply.code(400).send({ error: error.code });
      return routeError(app, reply, error);
    }
  });

  app.delete('/api/v2/mobile/devices/current/push', async (req, reply) => {
    try {
      const current = await currentDevice(req, reply);
      if (!current) return reply;
      await app.db.deleteFrom('mobile_push_endpoints').where('device_id', '=', current.device.id).execute();
      return { success: true };
    } catch (error) { return routeError(app, reply, error); }
  });

  // --- Offline-Richtlinie -----------------------------------------------------------------------------------------
  app.get('/api/v2/mobile/sync-policy', async (req, reply) => {
    try {
      requireSession(req);
      reply.header('cache-control', 'no-store');
      return { policy: await loadMobileSyncPolicy(app.db) };
    } catch (error) { return routeError(app, reply, error); }
  });

  // --- Passkeys in den Apps -----------------------------------------------------------------------------------------
  app.get('/.well-known/assetlinks.json', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (_req, reply) => {
    const links = assetLinks(deps.env);
    if (!links) return reply.code(404).send({ error: 'not_found' });
    return reply.header('cache-control', 'public, max-age=3600').type('application/json').send(links);
  });
  app.get('/.well-known/apple-app-site-association', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (_req, reply) => {
    const association = appleAppSiteAssociation(deps.env);
    if (!association) return reply.code(404).send({ error: 'not_found' });
    return reply.header('cache-control', 'public, max-age=3600').type('application/json').send(association);
  });
}
