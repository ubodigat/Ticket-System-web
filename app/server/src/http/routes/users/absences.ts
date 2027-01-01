/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Abwesenheit und Vertretung
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { optionalIdField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { loadTicketScope, scopeAllowsTicket } from '../../../domain/ticketAccess.js';
import { routeError } from '../routeError.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { isAccountExpired } from '../../../domain/accountValidity.js';

const setAbsenceSchema = z.object({
  active: z.boolean(),
  append: z.boolean().default(false),
  from_at: z.string().datetime().nullable().optional(),
  until_at: z.string().datetime().nullable().optional(),
  substitute_user_id: optionalIdField.nullable().optional(),
  visible: z.boolean().default(false)
});

export function registerAbsenceRoutes(app: FastifyInstance): void {
  // --- Abwesenheit & Vertretung (nur Admin/Superadmin, wie im Altsystem) ---

  // Gemeinsame Logik für Self-Service- (/users/me/absence) und Admin-Endpunkt
  // (/users/:id/absence) -- vorher nur als Self-Service vorhanden; AdminBoard.setAbsence im
  // Frontend (aufgerufen aus der Benutzerverwaltung heraus, um ANDERE Personen abwesend zu
  // melden) rief diesen Endpunkt nie auf, sondern mutierte nur ein lokales JS-Objekt und
  // "speicherte" es über Store.saveUsers, das das absence-Feld gar nicht kennt -- Abwesenheiten
  // für andere Personen wurden dadurch nie tatsächlich in der Datenbank gespeichert.
  async function applyUserAbsence(targetUserId: string, actor: { uid: string; username: string }, data: z.infer<typeof setAbsenceSchema>) {
    return app.db.transaction().execute(async db => {
    await db.selectFrom('users').select('id').where('id', '=', targetUserId).forUpdate().executeTakeFirstOrThrow();
    if (data.active && data.substitute_user_id) {
      const substitute = await db.selectFrom('users').select(['id', 'role', 'account_archived', 'locked_permanent', 'account_valid_until']).where('id', '=', data.substitute_user_id).executeTakeFirst();
      if (!substitute || substitute.account_archived || substitute.locked_permanent || isAccountExpired(substitute.account_valid_until) || substitute.role === 'user' || substitute.id === targetUserId) throw { statusCode: 400, message: 'invalid_substitute' };
    }
    // Laufende Abwesenheit derselben Person beenden, bevor eine neue beginnt -- nie zwei
    // gleichzeitig aktive Zeilen für dieselbe Person.
    if (!data.append && (!data.active || !data.from_at || Date.parse(data.from_at) <= Date.now())) await db.updateTable('user_absences')
      .set({ active: false, ended_at: mysqlTimestamp() })
      .where('user_id', '=', targetUserId)
      .where('active', '=', true)
      .where(eb => eb.or([eb('from_at', 'is', null), eb('from_at', '<=', new Date())]))
      .execute();

    if (!data.active) {
      return { success: true, active: false };
    }

    const start = data.from_at ? Date.parse(data.from_at) : Date.now();
    const end = data.until_at ? Date.parse(data.until_at) : Infinity;
    if (end < start || end < Date.now()) throw { statusCode: 400, message: 'invalid_absence_period' };
    const periods = await db.selectFrom('user_absences').select(['from_at', 'until_at']).where('user_id', '=', targetUserId).where('active', '=', true).forUpdate().execute();
    if (periods.some(period => (period.from_at ? new Date(period.from_at).getTime() : -Infinity) <= end && (period.until_at ? new Date(period.until_at).getTime() : Infinity) >= start)) {
      throw { statusCode: 409, message: 'absence_periods_overlap' };
    }
    const id = randomUUID();
    await db.insertInto('user_absences').values({
      id,
      user_id: targetUserId,
      active: true,
      from_at: data.from_at ? mysqlTimestamp(new Date(data.from_at)) : null,
      until_at: data.until_at ? mysqlTimestamp(new Date(data.until_at)) : null,
      substitute_user_id: data.substitute_user_id ?? null,
      visible: data.visible
    }).execute();

    // Sofortige Wirkung: offene, zugewiesene Tickets gehen sofort an die
    // Vertretung über, nicht erst beim nächsten Login irgendeiner Person.
    if (start <= Date.now()) {
      const reassigned = await db.selectFrom('tickets')
        .select('id')
        .where('assigned_to_user_id', '=', targetUserId)
        .where('archived_at', 'is', null)
        .where('status', '!=', 'Geschlossen')
        .execute();
      if (reassigned.length > 0) {
        const substitute = data.substitute_user_id ? await db.selectFrom('users').select('username').where('id', '=', data.substitute_user_id).executeTakeFirst() : null;
        await db.updateTable('tickets')
          .set({ assigned_to_user_id: data.substitute_user_id ?? null, assigned_to_username: substitute?.username ?? null, updated_at: mysqlTimestamp() })
          .where('assigned_to_user_id', '=', targetUserId)
          .where('archived_at', 'is', null)
          .where('status', '!=', 'Geschlossen')
          .execute();
        for (const ticket of reassigned) {
          await db.insertInto('ticket_audit_log').values({
            id: randomUUID(), ticket_id: ticket.id, actor_user_id: actor.uid, actor_username: actor.username,
            action: 'reassigned_absence', field: 'assigned_to_user_id', old_value: targetUserId, new_value: data.substitute_user_id ?? null
          }).execute();
        }
      }
    }

    return { success: true, active: true, id };
    });
  }

  app.get('/api/v2/users/me/absences', async (req, reply) => {
    try { const actor = requireAdmin(req); return { absences: await app.db.selectFrom('user_absences').selectAll().where('user_id', '=', actor.uid).where('active', '=', true).orderBy('from_at', 'asc').execute() }; }
    catch (error) { return routeError(app, reply, error); }
  });

  app.delete('/api/v2/users/me/absences/:id', async (req, reply) => {
    try {
      const actor = requireAdmin(req); const { id } = req.params as { id: string };
      const changed = await app.db.updateTable('user_absences').set({ active: false, ended_at: mysqlTimestamp() }).where('id', '=', id).where('user_id', '=', actor.uid).where('active', '=', true).executeTakeFirst();
      return Number(changed.numUpdatedRows) ? { success: true } : reply.code(404).send({ error: 'not_found' });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.post('/api/v2/users/me/absence', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const parsed = setAbsenceSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      return reply.send(await applyUserAbsence(session.uid, session, parsed.data));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/users/:id/absence - Admin meldet eine ANDERE Person abwesend (z.B. aus der
  // Benutzerverwaltung heraus) -- siehe Kommentar bei applyUserAbsence oben.
  app.post('/api/v2/users/:id/absence', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = setAbsenceSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const target = await app.db.selectFrom('users').select('id').where('id', '=', id).executeTakeFirst();
      if (!target) return reply.code(404).send({ error: 'not_found' });
      return reply.send(await applyUserAbsence(id, session, parsed.data));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/users/:id/absence/transferred-tickets - welche (noch nicht archivierten)
  // Tickets sind wegen einer Abwesenheit dieser Person an eine Vertretung übergegangen und
  // liegen jetzt noch bei jemand anderem? Aus dem Audit-Log abgeleitet (ticket_audit_log-Eintrag
  // "reassigned_absence"), statt wie im Altsystem in einer eigenen Liste auf dem Benutzerobjekt
  // nachgehalten -- die gibt es im normalisierten Schema nicht mehr.
  app.get('/api/v2/users/:id/absence/transferred-tickets', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      if (session.uid !== id && session.role !== 'admin' && session.role !== 'superadmin') {
        return reply.code(403).send({ error: 'forbidden' });
      }
      const rows = await app.db.selectFrom('ticket_audit_log')
        .innerJoin('tickets', 'tickets.id', 'ticket_audit_log.ticket_id')
        .select(['tickets.id as ticket_id', 'tickets.created_by_user_id', 'tickets.assigned_to_user_id', 'tickets.assigned_group_id', 'tickets.category'])
        .where('ticket_audit_log.action', '=', 'reassigned_absence')
        .where('ticket_audit_log.old_value', '=', id)
        .where('tickets.archived_at', 'is', null)
        .where('tickets.assigned_to_user_id', '!=', id)
        .distinct()
        .execute();
      // Security-Audit R-30: nur Tickets, die die anfragende Person sehen darf.
      const scope = await loadTicketScope(app.db, session);
      return reply.send({ ticketIds: rows.filter(r => scopeAllowsTicket(scope, { ...r, id: r.ticket_id })).map(r => r.ticket_id) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/absences/overview - sichtbare, aktive Abwesenheiten (für alle angemeldeten
  // Personen, wie die Übersicht im Altsystem -- nur was "visible" markiert ist)
  app.get('/api/v2/absences/overview', async (req, reply) => {
    try {
      requireSession(req);
      const rows = await app.db.selectFrom('user_absences')
        .innerJoin('users', 'users.id', 'user_absences.user_id')
        .select([
          'user_absences.id', 'user_absences.user_id', 'users.username',
          'user_absences.from_at', 'user_absences.until_at', 'user_absences.substitute_user_id'
        ])
        .where('user_absences.active', '=', true)
        .where('user_absences.visible', '=', true)
        .execute();
      return reply.send({ absences: rows });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
