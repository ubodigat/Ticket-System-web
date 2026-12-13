import { describe, expect, it, vi } from 'vitest';
import { advanceDate, nextOccurrence } from '../src/domain/recurrence.js';
import { delayRetention } from '../src/domain/retention.js';
import { runRecurringTickets } from '../src/jobs/maintenance.js';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { memoryDb } from './helpers/memoryDb.js';
import { testDek } from './helpers/testDek.js';

vi.mock('../src/crypto/dekService.js', async original => ({ ...await original<any>(), ensureDek: async () => testDek() }));

describe('wiederkehrende Termine', () => {
  const berlin = (value: string, unit: 'day' | 'week' | 'month' | 'year', count = 1) => advanceDate(new Date(value), unit, count, 'Europe/Berlin').toISOString();

  it('behaelt die Ortszeit ueber die Zeitumstellung', () => {
    expect(berlin('2026-03-28T07:00:00Z', 'day')).toBe('2026-03-29T06:00:00.000Z');
    expect(berlin('2026-10-24T06:00:00Z', 'day')).toBe('2026-10-25T07:00:00.000Z');
    expect(berlin('2026-03-23T07:00:00Z', 'week')).toBe('2026-03-30T06:00:00.000Z');
    expect(advanceDate(new Date('2026-03-07T13:00:00Z'), 'day', 1, 'America/New_York').toISOString()).toBe('2026-03-08T12:00:00.000Z');
  });

  it('rechnet mit dem oertlichen Kalendertag und kuerzt zu lange Monate', () => {
    // 1. Februar 00:30 in Berlin ist in UTC noch der 31. Januar.
    expect(berlin('2026-01-31T23:30:00Z', 'month')).toBe('2026-02-28T23:30:00.000Z');
    expect(berlin('2026-01-31T11:00:00Z', 'month')).toBe('2026-02-28T11:00:00.000Z');
  });

  it('holt verpasste Termine nur einmal nach', () => {
    expect(nextOccurrence(new Date('2026-11-01T07:00:00Z'), 'day', 1, 'Europe/Berlin', new Date('2026-11-20T12:00:00Z')).toISOString()).toBe('2026-11-21T07:00:00.000Z');
  });

  it('legt je faelliger Regel genau ein Ticket an und setzt den naechsten Termin', async () => {
    const context = (fieldName: string) => ({ installationId: 'test', tableName: 'recurring_ticket_rules', recordId: 'r', fieldName });
    const tables: Record<string, any[]> = {
      app_settings: [{ id: 1, config_json: '{}' }], counters: [{ name: 'ticket', value: 5 }], tickets: [], ticket_audit_log: [], groups: [],
      recurring_ticket_rules: [{ id: 'r', active: true, next_run_at: new Date(Date.now() - 10 * 86_400_000), interval_unit: 'day', interval_count: 1, priority: 'Normal',
        category: 'IT', created_by_user_id: 'u', title: fieldCipher.encryptField('Wartung', testDek(), context('title')),
        description: fieldCipher.encryptField('Pruefen', testDek(), context('description')) }]
    };
    const deps: any = { db: memoryDb(tables), env: { INSTALLATION_ID: 'test' }, keyProvider: {} };
    expect(await runRecurringTickets(deps)).toBe(1);
    expect(tables.tickets).toHaveLength(1);
    expect(tables.ticket_audit_log).toHaveLength(1);
    const next = new Date(`${String(tables.recurring_ticket_rules![0].next_run_at).replace(' ', 'T')}Z`);
    expect(next.getTime()).toBeGreaterThan(Date.now() - 1000);
    tables.recurring_ticket_rules![0].next_run_at = next;
    expect(await runRecurringTickets(deps)).toBe(0);
    expect(tables.tickets).toHaveLength(1);
  });
});

describe('Loeschfristen nach dem Einspielen einer Sicherung', () => {
  it('ruhen 24 Stunden, ohne Regeln aendert sich nichts', async () => {
    const tables = { app_settings: [{ id: 1, config_json: JSON.stringify({ a: 1, retentionConfig: { attachmentsDays: 1, notBefore: '2020-01-01T00:00:00Z' } }) }] };
    await delayRetention(memoryDb(tables), new Date('2026-12-13T12:00:00Z'));
    expect(JSON.parse(tables.app_settings[0]!.config_json)).toEqual({ a: 1, retentionConfig: { attachmentsDays: 1, notBefore: '2026-12-14T12:00:00.000Z' } });
    const none = { app_settings: [{ id: 1, config_json: '{"a":1}' }] };
    await delayRetention(memoryDb(none));
    expect(none.app_settings[0]!.config_json).toBe('{"a":1}');
  });
});
