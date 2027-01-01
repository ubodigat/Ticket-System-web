/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gemeinsames der Ticket-Routen: Verschluesselung der Ticketfelder und Empfaenger von Hinweisen.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Env } from '../../../config/env.js';
import type { KeyProvider } from '../../../crypto/keyProvider.js';
import { ensureDek, type ResolvedDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { createNotification } from '../extras.js';
import { groupWithDescendants } from '../../../domain/groups.js';
import { recipientsWithAccess } from '../../../domain/ticketAccess.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { type LocalizedText } from '../../../domain/userLanguage.js';

export interface TicketsRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

// Alle Ticket-/Chat-/Notiz-Inhalte werden serverseitig AES-256-GCM-verschlüsselt gespeichert
// (docs-Entscheidung: serverseitig statt Ende-zu-Ende, da Server weiterhin lesen/filtern muss).
// Eine DEK pro Zweck wird einmal pro Request geladen und für alle betroffenen Felder desselben
// Zwecks wiederverwendet statt pro Zeile neu entschlüsselt zu werden.
export interface TicketDeks {
  title: ResolvedDek;
  description: ResolvedDek;
  incidentNotice: ResolvedDek;
  // Security-Audit N10: approval_text/waiting_message sind jetzt ebenfalls verschlüsselt.
  approvalText: ResolvedDek;
  waitingMessage: ResolvedDek;
  // Security-Audit N10-Rest: die tatsächlichen Freitext-/Auswahlwerte der Admin-definierten
  // Zusatzfelder (nicht deren Definition -- die liegt in categories.custom_fields_json).
  customFields: ResolvedDek;
}

export async function loadTicketDeks(app: FastifyInstance, keyProvider: KeyProvider): Promise<TicketDeks> {
  const [title, description, incidentNotice, approvalText, waitingMessage, customFields] = await Promise.all([
    ensureDek(app.db, keyProvider, 'tickets.title'),
    ensureDek(app.db, keyProvider, 'tickets.description'),
    ensureDek(app.db, keyProvider, 'tickets.incident_notice'),
    ensureDek(app.db, keyProvider, 'tickets.approval_text'),
    ensureDek(app.db, keyProvider, 'tickets.waiting_message'),
    ensureDek(app.db, keyProvider, 'tickets.custom_fields_json')
  ]);
  return { title, description, incidentNotice, approvalText, waitingMessage, customFields };
}

export function encryptTicketField(
  value: string,
  dek: ResolvedDek,
  deps: TicketsRouteDeps,
  recordId: string,
  fieldName: string
): Buffer {
  return fieldCipher.encryptField(value, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'tickets',
    recordId,
    fieldName
  });
}

// Security-Audit R-2: NUR für approval_text/waiting_message (per Migration 0034 nachträglich auf
// verschlüsselt umgestellt, siehe db/reencryptLegacy.ts) -- title/description/incident_notice
// waren von Anfang an verschlüsselt, ein Entschlüsselungsfehler dort bleibt bewusst ein echter
// Fehler (Hinweis auf Manipulation/Korruption), statt ihn als "war wohl Klartext" zu kaschieren.
export function decryptTicketFieldTolerant(
  stored: Buffer,
  dek: ResolvedDek,
  deps: TicketsRouteDeps,
  recordId: string,
  fieldName: string
): string {
  return fieldCipher.decryptField(stored, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'tickets',
    recordId,
    fieldName
  });
}

export function decryptTicketField(
  stored: Buffer,
  dek: ResolvedDek,
  deps: TicketsRouteDeps,
  recordId: string,
  fieldName: string
): string {
  return fieldCipher.decryptField(stored, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'tickets',
    recordId,
    fieldName
  });
}

export function decryptTicketRow<T extends {
  id: string; title: Buffer; description?: Buffer; incident_notice?: Buffer | null;
  approval_text?: Buffer | null; waiting_message?: Buffer | null; custom_fields_json?: Buffer | null;
}>(
  row: T,
  deks: TicketDeks,
  deps: TicketsRouteDeps
): Omit<T, 'title' | 'description'> & { title: string; description?: string } {
  const out: any = { ...row, title: decryptTicketField(row.title, deks.title, deps, row.id, 'title') };
  if (row.description !== undefined) {
    out.description = decryptTicketField(row.description, deks.description, deps, row.id, 'description');
  }
  if (row.incident_notice) {
    out.incident_notice = decryptTicketField(row.incident_notice, deks.incidentNotice, deps, row.id, 'incident_notice');
  }
  if (row.approval_text) {
    out.approval_text = decryptTicketFieldTolerant(row.approval_text, deks.approvalText, deps, row.id, 'approval_text');
  }
  if (row.waiting_message) {
    out.waiting_message = decryptTicketFieldTolerant(row.waiting_message, deks.waitingMessage, deps, row.id, 'waiting_message');
  }
  if (row.custom_fields_json !== undefined) {
    out.custom_fields_json = decryptCustomFieldsJson(row.custom_fields_json, deks.customFields, deps, row.id);
  }
  return out;
}

// Security-Audit N10-Rest: tolerant, weil bestehende Tickets aus der Zeit vor Migration 0040
// erst durch db/reencryptLegacy.ts nachverschluesselt werden (R-2-Timing). Das JSON selbst wird
// komplett als ein Feld verschluesselt/entschluesselt, nicht Wert fuer Wert.
export function decryptCustomFieldsJson(
  stored: Buffer | null,
  dek: ResolvedDek,
  deps: TicketsRouteDeps,
  recordId: string
): string | null {
  if (!stored) return null;
  return fieldCipher.decryptField(stored, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'tickets',
    recordId,
    fieldName: 'custom_fields_json'
  });
}

// Helfer, die Datenbank und Schluessel brauchen; einmal je App erzeugt.
export function createTicketHelpers(app: FastifyInstance, deps: TicketsRouteDeps) {
  // GET /api/v2/tickets - Alle Tickets (RBAC: Admins sehen alle, Users nur eigene)
  // Empfaenger fuer Ticket-Ereignisse: nur aktive Admin-/Superadmin-Konten. Normale Konten derselben
  // Abteilung/Gruppe duerfen von fremden Tickets nichts erfahren. Hat die Gruppe keine Admins, gehen
  // Hinweise an alle Admins, damit nichts unbemerkt bleibt.
  async function staffRecipients(groupId: string | null): Promise<string[]> {
    const base = () => app.db.selectFrom('users').select('id').where('role', 'in', ['admin', 'superadmin']).where('account_archived', '=', false);
    if (groupId) {
      // Untergruppen gehoeren dazu: ein Ticket an "IT" erreicht auch "IT > Netzwerk".
      const groups = await app.db.selectFrom('groups').select(['id', 'parent_id']).execute();
      const members = await base().where('id', 'in', eb => eb.selectFrom('user_groups').select('user_id')
        .where('group_id', 'in', groupWithDescendants(groupId, groups))).execute();
      if (members.length) return members.map(r => r.id);
    }
    return (await base().execute()).map(r => r.id);
  }

  // Security-Audit R-28: nur Beteiligte, die das Ticket auch lesen duerfen (aktive Admin-Konten) --
  // sonst erhielten normale Konten Statuswechsel und Wartenachrichten fremder Tickets.
  async function participantIds(ticketId: string): Promise<string[]> {
    return (await app.db.selectFrom('ticket_participants').innerJoin('users', 'users.id', 'ticket_participants.user_id')
      .select('ticket_participants.user_id').where('ticket_participants.ticket_id', '=', ticketId)
      .where('users.role', 'in', ['admin', 'superadmin']).where('users.account_archived', '=', false).execute()).map(r => r.user_id);
  }

  // Security-Audit R-30: nur an Konten, die das Ticket oeffnen duerfen (Gruppen sind abgeschottet;
  // auch Erwaehnungen und der Fallback "alle Admins" erreichen niemanden ausserhalb).
  async function notifyMany(ids: Array<string | null | undefined>, params: { type: string; ticketId: string; ticketNumber: string | null;
    message: LocalizedText; actorUserId: string }) {
    for (const recipientUserId of await recipientsWithAccess(app.db, params.ticketId, ids)) {
      await createNotification(app, deps, { recipientUserId, ...params });
    }
  }

  // Vollstaendige Namen (statt Benutzernamen) fuer Chat und interne Notizen; Fallback bleibt der
  // gespeicherte Benutzername (z.B. bei geloeschten Konten).
  async function displayNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const unique = [...new Set(ids.filter((value): value is string => !!value))];
    if (!unique.length) return names;
    const rows = await app.db.selectFrom('users').select(['id', 'name_enc']).where('id', 'in', unique).execute();
    if (!rows.length) return names;
    const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
    for (const row of rows) {
      try {
        const name = fieldCipher.decryptField(row.name_enc, nameDek, { installationId: deps.env.INSTALLATION_ID, tableName: 'users', recordId: row.id, fieldName: 'name' });
        if (name) names.set(row.id, name);
      } catch { /* Name nicht entschluesselbar: Benutzername bleibt sichtbar. */ }
    }
    return names;
  }

  // --- Genehmigungen ---
  // Verlauf in ticket_approvals (Migration 0063): Anfrage und Entscheidung bleiben am Ticket
  // sichtbar. tickets.approval_* haelt weiterhin den aktuellen Stand (Board-Kennzeichnung, Sperren).

  const approvalTextCtx = (approvalId: string, field: 'request_text' | 'decision_text') => ({
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'ticket_approvals', recordId: approvalId, fieldName: field
  });

  async function encryptApprovalText(approvalId: string, field: 'request_text' | 'decision_text', value: string | undefined) {
    if (!value) return null;
    const dek = await ensureDek(app.db, deps.keyProvider, `ticket_approvals.${field}`);
    return fieldCipher.encryptField(value, dek, approvalTextCtx(approvalId, field));
  }

  // Neue Anfrage: eine noch offene Anfrage desselben Tickets gilt als ersetzt.
  async function recordApprovalRequest(ticketId: string, requester: { uid: string | null; username: string | null },
    approver: { id: string; username: string }, text?: string) {
    await app.db.updateTable('ticket_approvals').set({ status: 'superseded', decided_at: mysqlTimestamp() })
      .where('ticket_id', '=', ticketId).where('status', '=', 'pending').execute();
    const approvalId = randomUUID();
    await app.db.insertInto('ticket_approvals').values({
      id: approvalId, ticket_id: ticketId, requested_by_user_id: requester.uid, requested_by_username: requester.username,
      approver_user_id: approver.id, approver_username: approver.username,
      request_text_enc: await encryptApprovalText(approvalId, 'request_text', text)
    }).execute();
  }

  return { staffRecipients, participantIds, notifyMany, displayNames, approvalTextCtx, encryptApprovalText, recordApprovalRequest };
}
export type TicketHelpers = ReturnType<typeof createTicketHelpers>;
