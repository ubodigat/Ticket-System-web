/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Verbindliche Fristberechnung (SLA). Gespeichert und uebertragen wird immer UTC; Geschaeftszeiten,
// Pausen und Feiertage gelten in der IANA-Zeitzone des Kalenders (z. B. Europe/Berlin,
// America/New_York) -- einschliesslich Sommer-/Winterzeit. Die Oberflaeche rechnet nicht selbst.
// Reine Funktionen; welcher Kalender fuer ein Ticket gilt, steht in domain/slaCalendar.ts.
export interface BusinessHoursDayConfig {
  enabled: boolean;
  start: string; // "HH:MM"
  end: string; // "HH:MM"; "00:00" = Mitternacht am Ende des Tages
  // Optionale Pause (z. B. Mittag), in der die Frist nicht laeuft; nur zusammen und innerhalb start..end.
  breakStart?: string;
  breakEnd?: string;
}

export interface BusinessHoursConfig {
  // Ausgeschaltet: die Frist laeuft rund um die Uhr.
  enabled?: boolean;
  start: string; // "HH:MM" -- Fallback, wenn kein individueller Tag in "perDay" konfiguriert ist
  end: string; // "HH:MM"
  days: number[]; // 0 = Sonntag ... 6 = Samstag -- Fallback, wenn "perDay" fehlt
  // Individuelle Zeiten je Wochentag (Schlüssel "0".."6") -- überschreibt start/end/days für
  // genau diesen Tag. Fehlt ein Tag hier, gelten start/end/days wie bisher.
  perDay?: Record<string, BusinessHoursDayConfig>;
  // Feiertage als "YYYY-MM-DD" (Kalendertag in der Zeitzone des Kalenders) -- an diesen Tagen läuft
  // keine Frist, auch wenn der Wochentag sonst als Geschäftstag konfiguriert ist.
  holidays?: string[];
  // IANA-Zeitzone; ohne Angabe UTC (domain/slaCalendar.ts setzt sie immer).
  timeZone?: string;
}

export interface SlaConfig {
  slaHoursByPriority?: Record<string, number>;
  businessHours?: BusinessHoursConfig | undefined;
}

const HOUR = 3_600_000;
const MAX_DAYS = 3650;

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 100) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(timeZone, found);
  }
  return found;
}

// Uhrzeit in der Zeitzone, als UTC-Millisekunden ausgedrueckt (nur zum Rechnen, kein echter Zeitpunkt).
function wallClock(instant: number, timeZone: string): number {
  const part: Record<string, number> = {};
  for (const { type, value } of formatter(timeZone).formatToParts(instant)) part[type] = Number(value);
  return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!);
}

export interface LocalDay { year: number; month: number; day: number }

export function localDay(instant: Date | number, timeZone: string): LocalDay {
  const wall = new Date(wallClock(Number(instant), timeZone));
  return { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate() };
}

// Minuten seit Mitternacht in der Zeitzone.
export function localMinutes(instant: Date | number, timeZone: string): number {
  const wall = new Date(wallClock(Number(instant), timeZone));
  return wall.getUTCHours() * 60 + wall.getUTCMinutes();
}

export const nextDay = ({ year, month, day }: LocalDay): LocalDay => {
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
};

export const dayKey = ({ year, month, day }: LocalDay): string =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

// Ortszeit (Tag + Minuten seit Mitternacht) -> Zeitpunkt. Doppelte Stunde im Herbst: die erste.
// Fehlende Stunde im Fruehjahr: um die Luecke nach hinten geschoben (02:30 -> 03:30).
export function localToInstant(day: LocalDay, minutes: number, timeZone: string): number {
  const wall = Date.UTC(day.year, day.month - 1, day.day, 0, minutes);
  // Versatz vor und nach einer moeglichen Umstellung; der passende ergibt wieder dieselbe Uhrzeit.
  const offsets = [wall - 24 * HOUR, wall + 24 * HOUR].map(instant => wallClock(instant, timeZone) - instant);
  const matches = offsets.map(offset => wall - offset).filter(instant => wallClock(instant, timeZone) === wall);
  return matches.length ? Math.min(...matches) : wall - offsets[0]!;
}

function minutesOfDay(value: string): number {
  const [hours = 0, minutes = 0] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

// Geschaeftsfenster eines Tages in Minuten: der ganze Tag oder, mit gueltiger Pause, Vor- und Nachmittag.
function windowsOf(cfg: BusinessHoursDayConfig): Array<[number, number]> {
  const start = minutesOfDay(cfg.start);
  const end = minutesOfDay(cfg.end) || 1440;
  if (!(start < end) || end > 1440) return [];
  if (cfg.breakStart && cfg.breakEnd) {
    const pauseStart = minutesOfDay(cfg.breakStart);
    const pauseEnd = minutesOfDay(cfg.breakEnd);
    if (start < pauseStart && pauseStart < pauseEnd && pauseEnd < end) return [[start, pauseStart], [pauseEnd, end]];
  }
  return [[start, end]];
}

function windowsByWeekday(cfg: BusinessHoursConfig): Array<Array<[number, number]>> {
  return [0, 1, 2, 3, 4, 5, 6].map(weekday => {
    const day = cfg.perDay?.[String(weekday)] ?? { enabled: cfg.days.includes(weekday), start: cfg.start, end: cfg.end };
    return day.enabled ? windowsOf(day) : [];
  });
}

// Alle Geschaeftsfenster ab einem Zeitpunkt, aufsteigend. Ende nach MAX_DAYS Tagen (Schutz vor einer
// Konfiguration, in der jeder Tag ein Feiertag ist).
function* businessWindows(from: number, cfg: BusinessHoursConfig): Generator<[number, number]> {
  const timeZone = cfg.timeZone ?? 'UTC';
  const weekdays = windowsByWeekday(cfg);
  if (weekdays.every(list => list.length === 0)) return;
  const holidays = new Set(cfg.holidays ?? []);
  let day = localDay(from, timeZone);
  for (let guard = 0; guard < MAX_DAYS; guard++, day = nextDay(day)) {
    const windows = weekdays[new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay()]!;
    if (!windows.length || holidays.has(dayKey(day))) continue;
    for (const [start, end] of windows) {
      const opens = localToInstant(day, start, timeZone);
      const closes = localToInstant(day, end, timeZone);
      if (closes > from && closes > opens) yield [Math.max(opens, from), closes];
    }
  }
}

const runsAroundTheClock = (cfg: BusinessHoursConfig | undefined): boolean =>
  !cfg || cfg.enabled === false || windowsByWeekday(cfg).every(list => list.length === 0);

// Zeitpunkt, an dem ab "from" so viel Geschaeftszeit vergangen ist.
export function addBusinessTime(from: Date, durationMs: number, cfg: BusinessHoursConfig | undefined): Date {
  const start = from.getTime();
  if (runsAroundTheClock(cfg)) return new Date(start + durationMs);
  let remaining = durationMs;
  let last = start;
  for (const [opens, closes] of businessWindows(start, cfg!)) {
    if (remaining <= closes - opens) return new Date(opens + remaining);
    remaining -= closes - opens;
    last = closes;
  }
  return new Date(last + remaining);
}

// Vergangene Geschaeftszeit zwischen zwei Zeitpunkten.
export function businessTimeBetween(from: Date, to: Date, cfg: BusinessHoursConfig | undefined): number {
  const start = from.getTime();
  const end = to.getTime();
  if (end <= start) return 0;
  if (runsAroundTheClock(cfg)) return end - start;
  let total = 0;
  for (const [opens, closes] of businessWindows(start, cfg!)) {
    if (opens >= end) break;
    total += Math.min(closes, end) - opens;
  }
  return total;
}

// null = keine Frist (Priorität nicht konfiguriert) -- status quo, kein hartes Pflichtfeld.
// pausedMs: bereits angefallene Wartezeit (in Geschaeftszeit), um die sich die Frist verlaengert.
export function calculateSlaDueAt(createdAt: Date, priority: string, config: SlaConfig, pausedMs = 0): Date | null {
  const hours = config.slaHoursByPriority?.[priority];
  if (!hours || hours <= 0) return null;
  return addBusinessTime(createdAt, hours * HOUR + Math.max(0, pausedMs), config.businessHours);
}
