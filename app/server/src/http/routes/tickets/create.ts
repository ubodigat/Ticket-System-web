/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ticket anlegen
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkCustomFields, customFieldValuesSchema, parseCustomFieldDefinitions } from '../../../domain/customFields.js';
import { optionalIdField } from '../../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession } from '../session.js';
import { routeError } from '../routeError.js';
import { createNotification } from '../extras.js';
import { dueAtOf, loadSlaContext } from '../../../domain/slaCalendar.js';
import { withTicketSequence } from '../../../domain/ticketCounter.js';
import { loadModules, modulesFromConfig } from '../../../domain/modules.js';
import { loadDeviceConfig } from '../assets/shared.js';
import { resolveTicketLocation } from '../../../domain/locations.js';
import { approverCandidates } from '../../../domain/approvalRouting.js';
import { buildTicketNumber } from '../../../domain/ticketNumber.js';
import { priorityFromImpact } from '../../../domain/categoryFaq.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { type TicketsRouteDeps, loadTicketDeks, encryptTicketField, decryptTicketRow, type TicketHelpers } from './shared.js';
import { bilingual, priorityInEnglish } from '../../../domain/userLanguage.js';
import { emitWebhookEvent } from '../../../jobs/webhooks.js';

const createTicketSchema = z.object({
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1).max(50000),
  priority: z.enum(['Niedrig', 'Normal', 'Hoch', 'Kritisch']).default('Normal'),
  category: z.string().trim().max(128).optional(),
  // "Wer ist betroffen?" / "Wie dringend ist es?" (1..3); beide zusammen bestimmen die Prioritaet.
  impact: z.number().int().min(1).max(3).optional(),
  urgency: z.number().int().min(1).max(3).optional(),
  type: z.enum(['ticket', 'incident']).default('ticket'),
  incident_notice: z.string().trim().max(2000).optional(),
  custom_fields: customFieldValuesSchema.optional(),
  on_behalf_of_user_id: optionalIdField.optional(),
  // Standort (Pflicht, wenn die Person mehreren Standorten angehoert) und betroffenes Geraet (Modul Geraeteverwaltung).
  location_id: optionalIdField.optional(),
  device_id: optionalIdField.optional()
});

export function registerTicketCreateRoutes(app: FastifyInstance, deps: TicketsRouteDeps, helpers: TicketHelpers): void {
  const { staffRecipients, notifyMany, recordApprovalRequest } = helpers;

  // POST /api/v2/tickets - Neues Ticket erstellen
  app.post('/api/v2/tickets', async (req, reply) => {
    try {
      const session = requireSession(req);
      const parsed = createTicketSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });

      // Security-Audit B6: eine Großstörung erscheint als Banner bei ALLEN Benutzern (GET
      // /api/v2/incidents/active) -- ohne diese Prüfung könnte jedes normale Konto einen
      // beliebigen Text ("Störung: Passwort bitte unter ... neu setzen") als offiziellen Hinweis
      // ausgeben (interner Phishing-Kanal). Nicht-Admins erzwingen daher type='ticket' und kein
      // incident_notice, unabhängig davon was im Request-Body steht.
      const isAdminActor = session.role === 'admin' || session.role === 'superadmin';
      const ticketType = isAdminActor ? parsed.data.type : 'ticket';
      const incidentNoticeInput = isAdminActor ? parsed.data.incident_notice : undefined;

      // Benutzer muessen eine bestehende, aktive Kategorie waehlen (Pflichtfeld im Formular).
      if (!isAdminActor) {
        const category = parsed.data.category
          ? await app.db.selectFrom('categories').select('id').where('name', '=', parsed.data.category).where('archived', '=', false).executeTakeFirst()
          : undefined;
        if (!category) return reply.code(400).send({ error: 'category_required' });
      }
      // Prioritaet aus Auswirkung und Dringlichkeit serverseitig ableiten (nicht dem Client vertrauen).
      const hasImpact = parsed.data.impact !== undefined && parsed.data.urgency !== undefined;
      if (hasImpact) parsed.data.priority = priorityFromImpact(parsed.data.impact!, parsed.data.urgency!);

      const newId = randomUUID();
      const deks = await loadTicketDeks(app, deps.keyProvider);
      const titleEnc = encryptTicketField(parsed.data.title, deks.title, deps, newId, 'title');
      const descriptionEnc = encryptTicketField(parsed.data.description, deks.description, deps, newId, 'description');
      const incidentNoticeEnc = incidentNoticeInput
        ? encryptTicketField(incidentNoticeInput, deks.incidentNotice, deps, newId, 'incident_notice')
        : null;

      // Automatische Zuweisung an die für die Kategorie hinterlegte Gruppe (Systemeinstellungen
      // > Zuweisung im alten UI-Entwurf; auto_assign_group_id auf der Kategorie im Backend).
      const assignedGroupId = parsed.data.category
        ? (await app.db.selectFrom('categories').select('auto_assign_group_id').where('name', '=', parsed.data.category).executeTakeFirst())?.auto_assign_group_id ?? null
        : null;

      // Eigene Felder gegen die Vorgaben der Kategorie pruefen: Pflichtfelder, erlaubte Auswahl, Zahlen. Was die
      // Kategorie nicht kennt, wird nicht gespeichert.
      const fieldDefinitions = parsed.data.category
        ? (await app.db.selectFrom('categories').select('custom_fields_json').where('name', '=', parsed.data.category).executeTakeFirst())?.custom_fields_json
        : null;
      const customFields = checkCustomFields(parseCustomFieldDefinitions(fieldDefinitions), parsed.data.custom_fields ?? {}, !isAdminActor);
      if ('problem' in customFields) return reply.code(400).send({ error: customFields.problem, field: customFields.field });

      // "Ticket im Auftrag von" -- nur Admin/Superadmin dürfen ein Ticket im Namen einer anderen
      // Person anlegen; created_by_user_id/-username bleiben dann die Zielperson (Autor), die
      // tatsächlich handelnde Person wird separat in filed_by_user_id/-username vermerkt.
      let authorUserId = session.uid;
      let authorUsername = session.username;
      let filedByUserId: string | null = null;
      let filedByUsername: string | null = null;
      if (parsed.data.on_behalf_of_user_id) {
        const isAdmin = session.role === 'admin' || session.role === 'superadmin';
        if (!isAdmin) return reply.code(403).send({ error: 'forbidden' });
        const onBehalfUser = await app.db.selectFrom('users').select(['id', 'username'])
          .where('id', '=', parsed.data.on_behalf_of_user_id).executeTakeFirst();
        if (!onBehalfUser) return reply.code(400).send({ error: 'invalid_body' });
        authorUserId = onBehalfUser.id;
        authorUsername = onBehalfUser.username;
        filedByUserId = session.uid;
        filedByUsername = session.username;
      }

      // Standort: bei genau einem Standort der Person dieser, bei mehreren die Auswahl (Pflicht).
      const location = await resolveTicketLocation(app.db, authorUserId, parsed.data.location_id || null, isAdminActor);
      if ('problem' in location) return reply.code(400).send({ error: location.problem });

      // Betroffenes Geraet: nur eines der Person, fuer die das Ticket gilt (Admins: jedes Geraet).
      let deviceId: string | null = null;
      if (parsed.data.device_id) {
        if (!(await loadModules(app.db)).devices) return reply.code(403).send({ error: 'module_disabled' });
        const device = await app.db.selectFrom('devices').select(['id', 'assigned_user_id', 'archived_at']).where('id', '=', parsed.data.device_id).executeTakeFirst();
        // Defektmeldung: eigene Geraete und - falls freigegeben - gemeinsam genutzte ohne Person (z. B. Drucker im Flur).
        const shared = !!device && !device.assigned_user_id && !device.archived_at && (await loadDeviceConfig(app.db)).sharedDefectReports;
        if (!device || (!isAdminActor && device.assigned_user_id !== authorUserId && !shared)) return reply.code(400).send({ error: 'invalid_device' });
        deviceId = device.id;
      }

      // Frist nach den Geschaeftszeiten der zustaendigen Gruppe; ohne Modul "Lösungsfristen" keine.
      const sla = await loadSlaContext(app.db);
      const slaDueAt = sla.active ? dueAtOf(sla, { created_at: new Date(), priority: parsed.data.priority, assigned_group_id: assignedGroupId, sla_paused_ms: 0 }) : null;

      const numberingSettingsRow = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
      const numberingConfig = numberingSettingsRow?.config_json ? JSON.parse(numberingSettingsRow.config_json) : {};

      await withTicketSequence(app.db, async (trx, sequence) => {
        await trx.insertInto('tickets').values({
          id: newId,
          ticket_number: buildTicketNumber(sequence, parsed.data.category ?? null, numberingConfig),
          title: titleEnc,
          description: descriptionEnc,
          priority: parsed.data.priority,
          category: parsed.data.category ?? null,
          impact: hasImpact ? parsed.data.impact! : null,
          urgency: hasImpact ? parsed.data.urgency! : null,
          type: ticketType,
          incident_notice: incidentNoticeEnc,
          created_by_user_id: authorUserId,
          created_by_username: authorUsername,
          filed_by_user_id: filedByUserId,
          filed_by_username: filedByUsername,
          assigned_group_id: assignedGroupId,
          location_id: location.locationId,
          status: 'Neu',
          sla_due_at: slaDueAt ? mysqlTimestamp(slaDueAt) : null,
          installation_id: deps.env.INSTALLATION_ID,
          custom_fields_json: Object.keys(customFields.values).length
            ? encryptTicketField(JSON.stringify(customFields.values), deks.customFields, deps, newId, 'custom_fields_json')
            : null
        }).execute();
      });

      if (deviceId) {
        await app.db.insertInto('ticket_devices').values({ ticket_id: newId, device_id: deviceId, linked_by_user_id: session.uid }).execute();
        // Im Geraeteverlauf steht die Meldung mit Ticket-ID (die Nummer zeigt die Oberflaeche ueber den Ticket-Reiter).
        await app.db.insertInto('global_audit_log').values({ id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
          action: 'device.ticket_created', target_type: 'device', target_id: deviceId, detail_json: JSON.stringify({ ticket_id: newId }) }).execute();
      }

      // Audit-Log
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(),
        ticket_id: newId,
        actor_user_id: session.uid,
        actor_username: session.username,
        action: filedByUserId ? 'created_on_behalf' : 'created',
        field: filedByUserId ? 'filed_by_username' : null,
        old_value: null,
        new_value: filedByUserId ? `Im Namen von: ${authorUsername}` : null
      }).execute();

      // Automatischer Genehmigungsworkflow: löst bei passender Priorität eine Genehmigungsanfrage
      // an die Vorgesetzte Person aus (sonst Ersatzperson aus den Systemeinstellungen, sonst
      // irgendeine Superadmin-Person) -- niemand genehmigt die eigene Anfrage.
      const isCreatorAdmin = session.role === 'admin' || session.role === 'superadmin';
      let approvalRequested = false;
      if (!isCreatorAdmin && !filedByUserId) {
        const settingsRow = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
        const config = settingsRow?.config_json ? JSON.parse(settingsRow.config_json) : {};
        const wf = config.approvalWorkflow;
        if (modulesFromConfig(config).approvals && wf?.enabled && (wf.priorities || []).includes(parsed.data.priority)) {
          const creator = await app.db.selectFrom('users').select('supervisor_user_id').where('id', '=', session.uid).executeTakeFirst();
          // Vorgesetzte Person, Ersatzperson der Kategorie bzw. Gruppe, allgemeine Ersatzperson
          // (domain/approvalRouting.ts) -- die erste davon mit aktivem Konto, sonst eine Superadmin-Person.
          const [memberships, groupRows] = await Promise.all([
            app.db.selectFrom('user_groups').select('group_id').where('user_id', '=', session.uid).execute(),
            app.db.selectFrom('groups').select(['id', 'parent_id']).execute()
          ]);
          const candidates = approverCandidates({
            supervisorId: creator?.supervisor_user_id, rules: wf.fallbackRules, category: parsed.data.category ?? null,
            creatorGroupIds: memberships.map(row => row.group_id), groups: groupRows, globalFallbackId: wf.fallbackApproverUserId
          });
          let approver: { id: string; username: string } | undefined;
          for (const candidateId of candidates) {
            if (candidateId === session.uid) continue;
            approver = await app.db.selectFrom('users').select(['id', 'username'])
              .where('id', '=', candidateId).where('account_archived', '=', false).executeTakeFirst();
            if (approver) break;
          }
          if (!approver) {
            approver = await app.db.selectFrom('users').select(['id', 'username'])
              .where('role', '=', 'superadmin').where('id', '!=', session.uid).where('account_archived', '=', false).executeTakeFirst();
          }
          if (approver) {
            await app.db.updateTable('tickets').set({
              approval_status: 'pending', approval_requested_by: session.username, approval_reviewer_id: approver.id,
              updated_at: mysqlTimestamp()
            }).where('id', '=', newId).execute();
            await app.db.insertInto('ticket_audit_log').values({
              id: randomUUID(), ticket_id: newId, actor_user_id: session.uid, actor_username: session.username,
              action: 'approval_requested', field: 'approval_status', old_value: null, new_value: `pending (Prüfer: ${approver.username})`
            }).execute();
            await recordApprovalRequest(newId, { uid: session.uid, username: session.username }, approver);
            await createNotification(app, deps, {
              recipientUserId: approver.id, recipientUsername: approver.username, type: 'approvalRequested',
              ticketId: newId, ticketNumber: null,
              message: bilingual(`${session.username} hat ein Ticket mit Priorität ${parsed.data.priority} angelegt – bitte genehmigen.`,
                `${session.username} created a ticket with priority ${priorityInEnglish(parsed.data.priority)} – please approve.`)
            });
            approvalRequested = true;
          }
        }
      }

      const ticketRow = await app.db.selectFrom('tickets').selectAll().where('id', '=', newId).executeTakeFirstOrThrow();

      // Zuständige Personen benachrichtigen: Mitglieder der zugewiesenen Gruppe, sonst alle
      // Admin/Superadmin-Konten -- außer wenn die erstellende Person selbst admin ist oder das
      // Ticket erst noch eine Genehmigung braucht.
      if (!isCreatorAdmin && !approvalRequested) {
        await notifyMany(await staffRecipients(assignedGroupId), { type: 'newTicket', ticketId: newId,
          ticketNumber: ticketRow.ticket_number, message: bilingual(`Neues Ticket von ${session.username} erstellt.`, `New ticket created by ${session.username}.`), actorUserId: session.uid });
      }
      // Im Auftrag angelegt: die Person, fuer die das Ticket gilt, erfaehrt davon.
      if (filedByUserId) {
        await notifyMany([authorUserId], { type: 'statusChange', ticketId: newId, ticketNumber: ticketRow.ticket_number,
          message: bilingual(`Für dich wurde das Ticket ${ticketRow.ticket_number} angelegt.`, `Ticket ${ticketRow.ticket_number} was created for you.`), actorUserId: session.uid });
      }

      // Webhooks (Discord, Slack, Teams ...): erst nach dem Speichern, ein Fehler dort haelt das Anlegen nicht auf.
      if (!approvalRequested) await emitWebhookEvent(app.db, 'ticket.created', {
        ticketId: newId, number: ticketRow.ticket_number, status: ticketRow.status, priority: ticketRow.priority, category: ticketRow.category,
        locationId: ticketRow.location_id, assignedUserId: ticketRow.assigned_to_user_id, groupId: ticketRow.assigned_group_id
      }, { priority: ticketRow.priority });
      req.auditDetail = { ticket: ticketRow.ticket_number };
      return reply.code(201).send({ ticket: decryptTicketRow(ticketRow, deks, deps) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
