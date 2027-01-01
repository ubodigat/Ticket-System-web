/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Chat mit der anfragenden Person und interne Notizen
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import type { KeyProvider } from '../../../crypto/keyProvider.js';
import { ensureDek, type ResolvedDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { loadSlaContext, slaChanges } from '../../../domain/slaCalendar.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { sanitizeServerHtml } from '../../../domain/sanitizer.js';
import type { TicketsRouteDeps, TicketHelpers } from './shared.js';
import { bilingual } from '../../../domain/userLanguage.js';

const mentionText = (actor: string, ticketNumber: string | null | undefined) => bilingual(
  `${actor} hat dich in einer internen Notiz zu Ticket ${ticketNumber ?? ''} erwähnt.`,
  `${actor} mentioned you in an internal note on ticket ${ticketNumber ?? ''}.`);

const sendMessageSchema = z.object({
  content: z.string().trim().max(50000),
  content_html: z.string().max(200000).optional(),
  // Anhaenge werden direkt danach mit message_id hochgeladen (POST /api/v2/attachments bzw. /uploads).
  has_attachments: z.boolean().optional()
}).refine(value => value.content.length > 0 || value.has_attachments === true);

const addNoteSchema = z.object({
  content: z.string().trim().min(1).max(50000),
  stream: z.enum(['admin-chat', 'solution']),
  note_type: z.string().trim().min(1).max(64),
  is_pinned: z.boolean().default(false),
  is_resolution: z.boolean().default(false)
});

interface MessageDeks {
  content: ResolvedDek;
  contentHtml: ResolvedDek;
}

async function loadMessageDeks(app: FastifyInstance, keyProvider: KeyProvider): Promise<MessageDeks> {
  const [content, contentHtml] = await Promise.all([
    ensureDek(app.db, keyProvider, 'ticket_messages.content'),
    ensureDek(app.db, keyProvider, 'ticket_messages.content_html')
  ]);
  return { content, contentHtml };
}

function encryptMessage(deps: TicketsRouteDeps, deks: MessageDeks, recordId: string, content: string, contentHtml: string | null) {
  const ctxBase = {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'ticket_messages',
    recordId
  };
  const sanitizedHtml = contentHtml !== null ? sanitizeServerHtml(contentHtml) : null;
  return {
    content: fieldCipher.encryptField(content, deks.content, { ...ctxBase, fieldName: 'content' }),
    content_html: sanitizedHtml !== null && sanitizedHtml.length > 0
      ? fieldCipher.encryptField(sanitizedHtml, deks.contentHtml, { ...ctxBase, fieldName: 'content_html' })
      : null
  };
}

function decryptMessage<T extends { id: string; content: Buffer; content_html: Buffer | null }>(
  row: T,
  deks: MessageDeks,
  deps: TicketsRouteDeps
) {
  const ctxBase = {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'ticket_messages',
    recordId: row.id
  };
  return {
    ...row,
    content: fieldCipher.decryptField(row.content, deks.content, { ...ctxBase, fieldName: 'content' }),
    content_html: row.content_html
      ? fieldCipher.decryptField(row.content_html, deks.contentHtml, { ...ctxBase, fieldName: 'content_html' })
      : null
  };
}

async function loadNoteDek(app: FastifyInstance, keyProvider: KeyProvider): Promise<ResolvedDek> {
  return ensureDek(app.db, keyProvider, 'ticket_notes.content');
}

function encryptNote(deps: TicketsRouteDeps, dek: ResolvedDek, recordId: string, content: string): Buffer {
  return fieldCipher.encryptField(content, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'ticket_notes',
    recordId,
    fieldName: 'content'
  });
}

function decryptNote<T extends { id: string; content: Buffer }>(row: T, dek: ResolvedDek, deps: TicketsRouteDeps) {
  return {
    ...row,
    content: fieldCipher.decryptField(row.content, dek, {
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'ticket_notes',
      recordId: row.id,
      fieldName: 'content'
    })
  };
}

export function registerTicketMessageRoutes(app: FastifyInstance, deps: TicketsRouteDeps, helpers: TicketHelpers): void {
  const { staffRecipients, participantIds, notifyMany, displayNames } = helpers;

  // @-Erwaehnungen wie im Frontend ("@Vollstaendiger Name" oder "@benutzername"); laengster Treffer
  // gewinnt, damit "@Max Mustermann" nicht zusaetzlich eine Person namens "Max" erwaehnt.
  async function mentionedStaff(content: string): Promise<string[]> {
    if (!content.includes('@')) return [];
    const staff = await app.db.selectFrom('users').select(['id', 'username', 'name_enc'])
      .where('role', 'in', ['admin', 'superadmin']).where('account_archived', '=', false).execute();
    const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
    const handles: Array<{ handle: string; id: string }> = [];
    for (const person of staff) {
      let name = '';
      try {
        name = fieldCipher.decryptField(person.name_enc, nameDek, { installationId: deps.env.INSTALLATION_ID, tableName: 'users', recordId: person.id, fieldName: 'name' });
      } catch { name = ''; }
      for (const handle of [person.username, name]) if (handle) handles.push({ handle: handle.toLocaleLowerCase('de-DE'), id: person.id });
    }
    handles.sort((a, b) => b.handle.length - a.handle.length);
    const text = content.toLocaleLowerCase('de-DE');
    const found = new Set<string>();
    for (let index = text.indexOf('@'); index >= 0; index = text.indexOf('@', index + 1)) {
      const rest = text.slice(index + 1);
      const match = handles.find(h => rest.startsWith(h.handle) && !/[\p{L}\p{N}_]/u.test(rest.charAt(h.handle.length)));
      if (match) found.add(match.id);
    }
    return [...found];
  }

  // Anhaenge eines Tickets gruppiert nach Chat-Nachricht bzw. interner Notiz (nur Metadaten).
  async function attachmentsByParent(ticketId: string, parent: 'message_id' | 'note_id') {
    const rows = await app.db.selectFrom('attachments')
      .select(['id', 'message_id', 'note_id', 'filename', 'mime_type', 'size_bytes'])
      .where('ticket_id', '=', ticketId).where(parent, 'is not', null).orderBy('created_at', 'asc').execute();
    const grouped = new Map<string, Array<{ id: string; name: string; type: string; size: number }>>();
    if (!rows.length) return grouped;
    const filenameDek = await ensureDek(app.db, deps.keyProvider, 'attachments.filename');
    for (const att of rows) {
      let name = 'Anhang';
      try {
        name = fieldCipher.decryptField(att.filename, filenameDek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'attachments', recordId: att.id, fieldName: 'filename'
        });
      } catch { /* Name nicht entschluesselbar: Anhang bleibt mit neutralem Namen erreichbar. */ }
      const key = att[parent]!;
      const list = grouped.get(key) ?? [];
      list.push({ id: att.id, name, type: att.mime_type, size: Number(att.size_bytes) });
      grouped.set(key, list);
    }
    return grouped;
  }

  // Archivieren/Reaktivieren laeuft ueber PATCH /api/v2/tickets/:id { archived: true|false }
  // (bildet auf archived_at ab, siehe oben) -- deckt beide Richtungen in einem Pfad ab, statt
  // eines eigenen, nur einseitig archivierenden /archive-Endpunkts.

  // --- Chat-Nachrichten ---

  // GET /api/v2/tickets/:id/messages
  app.get('/api/v2/tickets/:id/messages', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };

      // IDOR-Schutz: Ticket-Zugehörigkeit prüfen
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const rows = await app.db.selectFrom('ticket_messages')
        .selectAll().where('ticket_id', '=', id).orderBy('created_at', 'asc').execute();
      const msgDeks = await loadMessageDeks(app, deps.keyProvider);
      const names = await displayNames(rows.map(row => row.sender_user_id));
      const byMessage = await attachmentsByParent(id, 'message_id');
      const messages = rows.map(row => ({ ...decryptMessage(row, msgDeks, deps),
        sender_name: (row.sender_user_id && names.get(row.sender_user_id)) || row.sender_username,
        attachments: byMessage.get(row.id) ?? [] }));
      return reply.send({ messages });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/tickets/:id/messages
  app.post('/api/v2/tickets/:id/messages', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const parsed = sendMessageSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      // IDOR-Schutz
      const ticket = await app.db.selectFrom('tickets')
        .select(['id', 'ticket_number', 'created_by_user_id', 'created_by_username', 'assigned_to_user_id', 'assigned_to_username', 'assigned_group_id', 'status', 'archived_at'])
        .where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const msgId = randomUUID();
      const msgDeks = await loadMessageDeks(app, deps.keyProvider);
      const encrypted = encryptMessage(deps, msgDeks, msgId, parsed.data.content, parsed.data.content_html ?? null);
      const sla = await loadSlaContext(app.db);
      await app.db.transaction().execute(async trx => {
        const current = await trx.selectFrom('tickets').select(['status', 'archived_at', 'created_at', 'priority', 'assigned_group_id', 'waiting_since', 'sla_paused_ms', 'first_response_at'])
          .where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
        await trx.insertInto('ticket_messages').values({
          id: msgId,
          ticket_id: id,
          sender_user_id: session.uid,
          sender_username: session.username,
          sender_name: session.username,
          sender_role: session.role,
          content: encrypted.content,
          content_html: encrypted.content_html,
          has_attachments: parsed.data.has_attachments === true
        }).execute();

        // Resolve the pending request without granting users general status-edit rights.
        const resumed = !isAdmin && !current.archived_at && ['Warten auf Benutzer', 'Geschlossen'].includes(current.status);
        const firstResponse = isAdmin && ticket.created_by_user_id !== session.uid && !current.first_response_at;
        await trx.updateTable('tickets').set({ updated_at: mysqlTimestamp(), ...(firstResponse ? { first_response_at: mysqlTimestamp() } : {}),
          ...(resumed ? { status: 'In Bearbeitung', waiting_since: null, waiting_message: null, waiting_reminder_sent: false, closed_at: null,
            ...slaChanges(sla, current, { status: 'In Bearbeitung' }) } : {})
        }).where('id', '=', id).execute();
        if (resumed) await trx.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
          action: 'updated', field: 'status', old_value: current.status, new_value: 'In Bearbeitung'
        }).execute();
      });

      // Schreibt der Support: Ersteller, Zustaendige und Beteiligte. Schreibt die anfragende Person:
      // Zustaendige und Beteiligte -- ist niemand zugewiesen, die Gruppe bzw. alle Admins (vorher
      // blieb eine Antwort auf ein nicht zugewiesenes Ticket fuer alle unbemerkt).
      const messageEvent = { type: 'newMessage', ticketId: id, ticketNumber: ticket.ticket_number,
        message: bilingual(`Neue Nachricht zu Ticket ${ticket.ticket_number}`, `New message on ticket ${ticket.ticket_number}`), actorUserId: session.uid };
      const involved = [ticket.assigned_to_user_id, ...await participantIds(id)].filter((value): value is string => !!value);
      if (isAdmin) await notifyMany([ticket.created_by_user_id, ...involved], messageEvent);
      else await notifyMany(involved.length ? involved : await staffRecipients(ticket.assigned_group_id), messageEvent);

      const msgRow = await app.db.selectFrom('ticket_messages').selectAll().where('id', '=', msgId).executeTakeFirstOrThrow();
      return reply.code(201).send({ message: decryptMessage(msgRow, msgDeks, deps) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/tickets/:id/messages/:messageId - nur die absendende Person darf ihre eigene
  // Nachricht bearbeiten (kein Admin-Override -- Chat-Integrität gegenüber der anfragenden Person).
  app.patch('/api/v2/tickets/:id/messages/:messageId', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id, messageId } = req.params as { id: string; messageId: string };
      const parsed = z.object({ content: z.string().trim().min(1).max(50000) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const existing = await app.db.selectFrom('ticket_messages').select(['id', 'sender_user_id', 'content'])
        .where('id', '=', messageId).where('ticket_id', '=', id).executeTakeFirst();
      if (!existing) return reply.code(404).send({ error: 'not_found' });
      if (existing.sender_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });
      // Wer das Ticket nicht (mehr) sehen darf, oder ein archiviertes Ticket: keine Aenderung mehr.
      const ticket = await app.db.selectFrom('tickets').select(['created_by_user_id', 'archived_at']).where('id', '=', id).executeTakeFirst();
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!ticket || ticket.archived_at || (!isAdmin && ticket.created_by_user_id !== session.uid)) return reply.code(403).send({ error: 'forbidden' });

      const msgDeks = await loadMessageDeks(app, deps.keyProvider);
      const ctxBase = {
        installationId: deps.env.INSTALLATION_ID,
        tableName: 'ticket_messages', recordId: messageId
      };
      // Nur echte inhaltliche Aenderungen werden gespeichert und als "bearbeitet" markiert.
      let previous: string | null = null;
      try { previous = fieldCipher.decryptField(existing.content, msgDeks.content, { ...ctxBase, fieldName: 'content' }); } catch { previous = null; }
      if (previous !== parsed.data.content) {
        await app.db.updateTable('ticket_messages')
          .set({ content: fieldCipher.encryptField(parsed.data.content, msgDeks.content, { ...ctxBase, fieldName: 'content' }),
            content_html: null, edited_at: mysqlTimestamp() })
          .where('id', '=', messageId)
          .execute();
      }

      const msgRow = await app.db.selectFrom('ticket_messages').selectAll().where('id', '=', messageId).executeTakeFirstOrThrow();
      return reply.send({ message: decryptMessage(msgRow, msgDeks, deps) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Interne Notizen (nur Admin) ---

  // GET /api/v2/tickets/:id/notes
  app.get('/api/v2/tickets/:id/notes', async (req, reply) => {
    try {
      requireAdmin(req);
      const { id } = req.params as { id: string };
      const rows = await app.db.selectFrom('ticket_notes')
        .selectAll().where('ticket_id', '=', id).orderBy('created_at', 'asc').execute();
      const noteDek = await loadNoteDek(app, deps.keyProvider);
      const notes = rows.map(row => decryptNote(row, noteDek, deps));
      // Anhaenge interner Notizen (nur Metadaten; Inhalt wie ueblich ueber /api/v2/attachments/:id).
      const byNote = await attachmentsByParent(id, 'note_id');
      const names = await displayNames(rows.map(row => row.author_user_id));
      return reply.send({ notes: notes.map(note => ({ ...note, author_name: (note.author_user_id && names.get(note.author_user_id)) || note.author_username,
        attachments: byNote.get(note.id) ?? [] })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/tickets/:id/notes
  app.post('/api/v2/tickets/:id/notes', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id } = req.params as { id: string };
      const parsed = addNoteSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const noteId = randomUUID();
      const noteDek = await loadNoteDek(app, deps.keyProvider);
      await app.db.insertInto('ticket_notes').values({
        id: noteId,
        ticket_id: id,
        author_user_id: session.uid,
        author_username: session.username,
        author_name: session.username,
        stream: parsed.data.stream,
        note_type: parsed.data.note_type,
        content: encryptNote(deps, noteDek, noteId, parsed.data.content),
        is_pinned: parsed.data.is_pinned,
        is_resolution: parsed.data.is_resolution,
        has_attachments: false
      }).execute();

      const mentioned = await mentionedStaff(parsed.data.content);
      if (mentioned.length) {
        const info = await app.db.selectFrom('tickets').select('ticket_number').where('id', '=', id).executeTakeFirst();
        await notifyMany(mentioned, { type: 'mention', ticketId: id, ticketNumber: info?.ticket_number ?? null, actorUserId: session.uid,
          message: mentionText(session.username, info?.ticket_number) });
      }

      const noteRow = await app.db.selectFrom('ticket_notes').selectAll().where('id', '=', noteId).executeTakeFirstOrThrow();
      return reply.code(201).send({ note: decryptNote(noteRow, noteDek, deps) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/tickets/:id/notes/:noteId - nur Admin
  app.patch('/api/v2/tickets/:id/notes/:noteId', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const { id, noteId } = req.params as { id: string; noteId: string };
      const parsed = addNoteSchema.partial().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      // Notiz muss tatsächlich zum Ticket aus dem Pfad gehören -- verhindert, dass eine
      // über die URL vertauschte noteId versehentlich eine Notiz eines anderen Tickets trifft.
      const existingNote = await app.db.selectFrom('ticket_notes').selectAll().where('id', '=', noteId).where('ticket_id', '=', id).executeTakeFirst();
      if (!existingNote) return reply.code(404).send({ error: 'note_not_found' });

      const noteDek = await loadNoteDek(app, deps.keyProvider);
      const updates: Record<string, unknown> = {};
      if (parsed.data.content !== undefined) {
        let previous: string | null = null;
        try { previous = decryptNote(existingNote, noteDek, deps).content; } catch { previous = null; }
        if (previous !== parsed.data.content) {
          updates.content = encryptNote(deps, noteDek, noteId, parsed.data.content);
          updates.edited_at = mysqlTimestamp();
        }
      }
      if (parsed.data.note_type !== undefined) updates.note_type = parsed.data.note_type;
      if (parsed.data.is_pinned !== undefined) updates.is_pinned = parsed.data.is_pinned;
      if (parsed.data.is_resolution !== undefined) updates.is_resolution = parsed.data.is_resolution;

      if (Object.keys(updates).length > 0) {
        await app.db.updateTable('ticket_notes').set(updates).where('id', '=', noteId).where('ticket_id', '=', id).execute();
      }
      // Nur neu hinzugekommene Erwaehnungen melden, nicht bei jeder Bearbeitung erneut alle.
      if (parsed.data.content !== undefined) {
        let previous = new Set<string>();
        try { previous = new Set(await mentionedStaff(decryptNote(existingNote, noteDek, deps).content)); } catch { previous = new Set(); }
        const added = (await mentionedStaff(parsed.data.content)).filter(uid => !previous.has(uid));
        if (added.length) {
          const info = await app.db.selectFrom('tickets').select('ticket_number').where('id', '=', id).executeTakeFirst();
          await notifyMany(added, { type: 'mention', ticketId: id, ticketNumber: info?.ticket_number ?? null, actorUserId: session.uid,
            message: mentionText(session.username, info?.ticket_number) });
        }
      }
      const noteRow = await app.db.selectFrom('ticket_notes').selectAll().where('id', '=', noteId).executeTakeFirstOrThrow();
      return reply.send({ note: decryptNote(noteRow, noteDek, deps) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
