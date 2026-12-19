import { describe, expect, it } from 'vitest';
import { recordingDb } from './helpers/recordingDb.js';
import { applyRetention, DEFAULT_RETENTION, previewRetention, retentionConfigSchema, retentionFromConfig, ticketRules, type RetentionConfig } from '../src/domain/retention.js';

const now = new Date('2026-12-13T12:00:00Z');
const strict: RetentionConfig = {
  ...DEFAULT_RETENTION, tickets: { action: 'anonymize', days: 1000 },
  categories: [{ category: 'Personal', action: 'delete', days: 180 }, { category: 'Vertrag', action: 'keep', days: 3650 }],
  attachmentsDays: 365, accountsDays: 400, accountRequestsDays: 90, notificationsDays: 180
};
const keys = { currentKekVersion: async () => 1, wrapDek: async (raw: Buffer) => raw, unwrapDek: async (raw: Buffer) => raw } as any;
const dek = { key_version: 1, wrapped_dek: Buffer.alloc(32, 3), active: true, kek_version: 1, wrap_format: 0 };
// Beantwortet die Einstellungen, Schluessel und einmalig die betroffenen Tickets.
function database(config: unknown, due: Record<string, unknown>[] = []) {
  const pending = new Map<string, Record<string, unknown>[]>([['tickets', [...due]]]);
  return recordingDb(sql => {
    if (sql.includes('from `app_settings`')) return [{ config_json: JSON.stringify({ retentionConfig: config }) }];
    if (sql.includes('from `data_encryption_keys`')) return [dek];
    if (/^select `tickets`\.`id`, `tickets`\.`ticket_number` from `tickets`/.test(sql)) return pending.get('tickets')!.splice(0);
    return [];
  });
}
const deps = (db: any) => ({ db, env: { INSTALLATION_ID: 'i' }, keyProvider: keys });
const writes = (queries: { sql: string }[]) => queries.map(query => query.sql).filter(sql => /^(delete|update|insert)/.test(sql));

describe('Aufbewahrungsregeln', () => {
  it('loescht ohne Einstellung und bei unlesbarer Einstellung keine Fachdaten', async () => {
    expect(ticketRules(DEFAULT_RETENTION)).toEqual([]);
    for (const config of [undefined, { tickets: { action: 'delete' } }, { ...strict, unbekannt: true }]) {
      expect(retentionFromConfig({ retentionConfig: config })).toEqual(DEFAULT_RETENTION);
      const { db, queries } = database(config);
      expect(await applyRetention(deps(db), now)).toEqual({});
      expect(writes(queries)).toEqual([]);
    }
  });

  it('lehnt doppelte Kategorien, unsinnige Fristen und zu kurze Protokollfristen ab', () => {
    expect(retentionConfigSchema.safeParse(strict).success).toBe(true);
    const bad = [
      { categories: [strict.categories[0], strict.categories[0]] }, { tickets: { action: 'delete', days: 0 } }, { tickets: { action: 'delete', days: 1.5 } },
      { accountsDays: 5 }, { logs: { ...strict.logs, audit: 364 } }, { logs: { ...strict.logs, requests: 0 } }
    ];
    for (const change of bad) expect(retentionConfigSchema.safeParse({ ...strict, ...change }).success, JSON.stringify(change)).toBe(false);
  });

  it('hebt frueher gespeicherte kuerzere Protokollfristen an und behaelt die uebrigen Regeln', () => {
    const stored = retentionFromConfig({ retentionConfig: { ...strict, logs: { ...strict.logs, audit: 30 } } });
    expect(stored.logs.audit).toBe(365);
    expect(stored.tickets).toEqual(strict.tickets);
  });

  it('wendet Kategorieregeln statt der allgemeinen Regel an, auch wenn sie "aufbewahren" heissen', () => {
    expect(ticketRules(strict)).toEqual([
      { action: 'delete', days: 180, category: 'Personal', except: [] },
      { action: 'anonymize', days: 1000, category: null, except: ['Personal', 'Vertrag'] }
    ]);
  });

  it('wartet nach einer Aenderung die Karenzzeit ab', async () => {
    const { db, queries } = database({ ...strict, notBefore: '2026-12-13T12:00:01Z' }, [{ id: 't', ticket_number: 'T-1' }]);
    expect(await applyRetention(deps(db), now)).toEqual({});
    expect(writes(queries)).toEqual([]);
  });
});

describe('Auswahl der betroffenen Daten', () => {
  it('schliesst in Vorschau und Ausfuehrung Loeschsperren, laufende Zeiterfassung und offene Tickets aus', async () => {
    const preview = recordingDb(() => [{ n: '0', bytes: null }]);
    await previewRetention(preview.db, strict, now);
    const run = database(strict);
    await applyRetention(deps(run.db), now);
    for (const { queries } of [preview, run]) {
      const selections = queries.map(query => query.sql).filter(sql => sql.includes('coalesce(`tickets`.`closed_at`, `tickets`.`archived_at`) <= ?'));
      expect(selections.length).toBeGreaterThanOrEqual(3);
      for (const sql of selections) {
        expect(sql).toContain('`tickets`.`retention_hold` = ?');
        expect(sql).toContain('`target`.`retention_hold` = ?');
        expect(sql).toContain('from `ticket_work_timers`');
        expect(sql).toContain('(`tickets`.`status` = ? or `tickets`.`archived_at` is not null)');
      }
    }
  });

  it('laesst Superadmins und Personen mit offenen oder gesperrten Tickets stehen', async () => {
    const { db, queries } = database(strict);
    await applyRetention(deps(db), now);
    const accounts = queries.find(query => query.sql.includes('`users`.`account_archived_at` <= ?'))!;
    expect(accounts.sql).toContain('`users`.`role` != ?');
    expect(accounts.parameters).toContain('superadmin');
    expect(accounts.sql.match(/not exists/g)).toHaveLength(2);
    expect(accounts.parameters).toContainEqual(new Date(now.getTime() - 400 * 86_400_000));
  });

  it('zaehlt in der Vorschau nur und aendert nichts', async () => {
    const { db, queries } = recordingDb(() => [{ n: '3', bytes: '2048' }]);
    expect(await previewRetention(db, strict, now)).toEqual({
      anonymize: 3, delete: 3, attachments: 3, attachmentBytes: 2048, accounts: 3, accountRequests: 3, notifications: 3, held: 3 });
    expect(writes(queries)).toEqual([]);
  });
});

describe('Ausfuehrung', () => {
  const rows = [{ id: 't-1', ticket_number: 'T-1' }, { id: 't-2', ticket_number: 'T-2' }];

  it('loescht Tickets samt Verweisen und haelt nur die Nummern als Nachweis fest', async () => {
    const config = { ...DEFAULT_RETENTION, tickets: { action: 'delete', days: 30 } };
    const { db, queries } = database(config, rows);
    expect(await applyRetention(deps(db), now)).toEqual({ tickets_deleted: 2 });
    const sql = writes(queries);
    expect(sql).toEqual(expect.arrayContaining([
      expect.stringContaining('delete from `notifications`'), expect.stringContaining('delete from `ticket_relations`'),
      expect.stringContaining('update `tickets` set `incident_id` = ?'), expect.stringContaining('delete from `tickets` where `id` in (?, ?)')
    ]));
    const entry = queries.find(query => query.sql.startsWith('insert into `global_audit_log`'))!;
    expect(entry.parameters).toContain('retention.tickets_deleted');
    expect(entry.parameters.find(value => typeof value === 'string' && value.startsWith('{'))).toBe(JSON.stringify({ count: 2, days: 30, category: null, tickets: 'T-1, T-2' }));
  });

  it('entfernt beim Anonymisieren alle Inhalte und Personenangaben', async () => {
    const config = { ...DEFAULT_RETENTION, tickets: { action: 'anonymize', days: 30 } };
    const { db, queries } = database(config, rows);
    expect(await applyRetention(deps(db), now)).toEqual({ tickets_anonymized: 2 });
    const sql = writes(queries);
    for (const table of ['ticket_messages', 'ticket_notes', 'ticket_todos', 'ticket_time_entries', 'ticket_participants', 'ticket_approvals',
      'ticket_audit_log', 'attachments', 'file_uploads', 'notifications']) {
      expect(sql.some(text => text.startsWith(`delete from \`${table}\` where \`ticket_id\` in`)), table).toBe(true);
    }
    expect(sql.some(text => text.startsWith('delete from `tickets`'))).toBe(false);
    const update = sql.find(text => text.startsWith('update `tickets`'))!;
    for (const column of ['title', 'description', 'created_by_user_id', 'created_by_username', 'assigned_to_user_id', 'assigned_to_username', 'filed_by_user_id',
      'filed_by_username', 'approval_text', 'custom_fields_json', 'incident_notice', 'waiting_message', 'anonymized_at']) expect(update, column).toContain(`\`${column}\` =`);
    // Fuer die Auswertung noetig:
    for (const column of ['ticket_number', 'category', 'priority', 'created_at', 'closed_at', 'first_response_at']) expect(update, column).not.toContain(`\`${column}\` =`);
  });
});
