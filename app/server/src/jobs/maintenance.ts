/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Periodische Wartung: Auto-Archivierung geschlossener Tickets + Ausführung fälliger
// wiederkehrender Ticket-Regeln.
//
// Bewusst EIN einfacher In-Prozess-Timer (setInterval in index.ts), KEINE echte Job-Queue mit
// Tabellen-Lock/Retry/Dead-Letter -- das ist eine bekannte
// Vereinfachung, die bei genau einer laufenden App-Instanz korrekt funktioniert, aber bei
// mehreren gleichzeitig laufenden Instanzen zu doppelter Ausführung führen kann (keine
// Sperre zwischen Instanzen). Für eine horizontal skalierte Installation müsste das durch die
// eine DB-Queue ersetzt werden.
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import { reencryptAll, reencryptPending } from '../crypto/rotation.js';
import { randomUUID } from 'node:crypto';
import { mysqlTimestamp } from '../db/date.js';
import { isAccountExpired } from '../domain/accountValidity.js';
import { buildTicketNumber } from '../domain/ticketNumber.js';
import { withTicketSequence } from '../domain/ticketCounter.js';
import { companyTimeZone, dueAtOf, loadSlaContext, recalculateOpenTickets } from '../domain/slaCalendar.js';
import { applyRetention, runLogRetention } from '../domain/retention.js';
import { backfillFirstResponses } from '../domain/reports.js';
import { nextOccurrence } from '../domain/recurrence.js';
import { runRecurringAdminTodos } from './adminTodos.js';
import { runAssetReminders } from './assetReminders.js';
import { notifyUser } from '../domain/notifications.js';
import { IDEMPOTENCY_TTL_MS } from '../http/idempotency.js';
import { bilingual, type LocalizedText } from '../domain/userLanguage.js';

const DEFAULT_AUTO_ARCHIVE_DAYS = 3;

interface MaintenanceDeps {
  db: Kysely<Database>;
  env: Env;
  keyProvider: KeyProvider;
}

export async function runAutoArchive(deps: MaintenanceDeps): Promise<number> {
  const settingsRow = await deps.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  const config = settingsRow?.config_json ? JSON.parse(settingsRow.config_json) : {};
  const configuredDays = Number(config.autoArchiveClosedAfterDays);
  const days = Number.isFinite(configuredDays) ? configuredDays : DEFAULT_AUTO_ARCHIVE_DAYS;
  if (days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const due = await deps.db.selectFrom('tickets')
    .select('id')
    .where('status', '=', 'Geschlossen')
    .where('archived_at', 'is', null)
    .where('closed_at', 'is not', null)
    .where('closed_at', '<=', cutoff)
    .execute();

  for (const ticket of due) {
    await deps.db.updateTable('tickets')
      .set({ archived_at: mysqlTimestamp(), updated_at: mysqlTimestamp() })
      .where('id', '=', ticket.id)
      .execute();
    await deps.db.insertInto('ticket_audit_log').values({
      id: randomUUID(),
      ticket_id: ticket.id,
      actor_user_id: null,
      actor_username: 'system',
      action: 'auto_archived'
    }).execute();
  }
  return due.length;
}

// Die Regel wurde inzwischen geaendert, abgeschaltet oder schon ausgefuehrt: kein Ticket, keine Nummer.
class RuleNotDue extends Error {}

export async function runRecurringTickets(deps: MaintenanceDeps): Promise<number> {
  const settingsRow = await deps.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  const numberingConfig = settingsRow?.config_json ? JSON.parse(settingsRow.config_json) : {};
  const due = await deps.db.selectFrom('recurring_ticket_rules')
    .selectAll()
    .where('active', '=', true)
    .where('next_run_at', '<=', new Date())
    .execute();

  if (due.length === 0) return 0;
  const timeZone = companyTimeZone(numberingConfig);
  let created = 0;
  const sla = await loadSlaContext(deps.db);

  const titleDek = await ensureDek(deps.db, deps.keyProvider, 'tickets.title');
  const descriptionDek = await ensureDek(deps.db, deps.keyProvider, 'tickets.description');
  // Security-Audit N10-Rest: die Regel selbst speichert title/description jetzt ebenfalls
  // verschlüsselt (Migration 0038) -- erst entschlüsseln, dann für das neue Ticket erneut
  // verschlüsseln (eigene DEKs je Tabelle, nicht einfach weiterkopieren).
  const ruleTitleDek = await ensureDek(deps.db, deps.keyProvider, 'recurring_ticket_rules.title');
  const ruleDescriptionDek = await ensureDek(deps.db, deps.keyProvider, 'recurring_ticket_rules.description');

  for (const rule of due) {
    const ruleTitle = fieldCipher.decryptField(rule.title, ruleTitleDek, {
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'recurring_ticket_rules', recordId: rule.id, fieldName: 'title'
    });
    const ruleDescription = fieldCipher.decryptField(rule.description, ruleDescriptionDek, {
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'recurring_ticket_rules', recordId: rule.id, fieldName: 'description'
    });
    const newId = randomUUID();
    const ctx = (fieldName: string) => ({
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'tickets',
      recordId: newId,
      fieldName
    });
    const slaDue = sla.active ? dueAtOf(sla, { created_at: new Date(), priority: rule.priority, assigned_group_id: null, sla_paused_ms: 0 }) : null;
    // Ticket und naechster Termin gehoeren zusammen: beides oder nichts, und nie zweimal.
    const write = withTicketSequence(deps.db, async (trx, sequence) => {
      const now = new Date();
      const current = await trx.selectFrom('recurring_ticket_rules').select('next_run_at')
        .where('id', '=', rule.id).where('active', '=', true).where('next_run_at', '<=', now).forUpdate().executeTakeFirst();
      if (!current) throw new RuleNotDue();
      await trx.updateTable('recurring_ticket_rules')
        .set({ next_run_at: mysqlTimestamp(nextOccurrence(new Date(current.next_run_at), rule.interval_unit, rule.interval_count, timeZone, now)) })
        .where('id', '=', rule.id).execute();
      await trx.insertInto('tickets').values({
        id: newId,
        ticket_number: buildTicketNumber(sequence, rule.category, numberingConfig),
        title: fieldCipher.encryptField(ruleTitle, titleDek, ctx('title')),
        description: fieldCipher.encryptField(ruleDescription, descriptionDek, ctx('description')),
        priority: rule.priority,
        category: rule.category,
        type: 'ticket',
        created_by_user_id: rule.created_by_user_id,
        created_by_username: 'system (wiederkehrend)',
        status: 'Neu',
        sla_due_at: slaDue ? mysqlTimestamp(slaDue) : null,
        installation_id: deps.env.INSTALLATION_ID
      }).execute();
      await trx.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: newId, actor_user_id: null, actor_username: 'system', action: 'created_recurring'
      }).execute();
      return true;
    });
    if (await write.catch(error => { if (error instanceof RuleNotDue) return false; throw error; })) created++;
  }
  return created;
}

const DEFAULT_WAITING_REMINDER_DAYS = 2;
const DEFAULT_WAITING_AUTO_CLOSE_DAYS = 7;

async function notifyTicketAuthor(deps: MaintenanceDeps, ticket: { id: string; created_by_user_id: string | null; created_by_username: string; ticket_number: string }, message: LocalizedText): Promise<void> {
  // Ueber die zentrale Zustellung: beachtet persoenliche Einstellungen und gesperrte/archivierte Konten.
  await notifyUser(deps, { recipientUserId: ticket.created_by_user_id, type: 'statusChange', ticketId: ticket.id,
    ticketNumber: ticket.ticket_number, message });
}

// Erinnert die anfragende Person nach X Tagen, schließt das Ticket nach Y Tagen automatisch,
// wenn "Warten auf ..." (siehe waiting_since/waiting_message, PATCH /api/v2/tickets/:id) zu
// lange unbeantwortet bleibt. Konfigurierbar über app_settings.config_json, wie autoArchive.
export async function runAbsenceSchedules(deps: MaintenanceDeps): Promise<{ reassigned: number; ended: number }> {
  const now = new Date();
  const expired = await deps.db.updateTable('user_absences').set({ active: false, ended_at: mysqlTimestamp(now) }).where('active', '=', true).where('until_at', '<', now).executeTakeFirst();
  const periods = await deps.db.selectFrom('user_absences').selectAll().where('active', '=', true)
    .where(eb => eb.or([eb('from_at', 'is', null), eb('from_at', '<=', now)]))
    .where(eb => eb.or([eb('until_at', 'is', null), eb('until_at', '>=', now)])).execute();
  let reassigned = 0;
  for (const period of periods) await deps.db.transaction().execute(async trx => {
    await trx.selectFrom('users').select('id').where('id', '=', period.user_id).forUpdate().executeTakeFirst();
    const current = await trx.selectFrom('user_absences').select('active').where('id', '=', period.id).forUpdate().executeTakeFirst();
    if (!current?.active) return;
    const candidate = period.substitute_user_id ? await trx.selectFrom('users').select(['id', 'username', 'role', 'account_archived', 'locked_permanent', 'account_valid_until']).where('id', '=', period.substitute_user_id).executeTakeFirst() : null;
    const substitute = candidate && !candidate.account_archived && !candidate.locked_permanent && !isAccountExpired(candidate.account_valid_until) && candidate.role !== 'user' ? candidate : null;
    const tickets = await trx.selectFrom('tickets').select('id').where('assigned_to_user_id', '=', period.user_id).where('archived_at', 'is', null).where('status', '!=', 'Geschlossen').execute();
    for (const ticket of tickets) {
      const changed = await trx.updateTable('tickets').set({ assigned_to_user_id: substitute?.id || null, assigned_to_username: substitute?.username || null, updated_at: mysqlTimestamp(now) }).where('id', '=', ticket.id).where('assigned_to_user_id', '=', period.user_id).executeTakeFirst();
      if (!Number(changed.numUpdatedRows)) continue;
      await trx.insertInto('ticket_audit_log').values({ id: randomUUID(), ticket_id: ticket.id, actor_user_id: null, actor_username: 'system', action: 'reassigned_absence', field: 'assigned_to_user_id', old_value: period.user_id, new_value: substitute?.id || null }).execute();
      reassigned++;
    }
  });
  return { reassigned, ended: Number(expired.numUpdatedRows) };
}

export async function runWaitingTickets(deps: MaintenanceDeps): Promise<{ reminded: number; closed: number }> {
  const settingsRow = await deps.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  const config = settingsRow?.config_json ? JSON.parse(settingsRow.config_json) : {};
  const reminderDays = Number(config.waitingReminderDays) || DEFAULT_WAITING_REMINDER_DAYS;
  const autoCloseDays = Number(config.waitingAutoCloseDays) || DEFAULT_WAITING_AUTO_CLOSE_DAYS;

  const waiting = await deps.db.selectFrom('tickets')
    .select(['id', 'ticket_number', 'created_by_user_id', 'created_by_username', 'waiting_since', 'waiting_message', 'waiting_reminder_sent'])
    .where('waiting_since', 'is not', null)
    .where('archived_at', 'is', null)
    .execute();

  let reminded = 0;
  let closed = 0;
  const now = Date.now();
  for (const t of waiting) {
    const since = new Date(t.waiting_since as unknown as string).getTime();
    const daysWaiting = (now - since) / (24 * 60 * 60 * 1000);
    if (config.waitingAfterAction !== 'keep_open' && daysWaiting >= autoCloseDays) {
      await deps.db.updateTable('tickets').set({
        status: 'Geschlossen', closed_at: mysqlTimestamp(), updated_at: mysqlTimestamp(),
        waiting_since: null, waiting_message: null, waiting_reminder_sent: false
      }).where('id', '=', t.id).execute();
      await deps.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: t.id, actor_user_id: null, actor_username: 'system',
        action: 'auto_closed_waiting'
      }).execute();
      await notifyTicketAuthor(deps, t, bilingual('Dein Ticket wurde automatisch geschlossen, weil wir keine Antwort erhalten haben. Du kannst jederzeit wieder antworten.',
        'Your ticket was closed automatically because we did not receive a reply. You can reply at any time.'));
      closed++;
    } else if (config.waitingReminderEnabled !== false && daysWaiting >= reminderDays && !t.waiting_reminder_sent) {
      await deps.db.updateTable('tickets').set({ waiting_reminder_sent: true }).where('id', '=', t.id).execute();
      await deps.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: t.id, actor_user_id: null, actor_username: 'system',
        action: 'waiting_reminder_sent'
      }).execute();
      // Security-Audit N10: waiting_message ist jetzt AES-256-GCM-verschlüsselt (tickets.ts).
      // R-2: tolerant entschlüsseln -- siehe fieldCrypto.ts decryptFieldTolerant.
      let waitingMessageText: string | null = null;
      if (t.waiting_message) {
        const dek = await ensureDek(deps.db, deps.keyProvider, 'tickets.waiting_message');
        waitingMessageText = fieldCipher.decryptField(t.waiting_message, dek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'tickets', recordId: t.id, fieldName: 'waiting_message'
        });
      }
      const extra = waitingMessageText ? ' ' + waitingMessageText : '';
      await notifyTicketAuthor(deps, t, bilingual(`Erinnerung: Wir warten noch auf deine Antwort.${extra}`, `Reminder: we are still waiting for your reply.${extra}`));
      reminded++;
    }
  }
  return { reminded, closed };
}

async function logSystemAction(deps: MaintenanceDeps, action: string, detail: Record<string, unknown>): Promise<void> {
  await deps.db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: null, actor_username: 'System', action, target_type: 'system', target_id: null,
    detail_json: JSON.stringify(detail)
  }).execute();
}

// Abgeleitete Werte abgleichen: beim Start (nach einem Update koennen sich Regeln geaendert haben) und nach
// dem Einspielen einer Sicherung, die aus einer aelteren Version stammen kann.
export async function removeOutlookLeftovers(db: Kysely<Database>): Promise<void> {
  await sql`UPDATE app_settings SET config_json = JSON_REMOVE(config_json, '$.outlookConfig', '$.modules.outlook')
    WHERE JSON_EXISTS(config_json, '$.outlookConfig') OR JSON_EXISTS(config_json, '$.modules.outlook')`.execute(db);
  await db.deleteFrom('data_encryption_keys').where('purpose', 'in', ['app_settings.outlook_client_secret', 'users.outlook_refresh_token']).execute();
}

export async function alignDerivedData(db: Kysely<Database>): Promise<void> {
  // Reste der frueheren Outlook-Anbindung: Einstellungen und Schluessel (die Spalten entfernt der Schema-Abgleich).
  await removeOutlookLeftovers(db).catch(err => console.error('Reste der Outlook-Anbindung konnten nicht entfernt werden', err));
  await recalculateOpenTickets(db).catch(err => console.error('Fristen konnten nicht neu berechnet werden', err));
  // Bereits archivierte Konten ohne Zeitpunkt: ihre Frist beginnt jetzt.
  await db.updateTable('users').set({ account_archived_at: mysqlTimestamp() }).where('account_archived', '=', true).where('account_archived_at', 'is', null).execute()
    .catch(err => console.error('Zeitpunkt der Archivierung konnte nicht nachgetragen werden', err));
  // Aeltere Tickets bekommen den Zeitpunkt der ersten Antwort fuer die Auswertung nachgetragen.
  await backfillFirstResponses(db).catch(err => console.error('Erste Antworten konnten nicht nachgetragen werden', err));
}

// PassLinks nach Ablauf endgueltig entfernen (jeder Abruf prueft den Ablauf zusaetzlich selbst).
export async function runSecretCleanup(deps: Pick<MaintenanceDeps, 'db'>, now = new Date()): Promise<number> {
  const result = await deps.db.deleteFrom('secrets').where('expires_at', '<=', mysqlTimestamp(now) as any).executeTakeFirst();
  return Number(result.numDeletedRows ?? 0);
}

// Security-Audit R-55: Gespeicherte Antworten fuer sichere Wiederholungen verfielen laut Beschreibung nach 24 Stunden,
// geloescht wurden sie aber nur, wenn dieselbe Person danach wieder eine solche Anfrage schickte. Sonst blieb die
// verschluesselte Kopie liegen -- auch wenn das Ticket darin inzwischen geloescht oder anonymisiert war (Art. 5 Abs. 1
// lit. e und Art. 17 DSGVO). Dasselbe gilt fuer laengst widerrufene Geraete und angefangene, nie beendete Uploads.
export async function runStaleDataCleanup(deps: Pick<MaintenanceDeps, 'db'>, now = new Date()): Promise<Record<string, number>> {
  const day = 86_400_000;
  const rows = (result: { numDeletedRows?: bigint | number }) => Number(result.numDeletedRows ?? 0);
  const answers = await deps.db.deleteFrom('idempotency_keys').where('created_at', '<', new Date(now.getTime() - IDEMPOTENCY_TTL_MS)).executeTakeFirst();
  // Widerrufene Geraete bleiben 90 Tage als Nachweis stehen, danach ist der oeffentliche Schluessel ueberfluessig.
  const devices = await deps.db.deleteFrom('mobile_devices').where('revoked_at', 'is not', null)
    .where('revoked_at', '<', new Date(now.getTime() - 90 * day)).executeTakeFirst();
  // Abgebrochene Teilstueck-Uploads: die Daten liegen sonst verschluesselt, bis jemand den naechsten Upload beginnt.
  const uploads = await deps.db.deleteFrom('file_uploads').where('completed', '=', false)
    .where('created_at', '<', new Date(now.getTime() - day)).executeTakeFirst();
  return { answers: rows(answers), devices: rows(devices), uploads: rows(uploads) };
}

export function startMaintenanceScheduler(deps: MaintenanceDeps, intervalMs = 5 * 60 * 1000): NodeJS.Timeout {
  let lastRetentionRun = 0;
  let lastAssetReminderRun = 0;
  let lastStaleCleanupRun = 0;
  const tick = async () => {
    // Automatische Aktionen erscheinen im Systemprotokoll (nur wenn tatsaechlich etwas passiert ist),
    // ebenso jeder Fehlschlag eines Jobs.
    const jobs: Array<[string, string, () => Promise<Record<string, number>>]> = [
      ['Abwesenheitsplanung', 'system.absences_processed', async () => runAbsenceSchedules(deps)],
      ['Auto-Archivierung', 'system.auto_archived', async () => ({ count: await runAutoArchive(deps) })],
      ['Wiederkehrende Tickets', 'system.recurring_tickets_created', async () => ({ count: await runRecurringTickets(deps) })],
      ['Wiederkehrende Aufgaben', 'system.recurring_todos_created', async () => ({ count: Number(await runRecurringAdminTodos(deps)) || 0 })],
      ['Warten-auf-Benutzer', 'system.waiting_processed', async () => await runWaitingTickets(deps)],
      ['PassLink', 'system.secrets_expired', async () => ({ count: await runSecretCleanup(deps) })],
      // Security-Audit R-55: abgelaufene Kopien, alte Geraete und angefangene Uploads einmal pro Stunde entfernen.
      ['Datenreste', 'system.stale_data_removed', async () => {
        if (Date.now() - lastStaleCleanupRun < 3_600_000) return {};
        lastStaleCleanupRun = Date.now();
        return await runStaleDataCleanup(deps);
      }],
      // Werte im Altformat bzw. mit alter Schluesselversion schrittweise neu verschluesseln
      // (hoechstens 20 s je Durchlauf, setzt beim naechsten Durchlauf fort).
      ['Neuverschlüsselung', 'system.reencrypted', async () => {
        if (!await reencryptPending(deps.db)) return {};
        const result = await reencryptAll({ db: deps.db, keyProvider: deps.keyProvider, installationId: deps.env.INSTALLATION_ID }, 20_000);
        return { count: result.updated, failed: result.failed };
      }],
      // Erinnerungen der Geraeteverwaltung einmal pro Stunde.
      ['Geräte-Erinnerungen', 'system.asset_reminders', async () => {
        if (Date.now() - lastAssetReminderRun < 3_600_000) return {};
        lastAssetReminderRun = Date.now();
        return await runAssetReminders(deps);
      }],
      // Loeschfristen einmal pro Stunde.
      ['Löschfristen', 'system.retention_applied', async () => {
        if (Date.now() - lastRetentionRun < 3_600_000) return {};
        lastRetentionRun = Date.now();
        const logs = await runLogRetention(deps);
        return { ...logs, ...await applyRetention(deps) };
      }]
    ];
    for (const [name, action, job] of jobs) {
      try {
        const result = await job();
        if (Object.values(result).some(value => Number(value) > 0)) await logSystemAction(deps, action, result);
      } catch (err) {
        console.error(`Wartungsjob fehlgeschlagen: ${name}`, err);
        await logSystemAction(deps, 'system.job_failed', { job: name }).catch(() => {});
      }
    }
  };
  void alignDerivedData(deps.db).then(tick);
  return setInterval(tick, intervalMs);
}
