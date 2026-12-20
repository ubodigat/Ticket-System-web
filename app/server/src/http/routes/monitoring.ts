/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Monitoring-Seite (monitoring.html). Angemeldet mit dem Recht "Auswertung": Zahlen zu den Tickets, die die Person sehen
// darf, fuer Superadmins zusaetzlich der Systemzustand. Ohne Anmeldung (Wandbildschirm) nur mit Freigabeschluessel,
// der im Kopf "x-monitoring-key" kommt (nicht in der Adresse, damit er in keinem Zugriffsprotokoll steht), und nur
// Summen ueber alle Tickets -- nie Zahlen je Person.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { hasPermission } from '../../domain/adminPermissions.js';
import { FULL_SCOPE, hashMonitoringToken, monitoringSnapshot, monitoringTokenMatches, newMonitoringToken } from '../../domain/monitoring.js';
import { companyTimeZone } from '../../domain/slaCalendar.js';
import { loadTicketScope } from '../../domain/ticketAccess.js';
import { requireAdmin, requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';
import { routeError } from './routeError.js';

export function registerMonitoringRoutes(app: FastifyInstance, deps: { env: Env; keyProvider: KeyProvider }): void {
  const settings = async () => {
    const row = await app.db.selectFrom('app_settings').select(['config_json', 'portal_name', 'company_name', 'monitoring_token_hash']).where('id', '=', 1).executeTakeFirst();
    let config: Record<string, any> = {};
    try { config = row?.config_json ? JSON.parse(row.config_json) : {}; } catch { config = {}; }
    return { config, portal: row?.portal_name || row?.company_name || '', tokenHash: row?.monitoring_token_hash ?? null };
  };

  app.get('/api/v2/monitoring', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(app.db, session, 'reports'))) return reply.code(403).send({ error: 'forbidden' });
      const { config, portal, tokenHash } = await settings();
      const snapshot = await monitoringSnapshot(app.db, {
        scope: await loadTicketScope(app.db, session), config, timeZone: companyTimeZone(config),
        personal: config.reportingConfig?.personal === true, includeSystem: session.role === 'superadmin'
      });
      return reply.header('cache-control', 'no-store').send({ portal, mode: 'staff', public_enabled: !!tokenHash, can_share: session.role === 'superadmin', snapshot });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.get('/api/v2/monitoring/public', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const { config, portal, tokenHash } = await settings();
      const key = req.headers['x-monitoring-key'];
      if (!monitoringTokenMatches(typeof key === 'string' ? key : undefined, tokenHash)) return reply.code(401).send({ error: 'invalid_key' });
      const snapshot = await monitoringSnapshot(app.db, { scope: FULL_SCOPE, config, timeZone: companyTimeZone(config), personal: false, includeSystem: false });
      return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send({ portal, mode: 'public', snapshot });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Freigabelink erzeugen (ersetzt einen alten) oder entfernen. Der Schluessel wird nur dieses eine Mal angezeigt.
  app.put('/api/v2/monitoring/share', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const token = newMonitoringToken();
      await app.db.updateTable('app_settings').set({ monitoring_token_hash: hashMonitoringToken(token) }).where('id', '=', 1).execute();
      await app.db.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'monitoring.share_created', target_type: 'system', target_id: null, detail_json: null }).execute();
      return reply.header('cache-control', 'no-store').send({ token });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.delete('/api/v2/monitoring/share', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await app.db.updateTable('app_settings').set({ monitoring_token_hash: null }).where('id', '=', 1).execute();
      await app.db.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'monitoring.share_removed', target_type: 'system', target_id: null, detail_json: null }).execute();
      return reply.send({ success: true });
    } catch (error) { return routeError(app, reply, error); }
  });
}
