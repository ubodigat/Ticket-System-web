/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Monitoring (monitoring.html, Tagesuebersicht der Webhooks): Lage der Tickets jetzt und in den letzten Tagen. Es werden
// nur Summen uebertragen. Zahlen je Person gibt es nur, wenn die Organisation das in der Auswertung erlaubt hat, und
// nie in der Anzeige ohne Anmeldung; Titel, Namen der Anfragenden und Inhalte kommen hier nicht vor.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { modulesFromConfig } from './modules.js';
import { reportPeriod, reportSummary } from './reports.js';
import { localDay } from './sla.js';
import { TICKET_STATUSES } from './status.js';
import type { TicketScope } from './ticketAccess.js';
import { visibleTickets } from './ticketQuery.js';

export const FULL_SCOPE: TicketScope = { all: true, uid: '', role: 'superadmin', visibleGroupIds: new Set(), participantTicketIds: null };
const DAYS = 14;
const CLOSED = 'Geschlossen';

export interface CountRow { key: string; count: number }
export interface MonitoringSnapshot {
  generatedAt: string;
  timeZone: string;
  sla: boolean;
  tickets: {
    open: number; unassigned: number; waiting: number; overdue: number | null; createdToday: number; closedToday: number;
    oldestOpenSeconds: number | null; age: { day: number; week: number; month: number; older: number };
    byStatus: CountRow[]; byPriority: CountRow[]; byCategory: CountRow[]; byGroup: CountRow[];
    last30: { created: number; closed: number; avgFirstResponseSeconds: number | null; avgResolutionSeconds: number | null; deadlineMet: number; withDeadline: number };
    daily: Array<{ day: string; created: number; closed: number }>;
  };
  staff: CountRow[] | null;
  devices: { total: number; inUse: number; inStock: number; maintenance: number; defective: number; maintenanceOverdue: number; warrantyExpiring: number } | null;
  satisfaction: { average: number | null; count: number } | null;
  system: { uptimeSeconds: number; mailQueued: number; mailFailed: number; webhooksActive: number; webhooksFailing: number; jobFailures24h: number } | null;
}

const dayKey = (instant: Date | number, timeZone: string) => {
  const d = localDay(instant, timeZone);
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
};

// Freigabeschluessel der Anzeige ohne Anmeldung: gespeichert wird nur der Hash.
export const newMonitoringToken = () => randomBytes(24).toString('base64url');
export const hashMonitoringToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
export function monitoringTokenMatches(token: string | undefined, storedHash: string | null | undefined): boolean {
  if (!token || !storedHash || token.length > 100) return false;
  const actual = Buffer.from(hashMonitoringToken(token), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function monitoringSnapshot(db: Kysely<Database>, options: {
  scope: TicketScope; config: Record<string, any>; timeZone: string; personal: boolean; includeSystem: boolean; now?: Date;
}): Promise<MonitoringSnapshot> {
  const now = options.now ?? new Date();
  const { timeZone, config } = options;
  const modules = modulesFromConfig(config);
  const visible = visibleTickets(options.scope);
  const base = () => {
    const query = db.selectFrom('tickets').where('tickets.merged_into_ticket_id', 'is', null);
    return visible ? query.where(visible) : query;
  };
  const open = () => base().where('tickets.archived_at', 'is', null).where('tickets.status', '!=', CLOSED);
  const count = sql<number>`COUNT(*)`;
  const todayStart = reportPeriod({ range: '1' }, timeZone, now).since;
  const seriesStart = reportPeriod({ range: String(DAYS) }, timeZone, now).since;
  const due = sql`COALESCE(tickets.custom_due_at, tickets.sla_due_at)`;

  const [totals, byStatus, byPriority, byCategory, byGroup, createdRows, closedRows, last30, staff] = await Promise.all([
    open().select([
      count.as('open'),
      sql<number | null>`SUM(tickets.assigned_to_user_id IS NULL AND tickets.assigned_group_id IS NULL)`.as('unassigned'),
      sql<number | null>`SUM(tickets.status LIKE 'Warten auf%')`.as('waiting'),
      sql<number | null>`SUM(${due} < CASE WHEN tickets.custom_due_at IS NULL THEN COALESCE(tickets.waiting_since, ${now}) ELSE ${now} END)`.as('overdue'),
      sql<Date | null>`MIN(tickets.created_at)`.as('oldest'),
      sql<number | null>`SUM(tickets.created_at >= ${new Date(now.getTime() - 86_400_000)})`.as('day'),
      sql<number | null>`SUM(tickets.created_at < ${new Date(now.getTime() - 86_400_000)} AND tickets.created_at >= ${new Date(now.getTime() - 7 * 86_400_000)})`.as('week'),
      sql<number | null>`SUM(tickets.created_at < ${new Date(now.getTime() - 7 * 86_400_000)} AND tickets.created_at >= ${new Date(now.getTime() - 30 * 86_400_000)})`.as('month')
    ]).executeTakeFirstOrThrow(),
    open().select(['tickets.status as key', count.as('count')]).groupBy('tickets.status').execute(),
    open().select(['tickets.priority as key', count.as('count')]).groupBy('tickets.priority').execute(),
    open().select(['tickets.category as key', count.as('count')]).groupBy('tickets.category').orderBy('count', 'desc').limit(8).execute(),
    open().leftJoin('groups', 'groups.id', 'tickets.assigned_group_id').select(['groups.name as key', count.as('count')])
      .groupBy('groups.name').orderBy('count', 'desc').limit(8).execute(),
    base().select('tickets.created_at as at').where('tickets.created_at', '>=', seriesStart).limit(50_000).execute(),
    base().select('tickets.closed_at as at').where('tickets.closed_at', '>=', seriesStart).where('tickets.status', '=', CLOSED).limit(50_000).execute(),
    reportSummary(db, options.scope, reportPeriod({ range: '30' }, timeZone, now), now),
    options.personal
      ? open().select(['tickets.assigned_to_username as key', count.as('count')]).where('tickets.assigned_to_username', 'is not', null)
        .groupBy('tickets.assigned_to_username').orderBy('count', 'desc').limit(15).execute()
      : Promise.resolve(null)
  ]);

  const days = new Map<string, { created: number; closed: number }>();
  for (let i = DAYS - 1; i >= 0; i--) days.set(dayKey(now.getTime() - i * 86_400_000, timeZone), { created: 0, closed: 0 });
  for (const row of createdRows) { const entry = row.at && days.get(dayKey(new Date(row.at), timeZone)); if (entry) entry.created++; }
  for (const row of closedRows) { const entry = row.at && days.get(dayKey(new Date(row.at), timeZone)); if (entry) entry.closed++; }
  const today = days.get(dayKey(now, timeZone)) ?? { created: 0, closed: 0 };
  const rows = (list: Array<{ key: string | null; count: number | string }>) => list.map(row => ({ key: row.key ?? '', count: Number(row.count) }));
  const statusRows = rows(byStatus);
  const openTotal = Number(totals.open);
  const oldest = totals.oldest ? new Date(totals.oldest) : null;

  const devices = modules.devices ? await deviceCounts(db, now) : null;
  const satisfaction = modules.satisfaction ? await db.selectFrom('ticket_feedback')
    .select([sql<number | null>`AVG(rating)`.as('average'), count.as('count')])
    .where('created_at', '>=', new Date(now.getTime() - 30 * 86_400_000)).executeTakeFirst()
    .then(row => ({ average: row?.average === null || row?.average === undefined ? null : Math.round(Number(row.average) * 10) / 10, count: Number(row?.count ?? 0) })) : null;

  return {
    generatedAt: now.toISOString(), timeZone, sla: modules.sla,
    tickets: {
      open: openTotal, unassigned: Number(totals.unassigned ?? 0), waiting: Number(totals.waiting ?? 0),
      overdue: modules.sla ? Number(totals.overdue ?? 0) : null,
      createdToday: today.created, closedToday: today.closed,
      oldestOpenSeconds: oldest ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 1000)) : null,
      age: { day: Number(totals.day ?? 0), week: Number(totals.week ?? 0), month: Number(totals.month ?? 0),
        older: Math.max(0, openTotal - Number(totals.day ?? 0) - Number(totals.week ?? 0) - Number(totals.month ?? 0)) },
      // Feste Reihenfolge des Arbeitsablaufs, auch fuer Status ohne Tickets.
      byStatus: TICKET_STATUSES.filter(status => status !== CLOSED).map(key => ({ key, count: statusRows.find(row => row.key === key)?.count ?? 0 })),
      byPriority: rows(byPriority), byCategory: rows(byCategory), byGroup: rows(byGroup),
      last30: {
        created: last30.created, closed: last30.closed, avgFirstResponseSeconds: last30.avgFirstResponseSeconds,
        avgResolutionSeconds: last30.avgResolutionSeconds, deadlineMet: modules.sla ? last30.deadlineMet : 0, withDeadline: modules.sla ? last30.withDeadline : 0
      },
      daily: [...days.entries()].map(([day, value]) => ({ day, ...value }))
    },
    staff: staff ? rows(staff) : null,
    devices, satisfaction,
    system: options.includeSystem ? await systemCounts(db, now) : null
  };
}

async function deviceCounts(db: Kysely<Database>, now: Date): Promise<NonNullable<MonitoringSnapshot['devices']>> {
  const today = now.toISOString().slice(0, 10);
  const soon = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
  const [devices, overdue] = await Promise.all([
    db.selectFrom('devices').select([
      sql<number>`COUNT(*)`.as('total'),
      sql<number | null>`SUM(status = 'in_use' OR status = 'loaned')`.as('in_use'),
      sql<number | null>`SUM(status = 'in_stock')`.as('in_stock'),
      sql<number | null>`SUM(status = 'maintenance')`.as('maintenance'),
      sql<number | null>`SUM(asset_condition = 'defective')`.as('defective'),
      sql<number | null>`SUM(warranty_until >= ${today} AND warranty_until <= ${soon})`.as('warranty')
    ]).where('archived_at', 'is', null).executeTakeFirstOrThrow(),
    db.selectFrom('asset_maintenance_plans').innerJoin('devices', 'devices.id', 'asset_maintenance_plans.device_id')
      .select(sql<number>`COUNT(*)`.as('count')).where('asset_maintenance_plans.active', '=', true)
      .where('asset_maintenance_plans.next_due', '<', new Date(today)).where('devices.archived_at', 'is', null).executeTakeFirstOrThrow()
  ]);
  return {
    total: Number(devices.total), inUse: Number(devices.in_use ?? 0), inStock: Number(devices.in_stock ?? 0), maintenance: Number(devices.maintenance ?? 0),
    defective: Number(devices.defective ?? 0), maintenanceOverdue: Number(overdue.count), warrantyExpiring: Number(devices.warranty ?? 0)
  };
}

async function systemCounts(db: Kysely<Database>, now: Date): Promise<NonNullable<MonitoringSnapshot['system']>> {
  const since = new Date(now.getTime() - 86_400_000);
  const [mail, dead, hooks, failures] = await Promise.all([
    db.selectFrom('jobs').select(sql<number>`COUNT(*)`.as('count')).where('status', 'in', ['queued', 'running']).executeTakeFirst(),
    db.selectFrom('job_dead_letter').select(sql<number>`COUNT(*)`.as('count')).executeTakeFirst(),
    db.selectFrom('webhooks').select([sql<number>`COUNT(*)`.as('active'), sql<number | null>`SUM(failures > 0)`.as('failing')]).where('active', '=', true).executeTakeFirst(),
    db.selectFrom('global_audit_log').select(sql<number>`COUNT(*)`.as('count')).where('action', 'in', ['system.job_failed', 'audit.forward_failed'])
      .where('created_at', '>=', since).executeTakeFirst()
  ]);
  return {
    uptimeSeconds: Math.round(process.uptime()), mailQueued: Number(mail?.count ?? 0), mailFailed: Number(dead?.count ?? 0),
    webhooksActive: Number(hooks?.active ?? 0), webhooksFailing: Number(hooks?.failing ?? 0), jobFailures24h: Number(failures?.count ?? 0)
  };
}
