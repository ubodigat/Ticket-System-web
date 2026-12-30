/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { FastifyInstance } from 'fastify';

// Vertrag mit der Mobil-App (Android/iOS): Welche Schnittstellen kann dieser Server? Die App fragt das vor der
// Anmeldung ab, blendet Funktionen danach ein und warnt, wenn sie zu alt ist. Bewusst ausserhalb von /api/v2
// (dort ist jede Route anmeldepflichtig) und bewusst OHNE Serverversion oder Infrastrukturangaben -- die bleiben
// wie in systemInfo.ts Superadmins vorbehalten. Neue Faehigkeiten: Eintrag in APP_FEATURES, API_LEVEL nur bei
// inkompatiblen Aenderungen erhoehen.
export const APP_API_LEVEL = 2;
export const MIN_APP_VERSION = '1.2.0';
export const APP_FEATURES: readonly string[] = Object.freeze([
  'ticket_scope',
  'ticket_filters',
  'ticket_overview',
  'timer_pause',
  'idempotency',
  'device_rights',
  // Geraetegebundene Sitzungen erst nach Registrierung, Challenge und Widerruf bewerben.
  'mobile_notification_feed'
]);

export function registerAppInfoRoutes(app: FastifyInstance): void {
  app.get('/api/app-info', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } }
  }, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return reply.send({ apiLevel: APP_API_LEVEL, minAppVersion: MIN_APP_VERSION, features: APP_FEATURES });
  });
}
