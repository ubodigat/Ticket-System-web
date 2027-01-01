/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// CSV-Import und -Export
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../../../domain/passwordHash.js';
import { requireAdmin } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher, computeBlindIndex, blindIndexCandidates } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { loadPasswordPolicy, generatePolicyPassword } from '../../../domain/passwordPolicy.js';
import { type UsersRouteDeps, loadContactDeks, encryptContactField, decryptContactFields, csvSafeCell, parseCsvLine, type UserHelpers } from './shared.js';

export const CSV_IMPORT_MAX_ROWS = 1000;

export function registerUserCsvRoutes(app: FastifyInstance, deps: UsersRouteDeps, helpers: UserHelpers): void {
  const { grantsPrivileges, hasAdminPermission } = helpers;

  // --- CSV-Import/-Export (nur Admin) ---

  // GET /api/v2/users/export.csv - nur Admin
  app.get('/api/v2/users/export.csv', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const rows = await app.db.selectFrom('users')
        .select(['id', 'username', 'name_enc', 'email_enc', 'role', 'department', 'phone', 'mobile', 'job_title', 'office_location', 'account_archived', 'locked_permanent', 'totp_enabled', 'created_at'])
        .orderBy('username', 'asc')
        .execute();
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
      const contactDeks = await loadContactDeks(app, deps.keyProvider);
      const header = ['username', 'name', 'email', 'role', 'department', 'phone', 'mobile', 'job_title', 'office_location', 'account_archived', 'locked_permanent', 'totp_enabled', 'created_at'];
      const lines = [header.map(csvSafeCell).join(',')];
      for (const row of rows) {
        const ctx = (fieldName: string) => ({
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'users', recordId: row.id, fieldName
        });
        const name = fieldCipher.decryptField(row.name_enc, nameDek, ctx('name'));
        const email = fieldCipher.decryptField(row.email_enc, emailDek, ctx('email'));
        const contact = decryptContactFields(row, contactDeks, deps);
        lines.push([
          row.username, name, email, row.role,
          row.department ?? '', contact.phone ?? '', contact.mobile ?? '', contact.job_title ?? '', contact.office_location ?? '',
          String(row.account_archived), String(row.locked_permanent), String(row.totp_enabled),
          new Date(row.created_at).toISOString()
        ].map(csvSafeCell).join(','));
      }
      // KEIN Passwort-Hash im Export -- Klartext-Passwörter gab es ohnehin nie serverseitig.
      return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="users-export.csv"').send(lines.join('\r\n'));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  const importRowSchema = z.object({
    username: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_.-]+$/u),
    name: z.string().trim().min(1).max(255),
    email: z.string().email().max(255),
    role: z.enum(['user', 'admin']).default('user'),
    // Optionale Spalten, leer bleibt leer -- fuer einen AD-Export, der diese Spalten nicht hat,
    // aendert sich am bisherigen Import-Verhalten dadurch nichts.
    department: z.string().trim().max(255).optional(),
    phone: z.string().trim().max(64).optional(),
    mobile: z.string().trim().max(64).optional(),
    job_title: z.string().trim().max(255).optional(),
    office_location: z.string().trim().max(255).optional()
  });

  // POST /api/v2/users/import.csv - nur Admin. Erwartet Spalten username,name,email,role.
  // Neue Benutzer bekommen ein zufälliges Einmal-Passwort (muss separat mitgeteilt/geändert
  // werden) -- es gibt keinen Import von Klartext-Passwörtern.
  // bodyLimit höher als der globale 2MB-Standard (N2 im Security-Audit): csv-Feld selbst ist
  // bis 5MB zulässig (siehe z.string().max unten).
  app.post('/api/v2/users/import.csv', { bodyLimit: 6 * 1024 * 1024 }, async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = z.object({ csv: z.string().min(1).max(5 * 1024 * 1024) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const rawLines = parsed.data.csv.split(/\r?\n/).filter(l => l.trim().length > 0);
      if (rawLines.length < 2) return reply.code(400).send({ error: 'empty_csv' });
      // Jede Zeile kostet eine Passwort-Berechnung: eine Datei darf den Server nicht minutenlang auslasten.
      if (rawLines.length > CSV_IMPORT_MAX_ROWS + 1) return reply.code(413).send({ error: 'too_many_rows', max: CSV_IMPORT_MAX_ROWS });
      const header = parseCsvLine(rawLines[0]!).map(h => h.trim().toLowerCase());
      const results: Array<{ username: string; status: string; temporaryPassword?: string }> = [];

      for (const line of rawLines.slice(1)) {
        const cells = parseCsvLine(line);
        const record = Object.create(null) as Record<string, string>;
        header.forEach((key, idx) => { record[key] = cells[idx] ?? ''; });

        const rowParsed = importRowSchema.safeParse(record);
        if (!rowParsed.success) {
          results.push({ username: record.username || '?', status: 'invalid' });
          continue;
        }
        if (grantsPrivileges(session, rowParsed.data.role, undefined)) {
          results.push({ username: rowParsed.data.username, status: 'privileged_account_superadmin_only' });
          continue;
        }
        const existing = await app.db.selectFrom('users').select('id').where('username', '=', rowParsed.data.username).executeTakeFirst();
        if (existing) {
          results.push({ username: rowParsed.data.username, status: 'skipped_exists' });
          continue;
        }

        const newId = randomUUID();
        const tempPassword = generatePolicyPassword(await loadPasswordPolicy(app.db));
        const password_hash = await hashPassword(tempPassword);
        const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
        const emailDek = await ensureDek(app.db, deps.keyProvider, 'users.email');
        const blindIndexDek = await ensureDek(app.db, deps.keyProvider, 'blind-index.users.email');
        const emailBlindIdx = computeBlindIndex(blindIndexDek.rawDek, rowParsed.data.email.trim().toLowerCase());
        if (await app.db.selectFrom('users').select('id').where('email_blind_idx', 'in', blindIndexCandidates(blindIndexDek, rowParsed.data.email.trim().toLowerCase())).executeTakeFirst()) {
          results.push({ username: rowParsed.data.username, status: 'skipped_email_exists' });
          continue;
        }
        const contactDeks = await loadContactDeks(app, deps.keyProvider);
        const ctx = (fieldName: string) => ({
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'users', recordId: newId, fieldName
        });
        await app.db.insertInto('users').values({
          id: newId,
          username: rowParsed.data.username,
          name_enc: fieldCipher.encryptField(rowParsed.data.name, nameDek, ctx('name')),
          email_enc: fieldCipher.encryptField(rowParsed.data.email, emailDek, ctx('email')),
          email_blind_idx: emailBlindIdx,
          password_hash,
          role: rowParsed.data.role,
          department: rowParsed.data.department || null,
          phone: rowParsed.data.phone ? encryptContactField(rowParsed.data.phone, contactDeks.phone, deps, newId, 'phone') : null,
          mobile: rowParsed.data.mobile ? encryptContactField(rowParsed.data.mobile, contactDeks.mobile, deps, newId, 'mobile') : null,
          job_title: rowParsed.data.job_title ? encryptContactField(rowParsed.data.job_title, contactDeks.jobTitle, deps, newId, 'job_title') : null,
          office_location: rowParsed.data.office_location ? encryptContactField(rowParsed.data.office_location, contactDeks.officeLocation, deps, newId, 'office_location') : null,
          account_archived: false,
          locked_permanent: false,
          totp_enabled: false,
          ldap_login_enabled: false,
          installation_id: deps.env.INSTALLATION_ID
        }).execute();
        results.push({ username: rowParsed.data.username, status: 'created', temporaryPassword: tempPassword });
      }
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'user.csv_import', target_type: 'user', target_id: null,
        detail_json: JSON.stringify({ created: results.filter(r => r.status === 'created').length, total: results.length })
      }).execute();
      return reply.send({ results });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
