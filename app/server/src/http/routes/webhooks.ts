/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Webhooks (liefert auch den Stand fuer Systemeinstellungen > Monitoring). Nur Superadmins: Ein Webhook leitet Daten nach aussen. Wer Ziel-Adresse,
// Signaturschluessel, interne Ziele oder Details aendert, bestaetigt das erneut (Passwort, ggf. Zweitfaktor).
// Die gespeicherte Adresse geht nie zurueck an die Oberflaeche, nur ein Hinweis auf den Dienst.
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { mysqlTimestamp } from '../../db/date.js';
import { companyTimeZone } from '../../domain/slaCalendar.js';
import { monitoringDisplayFromConfig } from '../../domain/monitoringDisplay.js';
import { parseEvents, resolveTarget, urlHint, webhookInputSchema, WebhookError, type WebhookKind } from '../../domain/webhooks.js';
import { deliver, webhookCipher } from '../../jobs/webhooks.js';
import { requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';
import { routeError } from './routeError.js';

const limits = { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } };
const createSchema = z.object({ webhook: webhookInputSchema.extend({ url: webhookInputSchema.shape.url.unwrap() }) });
const updateSchema = z.object({ webhook: webhookInputSchema.partial().strict() });

export function registerWebhookRoutes(app: FastifyInstance, deps: { env: Env; keyProvider: KeyProvider }): void {
  const cipher = webhookCipher({ db: app.db, env: deps.env, keyProvider: deps.keyProvider });
  const present = (row: Record<string, any>) => ({
    id: row.id, name: row.name, kind: row.kind, url_hint: row.url_hint, has_secret: !!row.secret_enc, events: parseEvents(row.events_json),
    min_priority: row.min_priority ?? null, include_details: !!row.include_details, allow_internal: !!row.allow_internal,
    daily_hour: row.daily_hour ?? null, language: row.language, active: !!row.active, last_sent_at: row.last_sent_at ?? null,
    last_status: row.last_status ?? null, last_error: row.last_error ?? null, failures: Number(row.failures ?? 0),
    created_by_username: row.created_by_username, created_at: row.created_at
  });
  const audit = (session: { uid: string; username: string }, action: string, targetId: string, detail: Record<string, unknown>) =>
    app.db.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
      action, target_type: 'webhook', target_id: targetId, detail_json: JSON.stringify(detail) }).execute();
  // Ziel vor dem Speichern pruefen: Adresse aufloesbar, nicht intern (ausser ausdruecklich erlaubt), Discord-Adresse passt.
  const checkTarget = async (url: string, kind: WebhookKind, allowInternal: boolean) => {
    try { await resolveTarget(url, kind, allowInternal); return null; } catch (error) { return error instanceof WebhookError ? error.code : 'invalid_url'; }
  };

  app.get('/api/v2/webhooks', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const [hooks, deliveries, settings] = await Promise.all([
        app.db.selectFrom('webhooks').selectAll().orderBy('name', 'asc').execute(),
        app.db.selectFrom('webhook_deliveries').select(['id', 'webhook_id', 'event', 'attempts', 'next_attempt_at', 'delivered_at', 'failed_at', 'status_code', 'error', 'created_at'])
          .orderBy('created_at', 'desc').limit(40).execute(),
        app.db.selectFrom('app_settings').select(['monitoring_token_hash', 'config_json']).where('id', '=', 1).executeTakeFirst()
      ]);
      return reply.header('cache-control', 'no-store').send({
        webhooks: hooks.map(present), deliveries, monitoring: { public_enabled: !!settings?.monitoring_token_hash, display: (() => {
          try { return monitoringDisplayFromConfig(settings?.config_json ? JSON.parse(settings.config_json) : {}); } catch { return monitoringDisplayFromConfig({}); }
        })() }
      });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.post('/api/v2/webhooks', limits, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const parsed = createSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message === 'invalid_url' ? 'invalid_url' : 'invalid_body' });
      await requireStepUp(app, deps, req, session.uid);
      const input = parsed.data.webhook;
      const problem = await checkTarget(input.url, input.kind, input.allow_internal);
      if (problem) return reply.code(400).send({ error: problem });
      const id = randomUUID();
      // Eigene Systeme pruefen die Signatur; ohne eigenen Schluessel erzeugt das System einen und zeigt ihn einmal an.
      const secret = input.kind === 'generic' ? (input.secret || randomBytes(24).toString('base64url')) : null;
      await app.db.insertInto('webhooks').values({
        id, name: input.name, kind: input.kind, url_enc: await cipher.encrypt(id, 'url', input.url), url_hint: urlHint(input.url),
        secret_enc: secret ? await cipher.encrypt(id, 'secret', secret) : null, events_json: JSON.stringify(input.events),
        min_priority: input.min_priority, include_details: input.include_details, allow_internal: input.allow_internal,
        daily_hour: input.daily_hour, language: input.language, active: input.active, created_by_username: session.username
      }).execute();
      await audit(session, 'webhook.created', id, { name: input.name, kind: input.kind, target: urlHint(input.url), events: input.events, details: input.include_details });
      const row = await app.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      return reply.code(201).send({ webhook: present(row), ...(secret && !input.secret ? { secret } : {}) });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.patch('/api/v2/webhooks/:id', limits, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const { id } = req.params as { id: string };
      const parsed = updateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message === 'invalid_url' ? 'invalid_url' : 'invalid_body' });
      const current = await app.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirst();
      if (!current) return reply.code(404).send({ error: 'not_found' });
      const input = parsed.data.webhook;
      const sensitive = input.url !== undefined || input.secret !== undefined || (input.allow_internal === true && !current.allow_internal)
        || (input.include_details === true && !current.include_details) || (input.kind !== undefined && input.kind !== current.kind);
      if (sensitive) await requireStepUp(app, deps, req, session.uid);
      const kind = (input.kind ?? current.kind) as WebhookKind;
      const allowInternal = input.allow_internal ?? !!current.allow_internal;
      const url = input.url ?? await cipher.decrypt(id, 'url', current.url_enc);
      const problem = await checkTarget(url, kind, allowInternal);
      if (problem) return reply.code(400).send({ error: problem });
      await app.db.updateTable('webhooks').set({
        ...(input.name !== undefined ? { name: input.name } : {}), kind,
        ...(input.url !== undefined ? { url_enc: await cipher.encrypt(id, 'url', input.url), url_hint: urlHint(input.url) } : {}),
        ...(input.secret !== undefined ? { secret_enc: input.secret ? await cipher.encrypt(id, 'secret', input.secret) : null } : {}),
        ...(input.events !== undefined ? { events_json: JSON.stringify(input.events) } : {}),
        ...(input.min_priority !== undefined ? { min_priority: input.min_priority } : {}),
        ...(input.include_details !== undefined ? { include_details: input.include_details } : {}),
        allow_internal: allowInternal,
        ...(input.daily_hour !== undefined ? { daily_hour: input.daily_hour } : {}),
        ...(input.language !== undefined ? { language: input.language } : {}),
        ...(input.active !== undefined ? { active: input.active, ...(input.active ? { failures: 0 } : {}) } : {}),
        updated_at: mysqlTimestamp()
      }).where('id', '=', id).execute();
      await audit(session, 'webhook.updated', id, { name: input.name ?? current.name, changed: Object.keys(input).filter(key => key !== 'secret' && key !== 'url'),
        ...(input.url !== undefined ? { target: urlHint(input.url) } : {}), ...(input.secret !== undefined ? { secret: 'changed' } : {}) });
      const row = await app.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      return reply.send({ webhook: present(row) });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.delete('/api/v2/webhooks/:id', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const { id } = req.params as { id: string };
      const row = await app.db.selectFrom('webhooks').select(['name']).where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      await app.db.deleteFrom('webhooks').where('id', '=', id).execute();
      await audit(session, 'webhook.deleted', id, { name: row.name });
      return reply.send({ success: true });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Testnachricht sofort senden (ohne Ausgang), damit die Einrichtung direkt geprueft werden kann.
  app.post('/api/v2/webhooks/:id/test', limits, async (req, reply) => {
    try {
      requireSuperadmin(req);
      const { id } = req.params as { id: string };
      const hook = await app.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirst();
      if (!hook) return reply.code(404).send({ error: 'not_found' });
      const settings = await app.db.selectFrom('app_settings').select(['config_json', 'portal_name', 'company_name']).where('id', '=', 1).executeTakeFirst();
      let config: Record<string, any> = {};
      try { config = settings?.config_json ? JSON.parse(settings.config_json) : {}; } catch { config = {}; }
      const result = await deliver({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, hook, 'webhook.test', { occurredAt: new Date().toISOString() },
        randomUUID(), { portal: settings?.portal_name || settings?.company_name || 'Ticket-System', timeZone: companyTimeZone(config) });
      await app.db.updateTable('webhooks').set(result.error
        ? { last_status: result.status || null, last_error: result.error.slice(0, 255) }
        : { last_status: result.status, last_error: null, last_sent_at: mysqlTimestamp(), failures: 0 }).where('id', '=', id).execute();
      return reply.send({ ok: !result.error, status: result.status, error: result.error });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Gescheiterte Zustellung erneut versuchen.
  app.post('/api/v2/webhook-deliveries/:id/retry', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const { id } = req.params as { id: string };
      const result = await app.db.updateTable('webhook_deliveries').set({ failed_at: null, attempts: 0, next_attempt_at: mysqlTimestamp(), error: null })
        .where('id', '=', id).where('delivered_at', 'is', null).executeTakeFirst();
      if (!Number(result.numUpdatedRows)) return reply.code(404).send({ error: 'not_found' });
      return reply.send({ success: true });
    } catch (error) { return routeError(app, reply, error); }
  });
}
