import { describe, expect, it } from 'vitest';
import type { TicketScope } from '../src/domain/ticketAccess.js';
import { recordingDb } from './helpers/recordingDb.js';
import { reportGroup, reportGroupSchema, reportPeriod, reportSchema, reportSummary } from '../src/domain/reports.js';

const period = (query: Parameters<typeof reportPeriod>[0], now: string, zone = 'Europe/Berlin') => {
  const { since, until } = reportPeriod(query, zone, new Date(now));
  return [since.toISOString(), until.toISOString()];
};

describe('Zeitraum der Auswertung in der Zeitzone des Unternehmens', () => {
  it('umfasst beim eigenen Zeitraum ganze Kalendertage, auch am Tag der Zeitumstellung', () => {
    expect(period({ range: 'custom', from: '2026-03-29', until: '2026-03-29' }, '2026-06-01T00:00:00Z')).toEqual(['2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z']);
    expect(period({ range: 'custom', from: '2026-12-31', until: '2026-12-31' }, '2026-06-01T00:00:00Z')).toEqual(['2026-12-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z']);
  });

  it('richtet Monat und Jahr nach dem Kalender vor Ort, nicht nach UTC', () => {
    // 31.12. 23:30 UTC ist in Berlin bereits der 1. Januar.
    const now = '2025-12-31T23:30:00Z';
    expect(period({ range: 'year' }, now)[0]).toBe('2025-12-31T23:00:00.000Z');
    expect(period({ range: 'previous-month' }, now)).toEqual(['2025-11-30T23:00:00.000Z', '2025-12-31T23:00:00.000Z']);
    expect(period({ range: 'month' }, now, 'America/New_York')[0]).toBe('2025-12-01T05:00:00.000Z');
  });

  it('zaehlt bei "letzte 7 Tage" heute mit und geht ueber Monatsgrenzen', () => {
    expect(period({ range: '7' }, '2026-03-03T12:00:00Z')[0]).toBe('2026-02-24T23:00:00.000Z');
    expect(period({ range: 'all' }, '2026-03-03T12:00:00Z')[0]).toBe('1970-01-01T00:00:00.000Z');
  });

  it('lehnt unvollstaendige, unmoegliche und verdrehte Zeitraeume ab', () => {
    for (const query of [{ range: 'custom' }, { range: 'custom', from: '2026-01-02', until: '2026-01-01' }, { range: 'custom', from: '2026-02-31', until: '2026-03-01' },
      { range: 'invalid' }, { range: '30', scope: 'all' }]) expect(reportSchema.safeParse(query).success, JSON.stringify(query)).toBe(false);
    expect(reportSchema.parse({})).toEqual({ range: '30' });
    expect(reportGroupSchema.safeParse({ group: 'title' }).success).toBe(false);
    expect(reportGroupSchema.safeParse({ group: 'status', limit: '101' }).success).toBe(false);
  });
});

const admin = { uid: 'me', role: 'admin', all: false, visibleGroupIds: new Set(['it']), participantTicketIds: new Set() } as unknown as TicketScope;
const days = { since: new Date('2026-12-01T00:00:00Z'), until: new Date('2026-12-13T00:00:00Z') };

describe('Auswertung in der Datenbank', () => {
  it('schraenkt jede Abfrage auf sichtbare, nicht zusammengefuehrte Tickets ein und laedt keine Einzelzeilen', async () => {
    const { db, queries } = recordingDb(() => [{ count: '4', response: '90.4', resolution: null, with_deadline: '3', met: '2', overdue: null }]);
    const summary = await reportSummary(db, admin, days);
    expect(summary).toEqual({ created: 4, closed: 4, avgFirstResponseSeconds: 90, avgResolutionSeconds: null, withDeadline: 3, deadlineMet: 2, open: 4, overdue: 0 });
    for (const group of ['status', 'category', 'priority', 'staff'] as const) await reportGroup(db, admin, days, { group, limit: 25, offset: 0 });
    expect(queries).toHaveLength(7);
    for (const { sql, parameters } of queries) {
      expect(sql).toContain('`merged_into_ticket_id` is null');
      expect(sql).toContain('`tickets`.`assigned_group_id` in (?)');
      expect(parameters).toContain('it');
      expect(sql).toMatch(/COUNT|SUM/);
      expect(sql).not.toMatch(/`title`|`description`/);
    }
  });

  it('blaettert lange Aufstellungen', async () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({ key: `Kategorie ${index}`, count: String(9 - index) }));
    const { db, queries } = recordingDb(() => rows);
    expect(await reportGroup(db, admin, days, { group: 'category', limit: 2, offset: 4 })).toEqual({
      rows: [{ key: 'Kategorie 0', count: 9 }, { key: 'Kategorie 1', count: 8 }], nextOffset: 6 });
    expect(queries[0]!.parameters.slice(-2)).toEqual([3, 4]);
    expect((await reportGroup(db, admin, days, { group: 'category', limit: 3, offset: 0 })).nextOffset).toBeNull();
  });
});
