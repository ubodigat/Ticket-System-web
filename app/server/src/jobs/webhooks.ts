/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Zustellung der Webhooks (domain/webhooks.ts). Ereignisse landen zuerst im Ausgang (webhook_deliveries) und werden
// von hier aus gesendet -- sofort nach dem Ereignis und erneut nach Fehlschlaegen (bis zu sechs Versuche). Ausserdem:
// Fristueberschreitungen erkennen, Systemwarnungen aus dem Systemprotokoll weitergeben und die Tagesuebersicht senden.
// Wie jobs/maintenance.ts ein einfacher In-Prozess-Timer fuer genau eine laufende Instanz.
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import { mysqlTimestamp } from '../db/date.js';
import { dateOnly } from '../domain/devices.js';
import { modulesFromConfig } from '../domain/modules.js';
import { FULL_SCOPE, monitoringSnapshot } from '../domain/monitoring.js';
import { localDay } from '../domain/sla.js';
import { companyTimeZone } from '../domain/slaCalendar.js';
import { priorityInEnglish, statusInEnglish } from '../domain/userLanguage.js';
import {
  EVENT_COLORS, isPermanentFailure, meetsPriority, parseEvents, renderWebhook, resolveTarget, retryDelaySeconds, webhookSignature,
  WebhookError, type ResolvedTarget, type WebhookEvent, type WebhookKind, type WebhookMessage
} from '../domain/webhooks.js';

export interface WebhookDeps { db: Kysely<Database>; env: Env; keyProvider: KeyProvider }
const TICK_MS = 15_000;
const BATCH = 25;
const KEEP_DAYS = 14;
const SYSTEM_ALERTS = ['system.job_failed', 'audit.forward_failed'];

let active: { deps: WebhookDeps; run: () => void } | null = null;
let kickTimer: NodeJS.Timeout | null = null;
// Nach einem Ereignis zeitnah senden (gebuendelt, falls mehrere Ereignisse kurz nacheinander kommen).
function kick() {
  if (!active || kickTimer) return;
  kickTimer = setTimeout(() => { kickTimer = null; active?.run(); }, 500);
  kickTimer.unref?.();
}

// Ereignis fuer alle aktiven Webhooks vormerken, die es abonniert haben. Scheitert das, laeuft die eigentliche Aktion
// (z. B. das Anlegen eines Tickets) trotzdem weiter.
export async function emitWebhookEvent(db: Kysely<Database>, event: WebhookEvent, data: Record<string, unknown>, options: { priority?: string | null; only?: string } = {}): Promise<void> {
  try {
    let query = db.selectFrom('webhooks').select(['id', 'events_json', 'min_priority']).where('active', '=', true);
    if (options.only) query = query.where('id', '=', options.only);
    const hooks = await query.execute();
    const targets = hooks.filter(hook => event === 'webhook.test' || (parseEvents(hook.events_json).includes(event)
      && (!event.startsWith('ticket.') || meetsPriority(options.priority, hook.min_priority))));
    if (!targets.length) return;
    const payload = JSON.stringify({ ...data, occurredAt: new Date().toISOString() });
    await db.insertInto('webhook_deliveries').values(targets.map(hook => ({
      id: randomUUID(), webhook_id: hook.id, event, payload_json: payload, next_attempt_at: mysqlTimestamp()
    }))).execute();
    kick();
  } catch (err) {
    console.error('Webhook-Ereignis konnte nicht vorgemerkt werden', err);
  }
}

// --- Senden ---------------------------------------------------------------------------------------------------------

export interface SendResult { status: number; retryAfter: number | null; error: string | null }

export const WEBHOOK_DEADLINE_MS = 15_000;

export function postWebhook(target: ResolvedTarget, body: string, headers: Record<string, string>, deadlineMs = WEBHOOK_DEADLINE_MS): Promise<SendResult> {
  return new Promise(settle => {
    // Gesamtzeitlimit: Das Leerlauf-Limit (timeout) greift nicht, wenn die Gegenstelle langsam, aber stetig Daten schickt.
    let done = false;
    const resolve = (result: SendResult) => { if (done) return; done = true; clearTimeout(deadline); settle(result); };
    const deadline = setTimeout(() => { req.destroy(new Error('timeout')); resolve({ status: 0, retryAfter: null, error: 'timeout' }); }, deadlineMs);
    const { url, address, family } = target;
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send({
      protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, path: `${url.pathname}${url.search}`,
      method: 'POST', agent: false, timeout: 10_000,
      headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(body)), 'user-agent': 'Ticket-System-Webhook/1', ...headers },
      // Genau die gepruefte Adresse verwenden: kein zweites Aufloesen zwischen Pruefung und Verbindung.
      lookup: ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) =>
        options?.all ? callback(null, [{ address, family }]) : callback(null, address, family)) as never
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { if (text.length < 2048) text += chunk; });
      res.on('end', () => {
        const header = Number(res.headers['retry-after']);
        let retryAfter = Number.isFinite(header) && header > 0 ? header : null;
        try { const parsed = JSON.parse(text); if (typeof parsed?.retry_after === 'number') retryAfter = parsed.retry_after; } catch { /* kein JSON */ }
        const status = res.statusCode ?? 0;
        resolve({ status, retryAfter, error: status >= 200 && status < 300 ? null : `HTTP ${status}` });
      });
      res.on('error', () => resolve({ status: 0, retryAfter: null, error: 'connection_failed' }));
      res.on('aborted', () => resolve({ status: 0, retryAfter: null, error: 'connection_failed' }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', error => resolve({ status: 0, retryAfter: null, error: error.message === 'timeout' ? 'timeout' : 'connection_failed' }));
    req.end(body);
  });
}

type HookRow = {
  id: string; name: string; kind: string; url_enc: Buffer; secret_enc: Buffer | null; include_details: boolean; allow_internal: boolean; language: string;
};

export function webhookCipher(deps: WebhookDeps) {
  const context = (id: string, fieldName: 'url' | 'secret') => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'webhooks', recordId: id, fieldName });
  return {
    encrypt: async (id: string, fieldName: 'url' | 'secret', value: string) =>
      fieldCipher.encryptField(value, await ensureDek(deps.db, deps.keyProvider, `webhooks.${fieldName}`), context(id, fieldName)),
    decrypt: async (id: string, fieldName: 'url' | 'secret', value: Buffer) =>
      fieldCipher.decryptField(value, await ensureDek(deps.db, deps.keyProvider, `webhooks.${fieldName}`), context(id, fieldName))
  };
}

async function loadConfig(db: Kysely<Database>): Promise<{ config: Record<string, any>; portal: string }> {
  const row = await db.selectFrom('app_settings').select(['config_json', 'portal_name', 'company_name']).where('id', '=', 1).executeTakeFirst();
  let config: Record<string, any> = {};
  try { config = row?.config_json ? JSON.parse(row.config_json) : {}; } catch { config = {}; }
  return { config, portal: row?.portal_name || row?.company_name || 'Ticket-System' };
}

const duration = (seconds: unknown, en: boolean) => {
  const value = Number(seconds);
  if (seconds === null || seconds === undefined || !Number.isFinite(value)) return '–';
  const hours = value / 3600;
  return hours >= 48 ? `${Math.round(hours / 24)} ${en ? 'd' : 'Tg.'}` : hours >= 1 ? `${Math.round(hours * 10) / 10} h` : `${Math.max(1, Math.round(value / 60))} min`;
};

// Aus dem gespeicherten Ereignis die Nachricht bauen. Titel, Standort und zustaendige Person nur, wenn das Ziel
// Details bekommen soll; sonst Nummer, Status, Prioritaet und Kategorie.
export async function buildMessage(deps: WebhookDeps, hook: HookRow, event: WebhookEvent, data: Record<string, any>,
  context: { portal: string; timeZone: string }): Promise<WebhookMessage> {
  const en = hook.language === 'en';
  const t = (de: string, english: string) => en ? english : de;
  const base = deps.env.PUBLIC_BASE_URL?.replace(/\/$/, '') ?? null;
  const status = (value: unknown) => value ? (en ? statusInEnglish(String(value)) : String(value)) : '';
  const priority = (value: unknown) => value ? (en ? priorityInEnglish(String(value)) : String(value)) : '';
  const fields: Array<[string, string]> = [];
  let title = '';
  let text: string | undefined;
  let url: string | null = null;

  if (event.startsWith('ticket.')) {
    const number = String(data.number ?? '');
    url = base && data.ticketId ? `${base}/admin.html?ticket=${encodeURIComponent(String(data.ticketId))}` : null;
    const titles: Record<string, string> = {
      'ticket.created': t(`Neues Ticket ${number}`, `New ticket ${number}`),
      'ticket.status_changed': t(`Ticket ${number}: Status geändert`, `Ticket ${number}: status changed`),
      'ticket.closed': t(`Ticket ${number} geschlossen`, `Ticket ${number} closed`),
      'ticket.assigned': t(`Ticket ${number} zugewiesen`, `Ticket ${number} assigned`),
      'ticket.sla_breached': t(`Frist überschritten: Ticket ${number}`, `Deadline missed: ticket ${number}`)
    };
    title = titles[event] ?? number;
    if (hook.include_details && data.ticketId) {
      const row = await deps.db.selectFrom('tickets').select(['id', 'title', 'anonymized_at']).where('id', '=', String(data.ticketId)).executeTakeFirst();
      if (row && !row.anonymized_at) {
        try {
          text = fieldCipher.decryptField(row.title, await ensureDek(deps.db, deps.keyProvider, 'tickets.title'),
            { installationId: deps.env.INSTALLATION_ID, tableName: 'tickets', recordId: row.id, fieldName: 'title' });
        } catch { /* Titel nicht lesbar: ohne Titel senden */ }
      }
    }
    if (event === 'ticket.status_changed') { fields.push([t('Vorher', 'Before'), status(data.from)], [t('Jetzt', 'Now'), status(data.to)]); }
    else fields.push([t('Status', 'Status'), status(data.status)]);
    fields.push([t('Priorität', 'Priority'), priority(data.priority)], [t('Kategorie', 'Category'), String(data.category ?? '')]);
    if (event === 'ticket.sla_breached' && data.dueAt) {
      fields.push([t('Frist', 'Deadline'), new Date(String(data.dueAt)).toLocaleString(en ? 'en-GB' : 'de-DE', { timeZone: context.timeZone, dateStyle: 'short', timeStyle: 'short' })]);
    }
    if (hook.include_details) {
      if (data.locationId) {
        const location = await deps.db.selectFrom('locations').select('name').where('id', '=', String(data.locationId)).executeTakeFirst();
        if (location) fields.push([t('Standort', 'Location'), location.name]);
      }
      if (data.assignedUserId) {
        const user = await deps.db.selectFrom('users').select('username').where('id', '=', String(data.assignedUserId)).executeTakeFirst();
        if (user) fields.push([t('Zuständig', 'Assignee'), user.username]);
      }
    }
    if (data.groupId) {
      const group = await deps.db.selectFrom('groups').select('name').where('id', '=', String(data.groupId)).executeTakeFirst();
      if (group) fields.push([t('Gruppe', 'Group'), group.name]);
    }
  } else if (event === 'asset.reminder') {
    title = t('Geräteverwaltung: Erinnerungen', 'Asset management: reminders');
    url = base ? `${base}/inventar.html` : null;
    fields.push([t('Garantie endet', 'Warranty ending'), String(data.warranty ?? 0)], [t('Wartung fällig', 'Maintenance due'), String(data.maintenance ?? 0)],
      [t('Verträge', 'Contracts'), String(data.contracts ?? 0)]);
  } else if (event === 'system.alert') {
    title = t('Systemwarnung', 'System alert');
    text = data.job ? t(`Hintergrundaufgabe fehlgeschlagen: ${data.job}`, `Background job failed: ${data.job}`)
      : data.action === 'audit.forward_failed' ? t('Übertragung des Systemprotokolls fehlgeschlagen.', 'Audit log forwarding failed.') : String(data.action ?? '');
    url = base ? `${base}/admin.html` : null;
  } else if (event === 'daily.summary') {
    title = t(`Tagesübersicht ${data.day ?? ''}`, `Daily summary ${data.day ?? ''}`).trim();
    url = base ? `${base}/monitoring.html` : null;
    fields.push([t('Offen', 'Open'), String(data.open ?? 0)], [t('Neu (24 h)', 'New (24 h)'), String(data.created ?? 0)],
      [t('Geschlossen (24 h)', 'Closed (24 h)'), String(data.closed ?? 0)], [t('Ohne Zuständigkeit', 'Unassigned'), String(data.unassigned ?? 0)]);
    if (data.overdue !== null && data.overdue !== undefined) fields.push([t('Überfällig', 'Overdue'), String(data.overdue)]);
    fields.push([t('Ø erste Antwort (30 Tage)', 'Avg. first response (30 days)'), duration(data.avgFirstResponseSeconds, en)],
      [t('Ø Lösungszeit (30 Tage)', 'Avg. resolution time (30 days)'), duration(data.avgResolutionSeconds, en)]);
  } else {
    title = t('Testnachricht', 'Test message');
    text = t(`Der Webhook „${hook.name}“ ist richtig eingerichtet.`, `The webhook "${hook.name}" is set up correctly.`);
  }
  return { event, title, ...(text ? { text } : {}), color: EVENT_COLORS[event], url, fields, data: { ...data, ...(hook.include_details && text ? { title: text } : {}) },
    occurredAt: String(data.occurredAt ?? new Date().toISOString()), portal: context.portal };
}

// Eine Nachricht an ein Ziel senden (auch fuer "Testnachricht senden" ohne Ausgang).
export async function deliver(deps: WebhookDeps, hook: HookRow, event: WebhookEvent, data: Record<string, any>, deliveryId: string,
  context: { portal: string; timeZone: string }): Promise<SendResult> {
  const cipher = webhookCipher(deps);
  let target: ResolvedTarget;
  try {
    target = await resolveTarget(await cipher.decrypt(hook.id, 'url', hook.url_enc), hook.kind as WebhookKind, hook.allow_internal);
  } catch (error) {
    return { status: 0, retryAfter: null, error: error instanceof WebhookError ? error.code : 'invalid_url' };
  }
  const message = await buildMessage(deps, hook, event, data, context);
  const body = renderWebhook(hook.kind as WebhookKind, message, deliveryId);
  const headers: Record<string, string> = { 'x-ticket-event': event, 'x-ticket-delivery': deliveryId };
  if (hook.kind === 'generic' && hook.secret_enc) {
    const timestamp = Math.floor(Date.now() / 1000);
    headers['x-ticket-timestamp'] = String(timestamp);
    headers['x-ticket-signature'] = webhookSignature(await cipher.decrypt(hook.id, 'secret', hook.secret_enc), timestamp, body);
  }
  return postWebhook(target, body, headers);
}

const HOOK_COLUMNS = ['webhooks.id', 'webhooks.name', 'webhooks.kind', 'webhooks.url_enc', 'webhooks.secret_enc', 'webhooks.include_details',
  'webhooks.allow_internal', 'webhooks.language'] as const;

async function processDue(deps: WebhookDeps): Promise<number> {
  const due = await deps.db.selectFrom('webhook_deliveries').innerJoin('webhooks', 'webhooks.id', 'webhook_deliveries.webhook_id')
    .select([...HOOK_COLUMNS, 'webhook_deliveries.id as delivery_id', 'webhook_deliveries.event', 'webhook_deliveries.payload_json', 'webhook_deliveries.attempts'])
    .where('webhook_deliveries.delivered_at', 'is', null).where('webhook_deliveries.failed_at', 'is', null)
    .where('webhook_deliveries.next_attempt_at', '<=', new Date()).where('webhooks.active', '=', true)
    .orderBy('webhook_deliveries.next_attempt_at', 'asc').limit(BATCH).execute();
  if (!due.length) return 0;
  let processed = 0;
  const { config, portal } = await loadConfig(deps.db);
  const context = { portal, timeZone: companyTimeZone(config) };
  const blocked = new Set<string>();
  for (const row of due) {
    // Ein Ziel, das gerade bremst oder nicht antwortet, haelt die anderen nicht auf.
    if (blocked.has(row.id)) continue;
    processed++;
    let data: Record<string, any> = {};
    try { data = JSON.parse(row.payload_json); } catch { data = {}; }
    const result = await deliver(deps, row, row.event as WebhookEvent, data, row.delivery_id, context);
    const attempt = row.attempts + 1;
    const now = mysqlTimestamp();
    if (!result.error) {
      await deps.db.updateTable('webhook_deliveries').set({ attempts: attempt, delivered_at: now, status_code: result.status, error: null }).where('id', '=', row.delivery_id).execute();
      await deps.db.updateTable('webhooks').set({ last_sent_at: now, last_status: result.status, last_error: null, failures: 0 }).where('id', '=', row.id).execute();
      continue;
    }
    blocked.add(row.id);
    const final = ['invalid_url', 'internal_target', 'invalid_discord_url'].includes(result.error) || isPermanentFailure(result.status);
    const delay = final ? null : retryDelaySeconds(attempt, result.retryAfter);
    await deps.db.updateTable('webhook_deliveries').set({
      attempts: attempt, status_code: result.status || null, error: result.error.slice(0, 255),
      ...(delay === null ? { failed_at: now } : { next_attempt_at: mysqlTimestamp(new Date(Date.now() + delay * 1000)) })
    }).where('id', '=', row.delivery_id).execute();
    await deps.db.updateTable('webhooks').set({ last_status: result.status || null, last_error: result.error.slice(0, 255), failures: sql`failures + 1` })
      .where('id', '=', row.id).execute();
  }
  return processed;
}

// Fristueberschreitungen einmal je Frist melden (eine neue Frist wird wieder gemeldet).
async function detectSlaBreaches(deps: WebhookDeps, config: Record<string, any>): Promise<void> {
  if (!modulesFromConfig(config).sla) return;
  const subscribed = (await deps.db.selectFrom('webhooks').select('events_json').where('active', '=', true).execute())
    .some(hook => parseEvents(hook.events_json).includes('ticket.sla_breached'));
  if (!subscribed) return;
  const now = new Date();
  const due = sql<Date>`COALESCE(custom_due_at, sla_due_at)`;
  const rows = await deps.db.selectFrom('tickets')
    .select(['id', 'ticket_number', 'priority', 'category', 'location_id', 'assigned_to_user_id', 'assigned_group_id', due.as('due')])
    .where('archived_at', 'is', null).where('merged_into_ticket_id', 'is', null).where('status', '!=', 'Geschlossen')
    .where(sql<boolean>`${due} < CASE WHEN custom_due_at IS NULL THEN COALESCE(waiting_since, ${now}) ELSE ${now} END`)
    .where(sql<boolean>`(sla_alerted_for IS NULL OR sla_alerted_for <> ${due})`)
    .limit(50).execute();
  for (const row of rows) {
    // In der Datenbank kopieren: so ist der Vergleich oben beim naechsten Lauf sicher gleich.
    await deps.db.updateTable('tickets').set({ sla_alerted_for: sql`COALESCE(custom_due_at, sla_due_at)` }).where('id', '=', row.id).execute();
    await emitWebhookEvent(deps.db, 'ticket.sla_breached', {
      ticketId: row.id, number: row.ticket_number, priority: row.priority, category: row.category, locationId: row.location_id,
      assignedUserId: row.assigned_to_user_id, groupId: row.assigned_group_id, dueAt: new Date(row.due).toISOString()
    }, { priority: row.priority });
  }
}

// Systemwarnungen: neue Eintraege bestimmter Art im Systemprotokoll (ab dem Start des Servers).
let alertCursor = new Date();
const seenAlerts = new Set<string>();
async function forwardSystemAlerts(deps: WebhookDeps): Promise<void> {
  const rows = await deps.db.selectFrom('global_audit_log').select(['id', 'action', 'detail_json', 'created_at'])
    .where('action', 'in', SYSTEM_ALERTS).where('created_at', '>=', alertCursor).orderBy('created_at', 'asc').limit(50).execute();
  const fresh = rows.filter(row => !seenAlerts.has(row.id));
  if (rows.length) {
    alertCursor = new Date(rows[rows.length - 1]!.created_at);
    seenAlerts.clear();
    for (const row of rows) if (new Date(row.created_at).getTime() === alertCursor.getTime()) seenAlerts.add(row.id);
  }
  for (const row of fresh) {
    let detail: Record<string, unknown> = {};
    try { detail = JSON.parse(row.detail_json ?? '{}') ?? {}; } catch { detail = {}; }
    await emitWebhookEvent(deps.db, 'system.alert', { action: row.action, job: typeof detail.job === 'string' ? detail.job : null });
  }
}

// Tagesuebersicht ab der eingestellten Stunde (Zeitzone des Unternehmens), einmal je Tag und Ziel.
async function sendDailySummaries(deps: WebhookDeps, config: Record<string, any>): Promise<void> {
  const hooks = await deps.db.selectFrom('webhooks').select(['id', 'events_json', 'daily_hour', 'daily_sent_for'])
    .where('active', '=', true).where('daily_hour', 'is not', null).execute();
  const timeZone = companyTimeZone(config);
  const now = new Date();
  const today = localDay(now, timeZone);
  const day = `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const ready = hooks.filter(hook => parseEvents(hook.events_json).includes('daily.summary') && hour >= Number(hook.daily_hour)
    && dateOnly(hook.daily_sent_for) !== day);
  if (!ready.length) return;
  const snapshot = await monitoringSnapshot(deps.db, { scope: FULL_SCOPE, config, timeZone, personal: false, includeSystem: false, now });
  const last24 = snapshot.tickets.daily.slice(-2);
  const data = {
    day: day.split('-').reverse().join('.'), open: snapshot.tickets.open, unassigned: snapshot.tickets.unassigned, overdue: snapshot.tickets.overdue,
    created: last24.reduce((sum, entry) => sum + entry.created, 0), closed: last24.reduce((sum, entry) => sum + entry.closed, 0),
    avgFirstResponseSeconds: snapshot.tickets.last30.avgFirstResponseSeconds, avgResolutionSeconds: snapshot.tickets.last30.avgResolutionSeconds
  };
  for (const hook of ready) {
    await deps.db.updateTable('webhooks').set({ daily_sent_for: day }).where('id', '=', hook.id).execute();
    await emitWebhookEvent(deps.db, 'daily.summary', data, { only: hook.id });
  }
}

export function startWebhookDispatcher(deps: WebhookDeps): () => void {
  let running = false;
  let lastScan = 0;
  let lastPurge = 0;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      // Gibt es keinen aktiven Webhook, bleibt es bei dieser einen Abfrage.
      const any = await deps.db.selectFrom('webhooks').select('id').where('active', '=', true).limit(1).executeTakeFirst();
      if (any) {
        if (Date.now() - lastScan >= 60_000) {
          lastScan = Date.now();
          const { config } = await loadConfig(deps.db);
          await detectSlaBreaches(deps, config);
          await forwardSystemAlerts(deps);
          await sendDailySummaries(deps, config);
        }
        while (await processDue(deps) === BATCH) { /* weiter, solange der Ausgang voll ist */ }
      } else alertCursor = new Date();
      if (Date.now() - lastPurge >= 3_600_000) {
        lastPurge = Date.now();
        await deps.db.deleteFrom('webhook_deliveries').where('created_at', '<', new Date(Date.now() - KEEP_DAYS * 86_400_000)).execute();
      }
    } catch (err) {
      console.error('Webhook-Zustellung fehlgeschlagen', err);
    } finally {
      running = false;
    }
  };
  active = { deps, run: () => { void run(); } };
  const timer = setInterval(() => { void run(); }, TICK_MS);
  timer.unref?.();
  return () => { clearInterval(timer); active = null; };
}
