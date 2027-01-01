/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';

// Standorte einer Person: eine Person kann mehreren Standorten angehoeren (Tabelle user_locations). Archivierte
// Standorte bleiben an alten Tickets stehen, werden aber nicht mehr zur Auswahl angeboten.

export type LocationProblem = 'location_required' | 'invalid_location';

export async function activeLocationIdsOf(db: Kysely<Database>, userId: string): Promise<string[]> {
  const rows = await db.selectFrom('user_locations')
    .innerJoin('locations', 'locations.id', 'user_locations.location_id')
    .select('locations.id').where('user_locations.user_id', '=', userId).where('locations.archived', '=', false)
    .orderBy('locations.name', 'asc').execute();
  return rows.map(row => row.id);
}

// Standort eines neuen Tickets. Gehoert die Person genau einem Standort an, gilt dieser; bei mehreren muss sie
// einen davon waehlen. Admins duerfen fuer jemand anderen auch einen weiteren aktiven Standort angeben.
export function chooseTicketLocation(own: readonly string[], requested: string | null | undefined, requestedIsActive: boolean, actorIsAdmin: boolean):
  { locationId: string | null } | { problem: LocationProblem } {
  if (requested) {
    if (own.includes(requested)) return { locationId: requested };
    return actorIsAdmin && requestedIsActive ? { locationId: requested } : { problem: 'invalid_location' };
  }
  if (own.length === 1) return { locationId: own[0]! };
  if (own.length > 1) return { problem: 'location_required' };
  return { locationId: null };
}

export async function resolveTicketLocation(db: Kysely<Database>, authorId: string, requested: string | null | undefined, actorIsAdmin: boolean):
  Promise<{ locationId: string | null } | { problem: LocationProblem }> {
  const own = await activeLocationIdsOf(db, authorId);
  const requestedIsActive = !!requested && !own.includes(requested) && actorIsAdmin
    ? !!(await db.selectFrom('locations').select('id').where('id', '=', requested).where('archived', '=', false).executeTakeFirst())
    : false;
  return chooseTicketLocation(own, requested, requestedIsActive, actorIsAdmin);
}

// Alle Zuordnungen auf einmal (user_id -> location_ids), fuer Personenlisten.
export async function loadLocationIds(db: Kysely<Database>): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  for (const row of await db.selectFrom('user_locations').select(['user_id', 'location_id']).execute()) {
    map.set(row.user_id, [...(map.get(row.user_id) ?? []), row.location_id]);
  }
  return map;
}

export async function locationIdsExist(db: Kysely<Database>, ids: readonly string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (!unique.length) return true;
  return (await db.selectFrom('locations').select('id').where('id', 'in', unique).execute()).length === unique.length;
}

export async function replaceUserLocations(db: Kysely<Database>, userId: string, ids: readonly string[]): Promise<void> {
  const unique = [...new Set(ids)];
  await db.transaction().execute(async trx => {
    await trx.deleteFrom('user_locations').where('user_id', '=', userId).execute();
    if (unique.length) await trx.insertInto('user_locations').values(unique.map(location_id => ({ user_id: userId, location_id }))).execute();
  });
}
