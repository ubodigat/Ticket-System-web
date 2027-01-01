/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Modul Zufriedenheitsumfrage: Nach dem Schliessen bewertet die anfragende Person die Bearbeitung (1 bis 5 Sterne,
// optional mit Kommentar). Eine schlechte Bewertung (1 oder 2) erfaehrt die bearbeitende Person sofort.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { hasPermission } from '../../domain/adminPermissions.js';
import { requireModule } from '../../domain/modules.js';
import { bilingual } from '../../domain/userLanguage.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { requireSession, requireAdmin } from './session.js';
import { routeError } from './routeError.js';
import { createNotification, type ExtrasRouteDeps } from './extras.js';

const feedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(2000).optional()
}).strict();
const summaryQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(3650).default(90) });

export interface SatisfactionConfig { question: string; allowComment: boolean; daysToRespond: number }
export function satisfactionConfigFrom(config: Record<string, any> | null | undefined): SatisfactionConfig {
  const stored = config?.satisfactionConfig ?? {};
  return {
    question: typeof stored.question === 'string' ? stored.question : '',
    allowComment: stored.allowComment !== false,
    daysToRespond: Number.isInteger(stored.daysToRespond) ? stored.daysToRespond : 14
  };
}

// Bewerten darf nur, wer das Ticket angefragt hat, solange es geschlossen ist und die Frist laeuft -- einmal.
export function canRate(ticket: { created_by_user_id: string | null; status: string; closed_at: Date | string | null; anonymized_at: unknown }, uid: string,
  config: SatisfactionConfig, alreadyRated: boolean, now = Date.now()): boolean {
  if (alreadyRated || ticket.anonymized_at || ticket.created_by_user_id !== uid || ticket.status !== 'Geschlossen' || !ticket.closed_at) return false;
  return now - new Date(ticket.closed_at).getTime() <= config.daysToRespond * 86_400_000;
}

export function registerFeedbackRoutes(app: FastifyInstance, deps: ExtrasRouteDeps): void {
  const context = (recordId: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'ticket_feedback', recordId, fieldName: 'comment' });
  const loadConfig = async () => {
    const row = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
    try { return satisfactionConfigFrom(row?.config_json ? JSON.parse(row.config_json) : {}); } catch { return satisfactionConfigFrom({}); }
  };
  const decryptComment = async (id: string, value: Buffer | null) => value ? fieldCipher.decryptField(value, await ensureDek(app.db, deps.keyProvider, 'ticket_feedback.comment'), context(id)) : '';

  // GET /api/v2/tickets/:id/feedback - Bewertung des Tickets und ob die Person (noch) bewerten kann.
  app.get('/api/v2/tickets/:id/feedback', async (req, reply) => {
    try {
      const session = requireSession(req);
      await requireModule(app.db, 'satisfaction');
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['created_by_user_id', 'status', 'closed_at', 'anonymized_at']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const row = await app.db.selectFrom('ticket_feedback').select(['id', 'rating', 'comment_enc', 'created_at']).where('ticket_id', '=', id).executeTakeFirst();
      const config = await loadConfig();
      return reply.send({
        feedback: row ? { rating: row.rating, comment: await decryptComment(row.id, row.comment_enc), created_at: row.created_at } : null,
        can_rate: canRate(ticket, session.uid, config, !!row),
        question: config.question, allow_comment: config.allowComment
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/tickets/:id/feedback', async (req, reply) => {
    try {
      const session = requireSession(req);
      await requireModule(app.db, 'satisfaction');
      const { id } = req.params as { id: string };
      const parsed = feedbackSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const ticket = await app.db.selectFrom('tickets').select(['created_by_user_id', 'status', 'closed_at', 'anonymized_at', 'ticket_number', 'assigned_to_user_id'])
        .where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const config = await loadConfig();
      const existing = await app.db.selectFrom('ticket_feedback').select('id').where('ticket_id', '=', id).executeTakeFirst();
      if (!canRate(ticket, session.uid, config, !!existing)) return reply.code(409).send({ error: 'feedback_not_possible' });
      const comment = config.allowComment ? parsed.data.comment : undefined;
      const feedbackId = randomUUID();
      try {
        await app.db.insertInto('ticket_feedback').values({
          id: feedbackId, ticket_id: id, user_id: session.uid, rating: parsed.data.rating,
          comment_enc: comment ? fieldCipher.encryptField(comment, await ensureDek(app.db, deps.keyProvider, 'ticket_feedback.comment'), context(feedbackId)) : null
        }).execute();
      } catch (e) {
        if ((e as { code?: string })?.code === 'ER_DUP_ENTRY') return reply.code(409).send({ error: 'feedback_not_possible' });
        throw e;
      }
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: 'feedback', field: 'rating', old_value: null, new_value: `${parsed.data.rating}/5`
      }).execute();
      if (parsed.data.rating <= 2 && ticket.assigned_to_user_id) {
        await createNotification(app, deps, {
          recipientUserId: ticket.assigned_to_user_id, type: 'statusChange', ticketId: id, ticketNumber: ticket.ticket_number, actorUserId: session.uid,
          message: bilingual(`Ticket ${ticket.ticket_number} wurde mit ${parsed.data.rating} von 5 Sternen bewertet.`,
            `Ticket ${ticket.ticket_number} was rated ${parsed.data.rating} out of 5 stars.`)
        });
      }
      return reply.code(201).send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/feedback/summary?days=90 - Auswertung: Durchschnitt, Verteilung, Ruecklaufquote, letzte Kommentare.
  app.get('/api/v2/feedback/summary', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      await requireModule(app.db, 'satisfaction');
      if (!(await hasPermission(app.db, session, 'satisfactionReports'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = summaryQuerySchema.safeParse(req.query ?? {});
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
      const since = new Date(Date.now() - parsed.data.days * 86_400_000);
      const [rows, closed] = await Promise.all([
        app.db.selectFrom('ticket_feedback').innerJoin('tickets', 'tickets.id', 'ticket_feedback.ticket_id')
          .select(['ticket_feedback.id', 'ticket_feedback.rating', 'ticket_feedback.comment_enc', 'ticket_feedback.created_at', 'tickets.id as ticket_id',
            'tickets.ticket_number', 'tickets.assigned_to_username', 'tickets.location_id'])
          .where('ticket_feedback.created_at', '>=', since).orderBy('ticket_feedback.created_at', 'desc').limit(5000).execute(),
        app.db.selectFrom('tickets').select(eb => eb.fn.countAll<number>().as('n')).where('closed_at', '>=', since).where('created_by_user_id', 'is not', null).executeTakeFirst()
      ]);
      const distribution = [1, 2, 3, 4, 5].map(stars => rows.filter(row => row.rating === stars).length);
      const average = rows.length ? Math.round(rows.reduce((sum, row) => sum + row.rating, 0) / rows.length * 100) / 100 : null;
      const recent = [];
      for (const row of rows.slice(0, 25)) {
        recent.push({ ticket_id: row.ticket_id, ticket_number: row.ticket_number, rating: row.rating, assignee: row.assigned_to_username,
          location_id: row.location_id, comment: await decryptComment(row.id, row.comment_enc), created_at: row.created_at });
      }
      const closedCount = Number(closed?.n) || 0;
      return reply.send({
        days: parsed.data.days, count: rows.length, average, distribution, closed: closedCount,
        response_rate: closedCount ? Math.min(1, rows.length / closedCount) : null, recent
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
