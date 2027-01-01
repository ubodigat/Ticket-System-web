/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Passwort und zweiter Faktor eines Kontos
import type { FastifyInstance } from 'fastify';
import { ADMIN_CODE_TTL_MS, enrollCodeHash, generateAdminEnrollCode } from '../../../domain/mfaEnrollment.js';
import { z } from 'zod';
import { passwordField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import { requireSession, requireAdmin } from '../session.js';
import { queueUserMail } from '../../../mail/queue.js';
import { routeError } from '../routeError.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { loadSecurityPolicy } from '../../../domain/securityPolicy.js';
import { isSourceLocked, recordSourceFailure, clearSourceFailures } from '../../../domain/loginThrottle.js';
import { hashPassword } from '../../../domain/passwordHash.js';
import { newPasswordFailures } from '../../../domain/passwordBlocklist.js';
import type { UsersRouteDeps, UserHelpers } from './shared.js';
import { bilingual } from '../../../domain/userLanguage.js';
import { revokeUserMobileDevices } from '../../../domain/mobileDevices.js';

const changePasswordSchema = z.object({
  old_password: passwordField.optional(), // nicht required bei Admin-Reset
  new_password: z.string().min(14).max(512) // Security-Audit N4: einheitlich 14 Zeichen (siehe oben)
});

export function registerUserCredentialRoutes(app: FastifyInstance, deps: UsersRouteDeps, helpers: UserHelpers): void {
  const { hasAdminPermission } = helpers;

  // POST /api/v2/users/:id/mfa-reset - Admin setzt 2FA eines anderen Kontos zurück
  // (z.B. verlorenes Gerät). Erfordert KEIN Passwort des Zielkontos -- das ist eine bewusste
  // administrative Rechte-Eskalation, deshalb nur Admin/Superadmin und im Audit-Log vermerkt.
  app.post('/api/v2/users/:id/mfa-reset', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManage2FA'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const target = await app.db.selectFrom('users').select('role').where('id', '=', id).executeTakeFirst();
      // Security-Audit M-3: nicht nur Superadmin-Ziele schützen, sondern jedes Admin-Konto --
      // sonst kann ein Admin, der nur "Benutzerverwaltung" hat, die 2FA eines anderen
      // Admin-Kontos mit ganz anderen Einzelrechten (z.B. canViewLogs/canManage2FA) zurücksetzen
      // und übernehmen. Nur Superadmin darf ein fremdes Admin-Konto zurücksetzen.
      if (target && (target.role === 'admin' || target.role === 'superadmin') && session.role !== 'superadmin') {
        return reply.code(403).send({ error: 'forbidden' });
      }
      await app.db.transaction().execute(async trx => {
        await trx.updateTable('users').set({ totp_enabled: false, totp_secret_enc: null, totp_pending_secret_enc: null, totp_last_step: null,
          mfa_failed_count: 0, mfa_failed_last_at: null, mfa_enroll_code_hash: null, mfa_enroll_code_expires_at: null }).where('id', '=', id).execute();
        await trx.deleteFrom('user_passkeys').where('user_id', '=', id).execute();
        await trx.deleteFrom('mfa_recovery_codes').where('user_id', '=', id).execute();
        await trx.deleteFrom('mfa_devices').where('user_id', '=', id).execute();
        await trx.deleteFrom('mfa_flows').where('user_id', '=', id).execute();
        await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', id).execute();
        await revokeUserMobileDevices(trx, id);
      });
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'user.mfa_reset', target_type: 'user', target_id: id, detail_json: null
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/users/:id/mfa-enroll-code - einmaliger Einrichtungscode fuer die Ersteinrichtung des
  // zweiten Faktors (Security-Audit R-25), z.B. ohne Mailversand. Gleiche Rechte wie mfa-reset; der
  // Code wird genau einmal angezeigt und nur als HMAC gespeichert, die Person erhaelt eine Hinweis-Mail.
  app.post('/api/v2/users/:id/mfa-enroll-code', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManage2FA'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      if (id === session.uid) return reply.code(403).send({ error: 'forbidden' });
      const target = await app.db.selectFrom('users').select(['role', 'totp_enabled', 'account_archived']).where('id', '=', id).executeTakeFirst();
      if (!target || target.account_archived) return reply.code(404).send({ error: 'not_found' });
      if ((target.role === 'admin' || target.role === 'superadmin') && session.role !== 'superadmin') return reply.code(403).send({ error: 'forbidden' });
      if (target.totp_enabled) return reply.code(409).send({ error: 'mfa_already_enabled' });
      const code = generateAdminEnrollCode();
      const expiresAt = new Date(Date.now() + ADMIN_CODE_TTL_MS);
      await app.db.updateTable('users').set({ mfa_enroll_code_hash: enrollCodeHash(deps.env.COOKIE_SECRET, id, code, 'admin'), mfa_enroll_code_expires_at: expiresAt })
        .where('id', '=', id).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'user.mfa_enroll_code_created', target_type: 'user', target_id: id, detail_json: null
      }).execute();
      await queueUserMail({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, id,
        bilingual('Einrichtungscode für die Zwei-Faktor-Anmeldung erstellt', 'Two-factor setup code created'),
        bilingual('Für dein Konto wurde ein Einrichtungscode für die Zwei-Faktor-Anmeldung erstellt. Hast du keinen angefordert, melde dich bitte sofort beim Support.',
          'A setup code for two-factor authentication was created for your account. If you did not request one, please contact support immediately.'), 'security')
        .catch(err => app.log.error({ err }, 'Hinweis-Mail (mfa_enroll_code) nicht eingereiht'));
      return reply.header('Cache-Control', 'no-store').send({ code, expires_at: expiresAt.toISOString() });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/users/:id/change-password
  // Security-Audit R-12: eigenes Rate-Limit pro Session/IP (zusaetzlich zur Pro-Quellnetz-Sperre
  // unten) -- bisher griff dafuer nur das globale 1000/min-Limit.
  app.post('/api/v2/users/:id/change-password', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const canManageUsers = isAdmin ? await hasAdminPermission(session, 'canManageUsers') : false;
      if (!canManageUsers && session.uid !== id) return reply.code(403).send({ error: 'forbidden' });
      if (canManageUsers && session.uid !== id) {
        const target = await app.db.selectFrom('users').select('role').where('id', '=', id).executeTakeFirst();
        // Security-Audit M-3: wie beim mfa-reset auch hier jedes Admin-Konto schützen, nicht nur
        // Superadmin-Ziele -- sonst setzt ein Admin mit nur "Benutzerverwaltung" das Passwort
        // jedes anderen, höher berechtigten Admin-Kontos zurück und übernimmt es.
        if (target && (target.role === 'admin' || target.role === 'superadmin') && session.role !== 'superadmin') {
          return reply.code(403).send({ error: 'forbidden' });
        }
      }

      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      // Bei jeder eigenen Passwortaenderung muss das alte Passwort erneut bestaetigt werden.
      // Nur ein berechtigter Admin-Reset fuer ein anderes Konto darf ohne Altpasswort laufen.
      if (!isAdmin || session.uid === id) {
        const user = await app.db.selectFrom('users').select('password_hash').where('id', '=', id).executeTakeFirst();
        if (!user) return reply.code(404).send({ error: 'not_found' });
        if (!parsed.data.old_password) return reply.code(400).send({ error: 'old_password_required' });
        // Security-Audit R-12: gleiche Pro-Quellnetz-Sperre wie beim Login (R-11) -- bisher
        // konnte das alte Passwort hier ohne jede Fehlversuchsgrenze geraten werden.
        if (await isSourceLocked(app.db, session.uid, req.ip)) return reply.code(401).send({ error: 'too_many_attempts' });
        const ok = await argon2.verify(user.password_hash, parsed.data.old_password);
        if (!ok) {
          const policy = await loadSecurityPolicy(app.db);
          await recordSourceFailure(app.db, session.uid, req.ip, policy);
          return reply.code(401).send({ error: 'wrong_password' });
        }
        await clearSourceFailures(app.db, session.uid);
      }

      const account = await app.db.selectFrom('users').select('username').where('id', '=', id).executeTakeFirst();
      const failures = await newPasswordFailures(app.db, parsed.data.new_password, [account?.username]);
      if (failures.length) return reply.code(400).send({ error: 'password_policy_failed', requirements: failures });
      const password_hash = await hashPassword(parsed.data.new_password);
      await app.db.updateTable('users').set({ password_hash, updated_at: mysqlTimestamp() }).where('id', '=', id).execute();

      // Alle Sessions des Users invalidieren (Sicherheit)
      await app.db.updateTable('sessions').set({ revoked_at: mysqlTimestamp() }).where('user_id', '=', id).execute();
      await revokeUserMobileDevices(app.db, id);
      await app.db.deleteFrom('mfa_devices').where('user_id', '=', id).execute();
      await app.db.deleteFrom('mfa_flows').where('user_id', '=', id).execute();

      // Unzureichendes Security Logging: eine Passwortänderung ist sicherheitsrelevant,
      // unabhängig davon ob sie selbst oder durch einen Admin ausgelöst wurde -- bisher blieb
      // sie im Audit-Log komplett unsichtbar. Es wird nie das Passwort selbst protokolliert.
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: session.uid === id ? 'user.password_changed_self' : 'user.password_changed_by_admin',
        target_type: 'user', target_id: id, detail_json: null
      }).execute();

      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
