/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { RateLimitOptions } from '@fastify/rate-limit';
import type { FastifyRequest, RouteOptions } from 'fastify';
import { sourcePrefix } from '../domain/loginThrottle.js';

// Zentrale Anfragebegrenzung: Keine Route haengt davon ab, dass jemand beim Schreiben an ein Limit denkt.
//   1. Routen mit eigenem Limit (Anmeldung, zweiter Faktor, Sicherung, Update ...) behalten es.
//   2. STRICT: aufwendige oder missbrauchbare Routen ohne eigenes Limit.
//   3. Jede uebrige veraendernde Anfrage zaehlt in einen gemeinsamen Topf je Person (WRITES_PER_MINUTE).
//   4. Alles andere faellt unter das grobe Gesamtlimit je Adresse (app.ts).
// Wer angemeldet ist, zaehlt als Person -- sonst teilten sich alle hinter derselben Firmenadresse ein Limit. Ohne
// Anmeldung zaehlt das Quellnetz (IPv6: das ganze /64-Netz, sonst braechte jede neue Adresse ein neues Kontingent).
export const clientKey = (req: Pick<FastifyRequest, 'ip'> & { ticketSession?: { uid: string } | null }): string =>
  req.ticketSession ? `user:${req.ticketSession.uid}` : `net:${sourcePrefix(req.ip)}`;

export const WRITES_PER_MINUTE = 300;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const limit = (max: number, timeWindow: string) => ({ max, timeWindow });
export const STRICT_LIMITS: Readonly<Record<string, { max: number; timeWindow: string }>> = {
  // Bauen eine Verbindung zu einem fremden Server auf oder verschicken E-Mails.
  'POST /api/v2/settings/smtp/test': limit(10, '10 minutes'),
  'POST /api/v2/settings/ldap/test': limit(10, '10 minutes'),
  'POST /api/v2/notifications': limit(60, '1 minute'),
  // Zugangsdaten, Rechte und Einstellungen.
  'POST /api/v2/mfa/confirm': limit(10, '5 minutes'),
  'POST /api/v2/users/:id/mfa-reset': limit(20, '1 hour'),
  'PATCH /api/v2/users/:id': limit(120, '1 minute'),
  'DELETE /api/v2/users/:id': limit(60, '1 minute'),
  'PATCH /api/v2/settings': limit(60, '1 minute'),
  'PATCH /api/v2/settings/smtp': limit(20, '1 minute'),
  'PATCH /api/v2/settings/ldap': limit(20, '1 minute'),
  // Viele Daten oder viel Rechenzeit je Anfrage.
  'GET /api/v2/users/export.csv': limit(10, '10 minutes'),
  'POST /api/v2/users/import.csv': limit(5, '10 minutes'),
  'POST /api/v2/attachments': limit(60, '1 minute'),
  'POST /api/v2/kb/articles/:id/attachments': limit(60, '1 minute'),
  'GET /api/v2/attachments/:id/preview': limit(60, '1 minute'),
  'GET /api/v2/audit-log': limit(60, '1 minute'),
  'GET /api/v2/reports/summary': limit(60, '1 minute'),
  'GET /api/v2/reports/groups': limit(60, '1 minute'),
  'POST /api/v2/retention/preview': limit(30, '1 minute'),
  'POST /api/v2/tickets': limit(30, '1 minute'),
  'DELETE /api/v2/system/backup/upload': limit(30, '10 minutes')
};

// "bucket": Routen mit demselben Topf teilen sich einen Zaehler im Speicher (rateLimitStore.ts).
export type BucketLimit = RateLimitOptions & { bucket?: string };

export function defaultRateLimit(method: string, url: string): BucketLimit | null {
  const strict = STRICT_LIMITS[`${method} ${url}`];
  if (strict) return { ...strict, keyGenerator: clientKey };
  if (!MUTATING.has(method)) return null;
  return { max: WRITES_PER_MINUTE, timeWindow: '1 minute', keyGenerator: clientKey, bucket: 'writes' };
}

// Muss VOR @fastify/rate-limit als onRoute-Hook eingehaengt sein: Das Plugin liest config.rateLimit beim Anlegen der Route.
export function applyDefaultRateLimit(route: RouteOptions): void {
  const config = (route.config ?? {}) as { rateLimit?: RateLimitOptions | false };
  if (config.rateLimit) {
    // Eigene Limits zaehlen ebenfalls nach Person bzw. Quellnetz.
    route.config = { ...config, rateLimit: { keyGenerator: clientKey, ...config.rateLimit } };
    return;
  }
  for (const method of [route.method].flat()) {
    const fallback = defaultRateLimit(method, route.url);
    if (fallback) { route.config = { ...config, rateLimit: fallback }; return; }
  }
}

// Muss NACH @fastify/rate-limit als onRoute-Hook eingehaengt sein: Das Plugin haengt seine Zaehlung hinter eigene
// onRequest-Pruefungen der Route. Dann blieben dort abgewiesene Anfragen (samt ihrer Datenbankabfragen) ungezaehlt.
export function limitBeforeRouteChecks(route: RouteOptions): void {
  if (!(route.config as { rateLimit?: unknown } | undefined)?.rateLimit || !Array.isArray(route.onRequest) || route.onRequest.length < 2) return;
  route.onRequest = [route.onRequest.at(-1)!, ...route.onRequest.slice(0, -1)];
}
