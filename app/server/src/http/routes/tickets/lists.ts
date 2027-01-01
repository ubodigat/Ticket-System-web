/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ticketlisten (Board und Archiv), seitenweise
import type { FastifyInstance } from 'fastify';
import type { ExpressionBuilder, ExpressionWrapper, SqlBool } from 'kysely';
import type { Database } from '../../../db/types.js';
import { requireSession } from '../session.js';
import { routeError } from '../routeError.js';
import { afterCursor, decodeCursor, encodeCursor, SEARCH_BATCH, SEARCH_MAX_SCANNED, ticketListSchema, visibleTickets, type PageCursor, type TicketListQuery } from '../../../domain/ticketQuery.js';
import { loadModules, maskTicketModules } from '../../../domain/modules.js';
import { loadTicketScope, scopeAllowsTicket } from '../../../domain/ticketAccess.js';
import { type TicketsRouteDeps, loadTicketDeks, decryptTicketField, decryptTicketRow } from './shared.js';

type TicketCountExpression = ExpressionBuilder<Database, 'tickets'>;
type TicketCondition = ExpressionWrapper<Database, 'tickets', SqlBool>;

export function registerTicketListRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  // Eine Seite der Ticketliste. Ohne Beschreibung und Zusatzfelder -- die liefert GET /api/v2/tickets/:id.
  async function ticketPage(session: { uid: string; role: string }, list: TicketListQuery, archived: boolean) {
    const isAdmin = session.role === 'admin' || session.role === 'superadmin';
    const scope = await loadTicketScope(app.db, session);
    const visible = visibleTickets(scope);
    const column = archived ? 'tickets.archived_at' as const : 'tickets.created_at' as const;
    const deks = await loadTicketDeks(app, deps.keyProvider);
    const modules = await loadModules(app.db);

    const load = async (cursor: PageCursor | null | undefined, limit: number) => {
      // Zaehler fuer Chat, Notizen, Aufgaben und Anhaenge als korrelierte Unterabfragen: nur fuer die
      // Zeilen dieser Seite, jeweils ueber den Index auf ticket_id.
      let query = app.db.selectFrom('tickets')
        .select(eb => [
          'id', 'ticket_number', 'title', 'status', 'priority', 'category', 'type',
          'created_by_user_id', 'created_by_username', 'assigned_to_user_id', 'assigned_to_username', 'assigned_group_id',
          'sla_due_at', 'custom_due_at', 'archived_at', 'closed_at', 'archived_author_ack',
          'approval_status', 'approval_requested_by', 'approval_reviewer_id', 'approval_text',
          'incident_id', 'incident_notice', 'filed_by_user_id', 'filed_by_username',
          'waiting_since', 'waiting_message', 'created_at', 'updated_at', 'impact', 'urgency', 'location_id',
          eb.selectFrom('ticket_messages').select('sender_role').whereRef('ticket_messages.ticket_id', '=', 'tickets.id')
            .orderBy('created_at', 'desc').limit(1).as('last_message_role'),
          eb.selectFrom('ticket_messages').select(eb2 => eb2.fn.countAll<number>().as('n'))
            .whereRef('ticket_messages.ticket_id', '=', 'tickets.id').as('message_count'),
          eb.selectFrom('ticket_notes').select(eb2 => eb2.fn.countAll<number>().as('n'))
            .whereRef('ticket_notes.ticket_id', '=', 'tickets.id').as('note_count'),
          eb.selectFrom('ticket_todos').select(eb2 => eb2.fn.countAll<number>().as('n'))
            .whereRef('ticket_todos.ticket_id', '=', 'tickets.id').as('todo_count'),
          eb.selectFrom('ticket_todos').select(eb2 => eb2.fn.countAll<number>().as('n'))
            .whereRef('ticket_todos.ticket_id', '=', 'tickets.id').where('done', '=', true).as('todo_done_count'),
          eb.selectFrom('attachments').select(eb2 => eb2.fn.countAll<number>().as('n'))
            .whereRef('attachments.ticket_id', '=', 'tickets.id').as('attachment_count'),
          eb.selectFrom('users').select('account_archived').whereRef('users.id', '=', 'tickets.created_by_user_id').as('author_archived'),
          eb.selectFrom('ticket_approvals').select('requested_at').whereRef('ticket_approvals.ticket_id', '=', 'tickets.id')
            .where('ticket_approvals.status', '=', 'pending').orderBy('requested_at', 'desc').limit(1).as('approval_requested_at')
        ])
        .$if(!!list.q, qb => qb.select('description'))
        .where('tickets.archived_at', archived ? 'is not' : 'is', null);
      if (visible) query = query.where(visible);
      if (list.scope === 'mine') query = query.where(isAdmin ? 'tickets.assigned_to_user_id' : 'tickets.created_by_user_id', '=', session.uid);
      if (list.scope === 'unassigned') {
        if (!isAdmin) query = query.where('tickets.id', '=', '__not_visible__');
        else query = query.where('tickets.assigned_to_user_id', 'is', null);
      }
      if (list.status) query = query.where('tickets.status', '=', list.status);
      if (list.priority) query = query.where('tickets.priority', '=', list.priority);
      if (list.category) query = query.where('tickets.category', '=', list.category);
      if (list.location_id) query = query.where('tickets.location_id', '=', list.location_id);
      if (list.author) query = query.where('tickets.created_by_username', '=', list.author);
      if (list.from) query = query.where(column, '>=', new Date(list.from));
      if (list.until) query = query.where(column, '<=', new Date(list.until));
      if (cursor) query = query.where(afterCursor(column, cursor));
      return query.orderBy(column, 'desc').orderBy('tickets.id', 'desc').limit(limit).execute();
    };
    type Row = Awaited<ReturnType<typeof load>>[number];
    const cursorOf = (row: Row) => encodeCursor((archived ? row.archived_at : row.created_at) as unknown as Date, row.id);
    const prepare = (row: Row) => {
      const { description, ...summary } = row;
      const decrypted = decryptTicketRow({ ...summary, approval_text: isAdmin ? row.approval_text : null }, deks, deps);
      return { row, decrypted, description };
    };

    const needle = list.q?.toLowerCase();
    const found: ReturnType<typeof prepare>[] = [];
    let cursor = list.cursor;
    let next: string | null = null;
    for (let scanned = 0; ;) {
      const size = needle ? SEARCH_BATCH : list.limit + 1;
      // Zusaetzlich zur Abfrage: dieselbe Regel noch einmal auf die Zeilen (doppelte Sicherung).
      const rows = await load(cursor, size);
      const more = rows.length === size;
      for (const row of rows) {
        if (found.length === list.limit) break;
        next = cursorOf(row);
        if (!scopeAllowsTicket(scope, row)) continue;
        const item = prepare(row);
        if (needle) {
          const text = [row.ticket_number, item.decrypted.title, row.created_by_username, row.assigned_to_username, row.category,
            item.description ? decryptTicketField(item.description, deks.description, deps, row.id, 'description') : ''].join('\n').toLowerCase();
          if (!text.includes(needle)) continue;
        }
        found.push(item);
      }
      scanned += rows.length;
      if (!more && (found.length < list.limit || !rows.length || next === cursorOf(rows[rows.length - 1]!))) { next = null; break; }
      if (!needle || found.length === list.limit || scanned >= SEARCH_MAX_SCANNED) break;
      cursor = decodeCursor(next!);
    }
    return { tickets: found.map(item => maskTicketModules(item.decrypted, modules)), next_cursor: next };
  }

  app.get('/api/v2/tickets', async (req, reply) => {
    try {
      const session = requireSession(req);
      const list = ticketListSchema.safeParse(req.query);
      if (!list.success) return reply.code(400).send({ error: 'invalid_query' });
      return reply.send(await ticketPage(session, list.data, false));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/tickets/overview - exakte Zaehler fuer die mobile Startseite, serverseitig per COUNT statt
  // ueber geladene Seiten geschaetzt. 'offen' = nicht archiviert und Status != 'Geschlossen'; dieselbe
  // Sichtbarkeit wie die Liste (visibleTickets). Skaliert auch bei sehr vielen Tickets, weil nie Zeilen in
  // die App geladen werden.
  app.get('/api/v2/tickets/overview', async (req, reply) => {
    try {
      const session = requireSession(req);
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const scope = await loadTicketScope(app.db, session);
      const visible = visibleTickets(scope);
      const countOpen = async (extra?: (eb: TicketCountExpression) => TicketCondition): Promise<number> => {
        let query = app.db.selectFrom('tickets').select(eb => eb.fn.countAll<number>().as('n'))
          .where('tickets.archived_at', 'is', null)
          .where('tickets.status', '!=', 'Geschlossen');
        if (visible) query = query.where(visible);
        if (extra) query = query.where(extra);
        return Number((await query.executeTakeFirst())?.n ?? 0);
      };
      const [open, mine, unassigned] = await Promise.all([
        countOpen(),
        countOpen(eb => eb(isAdmin ? 'tickets.assigned_to_user_id' : 'tickets.created_by_user_id', '=', session.uid)),
        // 'Nicht zugewiesen' ist eine Support-Sicht; normale Konten sehen keine fremden Tickets und damit 0.
        isAdmin ? countOpen(eb => eb('tickets.assigned_to_user_id', 'is', null)) : Promise.resolve(0)
      ]);
      reply.header('Cache-Control', 'no-store');
      return reply.send({ open, mine, unassigned });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/tickets/archived - Archiv mit derselben Sichtbarkeit (normale Konten: nur eigene).
  app.get('/api/v2/tickets/archived', async (req, reply) => {
    try {
      const session = requireSession(req);
      const list = ticketListSchema.safeParse(req.query);
      if (!list.success) return reply.code(400).send({ error: 'invalid_query' });
      return reply.send(await ticketPage(session, list.data, true));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
