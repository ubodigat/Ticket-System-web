/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Konten anlegen, aendern, loeschen
import type { FastifyInstance } from 'fastify';
import { decryptUserProfile, encryptUserProfile, userProfileSchema } from '../../../domain/userProfile.js';
import { z } from 'zod';
import { optionalIdField, singleLine } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher, computeBlindIndex, blindIndexCandidates } from '../../../crypto/fieldCrypto.js';
import { queueMailIfConfigured } from '../../../mail/queue.js';
import { routeError } from '../routeError.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { isAccountExpired, isValidAccountDate } from '../../../domain/accountValidity.js';
import { hashPassword } from '../../../domain/passwordHash.js';
import { newPasswordFailures } from '../../../domain/passwordBlocklist.js';
import { SELF_SERVICE_PROFILE_KEYS, userPermissionsSchema } from '../../../domain/adminPermissions.js';
import { locationIdsExist, replaceUserLocations } from '../../../domain/locations.js';
import { type UsersRouteDeps, loadContactDeks, encryptContactField, parseJsonObject, type UserHelpers } from './shared.js';
import { bilingual, localize, userLanguage } from '../../../domain/userLanguage.js';
import { revokeUserMobileDevices } from '../../../domain/mobileDevices.js';

// Granulare Zusatzrechte fuer Admin-Konten: Katalog mit Oberbegriffen in domain/adminPermissions.ts.

const createUserSchema = z.object({
  account_valid_until: z.string().max(40).refine(isValidAccountDate, 'invalid_date').nullable().optional(),
  username: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_.-]+$/u, 'Nur Buchstaben, Zahlen, _, ., - erlaubt'),
  // Security-Audit N4: einheitlich 14 Zeichen wie beim Setup-Assistenten (setup.ts) -- vorher
  // galten für Admin-angelegte Konten/Passwortänderungen abweichend nur 12 Zeichen.
  password: z.string().min(14).max(512),
  name: singleLine(255).min(1),
  email: z.string().email().max(255),
  role: z.enum(['user', 'admin', 'superadmin']),
  // Gruppenzugehoerigkeiten (beliebig viele, siehe Tabelle user_groups).
  group_ids: z.array(z.string().trim().min(1).max(36)).max(100).optional(),
  // Standorte (beliebig viele, siehe Tabelle user_locations).
  location_ids: z.array(z.string().trim().min(1).max(36)).max(100).optional(),
  department: z.string().trim().max(255).nullable().optional(),
  // Weitere, typischerweise aus einem AD synchronisierbare Kontakt-/Organisationsfelder
  // (telephoneNumber/mobile/title/physicalDeliveryOfficeName) -- gleiches Muster wie department:
  // Klartext, keine Pflichtfelder.
  phone: z.string().trim().max(64).nullable().optional(),
  mobile: z.string().trim().max(64).nullable().optional(),
  job_title: z.string().trim().max(255).nullable().optional(),
  office_location: z.string().trim().max(255).nullable().optional(),
  supervisor_user_id: optionalIdField.nullable().optional(),
  permissions: userPermissionsSchema.optional(),
  // Security-Audit N7: LDAP-Login ist Opt-in je Konto, Standard false (siehe migration 0033).
  ldap_login_enabled: z.boolean().optional(),
  // Weitere Angaben inkl. Arbeitstage/-zeiten (domain/userProfile.ts).
  profile: userProfileSchema.optional()
});

const updateUserSchema = z.object({
  account_valid_until: z.string().max(40).refine(isValidAccountDate, 'invalid_date').nullable().optional(),
  name: singleLine(255).min(1).optional(),
  email: z.string().email().max(255).optional(),
  role: z.enum(['user', 'admin']).optional(),
  // Gruppenzugehoerigkeiten (beliebig viele, siehe Tabelle user_groups).
  group_ids: z.array(z.string().trim().min(1).max(36)).max(100).optional(),
  // Standorte (beliebig viele, siehe Tabelle user_locations).
  location_ids: z.array(z.string().trim().min(1).max(36)).max(100).optional(),
  // Freitext-Einrichtung/Abteilung (nicht zu verwechseln mit group_ids, der
  // Gruppenzugehörigkeit) -- die UI-seitige Sichtbarkeit beim Selbst-Bearbeiten regelt
  // accountConfig.editable.department (Systemeinstellungen), nicht diese Schema-Prüfung hier;
  // dasselbe Muster wie bei name/email oben.
  department: z.string().trim().max(255).nullable().optional(),
  phone: z.string().trim().max(64).nullable().optional(),
  mobile: z.string().trim().max(64).nullable().optional(),
  job_title: z.string().trim().max(255).nullable().optional(),
  office_location: z.string().trim().max(255).nullable().optional(),
  supervisor_user_id: optionalIdField.nullable().optional(),
  account_archived: z.boolean().optional(),
  locked_permanent: z.boolean().optional(),
  // Security-Audit N7: LDAP-Login ist Opt-in je Konto, nur eine Superadmin-Person darf es
  // umschalten (siehe PATCH-Handler unten).
  ldap_login_enabled: z.boolean().optional(),
  permissions: userPermissionsSchema.optional(),
  profile: userProfileSchema.optional(),
  notif_prefs: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.object({
    app: z.boolean().optional(),
    email: z.boolean().optional(),
    mobile: z.boolean().optional()
  })).refine(value => Object.keys(value).length <= 100, 'too_many_entries').optional()
});

const deleteUserQuerySchema = z.object({
  tickets: z.enum(['archive', 'delete']).default('archive')
});

export function registerUserAccountRoutes(app: FastifyInstance, deps: UsersRouteDeps, helpers: UserHelpers): void {
  const { grantsPrivileges, hasAdminPermission, profileCipher } = helpers;

  async function loadAccountSelfServiceFields(): Promise<Set<string>> {
    const row = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
    const config = parseJsonObject(row?.config_json);
    const fields = Array.isArray(config.accountSelfServiceFields)
      ? config.accountSelfServiceFields.filter(item => typeof item === 'string')
      : ['name', 'email'];
    return new Set(fields);
  }

  async function groupIdsExist(ids: string[]): Promise<boolean> {
    const unique = [...new Set(ids)];
    if (!unique.length) return true;
    return (await app.db.selectFrom('groups').select('id').where('id', 'in', unique).execute()).length === unique.length;
  }

  async function replaceUserGroups(userId: string, ids: string[]): Promise<void> {
    const unique = [...new Set(ids)];
    await app.db.transaction().execute(async trx => {
      await trx.deleteFrom('user_groups').where('user_id', '=', userId).execute();
      if (unique.length) await trx.insertInto('user_groups').values(unique.map(group_id => ({ user_id: userId, group_id }))).execute();
    });
  }

  // Security-Audit M-6: ohne diese Prüfung kann der letzte aktive Superadmin sich selbst (oder
  // ein anderer Superadmin ihn) zum Admin herabstufen, sperren oder archivieren -- danach gäbe
  // es kein Konto mehr, das Systemeinstellungen/Superadmin-only-Aktionen ausführen kann.
  async function assertNotLastSuperadmin(targetId: string): Promise<void> {
    const row = await app.db.selectFrom('users')
      .select(eb => eb.fn.countAll<string>().as('n'))
      .where('role', '=', 'superadmin')
      .where('id', '!=', targetId)
      .where('account_archived', '=', false)
      .where('locked_permanent', '=', false)
      .where('account_valid_until', 'is', null)
      .executeTakeFirstOrThrow();
    if (Number(row.n) === 0) throw { statusCode: 409, message: 'last_superadmin' };
  }

  // POST /api/v2/users - Benutzer erstellen (nur Admin)
  app.post('/api/v2/users', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });
      if (grantsPrivileges(session, parsed.data.role, parsed.data.permissions)) return reply.code(403).send({ error: 'privileged_account_superadmin_only' });
      const failures = await newPasswordFailures(app.db, parsed.data.password, [parsed.data.username, parsed.data.name, parsed.data.email]);
      if (failures.length) return reply.code(400).send({ error: 'password_policy_failed', requirements: failures });

      // Doppelten Benutzernamen verhindern
      const existing = await app.db.selectFrom('users').select('id').where('username', '=', parsed.data.username).executeTakeFirst();
      if (existing) return reply.code(409).send({ error: 'username_taken' });

      const password_hash = await hashPassword(parsed.data.password);
      const newId = randomUUID();

      // Name/E-Mail serverseitig AES-256-GCM-verschlüsselt, kanonisches AAD wie im Setup-Wizard
      // (app/server/src/http/routes/setup.ts) -- NICHT Klartext in den *_enc-Spalten ablegen.
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      const blindIndexDek = await ensureDek(app.db, deps.keyProvider, 'blind-index.users.email');
      const baseCtx = {
        installationId: deps.env.INSTALLATION_ID,
        tableName: 'users',
        recordId: newId
      };
      const name_enc = fieldCipher.encryptField(parsed.data.name, nameDek, { ...baseCtx, fieldName: 'name' });
      const email_enc = fieldCipher.encryptField(parsed.data.email, emailDek, { ...baseCtx, fieldName: 'email' });
      const email_blind_idx = computeBlindIndex(blindIndexDek.rawDek, parsed.data.email.trim().toLowerCase());

      // E-Mail-Adresse muss eindeutig sein -- der Blind-Index macht einen Gleichheitsvergleich
      // moeglich, ohne die E-Mail dafuer im Klartext suchen zu muessen (siehe computeBlindIndex).
      // Zwei Konten mit derselben Adresse ergeben operativ keinen Sinn und waeren beim Login per
      // "Passwort vergessen"/Benachrichtigungen nicht eindeutig zuordenbar.
      const emailTaken = await app.db.selectFrom('users').select('id')
        .where('email_blind_idx', 'in', blindIndexCandidates(blindIndexDek, parsed.data.email.trim().toLowerCase())).executeTakeFirst();
      if (emailTaken) return reply.code(409).send({ error: 'email_taken' });

      // Security-Audit N10: Kontaktfelder jetzt verschlüsselt wie name/email.
      const contactDeks = await loadContactDeks(app, deps.keyProvider);
      const phone_enc = parsed.data.phone ? encryptContactField(parsed.data.phone, contactDeks.phone, deps, newId, 'phone') : null;
      const mobile_enc = parsed.data.mobile ? encryptContactField(parsed.data.mobile, contactDeks.mobile, deps, newId, 'mobile') : null;
      const job_title_enc = parsed.data.job_title ? encryptContactField(parsed.data.job_title, contactDeks.jobTitle, deps, newId, 'job_title') : null;
      const office_location_enc = parsed.data.office_location ? encryptContactField(parsed.data.office_location, contactDeks.officeLocation, deps, newId, 'office_location') : null;

      if (parsed.data.group_ids && !(await groupIdsExist(parsed.data.group_ids))) return reply.code(400).send({ error: 'invalid_group' });
      if (parsed.data.location_ids && !(await locationIdsExist(app.db, parsed.data.location_ids))) return reply.code(400).send({ error: 'invalid_location' });

      await app.db.insertInto('users').values({
        id: newId,
        username: parsed.data.username,
        name_enc,
        email_enc,
        email_blind_idx,
        password_hash,
        role: parsed.data.role,
        department: parsed.data.department ?? null,
        phone: phone_enc,
        mobile: mobile_enc,
        job_title: job_title_enc,
        office_location: office_location_enc,
        profile_enc: encryptUserProfile(parsed.data.profile, await profileCipher(newId)),
        supervisor_user_id: parsed.data.supervisor_user_id ?? null,
        // Zusatzrechte gibt es nur fuer Admin-Konten (und nur ein Superadmin kommt bis hierher damit).
        permissions_json: parsed.data.permissions && parsed.data.role === 'admin' ? JSON.stringify(parsed.data.permissions) : null,
        account_archived: false,
        account_valid_until: parsed.data.account_valid_until ?? null,
        locked_permanent: false,
        totp_enabled: false,
        // Security-Audit N7: nur eine Superadmin-Person darf LDAP-Login direkt beim Anlegen
        // freischalten; für Superadmin-Zielkonten bleibt es ohnehin immer deaktiviert (auth.ts
        // schließt sie unabhängig davon vom LDAP-Fallback aus).
        ldap_login_enabled: parsed.data.ldap_login_enabled === true && session.role === 'superadmin' && parsed.data.role !== 'superadmin',
        installation_id: deps.env.INSTALLATION_ID
      }).execute();
      if (parsed.data.group_ids?.length) await replaceUserGroups(newId, parsed.data.group_ids);
      if (parsed.data.location_ids?.length) await replaceUserLocations(app.db, newId, parsed.data.location_ids);

      // Global Audit-Log
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(),
        actor_user_id: session.uid,
        actor_username: session.username,
        action: 'user.created',
        target_type: 'user',
        target_id: newId,
        detail_json: JSON.stringify({ username: parsed.data.username, role: parsed.data.role })
      }).execute();

      return reply.code(201).send({ id: newId, username: parsed.data.username });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/users/:id - Benutzer aktualisieren (nur Admin, oder User für sich selbst)
  app.patch('/api/v2/users/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const canManageUsers = isAdmin ? await hasAdminPermission(session, 'canManageUsers') : false;

      // User kann nur sich selbst ändern (nur Name/Email), Admin kann alles
      if (!canManageUsers && session.uid !== id) return reply.code(403).send({ error: 'forbidden' });

      const parsed = updateUserSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      if (!canManageUsers) {
        const allowedFields = await loadAccountSelfServiceFields();
        if (parsed.data.name !== undefined && !allowedFields.has('name')) return reply.code(403).send({ error: 'field_not_editable', field: 'name' });
        if (parsed.data.email !== undefined && !allowedFields.has('email')) return reply.code(403).send({ error: 'field_not_editable', field: 'email' });
        if (parsed.data.department !== undefined && !allowedFields.has('department')) return reply.code(403).send({ error: 'field_not_editable', field: 'department' });
        if (parsed.data.phone !== undefined && !allowedFields.has('phone')) return reply.code(403).send({ error: 'field_not_editable', field: 'phone' });
        if (parsed.data.mobile !== undefined && !allowedFields.has('mobile')) return reply.code(403).send({ error: 'field_not_editable', field: 'mobile' });
        if (parsed.data.job_title !== undefined && !allowedFields.has('jobTitle')) return reply.code(403).send({ error: 'field_not_editable', field: 'job_title' });
        if (parsed.data.office_location !== undefined && !allowedFields.has('officeLocation')) return reply.code(403).send({ error: 'field_not_editable', field: 'office_location' });
        if (
          parsed.data.role !== undefined ||
          parsed.data.group_ids !== undefined ||
          parsed.data.location_ids !== undefined ||
          parsed.data.supervisor_user_id !== undefined ||
          parsed.data.account_archived !== undefined ||
          parsed.data.locked_permanent !== undefined ||
          parsed.data.account_valid_until !== undefined ||
          parsed.data.permissions !== undefined
        ) {
          return reply.code(403).send({ error: 'forbidden' });
        }
        // Weitere Angaben (Gebaeude, Raum, Arbeitszeiten ...): nur freigegebene Teile aendern, der
        // Rest bleibt wie gespeichert -- auch wenn die Oberflaeche das ganze Profil mitschickt.
        if (parsed.data.profile !== undefined) {
          const current = await app.db.selectFrom('users').select('profile_enc').where('id', '=', id).executeTakeFirst();
          const stored = decryptUserProfile(current?.profile_enc, await profileCipher(id)) as Record<string, unknown>;
          const incoming = parsed.data.profile as Record<string, unknown>;
          const merged: Record<string, unknown> = { ...stored };
          for (const [profileKey, field] of Object.entries(SELF_SERVICE_PROFILE_KEYS)) {
            const before = JSON.stringify(stored[profileKey] ?? null);
            const after = JSON.stringify(incoming[profileKey] ?? null);
            if (before === after) continue;
            if (!allowedFields.has(field)) return reply.code(403).send({ error: 'field_not_editable', field: profileKey });
            if (incoming[profileKey] === undefined) delete merged[profileKey]; else merged[profileKey] = incoming[profileKey];
          }
          parsed.data.profile = merged as typeof parsed.data.profile;
        }
      }

      if (parsed.data.group_ids !== undefined && !(await groupIdsExist(parsed.data.group_ids))) return reply.code(400).send({ error: 'invalid_group' });
      if (parsed.data.location_ids !== undefined && !(await locationIdsExist(app.db, parsed.data.location_ids))) return reply.code(400).send({ error: 'invalid_location' });
      const updates: Record<string, unknown> = { updated_at: mysqlTimestamp() };
      let previousEmail: string | null = null;
      if (parsed.data.name !== undefined) {
        const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
        updates.name_enc = fieldCipher.encryptField(parsed.data.name, nameDek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'users',
          recordId: id,
          fieldName: 'name'
        });
      }
      if (parsed.data.email !== undefined) {
        const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
        const blindIndexDek = await ensureDek(app.db, deps.keyProvider, 'blind-index.users.email');
        updates.email_enc = fieldCipher.encryptField(parsed.data.email, emailDek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'users',
          recordId: id,
          fieldName: 'email'
        });
        updates.email_blind_idx = computeBlindIndex(blindIndexDek.rawDek, parsed.data.email.trim().toLowerCase());
        const emailTaken = await app.db.selectFrom('users').select('id')
          .where('email_blind_idx', 'in', blindIndexCandidates(blindIndexDek, parsed.data.email.trim().toLowerCase())).where('id', '!=', id).executeTakeFirst();
        if (emailTaken) return reply.code(409).send({ error: 'email_taken' });
        const current = await app.db.selectFrom('users').select('email_enc').where('id', '=', id).executeTakeFirst();
        if (current?.email_enc) {
          try {
            const previous = fieldCipher.decryptField(current.email_enc, emailDek, {
              installationId: deps.env.INSTALLATION_ID,
              tableName: 'users', recordId: id, fieldName: 'email'
            });
            if (previous.trim().toLowerCase() !== parsed.data.email.trim().toLowerCase()) previousEmail = previous;
          } catch (err) {
            app.log.error({ err, userId: id }, 'Bisherige E-Mail-Adresse nicht lesbar');
          }
        }
      }
      // department ist Klartext (kein personenbezogenes Pflichtfeld wie Name/E-Mail, keine
      // Verschlüsselung dafür vorgesehen) -- gleiche Selbst-/Admin-Berechtigung wie Name/E-Mail.
      if (parsed.data.department !== undefined) updates.department = parsed.data.department;
      // Security-Audit N10: Kontaktfelder jetzt verschlüsselt wie name/email.
      if (parsed.data.phone !== undefined || parsed.data.mobile !== undefined || parsed.data.job_title !== undefined || parsed.data.office_location !== undefined) {
        const contactDeks = await loadContactDeks(app, deps.keyProvider);
        if (parsed.data.phone !== undefined) updates.phone = parsed.data.phone ? encryptContactField(parsed.data.phone, contactDeks.phone, deps, id, 'phone') : null;
        if (parsed.data.mobile !== undefined) updates.mobile = parsed.data.mobile ? encryptContactField(parsed.data.mobile, contactDeks.mobile, deps, id, 'mobile') : null;
        if (parsed.data.job_title !== undefined) updates.job_title = parsed.data.job_title ? encryptContactField(parsed.data.job_title, contactDeks.jobTitle, deps, id, 'job_title') : null;
        if (parsed.data.office_location !== undefined) updates.office_location = parsed.data.office_location ? encryptContactField(parsed.data.office_location, contactDeks.officeLocation, deps, id, 'office_location') : null;
      }
      if (parsed.data.notif_prefs !== undefined) updates.notif_prefs_json = JSON.stringify(parsed.data.notif_prefs);
      if (parsed.data.profile !== undefined) updates.profile_enc = encryptUserProfile(parsed.data.profile, await profileCipher(id));

      // Nur Admin darf Rolle, Gruppe, Vorgesetzte Person, Archivierung und Sperrung ändern
      if (canManageUsers) {
        const target = await app.db.selectFrom('users').select(['role', 'account_valid_until', 'account_archived']).where('id', '=', id).executeTakeFirst();
        if (!target) return reply.code(404).send({ error: 'not_found' });
        // Security-Audit M-3: ein Admin mit nur "Benutzerverwaltung" darf kein fremdes
        // Admin-Konto (Rolle, Gruppe, Vorgesetzte, Sperre, Archivierung) verändern -- nur
        // Superadmin darf das. Die eigene Person bleibt ausgenommen (sonst könnte sich ein Admin
        // nicht einmal die eigene Abteilung/Gruppe setzen); Rolle self === 'superadmin' ist
        // durch updateUserSchema (nur 'user'|'admin' erlaubt) bereits ausgeschlossen (B1).
        if (target && id !== session.uid && (target.role === 'admin' || target.role === 'superadmin') && session.role !== 'superadmin') {
          return reply.code(403).send({ error: 'forbidden' });
        }
        // Befoerdern ist Superadmins vorbehalten (Review 11/2026, Punkt 1).
        if (parsed.data.role !== undefined && parsed.data.role !== target.role && grantsPrivileges(session, parsed.data.role, undefined)) {
          return reply.code(403).send({ error: 'privileged_account_superadmin_only' });
        }
        // Security-Audit M-6: letzten aktiven Superadmin vor Herabstufung, Sperre und
        // Archivierung schützen (unabhängig davon, ob die Person sich selbst betrifft oder ein
        // anderer Superadmin die Änderung vornimmt).
        if (target?.role === 'superadmin') {
          // updateUserSchema erlaubt für "role" ohnehin nur 'user'|'admin' (nie 'superadmin',
          // siehe B1) -- jede gesetzte Rolle hier ist für ein Superadmin-Ziel also eine Herabstufung.
          const demotes = parsed.data.role !== undefined;
          const archives = parsed.data.account_archived === true;
          const locks = parsed.data.locked_permanent === true;
          const expires = parsed.data.account_valid_until != null;
          if (demotes || archives || locks || expires) await assertNotLastSuperadmin(id);
        }
        // Security-Audit R-53: Die Ausnahme fuer die eigene Person darf nicht fuer Gruppen gelten -- sonst traegt sich
        // ein Admin mit "Benutzerverwaltung" selbst in jede Gruppe ein, etwa "Personal", und sieht deren Tickets.
        if (parsed.data.group_ids !== undefined && session.role !== 'superadmin'
          && (target.role === 'admin' || target.role === 'superadmin')) {
          return reply.code(403).send({ error: 'privileged_account_superadmin_only' });
        }
        if (parsed.data.role !== undefined) updates.role = parsed.data.role;
        if (parsed.data.supervisor_user_id !== undefined) updates.supervisor_user_id = parsed.data.supervisor_user_id;
        if (parsed.data.account_archived !== undefined) {
          updates.account_archived = parsed.data.account_archived;
          // Beginn der Aufbewahrungsfrist; erneutes Speichern eines archivierten Kontos verlaengert sie nicht.
          if (parsed.data.account_archived !== !!target?.account_archived) updates.account_archived_at = parsed.data.account_archived ? mysqlTimestamp() : null;
        }
        if (parsed.data.locked_permanent !== undefined) updates.locked_permanent = parsed.data.locked_permanent;
        // Security-Audit R-57: Sperre und Archivierung beenden auch Sitzungen und gebundene Geraete, wie beim
        // Kontoablauf. Vorher lebten beide weiter und galten nach dem Entsperren wieder -- nach einem Handyverlust
        // haette das Geraet also erneut Zugang gehabt.
        if (parsed.data.locked_permanent === true || parsed.data.account_archived === true) {
          await app.db.updateTable('sessions').set({ revoked_at: mysqlTimestamp() }).where('user_id', '=', id).execute();
          await revokeUserMobileDevices(app.db, id);
        }
        if (parsed.data.account_valid_until !== undefined) {
          updates.account_valid_until = parsed.data.account_valid_until;
          if (isAccountExpired(target.account_valid_until) || isAccountExpired(parsed.data.account_valid_until)) {
            await app.db.updateTable('sessions').set({ revoked_at: mysqlTimestamp() }).where('user_id', '=', id).execute();
            await revokeUserMobileDevices(app.db, id);
          }
        }
        // Zusatzrechte für andere Admin-Konten zu vergeben ist selbst ein privilegierter Vorgang
        // -- nur Superadmin darf das (gleiche Einschränkung wie im Editor, "ue-man-box" war dort
        // immer nur für isSuper sichtbar).
        if (parsed.data.permissions !== undefined && session.role === 'superadmin') {
          updates.permissions_json = JSON.stringify(parsed.data.permissions);
        }
        // Security-Audit N7: LDAP-Login-Freischaltung ist ebenfalls ein privilegierter Vorgang
        // (erweitert die Angriffsfläche des Kontos um ein externes Verzeichnis) -- nur Superadmin.
        if (parsed.data.ldap_login_enabled !== undefined && session.role === 'superadmin') {
          updates.ldap_login_enabled = parsed.data.ldap_login_enabled;
        }
      }

      // Security-Audit R-56: Wer wann welches Recht bekam, muss belegbar sein. "PATCH /users/:id, Status 200" im
      // Zugriffsprotokoll genuegt dafuer nicht -- es wird kuerzer aufbewahrt und nennt die Aenderung nicht.
      const privilegeChanges: Record<string, unknown> = {};
      if (canManageUsers) {
        const before = await app.db.selectFrom('users').select(['permissions_json', 'ldap_login_enabled']).where('id', '=', id).executeTakeFirst();
        if (updates.permissions_json !== undefined && updates.permissions_json !== (before?.permissions_json ?? null)) {
          privilegeChanges.permissions = { from: before?.permissions_json ?? null, to: updates.permissions_json };
        }
        if (updates.ldap_login_enabled !== undefined && !!updates.ldap_login_enabled !== !!before?.ldap_login_enabled) {
          privilegeChanges.ldap_login_enabled = { from: !!before?.ldap_login_enabled, to: !!updates.ldap_login_enabled };
        }
        if (parsed.data.group_ids !== undefined) {
          const previousGroups = (await app.db.selectFrom('user_groups').select('group_id').where('user_id', '=', id).execute()).map(row => row.group_id);
          if (JSON.stringify([...previousGroups].sort()) !== JSON.stringify([...parsed.data.group_ids].sort())) {
            privilegeChanges.groups = { from: previousGroups.slice(0, 100), to: parsed.data.group_ids.slice(0, 100) };
          }
        }
      }
      await app.db.updateTable('users').set(updates).where('id', '=', id).execute();
      if (Object.keys(privilegeChanges).length) {
        await app.db.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
          action: 'user.privileges_changed', target_type: 'user', target_id: id, detail_json: JSON.stringify(privilegeChanges)
        }).execute();
      }
      if (canManageUsers && parsed.data.group_ids !== undefined) await replaceUserGroups(id, parsed.data.group_ids);
      if (canManageUsers && parsed.data.location_ids !== undefined) await replaceUserLocations(app.db, id, parsed.data.location_ids);

      if (previousEmail) {
        await app.db.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
          action: 'user.email_changed', target_type: 'user', target_id: id, detail_json: null
        }).execute();
        // An die BISHERIGE Adresse: eine uebernommene Sitzung soll die Adresse nicht unbemerkt umleiten koennen.
        const lang = await userLanguage({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, id);
        await queueMailIfConfigured({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, previousEmail,
          localize(bilingual('E-Mail-Adresse geändert', 'Email address changed'), lang),
          localize(bilingual('Die E-Mail-Adresse deines Kontos wurde geändert. Warst du das nicht, melde dich sofort beim Support.',
            'The email address of your account was changed. If this was not you, contact support immediately.'), lang))
          .catch(err => app.log.error({ err }, 'Hinweis-Mail (email_changed) nicht eingereiht'));
      }

      if (canManageUsers && (parsed.data.role !== undefined || parsed.data.account_archived !== undefined || parsed.data.locked_permanent !== undefined || parsed.data.account_valid_until !== undefined)) {
        await app.db.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
          action: 'user.updated', target_type: 'user', target_id: id,
          detail_json: JSON.stringify({
            role: parsed.data.role, account_archived: parsed.data.account_archived, locked_permanent: parsed.data.locked_permanent,
            account_valid_until: parsed.data.account_valid_until
          })
        }).execute();
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // DELETE /api/v2/users/:id (nur Admin) - Tickets der Person werden je nach Wunsch archiviert
  // oder gelöscht; die Person selbst kann sich nicht selbst löschen.
  app.delete('/api/v2/users/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      if (id === session.uid) return reply.code(400).send({ error: 'cannot_delete_self' });

      const target = await app.db.selectFrom('users').select(['username', 'role']).where('id', '=', id).executeTakeFirst();
      if (!target) return reply.code(404).send({ error: 'not_found' });
      // Security-Audit M-3: auch das Löschen eines fremden Admin-Kontos ist nur Superadmins
      // vorbehalten, nicht nur bei Superadmin-Zielen.
      if ((target.role === 'admin' || target.role === 'superadmin') && session.role !== 'superadmin') {
        return reply.code(403).send({ error: 'forbidden' });
      }
      if (target.role === 'superadmin') await assertNotLastSuperadmin(id);

      const parsed = deleteUserQuerySchema.safeParse(req.query);
      const ticketDisposition = parsed.success ? parsed.data.tickets : 'archive';
      if (ticketDisposition === 'delete') {
        const activeTimer = await app.db.selectFrom('ticket_work_timers').innerJoin('tickets', 'tickets.id', 'ticket_work_timers.ticket_id')
          .select('ticket_work_timers.id').where('tickets.created_by_user_id', '=', id).executeTakeFirst();
        if (activeTimer) return reply.code(409).send({ error: 'finish_ticket_work_timers_before_deleting_tickets' });
        await app.db.deleteFrom('tickets').where('created_by_user_id', '=', id).execute();
      } else {
        await app.db.updateTable('tickets').set({ archived_at: mysqlTimestamp() })
          .where('created_by_user_id', '=', id).where('archived_at', 'is', null).execute();
      }

      await app.db.deleteFrom('users').where('id', '=', id).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'user.deleted', target_type: 'user', target_id: id,
        detail_json: JSON.stringify({ username: target.username, tickets: ticketDisposition })
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
