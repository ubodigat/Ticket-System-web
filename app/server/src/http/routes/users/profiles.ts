/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Konten lesen: Liste, Verzeichnis, eigenes Profil, Kontaktkarte
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { avatarDescriptor } from '../../../domain/avatar.js';
import { decryptUserProfile } from '../../../domain/userProfile.js';
import { requireSession, requireAdmin } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher, blindIndexCandidates, type ResolvedDek } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { BOOLEAN_PERMISSIONS, loadContactVisibility } from '../../../domain/adminPermissions.js';
import { loadLocationIds } from '../../../domain/locations.js';
import { loadSecurityPolicy } from '../../../domain/securityPolicy.js';
import { type UsersRouteDeps, loadContactDeks, decryptContactFields, parseJsonObject, type UserHelpers } from './shared.js';

function safeUserProfileFields(app: FastifyInstance, deps: UsersRouteDeps, row: Record<string, any>, nameDek: ResolvedDek, emailDek: ResolvedDek): { name: string; email: string } {
  const ctx = (fieldName: string) => ({
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'users',
    recordId: row.id,
    fieldName
  });
  try {
    return {
      name: fieldCipher.decryptField(row.name_enc, nameDek, ctx('name')),
      email: fieldCipher.decryptField(row.email_enc, emailDek, ctx('email'))
    };
  } catch (err) {
    app.log.error({ err, userId: row.id }, 'Benutzerprofil konnte nicht entschluesselt werden');
    return { name: row.username, email: '' };
  }
}

// Einfache Levenshtein-Distanz, nur fuer "ähnlicher Name"-Hinweise bei der Benutzeranlage
// (check-similar) -- bricht frueh ab statt die volle DP-Tabelle zu berechnen, sobald eine
// Distanz > 2 feststeht, da hier nur "<= 2" interessiert (z.B. Tippfehler), kein exakter Wert.
function levenshteinWithinTwo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2) return false;
  if (a === b) return true;
  const m = a.length, n = b.length;
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      rowMin = Math.min(rowMin, curr[j]);
    }
    if (rowMin > 2) return false;
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n] <= 2;
}

export function registerUserProfileRoutes(app: FastifyInstance, deps: UsersRouteDeps, helpers: UserHelpers): void {
  const { hasAdminPermission, profileCipher } = helpers;

  // Korrelierte Unterabfragen für die aktuell laufende Abwesenheit (hoechstens eine Zeile mit
  // active=true pro Person, siehe POST /users/me/absence: eine laufende Abwesenheit wird immer
  // zuerst beendet, bevor eine neue beginnt). Fehlte bisher komplett in der API-Antwort --
  // AdminBoard.renderUserManager/Settings.renderAbsenceArea lasen deshalb immer "keine Abwesenheit",
  // selbst wenn in der Datenbank eine aktive Abwesenheit hinterlegt war.
  const absenceSelects = (eb: any) => [
    eb.selectFrom('user_absences').select('from_at')
      .whereRef('user_absences.user_id', '=', 'users.id').where('user_absences.active', '=', true)
      .where((filter: any) => filter.or([filter('user_absences.until_at', 'is', null), filter('user_absences.until_at', '>=', new Date())])).orderBy('user_absences.from_at', 'asc').limit(1).as('absence_from_at'),
    eb.selectFrom('user_absences').select('until_at')
      .whereRef('user_absences.user_id', '=', 'users.id').where('user_absences.active', '=', true)
      .where((filter: any) => filter.or([filter('user_absences.until_at', 'is', null), filter('user_absences.until_at', '>=', new Date())])).orderBy('user_absences.from_at', 'asc').limit(1).as('absence_until_at'),
    eb.selectFrom('user_absences').select('visible')
      .whereRef('user_absences.user_id', '=', 'users.id').where('user_absences.active', '=', true)
      .where((filter: any) => filter.or([filter('user_absences.until_at', 'is', null), filter('user_absences.until_at', '>=', new Date())])).orderBy('user_absences.from_at', 'asc').limit(1).as('absence_visible'),
    eb.selectFrom('user_absences')
      .leftJoin('users as su', 'su.id', 'user_absences.substitute_user_id')
      .select('su.username')
      .whereRef('user_absences.user_id', '=', 'users.id').where('user_absences.active', '=', true)
      .where((filter: any) => filter.or([filter('user_absences.until_at', 'is', null), filter('user_absences.until_at', '>=', new Date())])).orderBy('user_absences.from_at', 'asc').limit(1).as('absence_substitute_username')
  ];

  // Wandelt die vier absence_*-Rohspalten in das vom Frontend erwartete Objekt
  // { active, pending, substitute, visible, fromMs, untilMs } um (siehe
  // AdminBoard.absenceInfoText/renderUserManager, Settings.renderAbsenceArea). "pending" =
  // eine künftige Abwesenheit ist hinterlegt, aber ihr Beginn liegt noch in der Zukunft;
  // "active" = sie gilt bereits heute.
  // permissions_json haelt sowohl die vier "Verwaltung"-Schalter (canManageRequests/
  // canManageUsers/canViewLogs/canManage2FA, in der lokalen Version Top-Level-Felder auf dem
  // Benutzerobjekt) als auch die "Zusatzfunktionen" (permissions.textBlocks/reports/approvals/
  // recurring/kb) -- eine Spalte statt neun, aber nach aussen in exakt der Form, die die
  // Oberflaeche (AdminBoard/Settings) erwartet.
  function buildPermissionFields(permissionsJson: string | null) {
    const parsed = parseJsonObject(permissionsJson);
    const { canManageRequests, canManageUsers, canViewLogs, canManage2FA, ...rest } = parsed as Record<string, unknown>;
    // Nur bekannte Rechte nach aussen (Altlasten in permissions_json bleiben unsichtbar und fallen beim naechsten Speichern weg).
    const known = new Set<string>([...BOOLEAN_PERMISSIONS, 'kb']);
    return {
      canManageRequests: !!canManageRequests,
      canManageUsers: !!canManageUsers,
      canViewLogs: !!canViewLogs,
      canManage2FA: !!canManage2FA,
      permissions: Object.fromEntries(Object.entries(rest).filter(([key]) => known.has(key)))
    };
  }

  function buildNotificationPrefs(notifPrefsJson: string | null | undefined) {
    return parseJsonObject(notifPrefsJson);
  }

  // Kontaktkarte einer Person fuer Admins (Ticket > Name > "Kontaktdaten anzeigen"): nur die
  // Angaben, die Systemeinstellungen > Kontaktdaten fuer die ansehende Person freigeben.
  app.get('/api/v2/users/:id/contact-card', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const row = await app.db.selectFrom('users')
        .select(['id', 'username', 'name_enc', 'email_enc', 'role', 'avatar_preset', 'avatar_mime', 'avatar_updated_at', 'department', 'phone', 'mobile',
          'job_title', 'office_location', 'supervisor_user_id', 'account_archived', 'profile_enc'])
        .where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const visible = await loadContactVisibility(app.db, session);
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      const profile = safeUserProfileFields(app, deps, row, nameDek, emailDek);
      const contact = decryptContactFields(row as any, await loadContactDeks(app, deps.keyProvider), deps);
      const extra = decryptUserProfile(row.profile_enc, await profileCipher(row.id));
      const fields: Record<string, unknown> = {};
      const put = (key: string, value: unknown) => {
        const empty = value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)
          || (typeof value === 'object' && value !== null && !Array.isArray(value) && !Object.keys(value).length);
        if (visible.has(key as any) && !empty) fields[key] = value;
      };
      put('email', profile.email);
      put('phone', contact.phone);
      put('mobile', contact.mobile);
      put('department', row.department);
      put('jobTitle', contact.job_title);
      put('officeLocation', contact.office_location);
      put('building', extra.building);
      put('room', extra.room);
      put('employeeNumber', extra.employee_number);
      put('costCenter', extra.cost_center);
      put('entryDate', extra.entry_date);
      put('workTimes', extra.work_days);
      put('availability', extra.availability_note);
      if (visible.has('supervisor') && row.supervisor_user_id) {
        const supervisor = await app.db.selectFrom('users').select(['id', 'username', 'name_enc', 'email_enc']).where('id', '=', row.supervisor_user_id).executeTakeFirst();
        if (supervisor) put('supervisor', safeUserProfileFields(app, deps, supervisor, nameDek, emailDek).name || supervisor.username);
      }
      if (visible.has('groups')) {
        const ids = (await app.db.selectFrom('user_groups').select('group_id').where('user_id', '=', row.id).execute()).map(entry => entry.group_id);
        const groups = ids.length ? await app.db.selectFrom('groups').select('name').where('id', 'in', ids).execute() : [];
        put('groups', groups.map(group => group.name).sort((a, b) => a.localeCompare(b, 'de')));
      }
      return reply.send({
        user: {
          id: row.id, username: row.username, name: profile.name, role: row.role,
          avatar: avatarDescriptor(row), account_archived: !!row.account_archived, fields
        },
        visibleFields: [...visible]
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Gruppenmitgliedschaften je Person (user_id -> group_ids).
  async function loadGroupIds(): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    for (const row of await app.db.selectFrom('user_groups').select(['user_id', 'group_id']).execute()) {
      map.set(row.user_id, [...(map.get(row.user_id) ?? []), row.group_id]);
    }
    return map;
  }

  function buildAbsence(row: { absence_from_at?: Date | string | null; absence_until_at?: Date | string | null; absence_visible?: boolean | null; absence_substitute_username?: string | null }) {
    // Keine aktive Abwesenheitszeile für diese Person gefunden -- alle vier Unterabfragen
    // liefern dann NULL (absence_visible ist eine Boolean-Spalte, NULL heisst hier "keine Zeile",
    // nicht "false").
    if (row.absence_visible == null && row.absence_from_at == null && row.absence_until_at == null && row.absence_substitute_username == null) {
      return null;
    }
    const fromMs = row.absence_from_at ? new Date(row.absence_from_at).getTime() : null;
    const untilMs = row.absence_until_at ? new Date(row.absence_until_at).getTime() : null;
    const pending = !!fromMs && fromMs > Date.now();
    return {
      active: !pending,
      pending,
      substitute: row.absence_substitute_username ?? null,
      visible: !!row.absence_visible,
      fromMs,
      untilMs
    };
  }

  // GET /api/v2/users - Alle Benutzer (nur Admin)
  app.get('/api/v2/users', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers')) && !(await hasAdminPermission(session, 'canManage2FA'))) return reply.code(403).send({ error: 'forbidden' });
      const rows = await app.db.selectFrom('users')
        .select(eb => [
          'id', 'username', 'name_enc', 'email_enc', 'role', 'avatar_preset', 'avatar_mime', 'avatar_updated_at', 'department', 'phone', 'mobile', 'job_title', 'office_location', 'supervisor_user_id', 'account_archived', 'locked_permanent', 'locked_until', 'totp_enabled', 'created_at', 'permissions_json', 'notif_prefs_json', 'ldap_login_enabled', 'account_valid_until', 'profile_enc',
          ...absenceSelects(eb)
        ])
        .orderBy('created_at', 'asc')
        .execute();
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      const contactDeks = await loadContactDeks(app, deps.keyProvider);
      const groupIds = await loadGroupIds();
      const locationIds = await loadLocationIds(app.db);
      const profileDek = await ensureDek(app.db, deps.keyProvider, 'users.profile');
      const securityPolicy = await loadSecurityPolicy(app.db);
      const activeSince = Date.now() - securityPolicy.idleTimeoutMinutes * 60_000;
      const activeAppSessions = await app.db.selectFrom('sessions')
        .select(['user_id', 'user_agent', 'created_at', 'last_seen_at'])
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .where('user_agent', 'like', 'ubodigat-Ticket-App/%')
        .execute();
      const appSessionsByUser = new Map<string, { platform: string; last_seen_at: Date | null }[]>();
      for (const appSession of activeAppSessions) {
        if (new Date(appSession.last_seen_at ?? appSession.created_at).getTime() <= activeSince) continue;
        const platform = /^ubodigat-Ticket-App\/[^\s]+ \((Android|iOS)\)$/.exec(appSession.user_agent ?? '')?.[1];
        if (!platform) continue;
        const sessions = appSessionsByUser.get(appSession.user_id) ?? [];
        sessions.push({ platform, last_seen_at: appSession.last_seen_at });
        appSessionsByUser.set(appSession.user_id, sessions);
      }
      const users = rows.map(({ avatar_preset, avatar_mime, avatar_updated_at, profile_enc, ...row }) => {
        const profile = safeUserProfileFields(app, deps, row, nameDek, emailDek);
        return {
          ...row,
          profile: decryptUserProfile(profile_enc, { installationId: deps.env.INSTALLATION_ID, recordId: row.id, dek: profileDek }),
          group_ids: groupIds.get(row.id) ?? [],
          location_ids: locationIds.get(row.id) ?? [],
          mobile_sessions: appSessionsByUser.get(row.id) ?? [],
          avatar: avatarDescriptor({ avatar_preset, avatar_mime, avatar_updated_at }),
          name_enc: undefined,
          email_enc: undefined,
          permissions_json: undefined,
          notif_prefs_json: undefined,
          name: profile.name,
          email: profile.email,
          ...decryptContactFields(row as any, contactDeks, deps),
          notif_prefs: buildNotificationPrefs(row.notif_prefs_json),
          absence: buildAbsence(row as any),
          ...buildPermissionFields(row.permissions_json)
        };
      });
      return reply.send({ users });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/users/directory - schlankes Personenverzeichnis fuer alle angemeldeten Rollen.
  // Normale Benutzer brauchen Namen/IDs fuer Ticket-Ansichten, Benachrichtigungen und Auswahlfelder,
  // duerfen aber keine Admin-Felder wie Sperren, Rechte oder Audit-relevante Status sehen.
  app.get('/api/v2/users/directory', async (req, reply) => {
    try {
      const session = requireSession(req);
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const rows = await app.db.selectFrom('users')
        .select(['id', 'username', 'name_enc', 'email_enc', 'role', 'avatar_preset', 'avatar_mime', 'avatar_updated_at', 'department', 'phone', 'mobile', 'job_title', 'office_location', 'supervisor_user_id', 'account_archived'])
        .where('account_archived', '=', false)
        .orderBy('username', 'asc')
        .execute();
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      // Security-Audit R-16: normale Nutzer bekamen bisher Kontaktdaten (E-Mail, Telefon, Mobil,
      // Funktion, Standort, Vorgesetzte) ALLER aktiven Konten inklusive aller Admins -- ein
      // einzelnes kompromittiertes Nutzerkonto lieferte damit eine vollstaendige Liste fuer
      // Phishing/Social Engineering. Fuer die Rolle "user" reicht id/username/name (fuer
      // Erwaehnungen, Zuweisungsanzeige und Auswahlfelder, siehe js/todos.js/user-dash.js) --
      // Kontaktdaten nur noch fuer Admin-/Superadmin-Konten.
      if (!isAdmin) {
        // Ohne Rolle: normale Konten muessen nicht wissen, wer Admin ist (lohnende Phishing-Ziele).
        const users = rows.map(row => ({
          id: row.id,
          username: row.username,
          name: safeUserProfileFields(app, deps, row, nameDek, emailDek).name,
          avatar: avatarDescriptor(row),
          account_archived: row.account_archived
        }));
        return reply.send({ users });
      }
      const contactDeks = await loadContactDeks(app, deps.keyProvider);
      const groupIds = await loadGroupIds();
      const locationIds = await loadLocationIds(app.db);
      // Kontaktangaben nur so weit, wie Systemeinstellungen > Kontaktdaten sie freigeben.
      const visible = await loadContactVisibility(app.db, session);
      const users = rows.map(row => {
        const profile = safeUserProfileFields(app, deps, row, nameDek, emailDek);
        const contact = decryptContactFields(row, contactDeks, deps);
        const show = <T>(key: string, value: T) => (visible.has(key as any) ? value : null);
        return {
          id: row.id,
          username: row.username,
          name: profile.name,
          email: show('email', profile.email),
          role: row.role,
          group_ids: groupIds.get(row.id) ?? [],
          location_ids: locationIds.get(row.id) ?? [],
          avatar: avatarDescriptor(row),
          department: show('department', row.department),
          phone: show('phone', contact.phone),
          mobile: show('mobile', contact.mobile),
          job_title: show('jobTitle', contact.job_title),
          office_location: show('officeLocation', contact.office_location),
          supervisor_user_id: show('supervisor', row.supervisor_user_id),
          account_archived: row.account_archived
        };
      });
      return reply.send({ users });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/users/me - Eigenes Profil
  app.get('/api/v2/users/me', async (req, reply) => {
    try {
      const session = requireSession(req);
      const row = await app.db.selectFrom('users')
        .select(eb => [
          'id', 'username', 'name_enc', 'email_enc', 'role', 'avatar_preset', 'avatar_mime', 'avatar_updated_at', 'department', 'phone', 'mobile', 'job_title', 'office_location', 'supervisor_user_id', 'account_archived', 'locked_permanent', 'locked_until', 'totp_enabled', 'created_at', 'updated_at', 'permissions_json', 'notif_prefs_json', 'ldap_login_enabled', 'account_valid_until', 'profile_enc',
          ...absenceSelects(eb)
        ])
        .where('id', '=', session.uid)
        .executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      const contactDeks = await loadContactDeks(app, deps.keyProvider);
      const profile = safeUserProfileFields(app, deps, row, nameDek, emailDek);
      const { avatar_preset, avatar_mime, avatar_updated_at, profile_enc, ...ownRow } = row;
      const user = {
        ...ownRow,
        profile: decryptUserProfile(profile_enc, await profileCipher(row.id)),
        group_ids: (await loadGroupIds()).get(row.id) ?? [],
        location_ids: (await loadLocationIds(app.db)).get(row.id) ?? [],
        avatar: avatarDescriptor({ avatar_preset, avatar_mime, avatar_updated_at }),
        name_enc: undefined,
        email_enc: undefined,
        permissions_json: undefined,
        notif_prefs_json: undefined,
        name: profile.name,
        email: profile.email,
        ...decryptContactFields(row as any, contactDeks, deps),
        notif_prefs: buildNotificationPrefs(row.notif_prefs_json),
        absence: buildAbsence(row as any),
        ...buildPermissionFields(row.permissions_json)
      };
      return reply.send({ user });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/users/check-similar?name=...&email=... (nur Admin) -- Hinweis beim Anlegen
  // eines neuen Benutzers, ob bereits ein gleiches oder ähnliches Konto existiert. "exact" blockt
  // das Anlegen in der Oberfläche (E-Mail wird serverseitig ohnehin zusätzlich hart per
  // Blind-Index geprüft, siehe POST /users), "similar" ist nur ein Hinweis, kein Blocker.
  app.get('/api/v2/users/check-similar', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const query = z.object({ name: z.string().trim().max(255).default(''), email: z.string().trim().max(255).default('') }).safeParse(req.query);
      if (!query.success) return reply.code(400).send({ error: 'invalid_query' });
      const nameInput = query.data.name;
      const emailInput = query.data.email.toLowerCase();
      if (!nameInput && !emailInput) return reply.send({ exact: false, similar: [] });

      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      const blindIndexDek = await ensureDek(app.db, deps.keyProvider, 'blind-index.users.email');
      const emailCandidates = emailInput ? blindIndexCandidates(blindIndexDek, emailInput) : [];

      const rows = await app.db.selectFrom('users')
        .select(['id', 'username', 'name_enc', 'email_enc', 'email_blind_idx', 'account_archived'])
        .execute();

      const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
      const normalizedName = normalize(nameInput);
      let exact = false;
      const similar: Array<{ id: string; username: string; name: string; email: string; reason: string }> = [];

      for (const row of rows) {
        const profile = safeUserProfileFields(app, deps, row, nameDek, emailDek);
        const sameEmail = emailCandidates.includes(row.email_blind_idx);
        const sameName = normalizedName.length > 0 && normalize(profile.name) === normalizedName;
        if (sameEmail && sameName) { exact = true; similar.push({ id: row.id, username: row.username, name: profile.name, email: profile.email, reason: 'name_and_email' }); continue; }
        if (sameEmail) { similar.push({ id: row.id, username: row.username, name: profile.name, email: profile.email, reason: 'email' }); continue; }
        if (sameName) { similar.push({ id: row.id, username: row.username, name: profile.name, email: profile.email, reason: 'name' }); continue; }
        if (normalizedName.length > 2 && levenshteinWithinTwo(normalize(profile.name), normalizedName)) {
          similar.push({ id: row.id, username: row.username, name: profile.name, email: profile.email, reason: 'similar_name' });
        }
      }
      return reply.send({ exact, similar: similar.slice(0, 5) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
