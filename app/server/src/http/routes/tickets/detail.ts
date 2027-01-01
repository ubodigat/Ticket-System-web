/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ein Ticket lesen und aendern, Anhaenge und Verlauf
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { optionalIdField, usernameField } from '../../../domain/inputFields.js';
import { createHash, randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { loadSlaContext, slaChanges } from '../../../domain/slaCalendar.js';
import { loadModules, maskTicketModules } from '../../../domain/modules.js';
import { isValidTicketStatus } from '../../../domain/status.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { type TicketsRouteDeps, type TicketDeks, loadTicketDeks, encryptTicketField, decryptTicketField, decryptTicketRow, type TicketHelpers } from './shared.js';
import { bilingual, statusInEnglish } from '../../../domain/userLanguage.js';
import { emitWebhookEvent } from '../../../jobs/webhooks.js';

const updateTicketSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().min(1).max(50000).optional(),
  status: z.string().trim().min(1).max(64).refine(isValidTicketStatus, 'invalid_status').optional(),
  // Security-Audit N12: PATCH erlaubte bisher jeden beliebigen String (bis 32 Zeichen) statt nur
  // der vier gültigen Stufen -- ein falscher Wert würde lautlos aus der SLA-Berechnung
  // (slaHoursByPriority ist nach genau diesen vier Werten indiziert) herausfallen.
  priority: z.enum(['Niedrig', 'Normal', 'Hoch', 'Kritisch']).optional(),
  category: z.string().trim().max(128).nullable().optional(),
  assigned_to_user_id: optionalIdField.nullable().optional(),
  assigned_to_username: usernameField.nullable().optional(),
  custom_due_at: z.string().max(40).nullable().optional(),
  // approval_status/approval_text bewusst NICHT hier: sonst koennte jede Admin-Person per
  // generischem PATCH die Genehmigung direkt setzen und damit die Pruefer-/Vertretungs-
  // Beschraenkung von POST /tickets/:id/approval-decision umgehen. Aenderungen am
  // Genehmigungsstatus laufen ausschliesslich ueber die dedizierten Endpunkte dort.
  type: z.enum(['ticket', 'incident']).optional(),
  incident_notice: z.string().trim().max(2000).nullable().optional(),
  archived: z.boolean().optional(),
  waiting_message: z.string().trim().max(2000).optional(),
  archived_author_ack: z.boolean().optional(),
  location_id: optionalIdField.nullable().optional()
});

// Versionskennung eines Tickets fuer bedingte Aenderungen (If-Match) der Mobil-App: Hash ueber die gespeicherte Zeile
// (verschluesselte Felder als Chiffrat) -- jede Aenderung an irgendeiner Spalte aendert die Kennung, auch innerhalb
// derselben Sekunde. Gibt keinen Inhalt preis (SHA-256, gekuerzt) und wird nur Berechtigten ausgeliefert.
export function ticketEtag(row: Record<string, unknown>): string {
  const canonical = Object.keys(row).sort().map(key => {
    const value = row[key];
    const text = value instanceof Date ? value.toISOString() : Buffer.isBuffer(value) ? value.toString('base64') : value === null || value === undefined ? '' : String(value);
    return `${key}=${text}`;
  }).join('\n');
  return `"ticket-${createHash('sha256').update(canonical).digest('base64url').slice(0, 27)}"`;
}

/** true, wenn ein If-Match-Header gesetzt ist und nicht zur aktuellen Version passt. Ohne Header: keine Vorbedingung. */
export function ticketPreconditionFails(header: unknown, etag: string): boolean {
  if (typeof header !== 'string' || !header.trim() || header.trim() === '*') return false;
  return !header.split(',').map(value => value.trim().replace(/^W\//, '')).includes(etag);
}

export function registerTicketDetailRoutes(app: FastifyInstance, deps: TicketsRouteDeps, helpers: TicketHelpers): void {
  const { participantIds, notifyMany } = helpers;

  // GET /api/v2/tickets/:id - Ein Ticket lesen (IDOR-Schutz)
  app.get('/api/v2/tickets/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').selectAll().where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });

      // IDOR: User darf nur eigene Tickets lesen
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) {
        return reply.code(403).send({ error: 'forbidden' });
      }

      const deks = await loadTicketDeks(app, deps.keyProvider);
      const authorRow = ticket.created_by_user_id
        ? await app.db.selectFrom('users').select('account_archived').where('id', '=', ticket.created_by_user_id).executeTakeFirst()
        : undefined;
      const modules = await loadModules(app.db);
      reply.header('etag', ticketEtag(ticket));
      return reply.send({ ticket: maskTicketModules({ ...decryptTicketRow(ticket, deks, deps), ...(isAdmin ? {} : { approval_text: null, retention_hold: undefined }), author_archived: authorRow?.account_archived ?? false }, modules) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/tickets/:id - Ticket aktualisieren.
  // Admins duerfen alle freigegebenen Felder bearbeiten; normale Benutzer duerfen nur ihr
  // eigenes, offenes Ticket als geloest schliessen.
  app.patch('/api/v2/tickets/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const parsed = updateTicketSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });

      const ticket = await app.db.selectFrom('tickets').selectAll().where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      // Nach Ablauf der Aufbewahrungsfrist anonymisiert: bleibt nur noch fuer die Auswertung bestehen.
      if (ticket.anonymized_at) return reply.code(409).send({ error: 'ticket_anonymized' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const patchKeys = Object.entries(parsed.data)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key);
      const isSelfClose = !isAdmin
        && ticket.created_by_user_id === session.uid
        && ticket.archived_at === null
        && ticket.status !== 'Geschlossen'
        && parsed.data.status === 'Geschlossen'
        && patchKeys.every(key => key === 'status');
      if (!isAdmin && !isSelfClose) return reply.code(403).send({ error: 'forbidden' });
      // Bedingte Aenderung (Offline-Abgleich der App): nur, wenn das Ticket seit dem Lesen unveraendert ist.
      // Erst nach der Berechtigungspruefung, damit Unberechtigte keine Versionskennung erfahren.
      const ifMatch = req.headers['if-match'];
      const conditional = typeof ifMatch === 'string' && !!ifMatch.trim() && ifMatch.trim() !== '*';
      if (ticketPreconditionFails(ifMatch, ticketEtag(ticket))) {
        reply.header('etag', ticketEtag(ticket));
        return reply.code(412).send({ error: 'ticket_changed' });
      }

      // Benutzername kommt aus der Datenbank, nie ungeprueft vom Client -- sonst koennten ID und
      // angezeigter Name auf verschiedene Personen zeigen (und Hinweise an die falsche gehen).
      if (parsed.data.assigned_to_user_id !== undefined || parsed.data.assigned_to_username !== undefined) {
        const wantedId = parsed.data.assigned_to_user_id ?? null;
        const wantedName = parsed.data.assigned_to_username ?? null;
        if (!wantedId && !wantedName) {
          parsed.data.assigned_to_user_id = null;
          parsed.data.assigned_to_username = null;
        } else {
          const lookup = app.db.selectFrom('users').select(['id', 'username'])
            .where('role', 'in', ['admin', 'superadmin']).where('account_archived', '=', false);
          const assignee = wantedId
            ? await lookup.where('id', '=', wantedId).executeTakeFirst()
            : await lookup.where('username', '=', wantedName as string).executeTakeFirst();
          if (!assignee) return reply.code(400).send({ error: 'invalid_assignee' });
          parsed.data.assigned_to_user_id = assignee.id;
          parsed.data.assigned_to_username = assignee.username;
        }
      }

      // Standort nachtragen oder korrigieren: nur ein vorhandener, aktiver Standort ("" = keiner).
      if (parsed.data.location_id !== undefined) {
        if (!parsed.data.location_id) parsed.data.location_id = null;
        else if (parsed.data.location_id !== ticket.location_id
          && !(await app.db.selectFrom('locations').select('id').where('id', '=', parsed.data.location_id).where('archived', '=', false).executeTakeFirst())) {
          return reply.code(400).send({ error: 'invalid_location' });
        }
      }

      const updates: Record<string, unknown> = { updated_at: mysqlTimestamp() };
      const auditChanges: Array<{ field: string; old: unknown; new: unknown }> = [];

      // title/description sind verschlüsselt (Buffer in der DB) -- getrennt behandeln, damit
      // weder Klartext ins Audit-Log gerät noch versehentlich ein String in die Buffer-Spalte
      // geschrieben wird. Verschlüsselte Felder loggen nur "geändert", nicht den Inhalt.
      let deks: TicketDeks | undefined;
      if (parsed.data.title !== undefined) {
        deks = await loadTicketDeks(app, deps.keyProvider);
        const oldTitle = decryptTicketField(ticket.title, deks.title, deps, id, 'title');
        if (oldTitle !== parsed.data.title) {
          updates.title = encryptTicketField(parsed.data.title, deks.title, deps, id, 'title');
          auditChanges.push({ field: 'title', old: '(geändert)', new: '(geändert)' });
        }
      }
      if (parsed.data.description !== undefined) {
        deks = deks ?? await loadTicketDeks(app, deps.keyProvider);
        const oldDescription = decryptTicketField(ticket.description, deks.description, deps, id, 'description');
        if (oldDescription !== parsed.data.description) {
          updates.description = encryptTicketField(parsed.data.description, deks.description, deps, id, 'description');
          auditChanges.push({ field: 'description', old: '(geändert)', new: '(geändert)' });
        }
      }
      if (parsed.data.incident_notice !== undefined) {
        deks = deks ?? await loadTicketDeks(app, deps.keyProvider);
        updates.incident_notice = parsed.data.incident_notice === null
          ? null
          : encryptTicketField(parsed.data.incident_notice, deks.incidentNotice, deps, id, 'incident_notice');
        auditChanges.push({ field: 'incident_notice', old: '(geändert)', new: '(geändert)' });
      }
      // archived ist kein eigenes Spaltenfeld -- bildet auf archived_at (Timestamp/NULL) ab.
      if (parsed.data.archived !== undefined) {
        const wasArchived = ticket.archived_at !== null;
        if (parsed.data.archived !== wasArchived) {
          updates.archived_at = parsed.data.archived ? mysqlTimestamp() : null;
          auditChanges.push({ field: 'archived', old: wasArchived, new: parsed.data.archived });
        }
      }

      // Fristen gehoeren zum Modul "Lösungsfristen" -- ist es deaktiviert, bleiben sie unveraendert.
      const slaModuleActive = (await loadModules(app.db)).sla;
      for (const [key, value] of Object.entries(parsed.data)) {
        if (key === 'title' || key === 'description' || key === 'incident_notice' || key === 'archived' || key === 'waiting_message') continue;
        if (key === 'custom_due_at' && !slaModuleActive) continue;
        if (value !== undefined) {
          const oldValue = (ticket as any)[key];
          let nextValue = value;
          if (key === 'custom_due_at') {
            if (value === null || value === '') {
              nextValue = null;
            } else {
              const parsedDate = new Date(String(value));
              if (Number.isNaN(parsedDate.getTime())) {
                return reply.code(400).send({ error: 'invalid_datetime', field: key });
              }
              nextValue = mysqlTimestamp(parsedDate);
            }
          }
          if (oldValue !== nextValue) {
            updates[key] = nextValue;
            auditChanges.push({ field: key, old: oldValue, new: value });
          }
        }
      }

      Object.assign(updates, slaChanges(await loadSlaContext(app.db), ticket, parsed.data));

      // Status-Spezial: closed_at setzen
      if (parsed.data.status === 'Geschlossen' && ticket.status !== 'Geschlossen') {
        updates.closed_at = mysqlTimestamp();
      } else if (parsed.data.status !== undefined && parsed.data.status !== 'Geschlossen' && ticket.closed_at !== null) {
        // Wieder geoeffnet: kein Abschlussdatum mehr (sonst zaehlte es in der Auswertung weiter).
        updates.closed_at = null;
      }

      // "Warten auf Benutzer"/-"...": Start-Zeitpunkt und Hinweistext für die Erinnerung/das
      // automatische Schließen durch jobs/maintenance.ts (runWaitingTickets). Nur beim
      // tatsächlichen Statuswechsel berührt, nicht bei jedem PATCH.
      if (parsed.data.status !== undefined && parsed.data.status !== ticket.status) {
        const wasWaiting = ticket.status.startsWith('Warten auf');
        const isWaitingNow = parsed.data.status.startsWith('Warten auf');
        if (!wasWaiting && isWaitingNow) {
          updates.waiting_since = mysqlTimestamp();
          // Security-Audit N10: jetzt verschlüsselt wie title/description.
          if (parsed.data.waiting_message) {
            deks = deks ?? await loadTicketDeks(app, deps.keyProvider);
            updates.waiting_message = encryptTicketField(parsed.data.waiting_message, deks.waitingMessage, deps, id, 'waiting_message');
          } else {
            updates.waiting_message = null;
          }
          updates.waiting_reminder_sent = false;
        } else if (wasWaiting && !isWaitingNow) {
          updates.waiting_since = null;
          updates.waiting_message = null;
          updates.waiting_reminder_sent = false;
        }
      }

      if (Object.keys(updates).length > 1) {
        let update = app.db.updateTable('tickets').set(updates).where('id', '=', id);
        // Bei Vorbedingung zusaetzlich gegen eine Aenderung zwischen Lesen und Schreiben absichern.
        if (conditional) update = update.where('updated_at', '=', ticket.updated_at);
        const written = await update.executeTakeFirst();
        if (conditional && Number(written?.numUpdatedRows ?? 1) === 0) return reply.code(412).send({ error: 'ticket_changed' });

        // Alle Änderungen im Audit-Log festhalten
        for (const change of auditChanges) {
          await app.db.insertInto('ticket_audit_log').values({
            id: randomUUID(),
            ticket_id: id,
            actor_user_id: session.uid,
            actor_username: session.username,
            action: 'updated',
            field: change.field,
            old_value: change.old != null ? String(change.old) : null,
            new_value: change.new != null ? String(change.new) : null
          }).execute();
        }

        const event = { ticketId: id, ticketNumber: ticket.ticket_number, actorUserId: session.uid };
        if (parsed.data.status !== undefined && parsed.data.status !== ticket.status) {
          const waitingInfo = parsed.data.status.startsWith('Warten auf') && parsed.data.waiting_message ? parsed.data.waiting_message : null;
          await notifyMany([ticket.created_by_user_id, ...await participantIds(id)], {
            ...event,
            type: parsed.data.status === 'Geschlossen' ? 'ticketClosed' : 'statusChange',
            message: waitingInfo
              ? bilingual(`Ticket ${ticket.ticket_number}: Es werden Informationen benötigt – ${waitingInfo}`,
                `Ticket ${ticket.ticket_number}: information is needed – ${waitingInfo}`)
              : bilingual(`Status von Ticket ${ticket.ticket_number} geändert zu "${parsed.data.status}"`,
                `Status of ticket ${ticket.ticket_number} changed to "${statusInEnglish(parsed.data.status)}"`)
          });
        }
        if (typeof updates.assigned_to_user_id === 'string') {
          await notifyMany([updates.assigned_to_user_id], { ...event, type: 'ticketAssigned',
            message: bilingual(`Ticket ${ticket.ticket_number} wurde dir zugewiesen.`, `Ticket ${ticket.ticket_number} was assigned to you.`) });
        }
        // Webhooks: Statuswechsel (Schliessen als eigenes Ereignis) und neue Zustaendigkeit.
        const hookData = { ticketId: id, number: ticket.ticket_number, status: updates.status ?? ticket.status, priority: String(updates.priority ?? ticket.priority),
          category: 'category' in updates ? updates.category : ticket.category, locationId: ticket.location_id,
          assignedUserId: 'assigned_to_user_id' in updates ? updates.assigned_to_user_id : ticket.assigned_to_user_id,
          groupId: 'assigned_group_id' in updates ? updates.assigned_group_id : ticket.assigned_group_id };
        if (parsed.data.status !== undefined && parsed.data.status !== ticket.status) {
          await emitWebhookEvent(app.db, parsed.data.status === 'Geschlossen' ? 'ticket.closed' : 'ticket.status_changed',
            { ...hookData, from: ticket.status, to: parsed.data.status }, { priority: hookData.priority });
        }
        if (typeof updates.assigned_to_user_id === 'string' && updates.assigned_to_user_id !== ticket.assigned_to_user_id) {
          await emitWebhookEvent(app.db, 'ticket.assigned', hookData, { priority: hookData.priority });
        }
        if (isAdmin && ['title', 'description', 'priority', 'category', 'custom_due_at'].some(field => field in updates)) {
          await notifyMany([ticket.created_by_user_id], { ...event, type: 'ticketEdited',
            message: bilingual(`Ticket ${ticket.ticket_number} wurde vom Support bearbeitet.`, `Ticket ${ticket.ticket_number} was edited by support.`) });
        }
      }

      const updated = await app.db.selectFrom('tickets').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      deks = deks ?? await loadTicketDeks(app, deps.keyProvider);
      reply.header('etag', ticketEtag(updated));
      return reply.send({ ticket: decryptTicketRow(updated, deks, deps) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Audit-Log ---
  // GET /api/v2/tickets/:id/attachments - Liste der Anhänge eines Tickets (nur Metadaten,
  // ohne data_b64 -- der eigentliche Inhalt wird erst bei Bedarf über GET /api/v2/attachments/:id
  // geladen, siehe extras.ts). Nur reine Ticket-Anhänge (message_id/note_id sind null); Chat-/
  // Notiz-Anhänge kommen mit der jeweiligen Nachricht bzw. Notiz.
  app.get('/api/v2/tickets/:id/attachments', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && ticket.created_by_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });

      const rows = await app.db.selectFrom('attachments')
        .select(['id', 'filename', 'mime_type', 'size_bytes', 'uploaded_by_user_id', 'uploaded_by_username', 'created_at'])
        .where('ticket_id', '=', id).where('message_id', 'is', null).where('note_id', 'is', null)
        .orderBy('created_at', 'asc').execute();
      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'attachments.filename');
      const attachments = rows.map(row => ({
        ...row,
        filename: fieldCipher.decryptField(row.filename, filenameDek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'attachments', recordId: row.id, fieldName: 'filename'
        })
      }));
      return reply.send({ attachments });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/tickets/:id/audit-log (nur Admin)
  app.get('/api/v2/tickets/:id/audit-log', async (req, reply) => {
    try {
      requireAdmin(req);
      const { id } = req.params as { id: string };
      const log = await app.db.selectFrom('ticket_audit_log')
        .selectAll().where('ticket_id', '=', id).orderBy('created_at', 'asc').execute();
      return reply.send({ log });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
