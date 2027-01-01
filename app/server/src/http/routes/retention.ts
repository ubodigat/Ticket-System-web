/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { mysqlTimestamp } from '../../db/date.js';
import { GRACE_MS, loadRetention, previewRetention, retentionConfigSchema } from '../../domain/retention.js';
import { routeError } from './routeError.js';
import { requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';

// Aufbewahrung und Loeschung. Aenderungen nur mit Passwort und zweitem Faktor: geloeschte Daten kommen
// hoechstens aus einer Sicherung zurueck. PATCH /api/v2/settings kennt diesen Schluessel bewusst nicht.
export function registerRetentionRoutes(app: FastifyInstance, deps: { env: Env; keyProvider: KeyProvider }): void {
  app.get('/api/v2/retention', async (req, reply) => {
    try {
      requireSuperadmin(req);
      return reply.send({ config: await loadRetention(app.db) });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Was die (noch nicht gespeicherten) Regeln jetzt treffen wuerden -- nur Zahlen, aendert nichts.
  app.post('/api/v2/retention/preview', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const parsed = z.object({ config: retentionConfigSchema }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_retention', fields: parsed.error.issues.map(issue => issue.path.slice(1).join('.')) });
      return reply.send(await previewRetention(app.db, parsed.data.config));
    } catch (error) { return routeError(app, reply, error); }
  });

  app.put('/api/v2/retention', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const parsed = retentionConfigSchema.safeParse((req.body as { config?: unknown } | null)?.config);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_retention', fields: parsed.error.issues.map(issue => issue.path.join('.')) });
      await requireStepUp(app, deps, req, session.uid, { requireTotp: true });
      const notBefore = new Date(Date.now() + GRACE_MS).toISOString();
      await app.db.transaction().execute(async trx => {
        const row = await trx.selectFrom('app_settings').select('config_json').where('id', '=', 1).forUpdate().executeTakeFirstOrThrow();
        const config = row.config_json ? JSON.parse(row.config_json) : {};
        await trx.updateTable('app_settings').set({ config_json: JSON.stringify({ ...config, retentionConfig: { ...parsed.data, notBefore } }), updated_at: mysqlTimestamp() })
          .where('id', '=', 1).execute();
        await trx.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: session.uid, actor_username: session.username, action: 'retention.updated', target_type: 'settings', target_id: null,
          detail_json: JSON.stringify({ rules: parsed.data })
        }).execute();
      });
      return reply.send({ config: await loadRetention(app.db) });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Loeschsperre fuer ein Ticket: solange gesetzt, greift keine Regel (z. B. laufender Rechtsstreit).
  app.put('/api/v2/tickets/:id/retention-hold', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const { id } = req.params as { id: string };
      const parsed = z.object({ hold: z.boolean() }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const updated = await app.db.updateTable('tickets').set({ retention_hold: parsed.data.hold }).where('id', '=', id).executeTakeFirst();
      if (!Number(updated.numUpdatedRows)) return reply.code(404).send({ error: 'not_found' });
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: parsed.data.hold ? 'retention_hold_set' : 'retention_hold_lifted'
      }).execute();
      return reply.send({ success: true });
    } catch (error) { return routeError(app, reply, error); }
  });
}
