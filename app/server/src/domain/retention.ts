/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Aufbewahrung und Loeschung nach Regeln (Systemeinstellungen > Aufbewahrung & Löschung, nur Superadmins).
//
//   Frist       beginnt mit dem Schliessen eines Tickets, sonst mit dem Archivieren
//   Loeschen    entfernt das Ticket mit allen Inhalten
//   Anonymisieren  entfernt Texte, Anhaenge und Personenbezug; Nummer, Kategorie, Zeiten und Status
//               bleiben fuer die Auswertung
//   Loeschsperre   (tickets.retention_hold) schliesst ein Ticket von allem aus, z. B. bei einem Rechtsstreit
//
// Ohne Einstellung wird nichts Fachliches geloescht, nur Protokolle und Sitzungen nach den Standardfristen.
// Neue oder geaenderte Regeln greifen fruehestens nach GRACE_MS: ein Versehen laesst sich zuruecknehmen.
import { randomUUID } from 'node:crypto';
import { sql, type ExpressionBuilder, type Kysely } from 'kysely';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import type { Database } from '../db/types.js';

const DAY_MS = 86_400_000;
export const GRACE_MS = DAY_MS;
const BATCH = 50;

// Technische Protokolle, falls nichts anderes eingestellt ist: Anfrage-Eintraege 90 Tage, fachliche Ereignisse
// im Systemprotokoll und technische Eintraege im Ticket-Protokoll 1 Jahr (der fachliche Verlauf bleibt so
// lange wie das Ticket), IP-Adressen und abgelaufene Sitzungen 30 Tage (Security-Audit R-27).
export const RETENTION_DAYS = { requests: 90, audit: 365, ticketActivity: 365, ipAddresses: 30, sessions: 30 } as const;

const days = (min: number, max = 36_500) => z.number().int().min(min).max(max);
const ticketRule = { action: z.enum(['keep', 'anonymize', 'delete']), days: days(1) };
export const retentionConfigSchema = z.object({
  tickets: z.object(ticketRule).strict(),
  // Abweichende Regeln je Kategorie (z. B. laengere Aufbewahrung fuer Vertragsfragen).
  categories: z.array(z.object({ category: z.string().min(1).max(128), ...ticketRule }).strict()).max(200)
    .refine(list => new Set(list.map(rule => rule.category)).size === list.length, 'duplicate_category'),
  // null = nicht automatisch loeschen.
  attachmentsDays: days(1).nullable(),
  accountsDays: days(30).nullable(),
  accountRequestsDays: days(1).nullable(),
  notificationsDays: days(1).nullable(),
  // Untergrenzen beim Protokoll: Spuren sollen sich nicht sofort verwischen lassen. Sicherheitsereignisse
  // bleiben mindestens ein Jahr, weil Vorfaelle oft erst nach Monaten auffallen (Security-Audit I-6).
  logs: z.object({ requests: days(7, 3650), audit: days(RETENTION_DAYS.audit, 3650), ticketActivity: days(30, 3650), ipAddresses: days(1, 365), sessions: days(1, 365) }).strict()
}).strict();
export type RetentionConfig = z.infer<typeof retentionConfigSchema>;
export type StoredRetentionConfig = RetentionConfig & { notBefore?: string };

export const DEFAULT_RETENTION: RetentionConfig = {
  tickets: { action: 'keep', days: 1095 }, categories: [], attachmentsDays: null, accountsDays: null, accountRequestsDays: null,
  notificationsDays: null, logs: { ...RETENTION_DAYS }
};

export function retentionFromConfig(config: Record<string, unknown> | null | undefined): StoredRetentionConfig {
  const stored = (config?.retentionConfig ?? null) as Record<string, unknown> | null;
  if (!stored) return DEFAULT_RETENTION;
  const { notBefore, ...rest } = stored as Record<string, any>;
  // Frueher gespeicherte kuerzere Fristen anheben, statt deshalb alle Regeln zu verwerfen.
  if (Number.isInteger(rest.logs?.audit)) rest.logs = { ...rest.logs, audit: Math.max(rest.logs.audit, RETENTION_DAYS.audit) };
  const parsed = retentionConfigSchema.safeParse(rest);
  // Unlesbare Regeln: lieber nichts loeschen als das Falsche.
  if (!parsed.success) return DEFAULT_RETENTION;
  return { ...parsed.data, ...(typeof notBefore === 'string' ? { notBefore } : {}) };
}

export async function loadRetention(db: Kysely<Database>): Promise<StoredRetentionConfig> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  try { return retentionFromConfig(row?.config_json ? JSON.parse(row.config_json) : null); } catch { return DEFAULT_RETENTION; }
}

// Nach dem Einspielen einer Sicherung: Regeln erst nach der Schonfrist wieder anwenden, sonst waeren gerade
// zurueckgeholte Tickets beim naechsten Durchlauf wieder weg.
export async function delayRetention(db: Kysely<Database>, now = new Date()): Promise<void> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  let config: Record<string, any>;
  try { config = row?.config_json ? JSON.parse(row.config_json) : {}; } catch { return; }
  if (!config.retentionConfig) return;
  const retentionConfig = { ...config.retentionConfig, notBefore: new Date(now.getTime() + GRACE_MS).toISOString() };
  await db.updateTable('app_settings').set({ config_json: JSON.stringify({ ...config, retentionConfig }) }).where('id', '=', 1).execute();
}

// --- Betroffene Datensaetze: dieselben Bedingungen fuer Vorschau und Ausfuehrung ---

type TicketExpression = ExpressionBuilder<Database, 'tickets'>;
const cutoff = (now: Date, count: number) => new Date(now.getTime() - count * DAY_MS);

const endedBefore = (before: Date) => (eb: TicketExpression) => eb.and([
  eb(eb.fn.coalesce('tickets.closed_at', 'tickets.archived_at'), '<=', before),
  eb.or([eb('tickets.status', '=', 'Geschlossen'), eb('tickets.archived_at', 'is not', null)]),
  eb('tickets.retention_hold', '=', false),
  eb.not(eb.exists(eb.selectFrom('tickets as target').select('target.id')
    .whereRef('target.id', '=', 'tickets.merged_into_ticket_id').where('target.retention_hold', '=', true))),
  // Laufende Zeiterfassung: erst beenden lassen.
  eb.not(eb.exists(eb.selectFrom('ticket_work_timers').select('ticket_work_timers.id').whereRef('ticket_work_timers.ticket_id', '=', 'tickets.id')))
]);

interface TicketRule { action: 'anonymize' | 'delete'; days: number; category: string | null; except: string[] }

export function ticketRules(config: RetentionConfig): TicketRule[] {
  const special = config.categories.map(rule => ({ action: rule.action, days: rule.days, category: rule.category, except: [] as string[] }));
  return [...special, { ...config.tickets, category: null, except: config.categories.map(rule => rule.category) }]
    .filter((rule): rule is TicketRule => rule.action !== 'keep');
}

const dueTickets = (db: Kysely<Database>, rule: TicketRule, now: Date) => {
  let query = db.selectFrom('tickets').where(endedBefore(cutoff(now, rule.days)));
  if (rule.action === 'anonymize') query = query.where('tickets.anonymized_at', 'is', null);
  if (rule.category !== null) query = query.where('tickets.category', '=', rule.category);
  else if (rule.except.length) query = query.where(eb => eb.or([eb('tickets.category', 'is', null), eb('tickets.category', 'not in', rule.except)]));
  return query;
};
const dueAttachments = (db: Kysely<Database>, count: number, now: Date) => db.selectFrom('attachments')
  .where('attachments.ticket_id', 'in', eb => eb.selectFrom('tickets').select('tickets.id').where(endedBefore(cutoff(now, count))));
// Superadmins und Personen mit offenen Tickets bleiben immer.
const dueAccounts = (db: Kysely<Database>, count: number, now: Date) => db.selectFrom('users')
  .where('users.account_archived', '=', true).where('users.account_archived_at', '<=', cutoff(now, count)).where('users.role', '!=', 'superadmin')
  .where(eb => eb.not(eb.exists(eb.selectFrom('tickets').select('tickets.id').where('tickets.status', '!=', 'Geschlossen').where('tickets.archived_at', 'is', null)
    .where(inner => inner.or([inner('tickets.created_by_user_id', '=', inner.ref('users.id')), inner('tickets.assigned_to_user_id', '=', inner.ref('users.id'))])))))
  // Eine Loeschsperre am Ticket erhaelt auch das Konto der anfragenden Person.
  .where(eb => eb.not(eb.exists(eb.selectFrom('tickets').select('tickets.id').where('tickets.retention_hold', '=', true)
    .whereRef('tickets.created_by_user_id', '=', 'users.id'))));

export interface RetentionPreview {
  anonymize: number; delete: number; attachments: number; attachmentBytes: number; accounts: number; accountRequests: number; notifications: number; held: number;
}

export async function previewRetention(db: Kysely<Database>, config: RetentionConfig, now = new Date()): Promise<RetentionPreview> {
  const count = async (query: { select: any }) => Number((await (query as any).select(sql<number>`COUNT(*)`.as('n')).executeTakeFirstOrThrow()).n);
  const totals = { anonymize: 0, delete: 0 };
  for (const rule of ticketRules(config)) totals[rule.action] += await count(dueTickets(db, rule, now));
  const files = config.attachmentsDays === null ? null : await dueAttachments(db, config.attachmentsDays, now)
    .select([sql<number>`COUNT(*)`.as('n'), sql<number | null>`SUM(size_bytes)`.as('bytes')]).executeTakeFirstOrThrow();
  return {
    ...totals,
    attachments: Number(files?.n ?? 0), attachmentBytes: Number(files?.bytes ?? 0),
    accounts: config.accountsDays === null ? 0 : await count(dueAccounts(db, config.accountsDays, now)),
    accountRequests: config.accountRequestsDays === null ? 0 : await count(dueAccountRequests(db, config.accountRequestsDays, now)),
    notifications: config.notificationsDays === null ? 0
      : await count(db.selectFrom('notifications').where('created_at', '<', cutoff(now, config.notificationsDays))),
    held: await count(db.selectFrom('tickets').where('retention_hold', '=', true))
  };
}
const dueAccountRequests = (db: Kysely<Database>, count: number, now: Date) => db.selectFrom('account_requests')
  .where('status', '!=', 'pending').where('updated_at', '<', cutoff(now, count));

// --- Ausfuehrung ---

export interface RetentionDeps { db: Kysely<Database>; env: Pick<Env, 'INSTALLATION_ID'>; keyProvider: KeyProvider }

const TICKET_CONTENT = ['ticket_messages', 'ticket_notes', 'ticket_todos', 'ticket_time_entries', 'ticket_participants', 'ticket_approvals',
  'ticket_audit_log', 'attachments', 'file_uploads'] as const;
// Steht nach dem Anonymisieren anstelle eines Benutzernamens (kein gueltiger Benutzername).
export const ANONYMOUS = '–';

// Loeschnachweis: Nummern und Regel, keine Inhalte.
async function record(db: Kysely<Database>, action: string, detail: Record<string, unknown>): Promise<void> {
  await db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: null, actor_username: 'System', action, target_type: 'system', target_id: null, detail_json: JSON.stringify(detail)
  }).execute();
}

async function processTickets(deps: RetentionDeps, rule: TicketRule, now: Date): Promise<number> {
  const context = (recordId: string, fieldName: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'tickets', recordId, fieldName });
  const [titleDek, descriptionDek] = rule.action === 'anonymize'
    ? await Promise.all([ensureDek(deps.db, deps.keyProvider, 'tickets.title'), ensureDek(deps.db, deps.keyProvider, 'tickets.description')]) : [null, null];
  return deps.db.transaction().execute(async trx => {
    const rows = await dueTickets(trx, rule, now).select(['tickets.id', 'tickets.ticket_number']).orderBy('tickets.id').limit(BATCH).forUpdate().execute();
    if (!rows.length) return 0;
    const ids = rows.map(row => row.id);
    await trx.deleteFrom('notifications').where('ticket_id', 'in', ids).execute();
    if (rule.action === 'delete') {
      await trx.deleteFrom('ticket_relations').where('related_ticket_id', 'in', ids).execute();
      await trx.updateTable('tickets').set({ incident_id: null }).where('incident_id', 'in', ids).execute();
      // Nachrichten, Notizen, Anhaenge, Protokoll usw. folgen per Fremdschluessel (ON DELETE CASCADE).
      await trx.deleteFrom('tickets').where('id', 'in', ids).execute();
    } else {
      for (const table of TICKET_CONTENT) await trx.deleteFrom(table).where('ticket_id', 'in', ids).execute();
      await trx.updateTable('ticket_kb_links').set({ linked_by_user_id: null }).where('ticket_id', 'in', ids).execute();
      // Die Bewertung bleibt fuer die Auswertung, Person und Kommentar nicht.
      await trx.updateTable('ticket_feedback').set({ user_id: null, comment_enc: null }).where('ticket_id', 'in', ids).execute();
      await trx.updateTable('ticket_devices').set({ linked_by_user_id: null }).where('ticket_id', 'in', ids).execute();
      for (const id of ids) {
        await trx.updateTable('tickets').set({
          title: fieldCipher.encryptField('Anonymisiert', titleDek!, context(id, 'title')),
          description: fieldCipher.encryptField('', descriptionDek!, context(id, 'description')),
          created_by_user_id: null, created_by_username: ANONYMOUS, assigned_to_user_id: null, assigned_to_username: null,
          filed_by_user_id: null, filed_by_username: null, approval_status: null, approval_requested_by: null, approval_reviewer_id: null, approval_text: null,
          custom_fields_json: null, incident_notice: null, waiting_message: null, anonymized_at: now, archived_at: sql`COALESCE(archived_at, ${now})`
        }).where('id', '=', id).execute();
      }
    }
    await record(trx, rule.action === 'delete' ? 'retention.tickets_deleted' : 'retention.tickets_anonymized',
      { count: ids.length, days: rule.days, category: rule.category, tickets: rows.map(row => row.ticket_number).join(', ') });
    return ids.length;
  });
}

async function processAttachments(deps: RetentionDeps, count: number, now: Date): Promise<number> {
  return deps.db.transaction().execute(async trx => {
    const rows = await dueAttachments(trx, count, now).select('attachments.id').limit(BATCH).execute();
    if (!rows.length) return 0;
    await trx.deleteFrom('attachments').where('id', 'in', rows.map(row => row.id)).execute();
    await record(trx, 'retention.attachments_deleted', { count: rows.length, days: count });
    return rows.length;
  });
}

async function processAccounts(deps: RetentionDeps, count: number, now: Date): Promise<number> {
  return deps.db.transaction().execute(async trx => {
    const rows = await dueAccounts(trx, count, now).select(['users.id', 'users.username']).orderBy('users.id').limit(BATCH).forUpdate().execute();
    if (!rows.length) return 0;
    const ids = rows.map(row => row.id);
    await trx.deleteFrom('sessions').where('user_id', 'in', ids).execute();
    await trx.deleteFrom('ticket_participants').where('user_id', 'in', ids).execute();
    await trx.deleteFrom('users').where('id', 'in', ids).execute();
    await record(trx, 'retention.accounts_deleted', { count: ids.length, days: count });
    return ids.length;
  });
}

// Fachliche Loeschregeln in kleinen Schritten, hoechstens budgetMs je Lauf; der Rest folgt beim naechsten.
export async function applyRetention(deps: RetentionDeps, now = new Date(), budgetMs = 20_000): Promise<Record<string, number>> {
  const config = await loadRetention(deps.db);
  if (config.notBefore && Date.parse(config.notBefore) > now.getTime()) return {};
  const until = Date.now() + budgetMs;
  const repeat = async (step: () => Promise<number>) => {
    let total = 0;
    while (Date.now() < until) {
      const done = await step();
      total += done;
      if (done < BATCH) break;
    }
    return total;
  };
  const result: Record<string, number> = {};
  for (const rule of ticketRules(config)) {
    const key = rule.action === 'delete' ? 'tickets_deleted' : 'tickets_anonymized';
    result[key] = (result[key] ?? 0) + await repeat(() => processTickets(deps, rule, now));
  }
  if (config.attachmentsDays !== null) result.attachments = await repeat(() => processAttachments(deps, config.attachmentsDays!, now));
  if (config.accountsDays !== null) result.accounts = await repeat(() => processAccounts(deps, config.accountsDays!, now));
  const deleted = async (query: { executeTakeFirst: () => Promise<{ numDeletedRows?: bigint } | undefined> }) => Number((await query.executeTakeFirst())?.numDeletedRows ?? 0);
  if (config.accountRequestsDays !== null) {
    result.account_requests = await deleted(deps.db.deleteFrom('account_requests').where('status', '!=', 'pending').where('updated_at', '<', cutoff(now, config.accountRequestsDays)));
  }
  if (config.notificationsDays !== null) {
    result.notifications = await deleted(deps.db.deleteFrom('notifications').where('created_at', '<', cutoff(now, config.notificationsDays)));
  }
  return result;
}

// Protokolle und Sitzungen: gilt immer, mit den eingestellten Fristen oder RETENTION_DAYS.
export async function runLogRetention({ db }: Pick<RetentionDeps, 'db'>, now = Date.now()): Promise<{ deleted: number; anonymized: number }> {
  const { logs } = await loadRetention(db);
  const before = (count: number) => new Date(now - count * DAY_MS);
  const results = [
    await db.deleteFrom('global_audit_log').where('action', 'like', 'request:%').where('created_at', '<', before(logs.requests)).executeTakeFirst(),
    await db.deleteFrom('global_audit_log').where('created_at', '<', before(logs.audit)).executeTakeFirst(),
    await db.deleteFrom('ticket_audit_log').where('action', 'like', 'activity:%').where('created_at', '<', before(logs.ticketActivity)).executeTakeFirst(),
    await db.deleteFrom('sessions').where('expires_at', '<', before(logs.sessions)).executeTakeFirst(),
    await db.deleteFrom('rate_limit_counters').where('window_start', '<', before(1)).executeTakeFirst()
  ];
  const anonymized = await sql`UPDATE global_audit_log SET detail_json = JSON_REMOVE(detail_json, '$.ip')
    WHERE created_at < ${before(logs.ipAddresses)} AND detail_json IS NOT NULL AND JSON_VALID(detail_json)
      AND JSON_EXISTS(detail_json, '$.ip')`.execute(db);
  return {
    deleted: results.reduce((sum, result) => sum + Number(result.numDeletedRows ?? 0), 0),
    anonymized: Number(anonymized.numAffectedRows ?? 0)
  };
}
