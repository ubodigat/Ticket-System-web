/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Naechster Termin wiederkehrender Tickets und Aufgaben in der Zeitzone des Unternehmens: "taeglich 08:00"
// bleibt auch nach der Zeitumstellung 08:00 Ortszeit.
import { localDay, localMinutes, localToInstant } from './sla.js';

export type RecurrenceUnit = 'day' | 'week' | 'month' | 'year';

export function advanceDate(date: Date, unit: RecurrenceUnit, count: number, timeZone: string): Date {
  const { year, month, day } = localDay(date, timeZone);
  let target: Date;
  if (unit === 'month' || unit === 'year') {
    const first = new Date(Date.UTC(year, month - 1 + count * (unit === 'year' ? 12 : 1), 1));
    // Den 31. gibt es nicht in jedem Monat: dann der letzte Tag.
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    target = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, lastDay)));
  } else target = new Date(Date.UTC(year, month - 1, day + count * (unit === 'week' ? 7 : 1)));
  return new Date(localToInstant({ year: target.getUTCFullYear(), month: target.getUTCMonth() + 1, day: target.getUTCDate() },
    localMinutes(date, timeZone), timeZone));
}

// Erster Termin nach "now". Nach einem Ausfall wird nur einmal nachgeholt, nicht jeder verpasste Termin.
export function nextOccurrence(last: Date, unit: RecurrenceUnit, count: number, timeZone: string, now: Date): Date {
  let next = advanceDate(last, unit, count, timeZone);
  while (next <= now) next = advanceDate(next, unit, count, timeZone);
  return next;
}
