/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Genehmigungen: anfragen, entscheiden, Verlauf
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { createNotification } from '../extras.js';
import { loadModules } from '../../../domain/modules.js';
import { loadTicketScope, scopeAllowsTicket } from '../../../domain/ticketAccess.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { hasPermission } from '../../../domain/adminPermissions.js';
import { type TicketsRouteDeps, loadTicketDeks, encryptTicketField, decryptTicketField, decryptCustomFieldsJson, type TicketHelpers } from './shared.js';
import { bilingual } from '../../../domain/userLanguage.js';

const requestApprovalSchema = z.object({
  approver_user_id: idField,
  text: z.string().trim().max(5000).optional()
});

const decideApprovalSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(5000).optional()
});

export function registerApprovalRoutes(app: FastifyInstance, deps: TicketsRouteDeps, helpers: TicketHelpers): void {
  const { displayNames, approvalTextCtx, encryptApprovalText, recordApprovalRequest } = helpers;

  async function hasAdminPermission(session: { uid: string; role: string }, key: 'approvals' | 'reports'): Promise<boolean> {
    return hasPermission(app.db, session, key);
  }

  async function decryptApprovalText(approvalId: string, field: 'request_text' | 'decision_text', value: Buffer | null) {
    if (!value) return null;
    try {
      const dek = await ensureDek(app.db, deps.keyProvider, `ticket_approvals.${field}`);
      return fieldCipher.decryptField(value, dek, approvalTextCtx(approvalId, field));
    } catch { return null; }
  }

  // Direkte Anhaenge eines Tickets (nicht aus Chat oder interner Kommunikation), nur Metadaten.
  async function directAttachments(ticketId: string) {
    const rows = await app.db.selectFrom('attachments').select(['id', 'filename', 'mime_type', 'size_bytes'])
      .where('ticket_id', '=', ticketId).where('message_id', 'is', null).where('note_id', 'is', null)
      .orderBy('created_at', 'asc').execute();
    if (!rows.length) return [];
    const filenameDek = await ensureDek(app.db, deps.keyProvider, 'attachments.filename');
    return rows.map(att => {
      let name = 'Anhang';
      try {
        name = fieldCipher.decryptField(att.filename, filenameDek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'attachments', recordId: att.id, fieldName: 'filename'
        });
      } catch { /* Name nicht entschluesselbar: Anhang bleibt mit neutralem Namen erreichbar. */ }
      return { id: att.id, name, type: att.mime_type, size: Number(att.size_bytes) };
    });
  }

  // POST /api/v2/tickets/:id/request-approval (Admin mit Recht "Genehmigungen")
  // Pruefen darf jedes aktive Konto, auch normale Benutzer (z.B. Vorgesetzte ohne Admin-Rolle).
  app.post('/api/v2/tickets/:id/request-approval', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await loadModules(app.db)).approvals) return reply.code(403).send({ error: 'module_disabled' });
      if (!(await hasAdminPermission(session, 'approvals'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = requestApprovalSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      // Trennung von Antragsteller und Pruefer erzwingen -- ohne diese Prüfung könnte eine Person
      // mit "approvals"-Recht sich selbst als Prüfer eintragen und die eigene Anfrage genehmigen.
      if (parsed.data.approver_user_id === session.uid) {
        return reply.code(400).send({ error: 'approver_must_not_be_self' });
      }
      const ticketForApproval = await app.db.selectFrom('tickets').select(['ticket_number', 'created_by_user_id', 'archived_at'])
        .where('id', '=', id).executeTakeFirst();
      if (!ticketForApproval) return reply.code(404).send({ error: 'not_found' });
      if (ticketForApproval.archived_at) return reply.code(409).send({ error: 'ticket_archived' });
      if (ticketForApproval.created_by_user_id && ticketForApproval.created_by_user_id === parsed.data.approver_user_id) {
        return reply.code(400).send({ error: 'approver_must_not_be_requester' });
      }

      const approver = await app.db.selectFrom('users').select(['id', 'username', 'account_archived'])
        .where('id', '=', parsed.data.approver_user_id).executeTakeFirst();
      if (!approver || approver.account_archived) return reply.code(400).send({ error: 'invalid_approver' });

      // Security-Audit N10: approval_text jetzt verschlüsselt wie title/description.
      const approvalDeks = await loadTicketDeks(app, deps.keyProvider);
      const approvalTextEnc = parsed.data.text
        ? encryptTicketField(parsed.data.text, approvalDeks.approvalText, deps, id, 'approval_text')
        : null;

      await app.db.updateTable('tickets').set({
        approval_status: 'pending',
        approval_requested_by: session.username,
        approval_reviewer_id: approver.id,
        approval_text: approvalTextEnc,
        updated_at: mysqlTimestamp()
      }).where('id', '=', id).execute();
      await recordApprovalRequest(id, { uid: session.uid, username: session.username }, approver, parsed.data.text);

      // Security-Audit R-13: approval_text ist in tickets.approval_text verschlüsselt (N10) --
      // der Genehmigungsgrund darf deshalb nicht zusätzlich im Klartext im Audit-Log landen, das
      // würde die Verschlüsselungszusage faktisch aushöhlen (ein DB-Dump/Backup würde ihn trotzdem
      // preisgeben). Nur noch vermerkt, DASS eine Begründung mitgegeben wurde, nicht ihr Inhalt.
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: 'approval_requested', field: 'approval_status', old_value: null,
        new_value: `pending (Prüfer: ${approver.username}${parsed.data.text ? ', mit Begründung' : ''})`
      }).execute();

      // Der Text steht nicht in der Benachrichtigung (sie landet auch per E-Mail), sondern nur in
      // der Genehmigungsansicht.
      await createNotification(app, deps, {
        recipientUserId: approver.id,
        recipientUsername: approver.username,
        type: 'approvalRequested',
        ticketId: id,
        ticketNumber: ticketForApproval.ticket_number ?? null,
        message: bilingual(`${session.username} bittet dich um eine Genehmigung für Ticket ${ticketForApproval.ticket_number ?? ''}`,
          `${session.username} asks you to approve ticket ${ticketForApproval.ticket_number ?? ''}`)
      });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/tickets/:id/approval-decision - nur die als Prüfer eingetragene Person (jede
  // Rolle) oder Superadmin als Vertretung -- IDOR-Schutz auf Genehmiger-Ebene.
  app.post('/api/v2/tickets/:id/approval-decision', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await loadModules(app.db)).approvals) return reply.code(403).send({ error: 'module_disabled' });
      const { id } = req.params as { id: string };
      const parsed = decideApprovalSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (parsed.data.decision === 'rejected' && !parsed.data.reason) return reply.code(400).send({ error: 'reason_required' });

      const ticket = await app.db.selectFrom('tickets')
        .select(['approval_reviewer_id', 'approval_status', 'approval_requested_by', 'ticket_number', 'created_by_user_id', 'created_by_username'])
        .where('id', '=', id).executeTakeFirst();
      if (!ticket || ticket.approval_status !== 'pending') return reply.code(409).send({ error: 'no_pending_approval' });
      if (session.role !== 'superadmin' && ticket.approval_reviewer_id !== session.uid) {
        return reply.code(403).send({ error: 'forbidden' });
      }

      // Security-Audit N10: approval_text jetzt verschlüsselt wie title/description.
      const decisionDeks = await loadTicketDeks(app, deps.keyProvider);
      const decisionTextEnc = parsed.data.reason
        ? encryptTicketField(parsed.data.reason, decisionDeks.approvalText, deps, id, 'approval_text')
        : null;

      await app.db.updateTable('tickets').set({
        approval_status: parsed.data.decision,
        approval_text: decisionTextEnc,
        updated_at: mysqlTimestamp()
      }).where('id', '=', id).execute();

      const pending = await app.db.selectFrom('ticket_approvals').select(['id', 'requested_by_user_id', 'requested_by_username'])
        .where('ticket_id', '=', id).where('status', '=', 'pending').orderBy('requested_at', 'desc').executeTakeFirst();
      if (pending) {
        await app.db.updateTable('ticket_approvals').set({
          status: parsed.data.decision, decided_by_user_id: session.uid, decided_by_username: session.username,
          decision_text_enc: await encryptApprovalText(pending.id, 'decision_text', parsed.data.reason), decided_at: mysqlTimestamp()
        }).where('id', '=', pending.id).execute();
      }

      // Security-Audit R-13: wie bei approval_requested oben -- die Begründung der Entscheidung
      // darf nicht zusätzlich zur verschlüsselten Spalte im Klartext im Audit-Log stehen.
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: 'approval_decided', field: 'approval_status', old_value: 'pending',
        new_value: parsed.data.reason ? `${parsed.data.decision} (mit Begründung)` : parsed.data.decision
      }).execute();

      // Benachrichtigt werden das erstellende Konto und, falls abweichend, die anfragende Person.
      const message = parsed.data.decision === 'approved'
        ? bilingual(`Genehmigung für Ticket ${ticket.ticket_number} erteilt`, `Approval for ticket ${ticket.ticket_number} granted`)
        : bilingual(`Genehmigung für Ticket ${ticket.ticket_number} abgelehnt`, `Approval for ticket ${ticket.ticket_number} declined`);
      const recipients = new Map<string, string | null>();
      if (ticket.created_by_user_id) recipients.set(ticket.created_by_user_id, ticket.created_by_username);
      if (pending?.requested_by_user_id) recipients.set(pending.requested_by_user_id, pending.requested_by_username);
      recipients.delete(session.uid);
      for (const [recipientUserId, recipientUsername] of recipients) {
        await createNotification(app, deps, {
          recipientUserId, recipientUsername: recipientUsername ?? undefined, type: 'approvalDecided',
          ticketId: id, ticketNumber: ticket.ticket_number, message
        });
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/approvals - offene Genehmigungen der angemeldeten Person (jede Rolle). Liefert nur,
  // was fuer die Entscheidung noetig ist: Ticketkopf, Zusatzfelder, Anfrage und direkte Anhaenge --
  // keinen Chat, keine interne Kommunikation, keine verwandten Tickets.
  app.get('/api/v2/approvals', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await loadModules(app.db)).approvals) return reply.send({ approvals: [] });
      const rows = await app.db.selectFrom('tickets')
        .select(['id', 'ticket_number', 'title', 'description', 'priority', 'category', 'status', 'created_by_user_id', 'created_by_username',
          'assigned_to_user_id', 'assigned_group_id', 'custom_fields_json', 'created_at'])
        .where('approval_status', '=', 'pending').where('approval_reviewer_id', '=', session.uid).where('archived_at', 'is', null)
        .orderBy('created_at', 'asc').execute();
      if (!rows.length) return reply.send({ approvals: [] });
      const deks = await loadTicketDeks(app, deps.keyProvider);
      const requests = await app.db.selectFrom('ticket_approvals')
        .select(['id', 'ticket_id', 'requested_by_user_id', 'requested_by_username', 'request_text_enc', 'requested_at'])
        .where('ticket_id', 'in', rows.map(row => row.id)).where('status', '=', 'pending').execute();
      const scope = await loadTicketScope(app.db, session);
      const names = await displayNames([...rows.map(row => row.created_by_user_id), ...requests.map(row => row.requested_by_user_id)]);
      const approvals = [];
      for (const row of rows) {
        const request = requests.find(entry => entry.ticket_id === row.id);
        approvals.push({
          ticket_id: row.id,
          ticket_number: row.ticket_number,
          title: decryptTicketField(row.title, deks.title, deps, row.id, 'title'),
          description: decryptTicketField(row.description, deks.description, deps, row.id, 'description'),
          priority: row.priority,
          category: row.category,
          status: row.status,
          created_at: row.created_at,
          author: (row.created_by_user_id && names.get(row.created_by_user_id)) || row.created_by_username,
          custom_fields_json: decryptCustomFieldsJson(row.custom_fields_json, deks.customFields, deps, row.id),
          requested_by: (request?.requested_by_user_id && names.get(request.requested_by_user_id)) || request?.requested_by_username || null,
          requested_at: request?.requested_at ?? null,
          request_text: request ? await decryptApprovalText(request.id, 'request_text', request.request_text_enc) : null,
          attachments: await directAttachments(row.id),
          // Das volle Ticket oeffnen darf nur, wer es auch ohne Genehmigung sehen duerfte.
          can_open: scopeAllowsTicket(scope, row)
        });
      }
      return reply.send({ approvals });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/tickets/:id/approvals - Genehmigungsverlauf eines Tickets. Den Anfragetext sehen
  // Admins und die anfragende Person; das erstellende Konto sieht Status und Entscheidung.
  app.get('/api/v2/tickets/:id/approvals', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });
      if (!(await loadModules(app.db)).approvals) return reply.send({ approvals: [] });
      const rows = await app.db.selectFrom('ticket_approvals').selectAll().where('ticket_id', '=', id)
        .where('status', '!=', 'superseded').orderBy('requested_at', 'desc').execute();
      const names = await displayNames(rows.flatMap(row => [row.requested_by_user_id, row.approver_user_id, row.decided_by_user_id]));
      const nameOf = (userId: string | null, username: string | null) => (userId && names.get(userId)) || username || null;
      const approvals = [];
      for (const row of rows) {
        const mayReadRequest = isAdmin || row.requested_by_user_id === session.uid;
        approvals.push({
          id: row.id,
          status: row.status,
          requested_by: nameOf(row.requested_by_user_id, row.requested_by_username),
          approver: nameOf(row.approver_user_id, row.approver_username),
          decided_by: nameOf(row.decided_by_user_id, row.decided_by_username),
          requested_at: row.requested_at,
          decided_at: row.decided_at,
          request_text: mayReadRequest ? await decryptApprovalText(row.id, 'request_text', row.request_text_enc) : null,
          decision_text: await decryptApprovalText(row.id, 'decision_text', row.decision_text_enc)
        });
      }
      return reply.send({ approvals });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
