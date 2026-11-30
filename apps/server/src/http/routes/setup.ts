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
import * as argon2 from 'argon2';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher, computeBlindIndex } from '../../crypto/fieldCrypto.js';
import { SETUP_HTML, SETUP_CSS, SETUP_JS } from '../assets/setupPage.js';
import { ADMIN_CODE_TTL_MS, enrollCodeHash, generateAdminEnrollCode } from '../../domain/mfaEnrollment.js';
import { SETUP_MFA_POLICY } from '../../domain/securityPolicy.js';
import { createWebBridge, normalizeCustomCertificate, submitWebAccessChange, webAccessSchema, webAccessStatus } from '../../domain/webAccess.js';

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
  // Erreichbarkeit, Ports, Office und Virenscan aus dem Setup-Assistenten (optional). Wird nach dem
  // Anlegen des Kontos an den Host-Dienst ops/host-web uebergeben, berechtigt durch das Setup-Token.
  webAccess: webAccessSchema.optional()
});

// Konstanter Vergleich des Setup-Tokens (kein Zeit-Orakel).
function setupTokenMatches(env: Env, provided: string | undefined): boolean {
  if (!env.SETUP_TOKEN) return env.NODE_ENV === 'development';
  const expected = Buffer.from(env.SETUP_TOKEN);
  const given = Buffer.from(provided ?? '');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
// Status der Umstellung aus dem Setup nur kurz nach der Einrichtung (danach: Systemeinstellungen).
const SETUP_WEB_STATUS_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface SetupRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

export function registerSetupRoutes(app: FastifyInstance, deps: SetupRouteDeps): void {
  const webBridge = createWebBridge(deps.env.WEB_BRIDGE_DIR);

  // Aktuelle Erreichbarkeit (Adressen des Servers, Ports, .local verfuegbar) und Fortschritt einer
  // Umstellung -- fuer den Setup-Assistenten, nur mit Setup-Token (Kopfzeile x-setup-token).
  app.get('/api/v1/setup/web-access-status', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = typeof req.headers['x-setup-token'] === 'string' ? req.headers['x-setup-token'] : undefined;
    if (!setupTokenMatches(deps.env, token)) return reply.code(403).send({ error: 'invalid_setup_token' });
    const row = await app.db.selectFrom('app_settings').select('setup_completed_at').where('id', '=', 1).executeTakeFirst();
    if (row?.setup_completed_at && Date.now() - new Date(row.setup_completed_at).getTime() > SETUP_WEB_STATUS_WINDOW_MS) {
      return reply.code(409).send({ error: 'setup_completed' });
    }
    return reply.header('cache-control', 'no-store').send(await webAccessStatus(webBridge, !!deps.env.WEB_BRIDGE_DIR));
  });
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
    return reply.send({ completed: Boolean(row?.setup_completed_at), tokenRequired: Boolean(deps.env.SETUP_TOKEN) });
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
        detail: parsed.error.issues.map(i => i.message).join('; ')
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
        detail: 'SETUP_TOKEN ist nicht gesetzt. In Produktion ist die Einrichtung aus Sicherheitsgründen ohne dieses Token gesperrt -- siehe ops/docker/.env bzw. install.sh.'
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
          detail: 'Das Setup-Token ist falsch oder fehlt. Es steht in der Konsolenausgabe von install.sh bzw. in ops/docker/.env.'
        });
      }
    }
    // Eigenes Zertifikat vor dem Anlegen des Kontos pruefen, damit ein Fehler nichts halb einrichtet.
    if (input.webAccess?.variant === 'dns-custom') {
      const checked = normalizeCustomCertificate(input.webAccess.certificate ?? '', input.webAccess.privateKey ?? '', input.webAccess.domain ?? '');
      if ('error' in checked) {
        return reply.code(400).send({ type: 'about:blank', title: 'Ungültiges Zertifikat', status: 400, detail: checked.error, error: checked.error });
      }
    }

    try {
      const mfaEnrollCode = generateAdminEnrollCode();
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
        const passwordHash = await argon2.hash(input.adminPassword, { type: argon2.argon2id });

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
            mfa_enroll_code_hash: enrollCodeHash(deps.env.COOKIE_SECRET, userId, mfaEnrollCode, 'admin'),
            mfa_enroll_code_expires_at: new Date(Date.now() + ADMIN_CODE_TTL_MS),
            installation_id: deps.env.INSTALLATION_ID
          })
          .execute();
        await trx.insertInto('user_groups').values({ user_id: userId, group_id: groupId }).execute();

        await trx
          .updateTable('app_settings')
          .set({
            company_name: input.companyName,
            portal_name: input.portalName,
            // Zwei-Faktor-Anmeldung ist fuer Admin-Konten von Anfang an Pflicht.
            config_json: JSON.stringify({ securityConfig: SETUP_MFA_POLICY }),
            setup_completed_at: new Date()
          })
          .where('id', '=', 1)
          .execute();

        return { alreadyCompleted: false as const };
      });

      if (result.alreadyCompleted) {
        return reply.code(409).send({
          type: 'about:blank',
          title: 'Bereits eingerichtet',
          status: 409,
          detail: 'Die Einrichtung wurde bereits abgeschlossen.'
        });
      }

      // Erreichbarkeit umstellen (berechtigt durch das eben gepruefte Setup-Token). Ein Fehler hier
      // macht die Einrichtung nicht rueckgaengig; die Oberflaeche zeigt ihn an.
      let webAccess: { url: string; confirmUrl: string } | { error: string } | undefined;
      if (input.webAccess) {
        try {
          webAccess = await submitWebAccessChange(webBridge, input.webAccess);
        } catch (error) {
          const message = (error as { message?: unknown })?.message;
          webAccess = { error: typeof message === 'string' && /^[a-z_]{1,40}$/.test(message) ? message : 'web_change_failed' };
        }
      }
      return reply.code(201).send({ success: true, mfaEnrollCode, ...(webAccess ? { webAccess } : {}) });
    } catch (err) {
      app.log.error({ err }, 'Einrichtung fehlgeschlagen');
      return reply.code(500).send({
        type: 'about:blank',
        title: 'Interner Fehler',
        status: 500,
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
