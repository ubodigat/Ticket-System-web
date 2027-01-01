/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { FastifyInstance } from 'fastify';
import { routeError } from './routeError.js';
import { requireAdmin } from './session.js';
import { hasPermission } from '../../domain/adminPermissions.js';
import { modulesFromConfig } from '../../domain/modules.js';
import { reportGroup, reportGroupSchema, reportPeriod, reportSchema, reportSummary } from '../../domain/reports.js';
import { companyTimeZone } from '../../domain/slaCalendar.js';
import { loadTicketScope } from '../../domain/ticketAccess.js';

// Auswertung (Recht "Auswertung"). Jede Zahl umfasst nur Tickets, die die Person auch sehen darf.
export function registerReportRoutes(app: FastifyInstance): void {
  async function settings(): Promise<Record<string, any>> {
    const row = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
    try { return row?.config_json ? JSON.parse(row.config_json) : {}; } catch { return {}; }
  }
  // Zahlen je Person nur, wenn die Organisation das ausdruecklich erlaubt hat (Beschaeftigtendatenschutz).
  const personalAllowed = (config: Record<string, any>) => config.reportingConfig?.personal === true;

  app.get('/api/v2/reports/summary', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(app.db, session, 'reports'))) return reply.code(403).send({ error: 'forbidden' });
      const query = reportSchema.safeParse(req.query);
      if (!query.success) return reply.code(400).send({ error: 'invalid_period' });
      const config = await settings();
      const timeZone = companyTimeZone(config);
      const period = reportPeriod(query.data, timeZone);
      const summary = await reportSummary(app.db, await loadTicketScope(app.db, session), period);
      const sla = modulesFromConfig(config).sla;
      return reply.send({
        period: { since: period.since, until: period.until, timeZone }, personal: personalAllowed(config),
        summary: sla ? summary : { ...summary, withDeadline: 0, deadlineMet: 0, overdue: 0 }
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/reports/groups', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(app.db, session, 'reports'))) return reply.code(403).send({ error: 'forbidden' });
      const query = reportGroupSchema.safeParse(req.query);
      if (!query.success) return reply.code(400).send({ error: 'invalid_query' });
      const config = await settings();
      if (query.data.group === 'staff' && !personalAllowed(config)) return reply.code(403).send({ error: 'personal_reports_disabled' });
      const period = reportPeriod(query.data, companyTimeZone(config));
      return reply.send(await reportGroup(app.db, await loadTicketScope(app.db, session), period, query.data));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
