/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher, computeBlindIndex } from '../../crypto/fieldCrypto.js';
import { SETUP_HTML, SETUP_CSS, SETUP_JS } from '../assets/setupPage.js';
import { ADMIN_CODE_TTL_MS, enrollCodeHash, generateAdminEnrollCode } from '../../domain/mfaEnrollment.js';
import { SETUP_MFA_CHOICES } from '../../domain/securityPolicy.js';
import { hashPassword } from '../../domain/passwordHash.js';
import { isGuessablePassword } from '../../domain/passwordBlocklist.js';
import { legalUrlSchema } from '../../domain/legalLinks.js';
import { logUpdateAction, requestUpdatePolicy, updateAgent } from './update.js';
import type { ServerRuntime } from '../../domain/serverRuntime.js';

// Setup-Wizard gemäß docs/ARCHITECTURE.md: erscheint einmalig nach der Installation, fragt
// Unternehmenseinstellungen + ersten (superadmin-)Benutzer ab. Danach ist die Seite gesperrt
// (409), sie lässt sich nicht erneut ausführen, um ein bestehendes System zu übernehmen.
const setupRequestSchema = z.object({
  companyName: z.string().trim().min(1).max(255),
  portalName: z.string().trim().min(1).max(255),
  adminUsername: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Nur Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich erlaubt.'),
  adminEmail: z.string().trim().toLowerCase().email().max(255),
  adminName: z.string().trim().min(1).max(255),
  // Argon2id-Passwortrichtlinie für admin/superadmin: mindestens 14 Zeichen.
  adminPassword: z.string().min(14).max(256),
  // Verhindert, dass eine fremde Person zwischen Installation und erstem Aufruf durch den
  // Betreiber das erste (Superadmin-)Konto anlegt (Security-Audit B4) -- install.sh gibt den
  // Token einmalig in der Konsole aus.
  setupToken: z.string().max(256).optional(),
  // Online-Updates von Anfang an erlauben; sonst braucht jedes Update eine Freigabe auf dem Server.
  onlineUpdates: z.enum(['on', 'off']).default('off'),
  // Virenscanner: ohne Angabe an (Security-Audit I-5); bei zu wenig Arbeitsspeicher bleibt er aus.
  antivirus: z.enum(['on', 'off']).default('on'),
  // Fuer wen die Zwei-Faktor-Anmeldung Pflicht ist; spaeter unter Systemeinstellungen > Sicherheit aenderbar.
  mfaPolicy: z.enum(['all', 'admin', 'none']).default('all'),
  imprintUrl: legalUrlSchema.default(''),
  privacyUrl: legalUrlSchema.default('')
});
const FIELD_HINTS: Record<string, string> = { https_url_required: 'Impressum und Datenschutzhinweise brauchen eine vollständige Adresse, die mit https:// beginnt.' };

export interface SetupRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
  server: Pick<ServerRuntime, 'antivirusPossible' | 'setAntivirus'>;
}

export function registerSetupRoutes(app: FastifyInstance, deps: SetupRouteDeps): void {
  app.get('/setup', async (_req, reply) => {
    return reply.type('text/html; charset=utf-8').send(SETUP_HTML);
  });
  app.get('/setup/setup.css', async (_req, reply) => {
    return reply.type('text/css; charset=utf-8').send(SETUP_CSS);
  });
  app.get('/setup/setup.js', async (_req, reply) => {
    return reply.type('application/javascript; charset=utf-8').send(SETUP_JS);
  });

  app.get('/api/v1/setup/status', async (_req, reply) => {
    const row = await app.db
      .selectFrom('app_settings')
      .select('setup_completed_at')
      .where('id', '=', 1)
      .executeTakeFirst();
    // tokenRequired informiert das Setup-Formular, ob ein Token-Feld angezeigt werden muss --
    // verrät nicht den Token selbst (der steht nur in .env / der install.sh-Konsolenausgabe).
    const completed = Boolean(row?.setup_completed_at);
    if (completed) return reply.send({ completed, tokenRequired: Boolean(deps.env.SETUP_TOKEN) });
    const updates = await updateAgent(deps.env.UPDATE_BRIDGE_DIR);
    return reply.send({ completed, tokenRequired: Boolean(deps.env.SETUP_TOKEN), updatesAvailable: updates.available, updatesSigned: updates.signing,
      antivirus: await deps.server.antivirusPossible() });
  });

  app.post(
    '/api/v1/setup/complete',
    // Strengeres Limit als der globale Standard -- Brute-Force/DoS gegen den offenen,
    // unauthentifizierten Setup-Endpunkt vor dem ersten echten Abschluss eindämmen.
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req, reply) => {
    const parsed = setupRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        type: 'about:blank',
        title: 'Ungültige Eingabe',
        status: 400,
        // Codes fuer die zweisprachige Setup-Seite: welche Felder nicht passen, ohne Freitext.
        error: 'invalid_input',
        fields: [...new Set(parsed.error.issues.map(i => String(i.path[0] ?? '')).filter(Boolean))],
        detail: [...new Set(parsed.error.issues.map(i => FIELD_HINTS[i.message] ?? i.message))].join('; ')
      });
    }
    const input = parsed.data;

    // Security-Audit R-3: fail-closed statt fail-open -- fehlt SETUP_TOKEN (z.B. manuelle
    // Installation/eigene .env ohne diese Variable), war das Setup bisher komplett offen wie vor
    // Einführung des Tokens. In Produktion wird das Setup jetzt ohne konfiguriertes Token
    // abgelehnt; nur NODE_ENV=development erlaubt es weiterhin ohne Token (lokale Entwicklung).
    if (!deps.env.SETUP_TOKEN && deps.env.NODE_ENV !== 'development') {
      return reply.code(503).send({
        type: 'about:blank',
        title: 'Setup-Token nicht konfiguriert',
        status: 503,
        error: 'setup_token_not_configured',
        detail: 'SETUP_TOKEN ist nicht gesetzt. In Produktion ist die Einrichtung aus Sicherheitsgründen ohne dieses Token gesperrt -- siehe app/config/.env bzw. install.sh.'
      });
    }
    // Konstante Vergleichszeit statt "!==": ein zeitbasiertes Signal auf den Setup-Token wäre
    // sonst ein (schwaches, aber unnötiges) Orakel, genau wie beim Update-Token.
    if (deps.env.SETUP_TOKEN) {
      const expected = Buffer.from(deps.env.SETUP_TOKEN);
      const provided = Buffer.from(input.setupToken ?? '');
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return reply.code(403).send({
          type: 'about:blank',
          title: 'Ungültiges Setup-Token',
          status: 403,
          error: 'setup_token_invalid',
          detail: 'Das Setup-Token ist falsch oder fehlt. Es steht in der Konsolenausgabe von install.sh bzw. in app/config/.env.'
        });
      }
    }

    if (isGuessablePassword(input.adminPassword, [input.adminUsername, input.adminName, input.adminEmail, input.companyName, input.portalName])) {
      return reply.code(400).send({
        type: 'about:blank',
        title: 'Passwort zu leicht zu erraten',
        status: 400,
        error: 'password_guessable',
        detail: 'Dieses Passwort ist zu leicht zu erraten (häufig verwendet, wiederholt sich oder besteht aus deinen Angaben). Nimm zum Beispiel vier zufällige Wörter.'
      });
    }

    try {
      const mfaRequired = input.mfaPolicy !== 'none';
      const mfaEnrollCode = mfaRequired ? generateAdminEnrollCode() : null;
      const result = await app.db.transaction().execute(async trx => {
        // Zeile sperren, solange die Transaktion läuft -- verhindert, dass zwei parallele
        // Einrichtungsversuche beide durchlaufen (serverseitige Prüfung).
        const settingsRow = await trx
          .selectFrom('app_settings')
          .select(['setup_completed_at'])
          .where('id', '=', 1)
          .forUpdate()
          .executeTakeFirstOrThrow();

        if (settingsRow.setup_completed_at) {
          return { alreadyCompleted: true as const };
        }

        await trx
          .insertInto('installations')
          .values({ id: deps.env.INSTALLATION_ID })
          .onDuplicateKeyUpdate({ id: deps.env.INSTALLATION_ID })
          .execute();

        const nameDek = await ensureDek(trx, deps.keyProvider, 'users.name');
        const emailDek = await ensureDek(trx, deps.keyProvider, 'users.email');
        const blindIndexDek = await ensureDek(trx, deps.keyProvider, 'blind-index.users.email');

        const groupId = randomUUID();
        await trx
          .insertInto('groups')
          .values({ id: groupId, name: 'Admins', is_default: true })
          .execute();

        const userId = randomUUID();
        const passwordHash = await hashPassword(input.adminPassword);

        const nameCtx = {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'users',
          recordId: userId,
          fieldName: 'name'
        };
        const emailCtx = { ...nameCtx, fieldName: 'email' };

        const nameEnc = fieldCipher.encryptField(input.adminName, nameDek, nameCtx);
        const emailEnc = fieldCipher.encryptField(input.adminEmail, emailDek, emailCtx);
        const emailBlindIdx = computeBlindIndex(blindIndexDek.rawDek, input.adminEmail);

        await trx
          .insertInto('users')
          .values({
            id: userId,
            username: input.adminUsername,
            name_enc: nameEnc,
            email_enc: emailEnc,
            email_blind_idx: emailBlindIdx,
            password_hash: passwordHash,
            role: 'superadmin',
            account_archived: false,
            locked_permanent: false,
            totp_enabled: false,
            ldap_login_enabled: false,
            // Einrichtungscode fuer den zweiten Faktor: die Person hat sich gerade mit dem
            // Setup-Token ausgewiesen; ohne Mailversand und ohne weitere Admins gaebe es sonst
            // keinen Weg, die verpflichtende Ersteinrichtung abzuschliessen.
            ...(mfaEnrollCode ? { mfa_enroll_code_hash: enrollCodeHash(deps.env.COOKIE_SECRET, userId, mfaEnrollCode, 'admin'),
              mfa_enroll_code_expires_at: new Date(Date.now() + ADMIN_CODE_TTL_MS) } : {}),
            installation_id: deps.env.INSTALLATION_ID
          })
          .execute();
        await trx.insertInto('user_groups').values({ user_id: userId, group_id: groupId }).execute();

        await trx
          .updateTable('app_settings')
          .set({
            company_name: input.companyName,
            portal_name: input.portalName,
            config_json: JSON.stringify({ securityConfig: SETUP_MFA_CHOICES[input.mfaPolicy],
              ...(input.imprintUrl || input.privacyUrl ? { companyBrandingConfig: { imprintUrl: input.imprintUrl, privacyUrl: input.privacyUrl } } : {}) }),
            setup_completed_at: new Date()
          })
          .where('id', '=', 1)
          .execute();

        // Die Wahl gehoert ins Protokoll: wer sie getroffen hat und wie sie ausfiel.
        await trx.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: userId, actor_username: input.adminUsername, action: 'setup.completed',
          target_type: 'settings', target_id: '1', detail_json: JSON.stringify({ mfaPolicy: input.mfaPolicy, ip: req.ip })
        }).execute();

        return { alreadyCompleted: false as const, userId };
      });

      if (result.alreadyCompleted) {
        return reply.code(409).send({
          type: 'about:blank',
          title: 'Bereits eingerichtet',
          status: 409,
          error: 'setup_already_completed',
          detail: 'Die Einrichtung wurde bereits abgeschlossen.'
        });
      }

      // Die Wahl gilt ab jetzt auf dem Server. Antwortet der Update-Dienst nicht, ist die Einrichtung trotzdem
      // abgeschlossen; nachholen laesst sie sich unter Systemeinstellungen > Info & Updates.
      let onlineUpdates: 'on' | 'off' | 'failed' | 'unavailable' = 'unavailable';
      if ((await updateAgent(deps.env.UPDATE_BRIDGE_DIR)).available) {
        const policy = input.onlineUpdates === 'on' ? 'always' : 'approve';
        const applied = await requestUpdatePolicy(deps.env.UPDATE_BRIDGE_DIR, policy).catch(() => 'failed') === 'ok';
        onlineUpdates = applied ? input.onlineUpdates : 'failed';
        if (applied) await logUpdateAction(app, { uid: result.userId, username: input.adminUsername }, 'update.policy_changed', { policy });
      }
      // Ebenso der Virenscanner: ein Fehler haelt die Einrichtung nicht auf, steht aber im Ergebnis.
      const possible = await deps.server.antivirusPossible();
      const antivirus = input.antivirus === 'off' ? 'off' : possible !== 'yes' ? possible
        : await deps.server.setAntivirus(true).then(() => 'on' as const).catch(() => 'failed' as const);
      return reply.code(201).send({ success: true, mfaPolicy: input.mfaPolicy, mfaEnrollCode, onlineUpdates, antivirus });
    } catch (err) {
      app.log.error({ err }, 'Einrichtung fehlgeschlagen');
      return reply.code(500).send({
        type: 'about:blank',
        title: 'Interner Fehler',
        status: 500,
        error: 'setup_failed',
        detail: 'Die Einrichtung konnte nicht abgeschlossen werden.'
      });
    }
    }
  );

  app.get('/', async (_req, reply) => {
    const row = await app.db
      .selectFrom('app_settings')
      .select('setup_completed_at')
      .where('id', '=', 1)
      .executeTakeFirst();
    if (!row?.setup_completed_at) {
      return reply.redirect('/setup', 302);
    }
    return reply.redirect('/app', 302);
  });
}
