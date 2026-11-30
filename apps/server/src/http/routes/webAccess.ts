/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Erreichbarkeit (Systemeinstellungen > Domain & HTTPS): Adresse, Zertifikat, Ports, Office und
// Virenscan. Nur Superadmins, jede Umstellung mit erneuter Bestaetigung von Passwort und 2FA-Code.
// Angewendet wird auf dem Host (ops/host-web) mit Sicherheitsnetz: Die neue Adresse muss innerhalb von
// 10 Minuten ueber sich selbst bestaetigt werden, sonst stellt der Server automatisch zurueck.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import {
  confirmCodeMatches, createWebBridge, submitWebAccessChange, webAccessSchema, webAccessStatus
} from '../../domain/webAccess.js';
import { WEB_ACCESS_CONFIRM_HTML, WEB_ACCESS_CONFIRM_JS } from '../assets/webAccessConfirmPage.js';
import { requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';
import { routeError } from './routeError.js';

export interface WebAccessRouteDeps { env: Env; keyProvider: KeyProvider }

const applyBody = z.object({ config: webAccessSchema }).passthrough();

export function registerWebAccessRoutes(app: FastifyInstance, deps: WebAccessRouteDeps): void {
  const bridge = createWebBridge(deps.env.WEB_BRIDGE_DIR);
  const audit = (session: { uid: string; username: string }, action: string, detail: Record<string, unknown>) =>
    app.db.insertInto('global_audit_log').values({
      id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
      action, target_type: 'web_access', target_id: null, detail_json: JSON.stringify(detail)
    }).execute().catch(err => app.log.error({ err }, 'Web-Aktion konnte nicht geloggt werden'));

  app.get('/api/v2/web-access', async (req, reply) => {
    try {
      requireSuperadmin(req);
      return reply.header('cache-control', 'no-store').send(await webAccessStatus(bridge, !!deps.env.WEB_BRIDGE_DIR));
    } catch (error) { return routeError(app, reply, error); }
  });

  app.post('/api/v2/web-access/apply', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = applyBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_web_access', fields: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.message })) });
      }
      const result = await submitWebAccessChange(bridge, parsed.data.config);
      const { variant, domain, address, httpsPort, office, antivirus } = parsed.data.config;
      await audit(session, 'web_access.apply', { variant, domain: domain ?? address ?? null, httpsPort: httpsPort ?? null,
        office: office?.enabled ?? null, officeMode: office?.mode ?? null, antivirus: antivirus ?? null });
      return reply.code(202).send(result);
    } catch (error) { return routeError(app, reply, error); }
  });

  // Offene Umstellung sofort zuruecknehmen (die Frist muss nicht abgewartet werden).
  app.post('/api/v2/web-access/revert', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const state = await bridge.read('apply.env');
      if (state?.status !== 'pending' || !/^[0-9a-f]{32}$/.test(state.nonce ?? '')) return reply.code(409).send({ error: 'nothing_pending' });
      const result = await bridge.send(`revert ${state.nonce}\n`, state.nonce!);
      if (result !== 'started') return reply.code(409).send({ error: 'nothing_pending' });
      await audit(session, 'web_access.revert', {});
      return reply.code(202).send({ ok: true });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Bestaetigung UEBER DIE NEUE ADRESSE: ohne Anmeldung (die Sitzung gilt nur fuer die alte Herkunft),
  // aber nur mit dem einmaligen Code aus dem Bestaetigungslink und nur, wenn die Anfrage tatsaechlich
  // ueber die neue Adresse kommt.
  app.get('/web-access/confirm', async (_req, reply) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(WEB_ACCESS_CONFIRM_HTML));
  app.get('/web-access/confirm.js', async (_req, reply) => reply.type('application/javascript; charset=utf-8').send(WEB_ACCESS_CONFIRM_JS));
  app.post('/api/v1/web-access/confirm', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const parsed = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_code' });
      const state = await bridge.read('apply.env');
      if (state?.status !== 'pending' || !/^[0-9a-f]{32}$/.test(state.nonce ?? '')) return reply.code(409).send({ error: 'nothing_pending' });
      if (!confirmCodeMatches(parsed.data.code, state.confirmHash)) return reply.code(403).send({ error: 'invalid_code' });
      let expectedHost = '';
      try { expectedHost = new URL(state.url ?? '').host; } catch { expectedHost = ''; }
      if (!expectedHost || (req.headers.host ?? '').toLowerCase() !== expectedHost.toLowerCase()) return reply.code(409).send({ error: 'wrong_address' });
      const result = await bridge.send(`confirm ${state.nonce}\n`, state.nonce!);
      if (result !== 'confirmed') return reply.code(409).send({ error: 'nothing_pending' });
      return reply.send({ ok: true });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Oeffentliches Stammzertifikat der internen CA (nur der oeffentliche Teil), damit Arbeitsplaetze es
  // vor der Anmeldung laden und als vertrauenswuerdig einrichten koennen. Fingerabdruck zum Vergleich.
  app.get('/ticket-system-ca.crt', async (_req, reply) => {
    const pem = deps.env.WEB_BRIDGE_DIR ? await readFile(join(deps.env.WEB_BRIDGE_DIR, 'state', 'ca.crt'), 'utf8').catch(() => null) : null;
    if (!pem || !/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/.test(pem) || pem.length > 16384) {
      return reply.code(404).send('Nicht gefunden');
    }
    return reply.type('application/x-x509-ca-cert').header('content-disposition', 'attachment; filename="ticket-system-ca.crt"')
      .header('cache-control', 'no-store').send(pem);
  });
  app.get('/api/v1/web-access/ca', async (_req, reply) => {
    const current = (await webAccessStatus(bridge, !!deps.env.WEB_BRIDGE_DIR)).current;
    return reply.header('cache-control', 'no-store').send({ fingerprint: current?.caFingerprint ?? null });
  });
}
