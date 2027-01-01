/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Serverseitige Richtlinie fuer den Offline-Betrieb der Mobil-App. Der Server bleibt Pruefinstanz: Eine offline
// gesammelte Aenderung wird beim Abgleich wie jede andere Anfrage gegen Rolle, Modul und Ticketzugriff geprueft.
// Sicher wiederholbar sind nur die Routen mit Idempotency-Key (http/idempotency.ts); Aenderungen an bestehenden
// Datensaetzen schicken If-Match (Ticket-ETag bzw. Timer-Revision) und bekommen bei Konflikt 412 statt still
// ueberschrieben zu werden. Standard: Offline-Schreiben AUS.
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { IDEMPOTENCY_TTL_MS, IDEMPOTENT_ROUTES } from '../http/idempotency.js';

export interface MobileSyncPolicy {
  offline_writes: boolean;
  max_queue_age_hours: number;
  offline_read_cache_hours: number;
  idempotency_ttl_hours: number;
  idempotent_routes: string[];
  conditional_routes: string[];
  conflict_status: 412;
}

// Routen, die eine Vorbedingung (If-Match) auswerten und bei veraltetem Stand 412 liefern.
export const CONDITIONAL_ROUTES: readonly string[] = Object.freeze([
  'PATCH /api/v2/tickets/:id',
  'POST /api/v2/work-timer/:id/stop',
  'POST /api/v2/work-timer/:id/pause',
  'POST /api/v2/work-timer/:id/resume',
  'POST /api/v2/work-timer/:id/complete'
]);

export async function loadMobileSyncPolicy(db: Kysely<Database>): Promise<MobileSyncPolicy> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  let config: { offlineWrites?: unknown; maxQueueAgeHours?: unknown; offlineReadCacheHours?: unknown } = {};
  try { config = JSON.parse(row?.config_json || '{}').mobileSyncConfig ?? {}; } catch { config = {}; }
  const ttlHours = IDEMPOTENCY_TTL_MS / 3_600_000;
  const queueAge = typeof config.maxQueueAgeHours === 'number' ? Math.min(Math.max(1, Math.floor(config.maxQueueAgeHours)), ttlHours) : 12;
  const readCache = typeof config.offlineReadCacheHours === 'number' ? Math.min(Math.max(0, Math.floor(config.offlineReadCacheHours)), 168) : 24;
  return {
    offline_writes: config.offlineWrites === true,
    // Eine Warteschlange darf nie aelter werden als die Idempotenz-Schluessel gueltig sind, sonst drohen Dubletten.
    max_queue_age_hours: queueAge,
    offline_read_cache_hours: readCache,
    idempotency_ttl_hours: ttlHours,
    idempotent_routes: [...IDEMPOTENT_ROUTES].sort(),
    conditional_routes: [...CONDITIONAL_ROUTES],
    conflict_status: 412
  };
}
