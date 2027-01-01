/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Servereinstellungen: Adresse & HTTPS und Virenscanner. Nur Superadmins, jede Aenderung mit erneuter
// Bestaetigung von Passwort und 2FA-Code. Angewendet wird sofort und ohne Neustart
// (domain/serverRuntime.ts); ueber die IP-Adresse des Servers bleibt die Oberflaeche immer erreichbar.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import type { ServerRuntime } from '../../domain/serverRuntime.js';
import { webConfigSchema } from '../../domain/serverConfig.js';
import { antivirusSelfTest, antivirusStats, clamdVersion } from '../../domain/antivirus.js';
import { requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';
import { routeError } from './routeError.js';

export interface ServerRouteDeps { env: Env; keyProvider: KeyProvider; server: ServerRuntime }

const webBody = z.object({ config: webConfigSchema, certificatePem: z.string().max(65536).optional(), privateKeyPem: z.string().max(16384).optional(), dnsToken: z.string().max(300).optional() });
const antivirusBody = z.object({ enabled: z.boolean() });

export function registerServerRoutes(app: FastifyInstance, deps: ServerRouteDeps): void {
  const { server } = deps;
  const audit = (session: { uid: string; username: string }, action: string, detail: Record<string, unknown>) =>
    app.db.insertInto('global_audit_log').values({
      id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
      action, target_type: 'server', target_id: null, detail_json: JSON.stringify(detail)
    }).execute().catch(err => app.log.error({ err }, 'Server-Aktion konnte nicht geloggt werden'));

  app.get('/api/v2/server', async (req, reply) => {
    try {
      requireSuperadmin(req);
      return reply.header('cache-control', 'no-store').send({ ...await server.status(), installDir: deps.env.HOST_INSTALL_DIR ?? null });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.put('/api/v2/server/web', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = webBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_web_config', fields: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.message })) });
      }
      const { config, certificatePem, privateKeyPem, dnsToken } = parsed.data;
      const result = await server.setWeb({ config, certificatePem, privateKeyPem, dnsToken });
      await audit(session, 'server.web', { address: config.address ?? null, certificate: config.certificate, proxy: config.proxy ?? null, pqOnly: config.pqOnly === true });
      return reply.send(result);
    } catch (error) { return routeError(app, reply, error); }
  });

  app.put('/api/v2/server/antivirus', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = antivirusBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      await server.setAntivirus(parsed.data.enabled);
      await audit(session, 'server.antivirus', { enabled: parsed.data.enabled });
      return reply.send({ ok: true });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Auswertung des Virenscanners: Engine, Signaturstand, Pruefungen seit dem Start und letzte Funde.
  app.get('/api/v2/server/antivirus/report', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const socket = deps.env.CLAMAV_SOCKET;
      return reply.header('cache-control', 'no-store').send({
        active: !!socket, scanner: socket ? await clamdVersion(socket) : null, stats: antivirusStats()
      });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Selbsttest mit der EICAR-Testdatei: zeigt, dass der Scanner wirklich erkennt und blockiert.
  app.post('/api/v2/server/antivirus/self-test', { config: { rateLimit: { max: 6, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const socket = deps.env.CLAMAV_SOCKET;
      if (!socket) return reply.code(409).send({ error: 'antivirus_not_active' });
      let result: Awaited<ReturnType<typeof antivirusSelfTest>>;
      try { result = await antivirusSelfTest(socket); } catch { return reply.code(503).send({ error: 'antivirus_unavailable' }); }
      await audit(session, 'server.antivirus_self_test', { detected: result.detected });
      return reply.header('cache-control', 'no-store').send(result);
    } catch (error) { return routeError(app, reply, error); }
  });

  // Oeffentliches Stammzertifikat des selbst signierten Zertifikats (nur der oeffentliche Teil), damit
  // Arbeitsplaetze es vor der Anmeldung laden und als vertrauenswuerdig einrichten koennen.
  app.get('/ticket-system-ca.crt', async (_req, reply) => {
    const ca = await server.ca();
    if (!ca) return reply.code(404).send('Nicht gefunden');
    return reply.type('application/x-x509-ca-cert').header('content-disposition', 'attachment; filename="ticket-system-ca.crt"')
      .header('cache-control', 'no-store').send(ca.pem);
  });
}
