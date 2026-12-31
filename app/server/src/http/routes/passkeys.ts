import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../../db/types.js';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { passwordField, singleLine } from '../../domain/inputFields.js';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
  type RegistrationResponseJSON, type AuthenticationResponseJSON, type AuthenticatorTransport } from '@simplewebauthn/server';
import type { MfaRouteDeps } from './mfa.js';
import { verifyStepUpPassword } from './mfa.js';
import { requireSession } from './session.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { queueUserMail } from '../../mail/queue.js';
import { verifyAndConsumeTotp } from '../../domain/totp.js';
import { loadSecurityPolicy, force2faAppliesToRole } from '../../domain/securityPolicy.js';
import { isSourceLocked, clearSourceFailures } from '../../domain/loginThrottle.js';
import { isAccountExpired } from '../../domain/accountValidity.js';
import { mfaSatisfied, type MfaMode } from '../../domain/mfaPolicy.js';
import { secondFactorWait, noteSecondFactorFailure, clearSecondFactorFailures } from '../../domain/secondFactorThrottle.js';
import { enrollCodeHash, enrollCodeMatches, generateMailEnrollCode, MAIL_CODE_MAX_ATTEMPTS, MAIL_CODE_MAX_SENDS, MAIL_CODE_RESEND_MS,
  MAIL_CODE_TTL_MS } from '../../domain/mfaEnrollment.js';
import { isSmtpConfigured } from '../../mail/mailer.js';
import { routeError } from './routeError.js';
import { revokeUserMobileDevices } from '../../domain/mobileDevices.js';
import { androidPasskeyOrigins } from '../../domain/mobilePasskeys.js';
import { bilingual, type LocalizedText } from '../../domain/userLanguage.js';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const deviceCookie = '__Host-ticket_mfa_device';
type Proof = { totp: boolean; passkey: boolean; passwordVersion?: string; recovering?: boolean; challenge?: string; operation?: 'register' | 'authenticate'; pendingSecret?: string;
  // Security-Audit R-25: Nachweis vor der Ersteinrichtung (Mail- oder Admin-Code).
  enrollVerified?: boolean; enrollCodeHash?: string; enrollCodeExpires?: number; enrollAttempts?: number; enrollSends?: number; enrollSentAt?: number };
const tokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const sixDigits = tokenSchema.extend({ code: z.string().regex(/^\d{6}$/) });
const enrollCodeBody = tokenSchema.extend({ code: z.string().trim().min(6).max(32) });
const recoveryBody = tokenSchema.extend({ code: z.string().min(32).max(64) });
const passkeyOptionsBody = tokenSchema.extend({ register: z.boolean().default(false) });
// Nur die aeussere Form -- Inhalt und Signatur prueft @simplewebauthn/server.
const passkeyVerifyBody = tokenSchema.extend({
  credential: z.looseObject({ id: z.string().min(1).max(1400) }),
  label: singleLine(100).optional()
});
const passkeyRemoveBody = tokenSchema.extend({ id: z.string().min(1).max(700) });
const limits = { config: { rateLimit: { max: 15, timeWindow: '5 minutes' } } };

async function policyFor(app: FastifyInstance, user: { role: string; totp_enabled: boolean }, count: number) {
  const row = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  const sec = JSON.parse(row?.config_json || '{}').securityConfig || {};
  const applies = !sec.mfaRoles || sec.mfaRoles === 'all' || (sec.mfaRoles === 'admin' ? user.role !== 'user' : user.role === 'user');
  const configured: MfaMode = applies && ['totp', 'passkey', 'either', 'both'].includes(sec.mfaMode) ? sec.mfaMode : 'disabled';
  const policy = await loadSecurityPolicy(app.db);
  const forceTotp = force2faAppliesToRole(policy, user.role as 'user' | 'admin' | 'superadmin');
  return { mode: configured === 'disabled' ? (count ? 'either' : (user.totp_enabled || forceTotp ? 'totp' : 'disabled')) as MfaMode : configured,
    forceTotp, days: Number.isInteger(sec.passkeyEveryDays) ? Math.max(0, Math.min(365, sec.passkeyEveryDays)) : 14, configured };
}
async function newFlow(app: FastifyInstance, uid: string, purpose: string, state: Proof) {
  const user = await app.db.selectFrom('users').select('password_hash').where('id', '=', uid).executeTakeFirstOrThrow();
  const passwordVersion = hash(String(user.password_hash ?? ''));
  if (state.passwordVersion && state.passwordVersion !== passwordVersion) throw { statusCode: 401, message: 'password_changed_sign_in_again' };
  state.passwordVersion = passwordVersion;
  const token = randomBytes(32).toString('base64url');
  await app.db.deleteFrom('mfa_flows').where('expires_at', '<', new Date()).execute();
  await app.db.insertInto('mfa_flows').values({ token_hash: hash(token), user_id: uid, purpose,
    state_json: JSON.stringify(state), expires_at: new Date(Date.now() + 5 * 60000) }).execute();
  return token;
}
export async function beginAdvancedMfa(app: FastifyInstance, user: { id: string; role: string; totp_enabled: boolean; password_hash?: string }, totp = false) {
  const keys = await app.db.selectFrom('user_passkeys').select('id').where('user_id', '=', user.id).execute();
  const policy = await policyFor(app, user, keys.length);
  // All enrolled accounts use the same flow so recovery is also available to TOTP-only users.
  if (!keys.length && policy.configured === 'disabled' && !policy.forceTotp && !user.totp_enabled) return null;
  return { mfaRequired: true, advancedMfa: true, mfaToken: await newFlow(app, user.id, 'login', { totp, passkey: false,
    ...(user.password_hash ? { passwordVersion: hash(user.password_hash) } : {}) }) };
}

export function registerPasskeyRoutes(app: FastifyInstance, deps: MfaRouteDeps,
  finishLogin: (req: FastifyRequest, reply: FastifyReply, user: any, db: Kysely<Database>) => Promise<unknown>) {
  const fail = (reply: FastifyReply, error: unknown) => error instanceof z.ZodError
    ? reply.code(400).send({ error: 'invalid_mfa_request' }) : routeError(app, reply, error);
  function relyingParty() {
    if (!deps.env.WEBAUTHN_ORIGIN) throw { statusCode: 409, message: 'Passkeys benötigen WEBAUTHN_ORIGIN und einen vertrauenswürdigen HTTPS-Domainnamen.' };
    const url = new URL(deps.env.WEBAUTHN_ORIGIN);
    if (isIP(url.hostname) || (url.protocol !== 'https:' && url.hostname !== 'localhost')) throw { statusCode: 409, message: 'Passkeys benötigen einen HTTPS-Domainnamen statt einer IP-Adresse.' };
    return { origin: url.origin, rpID: url.hostname };
  }
  // Pruefung einer Antwort: Web-Herkunft oder eine konfigurierte, signaturgebundene Android-App (mobilePasskeys.ts).
  // Die RP-ID bleibt in beiden Faellen die Web-Domain.
  function expectedOrigins(origin: string): string | string[] {
    const android = androidPasskeyOrigins(deps.env);
    return android.length ? [origin, ...android] : origin;
  }
  // Adresse, unter der Passkeys funktionieren. Die Oberflaeche ist zusaetzlich ueber die IP-Adresse des
  // Servers erreichbar; dort lehnt jeder Browser Passkeys ab, deshalb weist sie auf diese Adresse hin.
  function passkeyOrigin(): string | null {
    try { return relyingParty().origin; } catch { return null; }
  }
  async function flowFor(body: unknown) {
    const { token } = tokenSchema.parse(body);
    const flow = await app.db.selectFrom('mfa_flows').selectAll().where('token_hash', '=', hash(token)).where('expires_at', '>', new Date()).executeTakeFirst();
    if (!flow) throw Object.assign(new Error('MFA-Anmeldung abgelaufen. Bitte erneut anmelden.'), { statusCode: 401 });
    const user = await app.db.selectFrom('users').selectAll().where('id', '=', flow.user_id).executeTakeFirstOrThrow();
    if (user.account_archived || user.locked_permanent || (user.locked_until && new Date(user.locked_until) > new Date()) || isAccountExpired(user.account_valid_until)) throw Object.assign(new Error('account_unavailable'), { statusCode: 401 });
    const state = JSON.parse(flow.state_json) as Proof;
    if (state.passwordVersion !== hash(String(user.password_hash ?? ''))) throw { statusCode: 401, message: 'password_changed_sign_in_again' };
    return { flow, user, state };
  }
  async function save(flow: { token_hash: string; state_json: string }, state: Proof) {
    const result = await app.db.updateTable('mfa_flows').set({ state_json: JSON.stringify(state) })
      .where('token_hash', '=', flow.token_hash).where('state_json', '=', flow.state_json).executeTakeFirst();
    if (Number(result.numUpdatedRows) !== 1) throw Object.assign(new Error('MFA-Anfrage wurde bereits verwendet. Bitte erneut versuchen.'), { statusCode: 409 });
    flow.state_json = JSON.stringify(state);
  }
  async function withLiveFlow<T>(flow: { token_hash: string; state_json: string; user_id: string }, state: Proof,
    work: (db: Kysely<Database>, user: any) => Promise<T>): Promise<T> {
    return app.db.transaction().execute(async trx => {
      const user = await trx.selectFrom('users').selectAll().where('id', '=', flow.user_id).forUpdate().executeTakeFirstOrThrow();
      if (state.passwordVersion !== hash(String(user.password_hash ?? '')) || user.account_archived || user.locked_permanent
        || (user.locked_until && new Date(user.locked_until) > new Date()) || isAccountExpired(user.account_valid_until)) throw { statusCode: 401, message: 'account_changed_sign_in_again' };
      const active = await trx.selectFrom('mfa_flows').select('token_hash').where('token_hash', '=', flow.token_hash)
        .where('state_json', '=', flow.state_json).where('expires_at', '>', new Date()).forUpdate().executeTakeFirst();
      if (!active) throw { statusCode: 401, message: 'mfa_expired' };
      return work(trx, user);
    });
  }
  async function securityMail(uid: string, subject: LocalizedText, text: LocalizedText) {
    await queueUserMail({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, uid, subject, text, 'security')
      .catch(err => app.log.error({ err }, 'Sicherheits-Mail nicht eingereiht'));
  }
  const mailDeps = () => ({ db: app.db, env: deps.env, keyProvider: deps.keyProvider });
  // Security-Audit R-23: kontoweite Wartezeit vor jeder Pruefung eines zweiten Faktors -- gilt fuer
  // alle Quellen gleichzeitig, ohne Geraete-Ausnahme.
  async function secondFactorBlocked(reply: FastifyReply, userId: string): Promise<boolean> {
    const wait = await secondFactorWait(app.db, userId);
    if (!wait) return false;
    reply.header('retry-after', String(wait)).code(429).send({ error: 'too_many_attempts', retryAfter: wait });
    return true;
  }
  const secondFactorFailed = (userId: string, ip: string) => noteSecondFactorFailure(mailDeps(), userId, ip);
  async function secretFor(uid: string, encrypted: Buffer) {
    const dek = await ensureDek(app.db, deps.keyProvider, 'users.totp_secret');
    return { dek, context: { installationId: deps.env.INSTALLATION_ID,
      tableName: 'users', recordId: uid, fieldName: 'totp_secret' }, encrypted };
  }
  app.post('/api/v2/mfa/login/status', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body);
      const credentials = await app.db.selectFrom('user_passkeys').select(['id', 'label']).where('user_id', '=', user.id).execute();
      const policy = await policyFor(app, user, credentials.length);
      let freshDevice = false;
      const token = req.cookies[deviceCookie];
      if (token && policy.days > 0) {
        freshDevice = !!(await app.db.selectFrom('mfa_devices').select('user_id').where('token_hash', '=', hash(token)).where('user_id', '=', user.id)
          .where('verified_at', '>', new Date(Date.now() - policy.days * 86400000)).executeTakeFirst());
      }
      return { mode: policy.mode, forceTotp: policy.forceTotp, hasTotp: !!user.totp_enabled, hasPasskey: credentials.length > 0,
        proof: { totp: state.totp, passkey: state.passkey }, freshDevice, purpose: flow.purpose,
        satisfied: mfaSatisfied(policy.mode, state, freshDevice) && (!policy.forceTotp || state.totp) && (!state.recovering || state.totp),
        enrollmentRequired: !user.totp_enabled && !credentials.length && !state.recovering && !state.enrollVerified,
        enrollMailAvailable: await isSmtpConfigured(mailDeps()),
        passkeyOrigin: passkeyOrigin() };
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/login/totp-setup', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body);
      if (flow.purpose !== 'login' || user.totp_enabled) return reply.code(409).send({ error: 'totp_already_enabled' });
      // Security-Audit R-25: das Passwort allein reicht fuer die Ersteinrichtung nicht.
      if (!state.recovering && !state.enrollVerified) return reply.code(403).send({ error: 'enrollment_verification_required' });
      const secret = new Secret({ size: 20 }); const totp = new TOTP({ issuer: 'Ticket-System', label: user.username, secret });
      const { dek, context } = await secretFor(user.id, Buffer.alloc(0));
      state.pendingSecret = fieldCipher.encryptField(secret.base32, dek, context).toString('base64');
      await save(flow, state);
      return { secret: secret.base32, qrDataUrl: await QRCode.toDataURL(totp.toString(), { margin: 1, width: 240 }) };
    } catch (error) { return fail(reply, error); }
  });
  // Security-Audit R-25: Bestaetigungscode per E-Mail an die hinterlegte Adresse.
  app.post('/api/v2/mfa/login/enroll-code', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body);
      if (flow.purpose !== 'login' || user.totp_enabled) return reply.code(409).send({ error: 'totp_already_enabled' });
      if (!(await isSmtpConfigured(mailDeps()))) return reply.code(409).send({ error: 'enroll_mail_unavailable' });
      if ((state.enrollSends ?? 0) >= MAIL_CODE_MAX_SENDS) return reply.code(429).send({ error: 'too_many_attempts' });
      const since = Date.now() - (state.enrollSentAt ?? 0);
      if (since < MAIL_CODE_RESEND_MS) return reply.header('retry-after', String(Math.ceil((MAIL_CODE_RESEND_MS - since) / 1000))).code(429).send({ error: 'enroll_code_recently_sent' });
      const code = generateMailEnrollCode();
      state.enrollCodeHash = enrollCodeHash(deps.env.COOKIE_SECRET, user.id, code, 'mail');
      state.enrollCodeExpires = Date.now() + MAIL_CODE_TTL_MS;
      state.enrollAttempts = 0;
      state.enrollSends = (state.enrollSends ?? 0) + 1;
      state.enrollSentAt = Date.now();
      await save(flow, state);
      await securityMail(user.id, bilingual('Bestätigungscode für die Zwei-Faktor-Einrichtung', 'Confirmation code for two-factor setup'), bilingual(
        `Dein Bestätigungscode lautet: ${code}\n\nEr gilt 15 Minuten. Hast du gerade keine Zwei-Faktor-Anmeldung eingerichtet, kennt jemand dein Passwort -- ändere es bitte sofort und melde dich beim Support.`,
        `Your confirmation code is: ${code}\n\nIt is valid for 15 minutes. If you are not setting up two-factor authentication right now, someone knows your password -- please change it immediately and contact support.`));
      return { sent: true };
    } catch (error) { return fail(reply, error); }
  });
  // Mail-Code aus diesem Ablauf oder einmaliger Einrichtungscode einer Admin-Person.
  app.post('/api/v2/mfa/login/enroll-verify', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body);
      if (flow.purpose !== 'login' || user.totp_enabled) return reply.code(409).send({ error: 'totp_already_enabled' });
      const { code } = enrollCodeBody.parse(req.body);
      if (await isSourceLocked(app.db, user.id, req.ip)) return reply.code(429).send({ error: 'too_many_attempts' });
      if (await secondFactorBlocked(reply, user.id)) return reply;
      const mailCodeUsable = !!state.enrollCodeHash && (state.enrollCodeExpires ?? 0) > Date.now() && (state.enrollAttempts ?? 0) < MAIL_CODE_MAX_ATTEMPTS;
      const viaMail = mailCodeUsable && enrollCodeMatches(state.enrollCodeHash, enrollCodeHash(deps.env.COOKIE_SECRET, user.id, code, 'mail'));
      const adminCodeUsable = !!user.mfa_enroll_code_hash && !!user.mfa_enroll_code_expires_at && new Date(user.mfa_enroll_code_expires_at) > new Date();
      const viaAdmin = !viaMail && adminCodeUsable && enrollCodeMatches(user.mfa_enroll_code_hash, enrollCodeHash(deps.env.COOKIE_SECRET, user.id, code, 'admin'));
      if (!viaMail && !viaAdmin) {
        if (state.enrollCodeHash) { state.enrollAttempts = (state.enrollAttempts ?? 0) + 1; await save(flow, state); }
        await secondFactorFailed(user.id, req.ip);
        return reply.code(401).send({ error: 'invalid_enroll_code' });
      }
      state.enrollVerified = true;
      delete state.enrollCodeHash; delete state.enrollCodeExpires; delete state.enrollAttempts;
      await withLiveFlow(flow, state, async trx => {
        await trx.updateTable('mfa_flows').set({ state_json: JSON.stringify(state) }).where('token_hash', '=', flow.token_hash).execute();
        // Der Admin-Code gilt genau einmal.
        if (viaAdmin) await trx.updateTable('users').set({ mfa_enroll_code_hash: null, mfa_enroll_code_expires_at: null }).where('id', '=', user.id).execute();
        await trx.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: user.id, actor_username: user.username,
          action: 'mfa.enrollment_verified', target_type: 'user', target_id: user.id, detail_json: JSON.stringify({ method: viaAdmin ? 'admin_code' : 'mail_code' }) }).execute();
      });
      return { success: true };
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/login/totp', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body); const { code } = sixDigits.parse(req.body);
      if (await isSourceLocked(app.db, user.id, req.ip)) return reply.code(429).send({ error: 'too_many_attempts' });
      if (await secondFactorBlocked(reply, user.id)) return reply;
      let enrolledNow = false;
      const verified = await withLiveFlow(flow, state, async (trx, currentUser) => {
        const encrypted = currentUser.totp_enabled ? currentUser.totp_secret_enc : state.pendingSecret ? Buffer.from(state.pendingSecret, 'base64') : null;
        if (!encrypted) throw { statusCode: 409, message: 'totp_not_configured' };
        const { dek, context } = await secretFor(user.id, encrypted);
        if (!await verifyAndConsumeTotp(trx, user.id, fieldCipher.decryptField(encrypted, dek, context), code)) return false;
        state.totp = true; delete state.pendingSecret;
        await trx.updateTable('mfa_flows').set({ state_json: JSON.stringify(state) }).where('token_hash', '=', flow.token_hash).execute();
        if (!currentUser.totp_enabled) {
          await trx.updateTable('users').set({ totp_secret_enc: encrypted, totp_enabled: true }).where('id', '=', user.id).execute();
          await trx.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: user.id, actor_username: user.username,
            action: 'mfa.totp_enrolled', target_type: 'user', target_id: user.id, detail_json: null }).execute();
          enrolledNow = true;
        }
        return true;
      });
      if (!verified) {
        await secondFactorFailed(user.id, req.ip);
        return reply.code(401).send({ error: 'invalid_code' });
      }
      if (enrolledNow) await securityMail(user.id, bilingual('Zwei-Faktor-Anmeldung eingerichtet', 'Two-factor authentication set up'), bilingual(
        'Für dein Konto wurde eine Authenticator-App für die Zwei-Faktor-Anmeldung eingerichtet. Warst du das nicht, melde dich sofort beim Support.',
        'An authenticator app for two-factor authentication was set up for your account. If this was not you, contact support immediately.'));
      return { success: true };
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/passkeys/options', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body); const { rpID } = relyingParty();
      const keys = await app.db.selectFrom('user_passkeys').selectAll().where('user_id', '=', user.id).execute();
      const operation = passkeyOptionsBody.parse(req.body).register ? 'register' : 'authenticate';
      if (operation === 'register' && keys.length >= 20) return reply.code(409).send({ error: 'passkey_limit_reached' });
      if (operation === 'register' && !user.totp_enabled) return reply.code(409).send({ error: 'enable_totp_first' });
      if (operation === 'register' && (keys.length > 0 || user.totp_enabled) && !state.totp && !state.passkey) return reply.code(403).send({ error: 'existing_factor_required' });
      const options = operation === 'register'
        ? await generateRegistrationOptions({ rpName: 'Ticket-System', rpID, userID: Buffer.from(user.id), userName: user.username,
          attestationType: 'none', authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
          excludeCredentials: keys.map(key => ({ id: key.id })) })
        : await generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: keys.map(key => ({ id: key.id, transports: JSON.parse(key.transports_json) as AuthenticatorTransport[] })) });
      if (operation === 'authenticate' && !keys.length) return reply.code(409).send({ error: 'no_passkey' });
      state.challenge = options.challenge; state.operation = operation; await save(flow, state);
      return { options };
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/passkeys/verify', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body); const { rpID, origin } = relyingParty();
      const { credential: response, label } = passkeyVerifyBody.parse(req.body);
      if (!state.challenge || !state.operation) return reply.code(409).send({ error: 'challenge_required' });
      if (await isSourceLocked(app.db, user.id, req.ip)) return reply.code(429).send({ error: 'too_many_attempts' });
      if (await secondFactorBlocked(reply, user.id)) return reply;
      const expectedChallenge = state.challenge; const operation = state.operation;
      delete state.challenge; delete state.operation; await save(flow, state); // Consume before verification; failed assertions need a new challenge.
      try {
        if (operation === 'register') {
          const result = await verifyRegistrationResponse({ response: response as unknown as RegistrationResponseJSON, expectedChallenge,
            expectedOrigin: expectedOrigins(origin), expectedRPID: rpID, requireUserVerification: true });
          if (!result.verified || !result.registrationInfo) throw new Error('invalid_registration');
          const credential = result.registrationInfo.credential;
          if (credential.id.length > 700) throw new Error('credential_id_too_long');
          await withLiveFlow(flow, state, async trx => {
            await trx.insertInto('user_passkeys').values({ id: credential.id, user_id: user.id, public_key: Buffer.from(credential.publicKey),
              counter: credential.counter, transports_json: JSON.stringify(credential.transports || []), label: label || 'Passkey' }).execute();
            state.passkey = true;
            await trx.updateTable('mfa_flows').set({ state_json: JSON.stringify(state) }).where('token_hash', '=', flow.token_hash).execute();
            await trx.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: user.id, actor_username: user.username,
              action: 'mfa.passkey_added', target_type: 'user', target_id: user.id, detail_json: null }).execute();
          });
          await securityMail(user.id, bilingual('Passkey hinzugefügt', 'Passkey added'), bilingual(
            'Für dein Konto wurde ein neuer Passkey registriert. Warst du das nicht, melde dich sofort beim Support.',
            'A new passkey was registered for your account. If this was not you, contact support immediately.'));
        } else {
          const credential = await app.db.selectFrom('user_passkeys').selectAll().where('user_id', '=', user.id).where('id', '=', response.id).executeTakeFirstOrThrow();
          const result = await verifyAuthenticationResponse({ response: response as unknown as AuthenticationResponseJSON, expectedChallenge,
            expectedOrigin: expectedOrigins(origin), expectedRPID: rpID, requireUserVerification: true,
            credential: { id: credential.id, publicKey: new Uint8Array(credential.public_key), counter: Number(credential.counter), transports: JSON.parse(credential.transports_json) } });
          if (!result.verified) throw new Error('invalid_assertion');
          await withLiveFlow(flow, state, async trx => {
            const current = await trx.selectFrom('user_passkeys').select('counter').where('id', '=', credential.id).where('user_id', '=', user.id).forUpdate().executeTakeFirst();
            if (!current || Number(current.counter) !== Number(credential.counter)) throw { statusCode: 409, message: 'credential_changed_retry' };
            await trx.updateTable('user_passkeys').set({ counter: result.authenticationInfo.newCounter }).where('id', '=', credential.id).execute();
            state.passkey = true;
            await trx.updateTable('mfa_flows').set({ state_json: JSON.stringify(state) }).where('token_hash', '=', flow.token_hash).execute();
          });
        }
        return { success: true };
      } catch (error) {
        await secondFactorFailed(user.id, req.ip);
        app.log.warn({ userId: user.id }, 'Passkey verification failed');
        return reply.code(401).send({ error: 'passkey_verification_failed' });
      }
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/login/finish', limits, async (req, reply) => {
    try {
      const { user, state, flow } = await flowFor(req.body);
      if (flow.purpose !== 'login') return reply.code(403).send({ error: 'login_flow_required' });
      const keys = await app.db.selectFrom('user_passkeys').select('id').where('user_id', '=', user.id).execute();
      const policy = await policyFor(app, user, keys.length);
      const token = req.cookies[deviceCookie];
      const fresh = token && policy.days > 0 && !!await app.db.selectFrom('mfa_devices').select('user_id').where('token_hash', '=', hash(token))
        .where('user_id', '=', user.id).where('verified_at', '>', new Date(Date.now() - policy.days * 86400000)).executeTakeFirst();
      if (!mfaSatisfied(policy.mode, state, !!fresh) || (policy.forceTotp && !state.totp) || (state.recovering && !state.totp)) return reply.code(403).send({ error: 'mfa_incomplete' });
      const result = await withLiveFlow(flow, state, async (trx, currentUser) => {
      await trx.deleteFrom('mfa_flows').where('token_hash', '=', flow.token_hash).execute();
      if (state.passkey && req.protocol === 'https') {
        const device = randomBytes(32).toString('base64url');
        await trx.deleteFrom('mfa_devices').where('verified_at', '<', new Date(Date.now() - 365 * 86400000)).execute();
        if (token) await trx.deleteFrom('mfa_devices').where('token_hash', '=', hash(token)).where('user_id', '=', user.id).execute();
        await trx.insertInto('mfa_devices').values({ token_hash: hash(device), user_id: user.id, verified_at: new Date() }).execute();
        reply.setCookie(deviceCookie, device, { secure: true, httpOnly: true, sameSite: 'strict', path: '/', maxAge: 365 * 86400 });
      }
      await clearSourceFailures(trx, user.id);
      return finishLogin(req, reply, currentUser, trx);
      });
      return reply.send(result);
    } catch (error) { return fail(reply, error); }
  });
  // Adding/removing methods always requires a fresh password AND an existing TOTP proof.
  app.post('/api/v2/mfa/manage', limits, async (req, reply) => {
    try {
      const session = requireSession(req); const body = z.object({ password: passwordField, code: z.string().regex(/^\d{6}$/) }).parse(req.body);
      const user = await app.db.selectFrom('users').selectAll().where('id', '=', session.uid).executeTakeFirstOrThrow();
      if (await verifyStepUpPassword(app, user.id, req.ip, user.password_hash, body.password) !== 'ok') return reply.code(401).send({ error: 'invalid_password' });
      if (!user.totp_enabled || !user.totp_secret_enc) return reply.code(409).send({ error: 'enable_totp_first' });
      if (await secondFactorBlocked(reply, user.id)) return reply;
      const { dek, context } = await secretFor(user.id, user.totp_secret_enc);
      if (!await verifyAndConsumeTotp(app.db, user.id, fieldCipher.decryptField(user.totp_secret_enc, dek, context), body.code)) {
        await secondFactorFailed(user.id, req.ip);
        return reply.code(401).send({ error: 'invalid_code' });
      }
      await clearSecondFactorFailures(app.db, user.id);
      return { token: await newFlow(app, user.id, 'manage', { totp: true, passkey: false, passwordVersion: hash(String(user.password_hash ?? '')) }) };
    } catch (error) { return fail(reply, error); }
  });
  app.get('/api/v2/mfa/passkeys', async (req, reply) => {
    try { const { uid } = requireSession(req); return { origin: passkeyOrigin(), keys: await app.db.selectFrom('user_passkeys').select(['id', 'label', 'created_at']).where('user_id', '=', uid).execute() }; }
    catch (error) { return fail(reply, error); }
  });
  // Wiederherstellungscodes haben 128 Bit Zufall -- ein ungeschluesselter SHA-256 genuegt und bleibt nach
  // dem Einspielen einer Sicherung in eine ANDERE Installation gueltig. Codes, die vor 2026.11.30 erzeugt
  // wurden, sind mit COOKIE_SECRET verknuepft und werden weiter angenommen (nur in ihrer Installation).
  const normalizeRecovery = (code: string) => code.replace(/[^a-f0-9]/gi, '').toLowerCase();
  const recoveryHash = (uid: string, code: string) => createHash('sha256').update(`mfa-recovery-v2:${uid}:${normalizeRecovery(code)}`).digest('hex');
  const legacyRecoveryHash = (uid: string, code: string) => createHmac('sha256', deps.env.COOKIE_SECRET).update(`mfa-recovery:${uid}:${normalizeRecovery(code)}`).digest('hex');
  app.post('/api/v2/mfa/recovery/generate', limits, async (req, reply) => {
    try {
      const session = requireSession(req); const { user, flow, state } = await flowFor(req.body);
      if (flow.purpose !== 'manage' || user.id !== session.uid) return reply.code(403).send({ error: 'step_up_required' });
      const codes = Array.from({ length: 10 }, () => randomBytes(16).toString('hex').match(/.{4}/g)!.join('-'));
      await withLiveFlow(flow, state, async trx => {
        const consumed = await trx.deleteFrom('mfa_flows').where('token_hash', '=', flow.token_hash).executeTakeFirst();
        if (Number(consumed.numDeletedRows) !== 1) throw { statusCode: 401, message: 'step_up_expired' };
        await trx.deleteFrom('mfa_recovery_codes').where('user_id', '=', user.id).execute();
        for (const code of codes) await trx.insertInto('mfa_recovery_codes').values({ user_id: user.id, code_hash: recoveryHash(user.id, code) }).execute();
      });
      return reply.header('Cache-Control', 'no-store').send({ codes });
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/login/recovery', limits, async (req, reply) => {
    try {
      const { user, flow, state } = await flowFor(req.body);
      if (flow.purpose !== 'login') return reply.code(403).send({ error: 'login_flow_required' });
      const { code } = recoveryBody.parse(req.body);
      if (await isSourceLocked(app.db, user.id, req.ip)) return reply.code(429).send({ error: 'too_many_attempts' });
      if (await secondFactorBlocked(reply, user.id)) return reply;
      const valid = await withLiveFlow(flow, state, async trx => {
        const consumed = await trx.deleteFrom('mfa_recovery_codes').where('user_id', '=', user.id).where('code_hash', 'in', [recoveryHash(user.id, code), legacyRecoveryHash(user.id, code)]).executeTakeFirst();
        if (Number(consumed.numDeletedRows) !== 1) return false;
        await trx.updateTable('users').set({ totp_enabled: false, totp_secret_enc: null, totp_pending_secret_enc: null, totp_last_step: null }).where('id', '=', user.id).execute();
        await trx.deleteFrom('user_passkeys').where('user_id', '=', user.id).execute();
        await trx.deleteFrom('mfa_devices').where('user_id', '=', user.id).execute();
        await trx.deleteFrom('mfa_flows').where('user_id', '=', user.id).execute();
        await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', user.id).execute();
        await revokeUserMobileDevices(trx, user.id);
        await trx.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: user.id, actor_username: user.username,
          action: 'user.mfa_recovery_used', target_type: 'user', target_id: user.id, detail_json: null }).execute();
        return true;
      });
      if (!valid) { await secondFactorFailed(user.id, req.ip); return reply.code(401).send({ error: 'invalid_recovery_code' }); }
      return { token: await newFlow(app, user.id, 'login', { totp: false, passkey: false, recovering: true, passwordVersion: hash(String(user.password_hash ?? '')) }) };
    } catch (error) { return fail(reply, error); }
  });
  app.post('/api/v2/mfa/passkeys/remove', limits, async (req, reply) => {
    try {
      const session = requireSession(req); const { user, flow, state } = await flowFor(req.body);
      if (flow.purpose !== 'manage' || user.id !== session.uid) return reply.code(403).send({ error: 'step_up_required' });
      const { id } = passkeyRemoveBody.parse(req.body);
      await withLiveFlow(flow, state, async trx => {
        const used = await trx.deleteFrom('mfa_flows').where('token_hash', '=', flow.token_hash).executeTakeFirst();
        if (Number(used.numDeletedRows) !== 1) throw new Error('step_up_expired');
        await trx.deleteFrom('user_passkeys').where('id', '=', id).where('user_id', '=', user.id).execute();
        await trx.deleteFrom('mfa_flows').where('user_id', '=', user.id).execute();
        await trx.deleteFrom('mfa_devices').where('user_id', '=', user.id).execute();
        await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', user.id).execute();
        await revokeUserMobileDevices(trx, user.id);
      });
      return { success: true, signInAgain: true };
    } catch (error) { return fail(reply, error); }
  });
}
