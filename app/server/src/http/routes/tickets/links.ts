/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Beteiligte, verwandte Tickets, Zusammenfuehren
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { routeError } from '../routeError.js';
import { canAccessTicket } from '../../../domain/ticketAccess.js';
import { mysqlTimestamp } from '../../../db/date.js';
import type { TicketHelpers } from './shared.js';
import { bilingual } from '../../../domain/userLanguage.js';

export function registerTicketLinkRoutes(app: FastifyInstance, helpers: TicketHelpers): void {
  const { participantIds, notifyMany } = helpers;

  // --- Mehrfach-Beteiligte ---
  // Eine zusätzliche Person kann an einem Ticket "beteiligt" sein, ohne die eine zuständige
  // Person (assigned_to_user_id) zu ersetzen -- z.B. zur Information oder Mitarbeit.

  app.get('/api/v2/tickets/:id/participants', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const rows = await app.db.selectFrom('ticket_participants').selectAll().where('ticket_id', '=', id).orderBy('created_at', 'asc').execute();
      return reply.send({ participants: rows });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  const setParticipantsSchema = z.object({ user_ids: z.array(z.string().min(1)).max(100) });

  // PUT statt einzelner POST/DELETE, weil das Admin-UI immer die komplette neue Auswahl aus
  // einem Mehrfach-Auswahlfeld überträgt (nur Admin).
  app.put('/api/v2/tickets/:id/participants', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = setParticipantsSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const ticket = await app.db.selectFrom('tickets').select(['id', 'ticket_number']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const previousParticipants = new Set(await participantIds(id));

      // Security-Audit R-28: Beteiligte brauchen Lesezugriff -- den haben nur aktive Admin-Konten.
      const requested = [...new Set(parsed.data.user_ids)];
      const users = requested.length
        ? await app.db.selectFrom('users').select(['id', 'username']).where('id', 'in', requested)
          .where('role', 'in', ['admin', 'superadmin']).where('account_archived', '=', false).execute()
        : [];
      if (users.length !== requested.length) return reply.code(400).send({ error: 'invalid_participant' });

      await app.db.deleteFrom('ticket_participants').where('ticket_id', '=', id).execute();
      if (users.length) {
        await app.db.insertInto('ticket_participants').values(
          users.map(u => ({ id: randomUUID(), ticket_id: id, user_id: u.id, username: u.username }))
        ).execute();
      }
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: 'participants_updated', field: 'participants', old_value: null,
        new_value: users.map(u => u.username).join(', ') || null
      }).execute();
      await notifyMany(users.map(u => u.id).filter(uid => !previousParticipants.has(uid)), { type: 'ticketAssigned', ticketId: id,
        ticketNumber: ticket.ticket_number, actorUserId: session.uid,
        message: bilingual(`Du wurdest als beteiligte Person zu Ticket ${ticket.ticket_number} hinzugefügt.`,
          `You were added as a participant to ticket ${ticket.ticket_number}.`) });
      return reply.send({ success: true, participants: users });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Verwandte Tickets ---
  // Symmetrisch: eine Verknüpfung wird als zwei Zeilen (A->B und B->A) gespeichert, siehe
  // Migration 0020.

  app.get('/api/v2/tickets/:id/related', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const rows = await app.db.selectFrom('ticket_relations').select('related_ticket_id').where('ticket_id', '=', id).execute();
      const visible = [];
      for (const row of rows) if (await canAccessTicket(app.db, session, row.related_ticket_id)) visible.push(row.related_ticket_id);
      return reply.send({ relatedTicketIds: visible });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  const relatedTicketSchema = z.object({ related_ticket_id: idField });

  app.post('/api/v2/tickets/:id/related', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = relatedTicketSchema.safeParse(req.body);
      if (!parsed.success || parsed.data.related_ticket_id === id) return reply.code(400).send({ error: 'invalid_body' });

      const other = await app.db.selectFrom('tickets').select('id').where('id', '=', parsed.data.related_ticket_id).executeTakeFirst();
      if (!other) return reply.code(404).send({ error: 'not_found' });
      if (!(await canAccessTicket(app.db, session, other.id))) return reply.code(403).send({ error: 'forbidden' });

      await app.db.insertInto('ticket_relations').values({ id: randomUUID(), ticket_id: id, related_ticket_id: other.id })
        .onDuplicateKeyUpdate({ ticket_id: id }).execute();
      await app.db.insertInto('ticket_relations').values({ id: randomUUID(), ticket_id: other.id, related_ticket_id: id })
        .onDuplicateKeyUpdate({ ticket_id: other.id }).execute();
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: 'related_linked', field: 'related_ticket_id', old_value: null, new_value: other.id
      }).execute();
      return reply.code(201).send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/tickets/:id/related/:relatedId', async (req, reply) => {
    try {
      requireAdmin(req);
      const { id, relatedId } = req.params as { id: string; relatedId: string };
      await app.db.deleteFrom('ticket_relations').where('ticket_id', '=', id).where('related_ticket_id', '=', relatedId).execute();
      await app.db.deleteFrom('ticket_relations').where('ticket_id', '=', relatedId).where('related_ticket_id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Zusammenführen ---
  // Verschiebt Nachrichten/Notizen/Teilaufgaben/Zeiten/Anhänge/Beteiligte per Fremdschlüssel-
  // Update auf das Zielticket (kein Entschlüsseln/Neu-Verschlüsseln nötig, Inhalte bleiben
  // unverändert), archiviert das Ursprungsticket und vermerkt merged_into_ticket_id.
  const mergeTicketSchema = z.object({ target_ticket_id: idField });

  app.post('/api/v2/tickets/:id/merge', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = mergeTicketSchema.safeParse(req.body);
      if (!parsed.success || parsed.data.target_ticket_id === id) return reply.code(400).send({ error: 'invalid_body' });
      // Security-Audit R-30: Quelle und Ziel -- sonst liesse sich ein fremdes Ticket in ein eigenes ziehen.
      if (await canAccessTicket(app.db, session, id) === false || await canAccessTicket(app.db, session, parsed.data.target_ticket_id) === false) {
        return reply.code(404).send({ error: 'not_found' });
      }

      // Security-Audit N11: lief bisher als Folge unabhängiger Einzel-Updates ohne Transaktion --
      // ein Fehler/Absturz mittendrin konnte Nachrichten/Notizen bereits auf das Zielticket
      // verschoben haben, während andere Tabellen (Anhänge, Teilaufgaben, ...) noch beim
      // Ursprungsticket standen oder dieses nie als zusammengeführt markiert wurde. Zeilensperre
      // (FOR UPDATE) auf beiden Tickets verhindert zusätzlich, dass ein gleichzeitiger zweiter
      // Merge-Versuch auf dasselbe Ticket eine inkonsistente Doppel-Zusammenführung erzeugt.
      await app.db.transaction().execute(async trx => {
        const source = await trx.selectFrom('tickets').select(['id', 'ticket_number', 'merged_into_ticket_id', 'created_by_user_id']).where('id', '=', id).forUpdate().executeTakeFirst();
        const target = await trx.selectFrom('tickets').select(['id', 'ticket_number', 'created_by_user_id', 'merged_into_ticket_id']).where('id', '=', parsed.data.target_ticket_id).forUpdate().executeTakeFirst();
        if (!source || !target) throw { statusCode: 404, message: 'not_found' };
        if (source.merged_into_ticket_id) throw { statusCode: 409, message: 'already_merged' };
        if (target.merged_into_ticket_id) throw { statusCode: 409, message: 'target_already_merged' };

        // Security-Audit N11: nach dem Zusammenführen sieht, wer Zugriff auf das Zielticket hat,
        // auch alle Nachrichten/Notizen, die vorher nur im Ursprungsticket standen -- bei
        // unterschiedlichen Ersteller-Konten würde private Kommunikation offengelegt.
        // Deshalb auch für Superadmins nur innerhalb desselben bekannten Kontos zulassen.
        if (!source.created_by_user_id || source.created_by_user_id !== target.created_by_user_id) {
          throw { statusCode: 403, message: 'cross_user_merge_forbidden' };
        }

        await trx.updateTable('ticket_messages').set({ ticket_id: target.id }).where('ticket_id', '=', source.id).execute();
        await trx.updateTable('ticket_notes').set({ ticket_id: target.id }).where('ticket_id', '=', source.id).execute();
        await trx.updateTable('ticket_todos').set({ ticket_id: target.id }).where('ticket_id', '=', source.id).execute();
        await trx.updateTable('ticket_time_entries').set({ ticket_id: target.id }).where('ticket_id', '=', source.id).execute();
        await trx.updateTable('ticket_work_timers').set({ ticket_id: target.id }).where('ticket_id', '=', source.id).execute();
        await trx.updateTable('attachments').set({ ticket_id: target.id }).where('ticket_id', '=', source.id).execute();
        // Beteiligte: direktes Umhängen könnte den Unique-Index (ticket_id, user_id) verletzen,
        // falls dieselbe Person bei beiden Tickets beteiligt ist -- deshalb per IGNORE kopieren statt verschieben.
        const sourceParticipants = await trx.selectFrom('ticket_participants').select(['user_id', 'username']).where('ticket_id', '=', source.id).execute();
        if (sourceParticipants.length) {
          await trx.insertInto('ticket_participants')
            .values(sourceParticipants.map(p => ({ id: randomUUID(), ticket_id: target.id, user_id: p.user_id, username: p.username })))
            .onDuplicateKeyUpdate({ ticket_id: target.id })
            .execute();
        }
        await trx.deleteFrom('ticket_participants').where('ticket_id', '=', source.id).execute();

        await trx.updateTable('tickets').set({
          archived_at: mysqlTimestamp(), merged_into_ticket_id: target.id, updated_at: mysqlTimestamp()
        }).where('id', '=', source.id).execute();
        await trx.updateTable('tickets').set({ updated_at: mysqlTimestamp() }).where('id', '=', target.id).execute();

        await trx.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: source.id, actor_user_id: session.uid, actor_username: session.username,
          action: 'merged_into', field: 'merged_into_ticket_id', old_value: null, new_value: target.id
        }).execute();
        await trx.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: target.id, actor_user_id: session.uid, actor_username: session.username,
          action: 'merged_from', field: 'merged_into_ticket_id', old_value: null, new_value: source.id
        }).execute();
      });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
