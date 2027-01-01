/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ticketlisten in Seiten: Sichtbarkeit und Filter gelten bereits in der Datenbankabfrage, geblaettert
// wird ueber den Sortierschluessel (Zeitpunkt + ID) statt ueber OFFSET -- auch bei vielen Tickets gleich
// schnell, und neue Tickets verschieben keine Seite.
import type { ExpressionBuilder, ExpressionWrapper, SqlBool } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db/types.js';
import type { TicketScope } from './ticketAccess.js';

type TicketExpression = ExpressionBuilder<Database, 'tickets'>;
type Condition = ExpressionWrapper<Database, 'tickets', SqlBool>;

// Dieselbe Regel wie scopeAllowsTicket (ticketAccess.ts) als Bedingung; null = alles sichtbar.
export function visibleTickets(scope: TicketScope): ((eb: TicketExpression) => Condition) | null {
  if (scope.all) return null;
  return eb => {
    const rules = [eb('tickets.created_by_user_id', '=', scope.uid)];
    if (scope.role === 'admin' || scope.role === 'superadmin') {
      rules.push(eb('tickets.assigned_to_user_id', '=', scope.uid));
      if (scope.participantTicketIds?.size) rules.push(eb('tickets.id', 'in', [...scope.participantTicketIds]));
      if (scope.visibleGroupIds.size) rules.push(eb('tickets.assigned_group_id', 'in', [...scope.visibleGroupIds]));
      rules.push(eb.and([eb('tickets.assigned_group_id', 'is', null), eb.or([
        eb('tickets.assigned_to_user_id', 'is', null), eb('tickets.category', 'is', null), eb('tickets.category', 'in', ['', 'Allgemein'])
      ])]));
    }
    return eb.or(rules);
  };
}

export interface PageCursor { at: string; id: string }

// Undurchsichtig fuer den Client, aber ohne Geheimnis: Zeitpunkt und ID des letzten Eintrags. Die
// Sichtbarkeit haengt nie vom Cursor ab.
export const encodeCursor = (at: Date | string, id: string): string =>
  Buffer.from(JSON.stringify([new Date(at).toISOString(), id])).toString('base64url');

export function decodeCursor(value: string): PageCursor | null {
  try {
    const [at, id] = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown[];
    if (typeof at !== 'string' || typeof id !== 'string' || !/^[A-Za-z0-9-]{1,36}$/.test(id)) return null;
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? null : { at: date.toISOString(), id };
  } catch { return null; }
}

// Eintraege hinter dem Cursor (absteigend nach Zeitpunkt, dann ID).
export const afterCursor = (column: 'tickets.created_at' | 'tickets.archived_at', cursor: PageCursor) => (eb: TicketExpression): Condition =>
  eb.or([eb(column, '<', new Date(cursor.at)), eb.and([eb(column, '=', new Date(cursor.at)), eb('tickets.id', '<', cursor.id)])]);

const date = z.string().datetime({ offset: true });
export const ticketListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
  cursor: z.string().max(200).transform((value, ctx) => {
    const cursor = decodeCursor(value);
    if (!cursor) ctx.addIssue({ code: 'custom', message: 'invalid_cursor' });
    return cursor;
  }).optional(),
  status: z.string().max(64).optional(),
  priority: z.string().max(64).optional(),
  category: z.string().max(255).optional(),
  location_id: z.uuid().optional(),
  author: z.string().max(64).optional(),
  scope: z.enum(['mine', 'unassigned']).optional(),
  from: date.optional(),
  until: date.optional(),
  // Sucht auch in verschluesselten Feldern (Titel, Beschreibung): der Server entschluesselt und vergleicht.
  q: z.string().trim().min(2).max(200).optional()
}).strict();
export type TicketListQuery = z.infer<typeof ticketListSchema>;

// Bei einer Suche werden je Anfrage hoechstens so viele Tickets durchsucht; danach geht es mit dem
// Cursor weiter (auch wenn die Seite noch nicht voll ist).
export const SEARCH_BATCH = 500;
export const SEARCH_MAX_SCANNED = 5000;
