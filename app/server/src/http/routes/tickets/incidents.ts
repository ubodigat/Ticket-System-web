/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Grossstoerungen
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession } from '../session.js';
import { routeError } from '../routeError.js';
import { loadSlaContext, slaChanges } from '../../../domain/slaCalendar.js';
import { canAccessTicket } from '../../../domain/ticketAccess.js';
import { isValidTicketStatus } from '../../../domain/status.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { type TicketsRouteDeps, loadTicketDeks, decryptTicketField } from './shared.js';

const linkIncidentSchema = z.object({
  incident_id: idField
});

export function registerIncidentRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  // --- Großstörungen ---
  // Ein Großstörungs-Ticket ist ein normales Ticket mit type='incident' (siehe createTicketSchema).

  // GET /api/v2/incidents/active - aktive Großstörungen (für Banner, alle angemeldeten Personen)
  app.get('/api/v2/incidents/active', async (req, reply) => {
    try {
      requireSession(req);
      const rows = await app.db.selectFrom('tickets')
        .select(['id', 'ticket_number', 'title', 'incident_notice'])
        .where('type', '=', 'incident')
        .where('archived_at', 'is', null)
        .where('status', '!=', 'Geschlossen')
        .execute();
      const deks = await loadTicketDeks(app, deps.keyProvider);
      const incidents = rows.map(row => ({ id: row.id, ticket_number: row.ticket_number,
        title: decryptTicketField(row.title, deks.title, deps, row.id, 'title'),
        incident_notice: row.incident_notice ? decryptTicketField(row.incident_notice, deks.incidentNotice, deps, row.id, 'incident_notice') : null }));
      return reply.send({ incidents });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/tickets/:id/link-incident - Ticket einer Großstörung zuordnen (Admin, oder die
  // Person selbst beim/direkt nach Erstellen ihres eigenen Tickets -- reduziert doppelte Tickets
  // während einer Störung, ohne dass ein Admin erst eingreifen muss).
  app.post('/api/v2/tickets/:id/link-incident', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const parsed = linkIncidentSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      // Link and status must commit together for every role, not via an extra admin-only PATCH.
      const sla = await loadSlaContext(app.db);
      const result = await app.db.transaction().execute(async trx => {
        const rows = await trx.selectFrom('tickets')
          .select(['id', 'type', 'status', 'created_by_user_id', 'archived_at', 'incident_id', 'created_at', 'priority', 'assigned_group_id', 'waiting_since', 'sla_paused_ms'])
          .where('id', 'in', [id, parsed.data.incident_id]).orderBy('id', 'asc').forUpdate().execute();
        const ticket = rows.find(row => row.id === id);
        if (!ticket) throw { statusCode: 404, message: 'not_found' };
        const isAdmin = session.role === 'admin' || session.role === 'superadmin';
        if (!isAdmin && ticket.created_by_user_id !== session.uid) throw { statusCode: 403, message: 'forbidden' };
        if (ticket.archived_at) throw { statusCode: 409, message: 'ticket_archived' };
        const incident = rows.find(row => row.id === parsed.data.incident_id);
        if (!incident || incident.type !== 'incident' || ticket.type === 'incident' || id === incident.id || !isValidTicketStatus(incident.status)) {
          throw { statusCode: 400, message: 'not_an_incident' };
        }
        const publicIncident = !incident.archived_at && incident.status !== 'Geschlossen';
        if (!publicIncident && !(await canAccessTicket(trx, session, incident.id))) throw { statusCode: 400, message: 'not_an_incident' };

        const previousStatus = ticket.status, previousIncidentId = ticket.incident_id;
        const changed = previousStatus !== incident.status;
        const now = mysqlTimestamp();
        await trx.updateTable('tickets').set({ incident_id: incident.id, status: incident.status, updated_at: now,
          ...(changed ? { closed_at: incident.status === 'Geschlossen' ? now : null,
            waiting_since: incident.status.startsWith('Warten auf') ? now : null,
            waiting_reminder_sent: false, waiting_message: null, ...slaChanges(sla, ticket, { status: incident.status }) } : {})
        }).where('id', '=', id).execute();
        if (previousIncidentId !== incident.id) await trx.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
          action: 'linked_incident', field: 'incident_id', old_value: previousIncidentId || null, new_value: incident.id
        }).execute();
        if (changed) await trx.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
          action: 'updated', field: 'status', old_value: previousStatus, new_value: incident.status
        }).execute();
        return { success: true, status: incident.status };
      });
      return reply.send(result);
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
