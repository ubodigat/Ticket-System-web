/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Welcher Geschaeftszeiten-Kalender fuer ein Ticket gilt, und die Fristen offener Tickets dazu.
//
//   Standard      Geschaeftszeiten aus den Systemeinstellungen, in der Zeitzone des Unternehmens
//   Standorte     eigene Zeitzone, Zeiten und Feiertage fuer bestimmte Gruppen (auch deren Untergruppen)
//
// Massgeblich ist die Gruppe, der das Ticket zugewiesen ist: deren Arbeitszeit zaehlt.
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { mysqlTimestamp } from '../db/date.js';
import { modulesFromConfig } from './modules.js';
import { isWaitingStatus } from './status.js';
import { businessTimeBetween, calculateSlaDueAt, isTimeZone, type BusinessHoursConfig } from './sla.js';

export const DEFAULT_SLA_HOURS: Readonly<Record<string, number>> = { Niedrig: 72, Normal: 48, Hoch: 24, Kritisch: 4 };
export const DEFAULT_TIME_ZONE = 'Europe/Berlin';

// Einstellungen, deren Aenderung die Fristen offener Tickets verschiebt.
export const SLA_SETTING_KEYS = ['slaHoursByPriority', 'businessHours', 'slaCalendars', 'companyBrandingConfig', 'modules'] as const;

export interface SlaCalendar extends Omit<BusinessHoursConfig, 'enabled'> { name: string; timeZone: string; groupIds: string[] }

export function companyTimeZone(config: Record<string, any> | null | undefined): string {
  const value = config?.companyBrandingConfig?.timezone;
  return isTimeZone(value) ? value : DEFAULT_TIME_ZONE;
}

export async function loadCompanyTimeZone(db: Kysely<Database>): Promise<string> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  try { return companyTimeZone(row?.config_json ? JSON.parse(row.config_json) : null); } catch { return DEFAULT_TIME_ZONE; }
}

export interface SlaContext {
  active: boolean;
  hours: Record<string, number>;
  calendarFor: (groupId: string | null) => BusinessHoursConfig | undefined;
}

export function slaContext(config: Record<string, any>, groups: ReadonlyArray<{ id: string; parent_id: string | null }>): SlaContext {
  const timeZone = companyTimeZone(config);
  const stored = config.businessHours as BusinessHoursConfig | undefined;
  const standard = stored && stored.enabled !== false ? { ...stored, timeZone } : undefined;
  const byGroup = new Map<string, BusinessHoursConfig>();
  if (standard) for (const calendar of (config.slaCalendars ?? []) as SlaCalendar[]) {
    const usable = { ...calendar, timeZone: isTimeZone(calendar.timeZone) ? calendar.timeZone : timeZone };
    for (const id of calendar.groupIds ?? []) if (!byGroup.has(id)) byGroup.set(id, usable);
  }
  const parents = new Map(groups.map(group => [group.id, group.parent_id]));
  return {
    active: modulesFromConfig(config).sla,
    hours: { ...DEFAULT_SLA_HOURS, ...(config.slaHoursByPriority ?? {}) },
    calendarFor: groupId => {
      const seen = new Set<string>();
      for (let id = groupId; id && !seen.has(id); id = parents.get(id) ?? null) {
        const found = byGroup.get(id);
        if (found) return found;
        seen.add(id);
      }
      return standard;
    }
  };
}

export async function loadSlaContext(db: Kysely<Database>): Promise<SlaContext> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  let config: Record<string, any> = {};
  try { config = row?.config_json ? JSON.parse(row.config_json) : {}; } catch { config = {}; }
  const groups = config.slaCalendars?.length ? await db.selectFrom('groups').select(['id', 'parent_id']).execute() : [];
  return slaContext(config, groups);
}

export interface SlaTicket {
  created_at: Date | string;
  priority: string;
  assigned_group_id: string | null;
  status: string;
  waiting_since: Date | string | null;
  sla_paused_ms: number | string | null;
}

export function dueAtOf(context: SlaContext, ticket: Pick<SlaTicket, 'created_at' | 'priority' | 'assigned_group_id' | 'sla_paused_ms'>): Date | null {
  return calculateSlaDueAt(new Date(ticket.created_at), ticket.priority,
    { slaHoursByPriority: context.hours, businessHours: context.calendarFor(ticket.assigned_group_id) }, Number(ticket.sla_paused_ms) || 0);
}

// Spalten, die sich mit einer Aenderung am Ticket mitaendern: neue Prioritaet oder Gruppe -> neue
// Frist; Ende von "Warten auf ..." -> die gewartete Geschaeftszeit kommt obendrauf.
export function slaChanges(context: SlaContext, ticket: SlaTicket, next: { priority?: string | undefined; assigned_group_id?: string | null | undefined; status?: string | undefined },
  now = new Date()): { sla_due_at?: string | null; sla_paused_ms?: number } {
  if (!context.active) return {};
  const resumed = next.status !== undefined && isWaitingStatus(ticket.status) && !isWaitingStatus(next.status) && ticket.waiting_since !== null;
  const changed = resumed || (next.priority !== undefined && next.priority !== ticket.priority)
    || (next.assigned_group_id !== undefined && next.assigned_group_id !== ticket.assigned_group_id);
  if (!changed) return {};
  const paused = (Number(ticket.sla_paused_ms) || 0)
    + (resumed ? businessTimeBetween(new Date(ticket.waiting_since!), now, context.calendarFor(ticket.assigned_group_id)) : 0);
  const due = dueAtOf(context, { ...ticket, priority: next.priority ?? ticket.priority,
    assigned_group_id: next.assigned_group_id !== undefined ? next.assigned_group_id : ticket.assigned_group_id, sla_paused_ms: paused });
  return { sla_due_at: due ? mysqlTimestamp(due) : null, ...(resumed ? { sla_paused_ms: Math.round(paused) } : {}) };
}

// Fristen aller offenen Tickets neu berechnen: nach geaenderten Einstellungen und beim Start.
export async function recalculateOpenTickets(db: Kysely<Database>): Promise<number> {
  const context = await loadSlaContext(db);
  if (!context.active) return 0;
  const tickets = await db.selectFrom('tickets')
    .select(['id', 'created_at', 'priority', 'assigned_group_id', 'sla_paused_ms', 'sla_due_at'])
    .where('archived_at', 'is', null).where('status', '!=', 'Geschlossen').execute();
  let updated = 0;
  for (const ticket of tickets) {
    const due = dueAtOf(context, ticket);
    const before = ticket.sla_due_at ? new Date(ticket.sla_due_at).getTime() : null;
    // Gespeichert wird auf die Sekunde genau.
    if (before === null ? due === null : due !== null && Math.abs(due.getTime() - before) < 2000) continue;
    await db.updateTable('tickets').set({ sla_due_at: due ? mysqlTimestamp(due) : null }).where('id', '=', ticket.id).execute();
    updated++;
  }
  return updated;
}
