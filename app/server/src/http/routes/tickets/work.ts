/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Zeiterfassung und Teilaufgaben
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { optionalIdField, usernameField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { canAccessTicket } from '../../../domain/ticketAccess.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { manualTimeEntryPeriod } from '../../../domain/timeEntryPeriod.js';
import type { TicketsRouteDeps } from './shared.js';

const addTimeEntrySchema = z.object({
  minutes: z.number().int().positive().max(24 * 60),
  note: z.string().trim().max(512).optional(),
  started_at: z.string().datetime().optional()
}).strict();

const createTodoSchema = z.object({
  content: z.string().trim().min(1).max(2000),
  assignee_user_id: optionalIdField.nullable().optional(),
  assignee_username: usernameField.nullable().optional()
});

const updateTodoSchema = z.object({
  content: z.string().trim().min(1).max(2000).optional(),
  assignee_user_id: optionalIdField.nullable().optional(),
  assignee_username: usernameField.nullable().optional(),
  done: z.boolean().optional()
});

export function registerTicketWorkRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  // Zustaendige Person einer Teilaufgabe: aktives Admin-Konto mit Zugriff auf das Ticket; der
  // Benutzername kommt aus der Datenbank (nie ungeprueft vom Client).
  async function todoAssignee(ticketId: string, userId: string | null | undefined, username: string | null | undefined) {
    if (!userId && !username) return { assignee_user_id: null, assignee_username: null };
    const lookup = app.db.selectFrom('users').select(['id', 'username', 'role'])
      .where('role', 'in', ['admin', 'superadmin']).where('account_archived', '=', false);
    const user = userId ? await lookup.where('id', '=', userId).executeTakeFirst() : await lookup.where('username', '=', username as string).executeTakeFirst();
    if (!user || !(await canAccessTicket(app.db, { uid: user.id, role: user.role }, ticketId))) throw { statusCode: 400, message: 'invalid_assignee' };
    return { assignee_user_id: user.id, assignee_username: user.username };
  }

  // --- Zeiterfassung ---

  app.get('/api/v2/tickets/:id/time-entries', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const entries = await app.db.selectFrom('ticket_time_entries').selectAll().where('ticket_id', '=', id).orderBy('created_at', 'asc').execute();
      if (entries.some(entry => entry.note_enc)) {
        const dek = await ensureDek(app.db, deps.keyProvider, 'ticket_time_entries.note');
        for (const entry of entries) if (entry.note_enc) {
          entry.note = fieldCipher.decryptField(entry.note_enc, dek, {
            installationId: deps.env.INSTALLATION_ID,
            tableName: 'ticket_time_entries', recordId: entry.id, fieldName: 'note'
          });
        }
      }
      return reply.send({ entries: entries.map(({ note_enc, ...entry }) => entry) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/tickets/:id/time-entries', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = addTimeEntrySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const period = manualTimeEntryPeriod(parsed.data.minutes, parsed.data.started_at, new Date());
      if (!period) return reply.code(400).send({ error: 'invalid_period' });

      const entryId = randomUUID();
      await app.db.insertInto('ticket_time_entries').values({
        id: entryId,
        ticket_id: id,
        user_id: session.uid,
        username: session.username,
        minutes: parsed.data.minutes,
        note: parsed.data.note ?? null,
        started_at: period.started_at,
        ended_at: period.ended_at
      }).execute();
      return reply.code(201).send({ id: entryId });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/tickets/:id/time-entries/:entryId', async (req, reply) => {
    try {
      requireAdmin(req);
      const { id, entryId } = req.params as { id: string; entryId: string };
      await app.db.deleteFrom('ticket_time_entries').where('id', '=', entryId).where('ticket_id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Teilaufgaben (Todos) ---

  async function loadTodoDek() {
    return ensureDek(app.db, deps.keyProvider, 'ticket_todos.content');
  }

  function todoCtx(recordId: string) {
    return {
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'ticket_todos',
      recordId,
      fieldName: 'content'
    };
  }

  app.get('/api/v2/tickets/:id/todos', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const rows = await app.db.selectFrom('ticket_todos').selectAll().where('ticket_id', '=', id).orderBy('created_at', 'asc').execute();
      const dek = await loadTodoDek();
      const todos = rows.map(row => ({ ...row, content: fieldCipher.decryptField(row.content, dek, todoCtx(row.id)) }));
      return reply.send({ todos });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/tickets/:id/todos', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = createTodoSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const assignee = await todoAssignee(id, parsed.data.assignee_user_id, parsed.data.assignee_username);
      const todoId = randomUUID();
      const dek = await loadTodoDek();
      await app.db.insertInto('ticket_todos').values({
        id: todoId,
        ticket_id: id,
        content: fieldCipher.encryptField(parsed.data.content, dek, todoCtx(todoId)),
        ...assignee,
        done: false,
        created_by_user_id: session.uid
      }).execute();
      return reply.code(201).send({ id: todoId });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH: Admins dürfen alles ändern; die zugewiesene Person darf nur "done" umschalten.
  app.patch('/api/v2/tickets/:id/todos/:todoId', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id, todoId } = req.params as { id: string; todoId: string };
      const parsed = updateTodoSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const todo = await app.db.selectFrom('ticket_todos').select(['id', 'assignee_user_id']).where('id', '=', todoId).where('ticket_id', '=', id).executeTakeFirst();
      if (!todo) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && todo.assignee_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const updates: Record<string, unknown> = {};
      if (isAdmin && parsed.data.content !== undefined) {
        const dek = await loadTodoDek();
        updates.content = fieldCipher.encryptField(parsed.data.content, dek, todoCtx(todoId));
      }
      if (isAdmin && (parsed.data.assignee_user_id !== undefined || parsed.data.assignee_username !== undefined)) {
        Object.assign(updates, await todoAssignee(id, parsed.data.assignee_user_id, parsed.data.assignee_username));
      }
      if (parsed.data.done !== undefined) {
        updates.done = parsed.data.done;
        // Zeigt in der Oberfläche an, wann die Teilaufgabe erledigt wurde; beim erneuten
        // Öffnen (done=false) wird der Zeitpunkt wieder entfernt, da sie dann nicht mehr erledigt ist.
        updates.done_at = parsed.data.done ? mysqlTimestamp() : null;
      }

      if (Object.keys(updates).length > 0) {
        await app.db.updateTable('ticket_todos').set(updates).where('id', '=', todoId).where('ticket_id', '=', id).execute();
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/tickets/:id/todos/:todoId', async (req, reply) => {
    try {
      requireAdmin(req);
      const { id, todoId } = req.params as { id: string; todoId: string };
      await app.db.deleteFrom('ticket_todos').where('id', '=', todoId).where('ticket_id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
