/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Servereinstellungen: Adresse & HTTPS und Virenscanner. Nur Superadmins, jede Aenderung mit erneuter
// Uebertragung des Systemprotokolls an ein SIEM (domain/auditForward.ts). Nur Superadmins, jede Aenderung mit erneuter
// Bestaetigung: Wer die Uebertragung abschaltet, koennte Spuren verwischen.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { mysqlTimestamp } from '../../db/date.js';
import { AuditForwardError, auditForwardSchema, auditForwardState, parseAuditForward, sendSyslog, syslogMessage } from '../../domain/auditForward.js';
import { requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';
import { routeError } from './routeError.js';

const limits = { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } };
const bodySchema = z.object({ config: auditForwardSchema });

export function registerAuditForwardRoutes(app: FastifyInstance, deps: { env: Env; keyProvider: KeyProvider }): void {
  const load = async () => parseAuditForward((await app.db.selectFrom('app_settings').select('audit_forward_json').where('id', '=', 1).executeTakeFirst())?.audit_forward_json);

  app.get('/api/v2/system/audit-forward', async (req, reply) => {
    try {
      requireSuperadmin(req);
      return reply.header('cache-control', 'no-store').send({ config: await load(), state: auditForwardState });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Gespeichert wird nur, was funktioniert: vor dem Einschalten geht eine Testnachricht an die Gegenstelle.
  app.put('/api/v2/system/audit-forward', limits, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message === 'invalid_certificate' ? 'invalid_certificate' : 'invalid_host' });
      const { config } = parsed.data;
      const previous = await load();
      const entry = {
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username, action: 'audit.forward_changed', target_type: 'system', target_id: null,
        detail_json: JSON.stringify({ enabled: config.enabled, host: config.host, port: config.port, previous: previous.enabled ? `${previous.host}:${previous.port}` : null })
      };
      // Auch das Abschalten und ein Wechsel erreichen noch die bisherige Gegenstelle, sofern sie antwortet.
      const message = syslogMessage({ ...entry, created_at: new Date() }, req.hostname);
      if (config.enabled) await sendSyslog(config, [message]);
      if (previous.enabled && (!config.enabled || previous.host !== config.host || previous.port !== config.port)) await sendSyslog(previous, [message]).catch(() => undefined);
      await app.db.insertInto('global_audit_log').values(entry).execute();
      await app.db.updateTable('app_settings').set({
        audit_forward_json: JSON.stringify(config),
        ...(previous.enabled && config.enabled ? {} : { audit_forward_cursor: `${mysqlTimestamp()}|` })
      }).where('id', '=', 1).execute();
      auditForwardState.error = null;
      return reply.send({ config });
    } catch (error) {
      if (error instanceof AuditForwardError) {
        app.log.warn({ reason: error.reason }, 'Protokollserver (SIEM) nicht erreichbar');
        return reply.code(502).send({ error: error.code });
      }
      return routeError(app, reply, error);
    }
  });
}
