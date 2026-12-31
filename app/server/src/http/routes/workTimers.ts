import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sql } from 'kysely';
import type { UsersRouteDeps } from './users.js';
import { requireAdmin } from './session.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { routeError } from './routeError.js';
import { canAccessTicket } from '../../domain/ticketAccess.js';
import { wakeUserDevicesLater } from '../../domain/webPush.js';

// --- Geraeteuebergreifender Abgleich ----------------------------------------------------------------------------
// Jede Aenderung erhoeht revision. Antworten tragen revision, server_time und ETag; ein Geraet, das mit veraltetem Stand
// handeln will (If-Match), bekommt 412 timer_changed samt aktuellem Timer statt z. B. einen fremden Stopp zu
// ueberschreiben. Abfragen mit If-None-Match liefern 304, solange sich nichts geaendert hat (billiges Nachfragen).
// Andere gebundene Geraete derselben Person werden per Push geweckt.
type TimerRow = { id: string; revision?: number | null };
export const timerEtag = (timer: TimerRow | null | undefined) => timer ? `"timer-${timer.id}-${Number(timer.revision ?? 1)}"` : '"timer-none"';

/** If-Match: "timer-<id>-<rev>", "<rev>" oder *; fehlt der Header, gilt keine Vorbedingung (Web, aeltere Apps). */
export function timerPreconditionFails(header: unknown, timer: TimerRow): boolean {
  if (typeof header !== 'string' || !header.trim() || header.trim() === '*') return false;
  const current = timerEtag(timer);
  return !header.split(',').map(value => value.trim().replace(/^W\//, '')).some(value =>
    value === current || value === `"${Number(timer.revision ?? 1)}"` || value === String(Number(timer.revision ?? 1)));
}

function sendTimer(reply: FastifyReply, timer: TimerRow | null, extra: Record<string, unknown> = {}, status = 200) {
  reply.header('etag', timerEtag(timer)).header('Cache-Control', 'no-store');
  return reply.code(status).send({ ...extra, timer, server_time: new Date().toISOString() });
}

// Arbeitszeit ohne Pausen (pausedMs = Summe abgeschlossener Pausen).
export function timerMinutes(start: Date, stop: Date, pausedMs = 0) {
  return Math.max(1, Math.ceil((stop.getTime() - start.getTime() - Math.max(0, pausedMs)) / 60000));
}

// Laufende Pause abschliessen: Dauer zu paused_ms addieren.
function closePause(row: { paused_at: Date | string | null; paused_ms: number | null }, at: Date) {
  const open = row.paused_at ? Math.max(0, at.getTime() - new Date(row.paused_at).getTime()) : 0;
  return { paused_at: null, paused_ms: Number(row.paused_ms ?? 0) + open };
}

// Stabiler Keyset-Cursor fuer die Monatshistorie: (created_at, id) eindeutig ueber beide Zeittabellen. Rein
// serverseitig ausgewertet, damit sehr grosse Bestaende nicht in die App geladen werden. Ein manipulierter oder
// veralteter Cursor liefert hoechstens eine andere Seite, nie fremde Daten (user_id bleibt serverseitig gebunden).
type HistoryCursor = { t: number; i: string };
export function encodeHistoryCursor(createdAt: Date | string, id: string): string {
  return Buffer.from(JSON.stringify({ t: new Date(createdAt).getTime(), i: id })).toString('base64url');
}
export function decodeHistoryCursor(raw: unknown): HistoryCursor | null {
  if (typeof raw !== 'string' || raw.length > 256) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { t?: unknown; i?: unknown };
    if (typeof parsed.t === 'number' && Number.isFinite(parsed.t) && typeof parsed.i === 'string') return { t: parsed.t, i: parsed.i };
  } catch { /* ungueltiger Cursor -> von vorn */ }
  return null;
}
// Beide Tabellen liefern je limit+1 Zeilen hinter dem Cursor; hier werden sie stabil nach (created_at, id)
// absteigend gemischt, auf limit gekuerzt und der Cursor fuer die naechste Seite gesetzt. Reine Funktion
// (kein DB-Zugriff), damit Reihenfolge und Blaetterlogik unabhaengig von MariaDB testbar sind.
export function historyPage<T extends { created_at: Date | string; id: string }>(rows: T[], limit: number): { entries: T[]; next_cursor: string | null } {
  const sorted = rows.slice().sort((a, b) => {
    const diff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    return diff !== 0 ? diff : (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  });
  const entries = sorted.slice(0, limit);
  const last = entries[entries.length - 1];
  return { entries, next_cursor: sorted.length > limit && last ? encodeHistoryCursor(last.created_at, last.id) : null };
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

  // Vollstaendige, serverseitig nach Monat gefilterte und paginierte Historie der eigenen Buchungen. Anders als
  // /work-time-entries (feste letzte 20) blaettert die App hier beliebig weit zurueck, ohne alles zu laden. Jede
  // Tabelle liefert nur die naechsten limit+1 Zeilen hinter dem Cursor; der Mehr-Eintrag entscheidet ueber next_cursor.
  app.get('/api/v2/work-time-entries/history', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req);
      const parsed = z.object({
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        limit: z.coerce.number().int().min(1).max(100).default(100),
        cursor: z.string().max(256).optional()
      }).strict().safeParse(req.query);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
      const cursor = parsed.data.cursor === undefined ? null : decodeHistoryCursor(parsed.data.cursor);
      if (parsed.data.cursor !== undefined && !cursor) return reply.code(400).send({ error: 'invalid_cursor' });
      const limit = parsed.data.limit;
      const monthStart = new Date(`${parsed.data.month}-01T00:00:00.000Z`);
      const monthEnd = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
      // Keyset ueber (created_at, id) absteigend; dieselbe Reihenfolge in beiden Tabellen, damit das Mischen stabil bleibt.
      const keyset = <T>(q: any): T => {
        let query = q.where('e.created_at', '>=', monthStart).where('e.created_at', '<', monthEnd);
        if (cursor) {
          const ts = new Date(cursor.t);
          query = query.where((eb: any) => eb.or([
            eb('e.created_at', '<', ts),
            eb.and([eb('e.created_at', '=', ts), eb('e.id', '<', cursor.i)])
          ]));
        }
        // Kysely-Abfragen sind nicht "thenable": ohne execute() laege in Promise.all nur der Builder vor.
        return query.orderBy('e.created_at', 'desc').orderBy('e.id', 'desc').limit(limit + 1).execute();
      };
      const [ticketRows, todoRows] = await Promise.all([
        keyset(app.db.selectFrom('ticket_time_entries as e')
          .leftJoin('tickets as t', 't.id', 'e.ticket_id')
          .selectAll('e').select('t.ticket_number')
          .where('e.user_id', '=', uid)) as any,
        keyset(app.db.selectFrom('admin_todo_time_entries as e')
          .selectAll('e').where('e.user_id', '=', uid)) as any
      ]);
      const [ticketDek, todoDek] = await Promise.all([
        ensureDek(app.db, deps.keyProvider, 'ticket_time_entries.note'),
        ensureDek(app.db, deps.keyProvider, 'admin_todo_time_entries.note')
      ]);
      const context = (tableName: string, recordId: string) => ({
        installationId: deps.env.INSTALLATION_ID, tableName, recordId, fieldName: 'note'
      });
      const merged = [
        ...ticketRows.map((row: any) => ({
          id: row.id, kind: 'ticket' as const, ticket_id: row.ticket_id, todo_id: null,
          ticket_number: row.ticket_number, minutes: row.minutes, started_at: row.started_at,
          ended_at: row.ended_at, created_at: row.created_at,
          activity: row.note_enc
            ? fieldCipher.decryptField(row.note_enc, ticketDek, context('ticket_time_entries', row.id))
            : row.note ?? ''
        })),
        ...todoRows.map((row: any) => ({
          id: row.id, kind: 'todo' as const, ticket_id: null, todo_id: row.todo_id,
          ticket_number: null, minutes: row.minutes, started_at: row.started_at,
          ended_at: row.ended_at, created_at: row.created_at,
          activity: row.note_enc
            ? fieldCipher.decryptField(row.note_enc, todoDek, context('admin_todo_time_entries', row.id))
            : ''
        }))
      ];
      reply.header('Cache-Control', 'no-store');
      return historyPage(merged, limit);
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

  const pushDeps = () => ({ db: app.db, env: deps.env, keyProvider: deps.keyProvider });
  // Andere Geraete der Person wecken; das ausloesende Geraet hat den Stand bereits aus der Antwort.
  const wakeOthers = (req: FastifyRequest, uid: string) =>
    wakeUserDevicesLater(pushDeps(), uid, 'timer', { excludeDeviceId: req.ticketSession?.mobileDeviceId ?? null, log: req.log });

  app.get('/api/v2/work-timer', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req);
      const timer = await app.db.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).executeTakeFirst() || null;
      const etag = timerEtag(timer);
      const known = req.headers['if-none-match'];
      if (typeof known === 'string' && known.split(',').map(value => value.trim().replace(/^W\//, '')).includes(etag)) {
        return reply.code(304).header('etag', etag).header('Cache-Control', 'no-store').send();
      }
      return sendTimer(reply, timer);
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
          todo_id: parsed.data.todoId || null, started_at: new Date(), stopped_at: null, paused_at: null, paused_ms: 0, revision: 1 };
        await trx.insertInto('ticket_work_timers').values(timer).execute();
        return { conflict: false, timer };
      });
      if (!result) return reply.code(404).send({ error: 'ticket_not_available' });
      if (!result.conflict) wakeOthers(req, uid);
      // 409: Es laeuft bereits ein Timer (ggf. auf einem anderen Geraet gestartet) -- die Antwort enthaelt ihn.
      return sendTimer(reply, result.timer, { conflict: result.conflict }, result.conflict ? 409 : 201);
    } catch (error) { return routeError(app, reply, error); }
  });
  app.post('/api/v2/work-timer/:id/stop', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req); const { id } = req.params as { id: string };
      const result = await app.db.transaction().execute(async trx => {
        const row = await trx.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!row) return null;
        if (timerPreconditionFails(req.headers['if-match'], row)) return { changed: true as const, timer: row };
        if (row.stopped_at) return { timer: row, changedNow: false };
        const stopped_at = new Date();
        // Eine laufende Pause endet mit dem Stopp und zaehlt nicht als Arbeitszeit.
        const pause = closePause(row, stopped_at);
        const revision = Number(row.revision ?? 1) + 1;
        await trx.updateTable('ticket_work_timers').set({ stopped_at, ...pause, revision }).where('user_id', '=', uid).where('id', '=', id).execute();
        return { timer: { ...row, stopped_at, ...pause, revision }, changedNow: true };
      });
      if (!result) return reply.code(404).send({ error: 'timer_not_found' });
      if ('changed' in result) return sendTimer(reply, result.timer, { error: 'timer_changed' }, 412);
      if (result.changedNow) wakeOthers(req, uid);
      return sendTimer(reply, result.timer);
    } catch (error) { return routeError(app, reply, error); }
  });
  // Pausieren/Fortsetzen (z. B. Mittagspause). Wiederholte Aufrufe aendern nichts (sicher bei Netzabbruechen).
  app.post('/api/v2/work-timer/:id/pause', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req); const { id } = req.params as { id: string };
      const result = await app.db.transaction().execute(async trx => {
        const row = await trx.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!row) return null;
        if (timerPreconditionFails(req.headers['if-match'], row)) return { changed: true as const, timer: row };
        if (row.stopped_at) return { stopped: true as const, timer: row };
        if (row.paused_at) return { timer: row, changedNow: false };
        const paused_at = new Date();
        const revision = Number(row.revision ?? 1) + 1;
        await trx.updateTable('ticket_work_timers').set({ paused_at, revision }).where('user_id', '=', uid).where('id', '=', id).execute();
        return { timer: { ...row, paused_at, revision }, changedNow: true };
      });
      if (!result) return reply.code(404).send({ error: 'timer_not_found' });
      if ('changed' in result) return sendTimer(reply, result.timer, { error: 'timer_changed' }, 412);
      if ('stopped' in result) return sendTimer(reply, result.timer, { error: 'timer_stopped' }, 409);
      if (result.changedNow) wakeOthers(req, uid);
      return sendTimer(reply, result.timer);
    } catch (error) { return routeError(app, reply, error); }
  });
  app.post('/api/v2/work-timer/:id/resume', async (req, reply) => {
    try {
      const { uid } = requireAdmin(req); const { id } = req.params as { id: string };
      const result = await app.db.transaction().execute(async trx => {
        const row = await trx.selectFrom('ticket_work_timers').selectAll().where('user_id', '=', uid).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!row) return null;
        if (timerPreconditionFails(req.headers['if-match'], row)) return { changed: true as const, timer: row };
        if (row.stopped_at) return { stopped: true as const, timer: row };
        if (!row.paused_at) return { timer: row, changedNow: false };
        const pause = closePause(row, new Date());
        const revision = Number(row.revision ?? 1) + 1;
        await trx.updateTable('ticket_work_timers').set({ ...pause, revision }).where('user_id', '=', uid).where('id', '=', id).execute();
        return { timer: { ...row, ...pause, revision }, changedNow: true };
      });
      if (!result) return reply.code(404).send({ error: 'timer_not_found' });
      if ('changed' in result) return sendTimer(reply, result.timer, { error: 'timer_changed' }, 412);
      if ('stopped' in result) return sendTimer(reply, result.timer, { error: 'timer_stopped' }, 409);
      if (result.changedNow) wakeOthers(req, uid);
      return sendTimer(reply, result.timer);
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
        // Bereits abgeschlossen (z. B. auf einem anderen Geraet) bzw. noch nicht gestoppt -- eindeutig unterscheidbar.
        if (!timer) return { missing: true as const };
        if (timerPreconditionFails(req.headers['if-match'], timer)) return { changed: timer };
        if (!timer.stopped_at) return null;
        req.auditDetail = { ticketId: timer.ticket_id };
        const entryId = randomUUID(); const measured = timerMinutes(new Date(timer.started_at), new Date(timer.stopped_at), Number(timer.paused_ms ?? 0));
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
      // 409 wie bisher (aeltere Clients), aber eigener Code: der Timer existiert nicht mehr (z. B. anderswo abgeschlossen).
      if (result && 'missing' in result) return sendTimer(reply, null, { error: 'timer_not_found' }, 409);
      if (result && 'changed' in result) return sendTimer(reply, result.changed, { error: 'timer_changed' }, 412);
      if (result) wakeOthers(req, session.uid);
      return result ? reply.code(201).send({ ...result, server_time: new Date().toISOString() }) : reply.code(409).send({ error: 'timer_not_stopped' });
    } catch (error) { return routeError(app, reply, error); }
  });
}
