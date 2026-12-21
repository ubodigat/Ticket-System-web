import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sql } from 'kysely';
import type { UsersRouteDeps } from './users.js';
import { requireAdmin } from './session.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { routeError } from './routeError.js';
import { canAccessTicket } from '../../domain/ticketAccess.js';

export function timerMinutes(start: Date, stop: Date) {
  return Math.max(1, Math.ceil((stop.getTime() - start.getTime()) / 60000));
}
// minutes: optional angepasste Dauer (z.B. vergessenes Stoppen); Obergrenze 14 Tage. Abweichungen von
// der serverseitig gemessenen Zeit werden im Ticket-Protokoll festgehalten.
// solution_type/solution_final: Einordnung des optionalen Loesungsschritts wie im Loesungs-Tab.
export const finishTimerSchema = z.object({ activity: z.string().trim().max(4000).default(''), solution: z.string().trim().max(10000).optional(),
  solution_type: z.enum(['Ursache', 'Maßnahme', 'Lösung']).optional(), solution_final: z.boolean().optional(),
  minutes: z.number().int().min(1).max(20160).optional() }).strict();
export const startTimerSchema = z.object({ ticketId: z.uuid().optional(), todoId: z.uuid().optional() }).strict()
  .refine(value => Number(!!value.ticketId) + Number(!!value.todoId) === 1);

async function activityRequired(app: FastifyInstance): Promise<boolean> {
  const row = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  try { return JSON.parse(row?.config_json || '{}').timeTrackingConfig?.requireActivity !== false; } catch { return true; }
}

export function registerWorkTimerRoutes(app: FastifyInstance, deps: UsersRouteDeps) {
  // Eigene letzte Buchungen aus Ticket- und Aufgabenzeiten. Die Begrenzung erfolgt vor der Entschluesselung.
  app.get('/api/v2/work-time-entries', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req);
      const [ticketRows, todoRows] = await Promise.all([
        app.db.selectFrom('ticket_time_entries as e')
          .leftJoin('tickets as t', 't.id', 'e.ticket_id')
          .selectAll('e').select('t.ticket_number')
          .where('e.user_id', '=', uid).orderBy('e.created_at', 'desc').limit(20).execute(),
        app.db.selectFrom('admin_todo_time_entries')
          .selectAll().where('user_id', '=', uid).orderBy('created_at', 'desc').limit(20).execute()
      ]);
      const [ticketDek, todoDek] = await Promise.all([
        ensureDek(app.db, deps.keyProvider, 'ticket_time_entries.note'),
        ensureDek(app.db, deps.keyProvider, 'admin_todo_time_entries.note')
      ]);
      const context = (tableName: string, recordId: string) => ({
        installationId: deps.env.INSTALLATION_ID, tableName, recordId, fieldName: 'note'
      });
      const entries = [
        ...ticketRows.map(row => ({
          id: row.id, kind: 'ticket' as const, ticket_id: row.ticket_id, todo_id: null,
          ticket_number: row.ticket_number, minutes: row.minutes, started_at: row.started_at,
          ended_at: row.ended_at, created_at: row.created_at,
          activity: row.note_enc
            ? fieldCipher.decryptField(row.note_enc, ticketDek, context('ticket_time_entries', row.id))
            : row.note ?? ''
        })),
        ...todoRows.map(row => ({
          id: row.id, kind: 'todo' as const, ticket_id: null, todo_id: row.todo_id,
          ticket_number: null, minutes: row.minutes, started_at: row.started_at,
          ended_at: row.ended_at, created_at: row.created_at,
          activity: row.note_enc
            ? fieldCipher.decryptField(row.note_enc, todoDek, context('admin_todo_time_entries', row.id))
            : ''
        }))
      ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).slice(0, 20);
      reply.header('Cache-Control', 'no-store');
      return { entries };
    } catch (error) { return routeError(app, reply, error); }
  });

  // Summen aus allen eigenen Buchungen; die letzten 20 Eintraege sind dafuer keine ausreichende Basis.
  app.get('/api/v2/work-time-summary', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req);
      const parsed = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict().safeParse(req.query);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
      const monthStart = new Date(`${parsed.data.month}-01T00:00:00.000Z`);
      const monthEnd = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
      const now = new Date();
      const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const weekStart = new Date(todayStart);
      weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
      const totals = async (from: Date, until: Date) => {
        const [tickets, todos] = await Promise.all([
          app.db.selectFrom('ticket_time_entries').select(sql<number>`coalesce(sum(minutes), 0)`.as('minutes'))
            .where('user_id', '=', uid).where('created_at', '>=', from).where('created_at', '<', until).executeTakeFirst(),
          app.db.selectFrom('admin_todo_time_entries').select(sql<number>`coalesce(sum(minutes), 0)`.as('minutes'))
            .where('user_id', '=', uid).where('created_at', '>=', from).where('created_at', '<', until).executeTakeFirst()
        ]);
        return Number(tickets?.minutes ?? 0) + Number(todos?.minutes ?? 0);
      };
      const [monthMinutes, todayMinutes, weekMinutes, ticketDays, todoDays] = await Promise.all([
        totals(monthStart, monthEnd), totals(todayStart, now), totals(weekStart, now),
        app.db.selectFrom('ticket_time_entries')
          .select([sql<string>`date(created_at)`.as('day'), sql<number>`sum(minutes)`.as('minutes')])
          .where('user_id', '=', uid).where('created_at', '>=', monthStart).where('created_at', '<', monthEnd)
          .groupBy(sql`date(created_at)`).execute(),
        app.db.selectFrom('admin_todo_time_entries')
          .select([sql<string>`date(created_at)`.as('day'), sql<number>`sum(minutes)`.as('minutes')])
          .where('user_id', '=', uid).where('created_at', '>=', monthStart).where('created_at', '<', monthEnd)
          .groupBy(sql`date(created_at)`).execute()
      ]);
      const days = new Map<string, number>();
      for (const row of [...ticketDays, ...todoDays]) {
        const key = String(row.day);
        days.set(key, (days.get(key) ?? 0) + Number(row.minutes));
      }
      reply.header('Cache-Control', 'no-store');
      return { month: parsed.data.month, month_minutes: monthMinutes, today_minutes: todayMinutes,
        week_minutes: weekMinutes, daily_minutes: [...days].map(([day, minutes]) => ({ day, minutes })).sort((a, b) => a.day.localeCompare(b.day)) };
    } catch (error) { return routeError(app, reply, error); }
  });

  app.get('/api/v2/work-timer', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req);
      reply.header('Cache-Control', 'no-store');
      return { timer: await app.db.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).executeTakeFirst() || null };
    } catch (error) { return routeError(app, reply, error); }
  });
  app.post('/api/v2/work-timer', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { uid } = session;
      const parsed = startTimerSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_ticket' });
      // Security-Audit R-30: nur Tickets, die die Person sehen darf.
      if (parsed.data.ticketId && !(await canAccessTicket(app.db, session, parsed.data.ticketId))) return reply.code(404).send({ error: 'ticket_not_available' });
      const result = await app.db.transaction().execute(async trx => {
        await trx.selectFrom('users').select('id').where('id', '=', uid).forUpdate().executeTakeFirstOrThrow();
        const previous = await trx.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).executeTakeFirst();
        if (previous) return { conflict: true, timer: previous };
        if (parsed.data.todoId) {
          const member = await trx.selectFrom('admin_todo_members').select('todo_id').where('todo_id', '=', parsed.data.todoId)
            .where('user_id', '=', uid).where('hidden', '=', false).executeTakeFirst();
          const todo = await trx.selectFrom('admin_todos').select(['id', 'done']).where('id', '=', parsed.data.todoId).executeTakeFirst();
          if (!member || !todo || todo.done) return null;
        } else {
          const ticket = await trx.selectFrom('tickets').select(['id', 'archived_at']).where('id', '=', parsed.data.ticketId!).executeTakeFirst();
          if (!ticket || ticket.archived_at) return null;
        }
        const timer = { id: randomUUID(), user_id: uid, ticket_id: parsed.data.ticketId || null,
          todo_id: parsed.data.todoId || null, started_at: new Date(), stopped_at: null };
        await trx.insertInto('ticket_work_timers').values(timer).execute();
        return { conflict: false, timer };
      });
      if (!result) return reply.code(404).send({ error: 'ticket_not_available' });
      return reply.code(result.conflict ? 409 : 201).send(result);
    } catch (error) { return routeError(app, reply, error); }
  });
  app.post('/api/v2/work-timer/:id/stop', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req); const { id } = req.params as { id: string };
      const timer = await app.db.transaction().execute(async trx => {
        const row = await trx.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!row) return null;
        if (row.stopped_at) return row;
        const stopped_at = new Date();
        await trx.updateTable('ticket_work_timers').set({ stopped_at }).where('user_id', '=', uid).where('id', '=', id).execute();
        return { ...row, stopped_at };
      });
      return timer ? { timer } : reply.code(404).send({ error: 'timer_not_found' });
    } catch (error) { return routeError(app, reply, error); }
  });
  app.post('/api/v2/work-timer/:id/complete', async (req, reply) => {
    try {
      const session = requireAdmin(req); const { id } = req.params as { id: string };
      const parsed = finishTimerSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'activity_required' });
      if (!parsed.data.activity && await activityRequired(app)) return reply.code(400).send({ error: 'activity_required' });
      const activityDek = await ensureDek(app.db, deps.keyProvider, 'ticket_time_entries.note');
      const todoDek = await ensureDek(app.db, deps.keyProvider, 'admin_todo_time_entries.note');
      const noteDek = await ensureDek(app.db, deps.keyProvider, 'ticket_notes.content');
      const encrypt = (text: string, tableName: string, recordId: string, fieldName: string, dek: typeof noteDek) =>
        fieldCipher.encryptField(text, dek, { installationId: deps.env.INSTALLATION_ID,
          tableName, recordId, fieldName });
      const result = await app.db.transaction().execute(async trx => {
        const timer = await trx.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', session.uid).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!timer?.stopped_at) return null;
        req.auditDetail = { ticketId: timer.ticket_id };
        const entryId = randomUUID(); const measured = timerMinutes(new Date(timer.started_at), new Date(timer.stopped_at));
        const minutes = parsed.data.minutes ?? measured;
        if (timer.todo_id) {
          if (parsed.data.solution) return { invalidSolution: true };
          await trx.insertInto('admin_todo_time_entries').values({ id: entryId, todo_id: timer.todo_id, user_id: session.uid,
            username: session.username, minutes, started_at: timer.started_at, ended_at: timer.stopped_at, note_enc: parsed.data.activity ? encrypt(parsed.data.activity,
              'admin_todo_time_entries', entryId, 'note', todoDek) : null }).execute();
          await trx.deleteFrom('ticket_work_timers').where('user_id', '=', session.uid).where('id', '=', id).execute();
          return { entryId, ticketId: null, todoId: timer.todo_id, minutes, measured };
        }
        if (!timer.ticket_id) return null;
        if (minutes !== measured) await trx.insertInto('ticket_audit_log').values({ id: randomUUID(), ticket_id: timer.ticket_id,
          actor_user_id: session.uid, actor_username: session.username, action: 'work_time_adjusted', field: 'work_minutes',
          old_value: String(measured), new_value: String(minutes) }).execute();
        await trx.insertInto('ticket_time_entries').values({ id: entryId, ticket_id: timer.ticket_id, user_id: session.uid,
          username: session.username, minutes, started_at: timer.started_at, ended_at: timer.stopped_at,
          note: null, note_enc: parsed.data.activity ? encrypt(parsed.data.activity, 'ticket_time_entries', entryId, 'note', activityDek) : null }).execute();
        if (parsed.data.solution) {
          const noteId = randomUUID();
          await trx.insertInto('ticket_notes').values({ id: noteId, ticket_id: timer.ticket_id,
            author_user_id: session.uid, author_username: session.username, author_name: session.username,
            stream: 'solution', note_type: parsed.data.solution_type ?? 'Maßnahme', content: encrypt(parsed.data.solution, 'ticket_notes', noteId, 'content', noteDek),
            is_pinned: false, is_resolution: parsed.data.solution_type === 'Lösung' && !!parsed.data.solution_final, has_attachments: false }).execute();
        }
        await trx.deleteFrom('ticket_work_timers').where('user_id', '=', session.uid).where('id', '=', id).execute();
        return { entryId, ticketId: timer.ticket_id, minutes, measured };
      });
      if (result && 'invalidSolution' in result) return reply.code(400).send({ error: 'solution_requires_ticket' });
      return result ? reply.code(201).send(result) : reply.code(409).send({ error: 'timer_not_stopped' });
    } catch (error) { return routeError(app, reply, error); }
  });
}
