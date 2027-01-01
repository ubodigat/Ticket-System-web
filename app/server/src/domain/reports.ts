/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Auswertung: gerechnet wird in der Datenbank, uebertragen werden nur Summen. Zeitraeume sind
// Kalendertage in der Zeitzone des Unternehmens. Bereits am Ticket gespeicherte Werte (erste Antwort,
// Frist, Abschluss) ersparen das Durchsuchen von Nachrichten. Archivierte Tickets zaehlen mit,
// zusammengefuehrte nicht (sie stecken im Zielticket).
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db/types.js';
import { localDay, localToInstant, nextDay, type LocalDay } from './sla.js';
import type { TicketScope } from './ticketAccess.js';
import { visibleTickets } from './ticketQuery.js';

export const REPORT_RANGES = ['7', '30', '90', '365', 'month', 'previous-month', 'year', 'all', 'custom'] as const;
export const REPORT_GROUPS = ['status', 'category', 'priority', 'staff'] as const;
export type ReportGroup = typeof REPORT_GROUPS[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'invalid_date');
const range = {
  range: z.enum(REPORT_RANGES).default('30'),
  from: day.optional(),
  until: day.optional()
};
const customComplete = (value: { range: string; from?: string | undefined; until?: string | undefined }) =>
  value.range !== 'custom' || (!!value.from && !!value.until && value.from <= value.until);
export const reportSchema = z.object(range).strict().refine(customComplete, 'invalid_period');
export const reportGroupSchema = z.object({
  ...range,
  group: z.enum(REPORT_GROUPS),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0)
}).strict().refine(customComplete, 'invalid_period');

export interface ReportPeriod { since: Date; until: Date }

const parseDay = (value: string): LocalDay => {
  const [year = 0, month = 0, dayOfMonth = 0] = value.split('-').map(Number);
  return { year, month, day: dayOfMonth };
};

// Ganze Kalendertage in der Zeitzone; "until" ist ausschliesslich (Beginn des Folgetags bzw. jetzt).
export function reportPeriod(query: { range: string; from?: string | undefined; until?: string | undefined }, timeZone: string, now = new Date()): ReportPeriod {
  const start = (value: LocalDay) => new Date(localToInstant(value, 0, timeZone));
  const today = localDay(now, timeZone);
  const end = new Date(now.getTime() + 1);
  switch (query.range) {
    case 'custom': return { since: start(parseDay(query.from!)), until: start(nextDay(parseDay(query.until!))) };
    case 'month': return { since: start({ ...today, day: 1 }), until: end };
    case 'previous-month': {
      const previous = today.month === 1 ? { year: today.year - 1, month: 12, day: 1 } : { year: today.year, month: today.month - 1, day: 1 };
      return { since: start(previous), until: start({ ...today, day: 1 }) };
    }
    case 'year': return { since: start({ year: today.year, month: 1, day: 1 }), until: end };
    case 'all': return { since: new Date(0), until: end };
    // Letzte n Tage einschliesslich heute.
    default: return { since: start(nextDay({ ...today, day: today.day - Number(query.range) })), until: end };
  }
}

const seconds = (value: unknown): number | null => (value === null || value === undefined ? null : Math.round(Number(value)));

const ticketsIn = (db: Kysely<Database>, scope: TicketScope) => {
  const visible = visibleTickets(scope);
  const query = db.selectFrom('tickets').where('tickets.merged_into_ticket_id', 'is', null);
  return visible ? query.where(visible) : query;
};

const responseSeconds = (until: Date) =>
  sql<number | null>`AVG(CASE WHEN first_response_at >= created_at AND first_response_at < ${until} THEN TIMESTAMPDIFF(SECOND, created_at, first_response_at) END)`;

export interface ReportSummary {
  created: number;
  closed: number;
  avgFirstResponseSeconds: number | null;
  avgResolutionSeconds: number | null;
  withDeadline: number;
  deadlineMet: number;
  open: number;
  overdue: number;
}

export async function reportSummary(db: Kysely<Database>, scope: TicketScope, { since, until }: ReportPeriod, now = new Date()): Promise<ReportSummary> {
  const due = sql`COALESCE(custom_due_at, sla_due_at)`;
  const [created, closed, open] = await Promise.all([
    ticketsIn(db, scope).select([sql<number>`COUNT(*)`.as('count'), responseSeconds(until).as('response')])
      .where('tickets.created_at', '>=', since).where('tickets.created_at', '<', until).executeTakeFirstOrThrow(),
    ticketsIn(db, scope).select([
      sql<number>`COUNT(*)`.as('count'),
      sql<number | null>`AVG(TIMESTAMPDIFF(SECOND, created_at, closed_at))`.as('resolution'),
      sql<number>`COUNT(${due})`.as('with_deadline'),
      sql<number | null>`SUM(closed_at <= ${due})`.as('met')
    ]).where('tickets.closed_at', '>=', since).where('tickets.closed_at', '<', until).where('tickets.status', '=', 'Geschlossen').executeTakeFirstOrThrow(),
    // Stand jetzt, unabhaengig vom Zeitraum. Wartet ein Ticket, steht die Uhr seit Beginn der Wartezeit.
    ticketsIn(db, scope).select([
      sql<number>`COUNT(*)`.as('count'),
      sql<number | null>`SUM(${due} < CASE WHEN custom_due_at IS NULL THEN COALESCE(waiting_since, ${now}) ELSE ${now} END)`.as('overdue')
    ]).where('tickets.archived_at', 'is', null).where('tickets.status', '!=', 'Geschlossen').executeTakeFirstOrThrow()
  ]);
  return {
    created: Number(created.count), closed: Number(closed.count),
    avgFirstResponseSeconds: seconds(created.response), avgResolutionSeconds: seconds(closed.resolution),
    withDeadline: Number(closed.with_deadline), deadlineMet: Number(closed.met ?? 0),
    open: Number(open.count), overdue: Number(open.overdue ?? 0)
  };
}

export interface ReportRow { key: string; count: number; closed?: number; avgFirstResponseSeconds?: number | null }
export interface ReportPage { rows: ReportRow[]; nextOffset: number | null }

// Erstellte Tickets nach Status, Kategorie oder Prioritaet bzw. je zustaendiger Person, seitenweise.
export async function reportGroup(db: Kysely<Database>, scope: TicketScope, { since, until }: ReportPeriod,
  { group, limit, offset }: { group: ReportGroup; limit: number; offset: number }): Promise<ReportPage> {
  const page = (rows: ReportRow[]): ReportPage => ({ rows: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null });
  if (group !== 'staff') {
    const rows = await ticketsIn(db, scope).select([`tickets.${group} as key`, sql<number>`COUNT(*)`.as('count')])
      .where('tickets.created_at', '>=', since).where('tickets.created_at', '<', until)
      .groupBy(`tickets.${group}`).orderBy('count', 'desc').orderBy('key').limit(limit + 1).offset(offset).execute();
    return page(rows.map(row => ({ key: row.key ?? '', count: Number(row.count) })));
  }
  const inPeriod = (column: 'created_at' | 'closed_at') => sql`(${sql.ref(column)} >= ${since} AND ${sql.ref(column)} < ${until})`;
  const rows = await ticketsIn(db, scope).select([
    'tickets.assigned_to_username as key',
    sql<number | null>`SUM(${inPeriod('created_at')})`.as('count'),
    sql<number | null>`SUM(${inPeriod('closed_at')} AND status = 'Geschlossen')`.as('closed'),
    sql<number | null>`AVG(CASE WHEN ${inPeriod('created_at')} AND first_response_at >= created_at AND first_response_at < ${until}
      THEN TIMESTAMPDIFF(SECOND, created_at, first_response_at) END)`.as('response')
  ]).where('tickets.assigned_to_username', 'is not', null)
    .where(eb => eb.or([
      eb.and([eb('tickets.created_at', '>=', since), eb('tickets.created_at', '<', until)]),
      eb.and([eb('tickets.closed_at', '>=', since), eb('tickets.closed_at', '<', until)])
    ]))
    .groupBy('tickets.assigned_to_username').orderBy('key').limit(limit + 1).offset(offset).execute();
  return page(rows.map(row => ({ key: row.key ?? '', count: Number(row.count ?? 0), closed: Number(row.closed ?? 0), avgFirstResponseSeconds: seconds(row.response) })));
}

// Fehlende Werte fuer Tickets aus der Zeit vor der Spalte einmalig nachtragen.
export async function backfillFirstResponses(db: Kysely<Database>): Promise<number> {
  const result = await sql`UPDATE tickets t JOIN (
      SELECT m.ticket_id, MIN(m.created_at) AS first_at FROM ticket_messages m JOIN tickets k ON k.id = m.ticket_id
      WHERE k.first_response_at IS NULL AND m.sender_role <> 'user' AND NOT (m.sender_user_id <=> k.created_by_user_id)
      GROUP BY m.ticket_id
    ) r ON r.ticket_id = t.id SET t.first_response_at = r.first_at WHERE t.first_response_at IS NULL`.execute(db);
  return Number(result.numAffectedRows ?? 0);
}
