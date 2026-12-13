import { describe, expect, it } from 'vitest';
import { addBusinessTime, businessTimeBetween, calculateSlaDueAt, dayKey, isTimeZone, localDay, localToInstant, type BusinessHoursConfig } from '../src/domain/sla.js';
import { companyTimeZone, dueAtOf, recalculateOpenTickets, slaChanges, slaContext, type SlaTicket } from '../src/domain/slaCalendar.js';
import { businessHoursDaySchema, slaCalendarsSchema } from '../src/http/routes/settings.js';
import { memoryDb } from './helpers/memoryDb.js';

const HOUR = 3_600_000;
const weekdays: BusinessHoursConfig = { start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5], timeZone: 'Europe/Berlin' };
const due = (from: string, hours: number, cfg = weekdays) => addBusinessTime(new Date(from), hours * HOUR, cfg).toISOString();

describe('Geschaeftszeiten in Ortszeit', () => {
  it('rechnet 08:00-17:00 in Berlin im Winter und im Sommer richtig nach UTC um', () => {
    // Montag vor Oeffnung, 2 Stunden: 10:00 Ortszeit.
    expect(due('2026-01-12T03:00:00Z', 2)).toBe('2026-01-12T09:00:00.000Z');
    expect(due('2026-07-13T03:00:00Z', 2)).toBe('2026-07-13T08:00:00.000Z');
  });

  it('behaelt die Uhrzeit ueber die Zeitumstellung (Freitag vor dem 29.03.2026 bis Montag danach)', () => {
    // Freitag 16:00 Ortszeit (UTC+1), 2 h: eine Stunde Freitag, eine Montag -> 09:00 Ortszeit (UTC+2).
    expect(due('2026-03-27T15:00:00Z', 2)).toBe('2026-03-30T07:00:00.000Z');
    // Freitag 23.10.2026 16:00 (UTC+2) -> Montag 09:00 (UTC+1).
    expect(due('2026-10-23T14:00:00Z', 2)).toBe('2026-10-26T08:00:00.000Z');
  });

  it('zaehlt am Umstellungstag die tatsaechlichen Stunden', () => {
    const always: BusinessHoursConfig = { start: '00:00', end: '00:00', days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'Europe/Berlin' };
    const day = (date: [number, number, number]) => {
      const local = { year: date[0], month: date[1], day: date[2] };
      return businessTimeBetween(new Date(localToInstant(local, 0, 'Europe/Berlin')), new Date(localToInstant(local, 1440, 'Europe/Berlin')), always) / HOUR;
    };
    expect(day([2026, 3, 28])).toBe(24);
    expect(day([2026, 3, 29])).toBe(23);
    expect(day([2026, 10, 25])).toBe(25);
  });

  it('nimmt Feiertage als Kalendertag der Zeitzone, nicht als UTC-Tag', () => {
    const tokyo: BusinessHoursConfig = { ...weekdays, timeZone: 'Asia/Tokyo', holidays: ['2026-03-03'] };
    // Montag 2.3. 23:30 UTC ist in Tokio bereits Dienstag 3.3. (Feiertag) -> Mittwoch 08:00 + 1 h.
    expect(due('2026-03-02T23:30:00Z', 1, tokyo)).toBe('2026-03-04T00:00:00.000Z');
  });

  it('rechnet Zonen mit halben Stunden und auf der Suedhalbkugel', () => {
    expect(due('2026-01-12T00:00:00Z', 1, { ...weekdays, timeZone: 'Asia/Kolkata' })).toBe('2026-01-12T03:30:00.000Z');
    expect(due('2026-01-11T12:00:00Z', 1, { ...weekdays, timeZone: 'Australia/Sydney' })).toBe('2026-01-11T22:00:00.000Z');
    expect(due('2026-07-12T12:00:00Z', 1, { ...weekdays, timeZone: 'Australia/Sydney' })).toBe('2026-07-12T23:00:00.000Z');
  });

  it('loest fehlende und doppelte Ortszeiten eindeutig auf', () => {
    // 02:30 gibt es am 29.03.2026 nicht -> 03:30 (01:30 UTC); am 25.10.2026 zweimal -> die erste (00:30 UTC).
    expect(new Date(localToInstant({ year: 2026, month: 3, day: 29 }, 150, 'Europe/Berlin')).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(new Date(localToInstant({ year: 2026, month: 10, day: 25 }, 150, 'Europe/Berlin')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(dayKey(localDay(new Date('2026-12-31T23:30:00Z'), 'Europe/Berlin'))).toBe('2027-01-01');
  });

  it('laeuft bei ausgeschalteten Geschaeftszeiten rund um die Uhr', () => {
    expect(calculateSlaDueAt(new Date('2026-03-07T10:00:00Z'), 'Hoch', { slaHoursByPriority: { Hoch: 4 }, businessHours: { ...weekdays, enabled: false } })?.toISOString())
      .toBe('2026-03-07T14:00:00.000Z');
  });

  it('endet auch, wenn jeder Tag ein Feiertag ist oder kein Fenster uebrig bleibt', () => {
    expect(due('2026-03-02T10:00:00Z', 1, { ...weekdays, start: '17:00', end: '08:00' })).toBe('2026-03-02T11:00:00.000Z');
  });

  it('misst und addiert Geschaeftszeit zueinander passend', () => {
    for (const hours of [0.5, 3, 9, 20, 47, 130]) {
      const from = new Date('2026-03-20T13:17:00Z');
      const to = addBusinessTime(from, hours * HOUR, weekdays);
      expect(businessTimeBetween(from, to, weekdays)).toBe(hours * HOUR);
    }
  });
});

describe('Kalender je Standort', () => {
  const groups = [{ id: 'ny', parent_id: null }, { id: 'ny-it', parent_id: 'ny' }, { id: 'other', parent_id: null }];
  const config = {
    businessHours: { enabled: true, start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5] },
    companyBrandingConfig: { timezone: 'Europe/Berlin' },
    slaCalendars: [{ name: 'New York', timeZone: 'America/New_York', groupIds: ['ny'], start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] }]
  };
  const at = (groupId: string | null, cfg: Record<string, any> = config) => dueAtOf(slaContext(cfg, groups),
    { created_at: new Date('2026-01-12T01:00:00Z'), priority: 'Kritisch', assigned_group_id: groupId, sla_paused_ms: 0 })?.toISOString();

  it('nimmt den Kalender der zustaendigen Gruppe, auch fuer Untergruppen, sonst den des Unternehmens', () => {
    expect(at(null)).toBe('2026-01-12T11:00:00.000Z');
    expect(at('other')).toBe('2026-01-12T11:00:00.000Z');
    expect(at('ny')).toBe('2026-01-12T18:00:00.000Z');
    expect(at('ny-it')).toBe('2026-01-12T18:00:00.000Z');
  });

  it('faellt bei unbekannter Zeitzone zurueck und beachtet den Hauptschalter', () => {
    expect(companyTimeZone({ companyBrandingConfig: { timezone: 'Mars/Phobos' } })).toBe('Europe/Berlin');
    expect(isTimeZone('America/New_York')).toBe(true);
    expect(at('ny', { ...config, businessHours: { ...config.businessHours, enabled: false } })).toBe('2026-01-12T05:00:00.000Z');
  });

  it('verlaengert die Frist um die gewartete Geschaeftszeit', () => {
    const ticket: SlaTicket = { created_at: '2026-01-12T07:00:00Z', priority: 'Kritisch', assigned_group_id: null,
      status: 'Warten auf Benutzer', waiting_since: '2026-01-12T09:00:00Z', sla_paused_ms: 0 };
    // Seit Montag 10:00 Ortszeit gewartet, Antwort Dienstag 09:00: 7 h + 1 h Geschaeftszeit.
    const result = slaChanges(slaContext(config, groups), ticket, { status: 'In Bearbeitung' }, new Date('2026-01-13T08:00:00Z'));
    expect(result.sla_paused_ms).toBe(8 * HOUR);
    // 4 h Frist + 8 h Pause ab Montag 08:00 -> Dienstag 11:00 Ortszeit.
    expect(result.sla_due_at).toBe('2026-01-13 10:00:00');
    expect(slaChanges(slaContext(config, groups), ticket, { status: 'Warten auf externen Dienstleister' })).toEqual({});
    expect(slaChanges(slaContext(config, groups), ticket, { priority: 'Kritisch' })).toEqual({});
    expect(slaChanges(slaContext({ ...config, modules: { sla: false } }, groups), ticket, { priority: 'Hoch' })).toEqual({});
  });

  it('berechnet nach geaenderten Einstellungen nur offene Tickets neu', async () => {
    const base = { created_at: new Date('2026-01-12T01:00:00Z'), priority: 'Kritisch', assigned_group_id: null, sla_paused_ms: 0, sla_due_at: null, archived_at: null };
    const tables: Record<string, any[]> = {
      app_settings: [{ id: 1, config_json: JSON.stringify(config) }], groups,
      tickets: [{ ...base, id: 'a', status: 'Neu' }, { ...base, id: 'b', status: 'Geschlossen' }, { ...base, id: 'c', status: 'Neu', archived_at: new Date() }]
    };
    const db = memoryDb(tables);
    expect(await recalculateOpenTickets(db)).toBe(1);
    expect(tables.tickets!.map(ticket => ticket.sla_due_at)).toEqual(['2026-01-12 11:00:00', null, null]);
  });
});

describe('Eingaben', () => {
  const site = { name: 'New York', timeZone: 'America/New_York', groupIds: ['6f9b5c0e-5a53-4c39-9a3c-0d1a6f6c1b11'], days: [1] };
  it('nimmt gueltige Standorte an und lehnt unbekannte Zonen, doppelte Gruppen und falsche Zeiten ab', () => {
    expect(slaCalendarsSchema.safeParse([site]).success).toBe(true);
    expect(slaCalendarsSchema.safeParse([{ ...site, timeZone: 'Mars/Phobos' }]).success).toBe(false);
    expect(slaCalendarsSchema.safeParse([site, { ...site, name: 'Boston' }]).success).toBe(false);
    expect(slaCalendarsSchema.safeParse([{ ...site, groupIds: [] }]).success).toBe(false);
    expect(businessHoursDaySchema.safeParse({ enabled: true, start: '25:00', end: '26:00' }).success).toBe(false);
    expect(businessHoursDaySchema.safeParse({ enabled: true, start: '17:00', end: '08:00' }).success).toBe(false);
    expect(businessHoursDaySchema.safeParse({ enabled: true, start: '00:00', end: '00:00' }).success).toBe(true);
  });
});
