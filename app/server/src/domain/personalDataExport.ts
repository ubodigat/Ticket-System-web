/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher, type ResolvedDek } from '../crypto/fieldCrypto.js';
import { ENCRYPTED_COLUMNS, type EncryptedColumn } from '../crypto/rotation.js';

// Auskunft und Datenexport fuer Betroffene (DSGVO Art. 15 und 20, Security-Audit 11/2026): alle
// Daten, die einer Person gehoeren, als JSON -- entschluesselt ueber dieselbe Spalten-Registry wie
// die Schluesselrotation (crypto/rotation.ts), damit kein verschluesseltes Feld vergessen wird.
//
// Bewusst NICHT enthalten: Geheimnisse und Pruefwerte (Passwort-Hash, TOTP-Geheimnis,
// Blind-Index, Wiederherstellungs- und Geraete-Token-Hashes, MFA-Einrichtungscode), interne Notizen
// des Supports und Tickets anderer Personen. Jede Spalte steht ausdruecklich in einer Positivliste.

interface Section {
  readonly key: string;
  readonly table: keyof Database & string;
  readonly owner: string;
  readonly columns: readonly string[];
  readonly orderBy?: string;
  // Eindeutige Spalte innerhalb der Person (Standard: id)
  readonly unique?: string;
}

export const EXPORT_ROW_LIMIT = 10_000;
const PAGE_ROWS = 200;

const SECTIONS: readonly Section[] = [
  { key: 'account', table: 'users', owner: 'id', columns: ['id', 'username', 'name_enc', 'email_enc', 'role', 'department', 'phone', 'mobile',
    'job_title', 'office_location', 'profile_enc', 'supervisor_user_id', 'notif_prefs_json', 'totp_enabled', 'ldap_login_enabled',
    'account_valid_until', 'account_archived', 'avatar_preset', 'avatar_mime',
    'avatar_updated_at', 'created_at', 'updated_at'] },
  { key: 'preferences', table: 'user_preferences', owner: 'user_id', columns: ['user_id', 'value_enc'] },
  { key: 'groups', table: 'user_groups', owner: 'user_id', columns: ['group_id', 'created_at'], unique: 'group_id' },
  { key: 'locations', table: 'user_locations', owner: 'user_id', columns: ['location_id', 'created_at'], unique: 'location_id' },
  { key: 'devices', table: 'devices', owner: 'assigned_user_id', columns: ['id', 'inventory_number', 'name', 'category_id', 'manufacturer', 'model', 'serial_number', 'status', 'asset_condition', 'location_id', 'location_detail', 'org_unit_id', 'created_at'], orderBy: 'created_at' },
  { key: 'ticketFeedback', table: 'ticket_feedback', owner: 'user_id', columns: ['id', 'ticket_id', 'rating', 'comment_enc', 'created_at'], orderBy: 'created_at' },
  { key: 'absences', table: 'user_absences', owner: 'user_id', columns: ['id', 'active', 'from_at', 'until_at', 'substitute_user_id', 'visible', 'ended_at', 'created_at'], orderBy: 'created_at' },
  { key: 'sessions', table: 'sessions', owner: 'user_id', columns: ['user_agent', 'ip_address', 'created_at', 'expires_at', 'revoked_at', 'last_seen_at'], orderBy: 'created_at' },
  { key: 'mobileDevices', table: 'mobile_devices', owner: 'user_id', columns: ['id', 'platform', 'label', 'created_at', 'last_renewed_at', 'revoked_at'], orderBy: 'created_at' },
  { key: 'trustedDevices', table: 'mfa_devices', owner: 'user_id', columns: ['verified_at'], unique: 'token_hash', orderBy: 'verified_at' },
  { key: 'notifications', table: 'notifications', owner: 'recipient_user_id', columns: ['id', 'type', 'ticket_number', 'message', 'is_read', 'created_at'], orderBy: 'created_at' },
  { key: 'tickets', table: 'tickets', owner: 'created_by_user_id', columns: ['id', 'ticket_number', 'title', 'description', 'status', 'priority', 'category',
    'type', 'custom_fields_json', 'approval_status', 'created_at', 'updated_at', 'closed_at', 'archived_at'], orderBy: 'created_at' },
  { key: 'messagesWritten', table: 'ticket_messages', owner: 'sender_user_id', columns: ['id', 'ticket_id', 'content', 'created_at', 'edited_at'], orderBy: 'created_at' },
  { key: 'timeEntries', table: 'ticket_time_entries', owner: 'user_id', columns: ['id', 'ticket_id', 'minutes', 'note_enc', 'started_at', 'ended_at', 'created_at'], orderBy: 'created_at' },
  { key: 'personalTodoTimeEntries', table: 'admin_todo_time_entries', owner: 'user_id', columns: ['id', 'todo_id', 'minutes', 'note_enc', 'started_at', 'ended_at', 'created_at'], orderBy: 'created_at' },
  { key: 'personalTodos', table: 'admin_todos', owner: 'created_by_user_id', columns: ['id', 'content', 'done', 'due_at', 'done_at', 'created_at'], orderBy: 'created_at' },
  { key: 'activity', table: 'global_audit_log', owner: 'actor_user_id', columns: ['action', 'target_type', 'target_id', 'detail_json', 'created_at'], orderBy: 'created_at' }
];

// Spalten, die nie exportiert werden duerfen -- Schutz gegen ein versehentliches Erweitern der Liste.
export const NEVER_EXPORTED = new Set(['password_hash', 'totp_secret_enc', 'totp_pending_secret_enc', 'email_blind_idx',
  'token_hash', 'code_hash', 'mfa_enroll_code_hash', 'avatar_image_enc', 'permissions_json']);
export const exportSections = (): readonly Section[] => SECTIONS;

export interface ExportDeps { db: Kysely<Database>; keyProvider: KeyProvider; installationId: string }

// Liefert das JSON-Dokument stueckweise (Security-Audit I-2): auch bei zehntausenden Nachrichten entsteht es nie
// als Ganzes im Arbeitsspeicher. truncated (Abschnitte ueber EXPORT_ROW_LIMIT) steht deshalb am Ende.
export async function* personalDataExport(deps: ExportDeps, uid: string): AsyncGenerator<string> {
  const deks = new Map<string, ResolvedDek>();
  const dekFor = async (purpose: string) => {
    if (!deks.has(purpose)) deks.set(purpose, await ensureDek(deps.db, deps.keyProvider, purpose));
    return deks.get(purpose)!;
  };
  const registry = (table: string, column: string): EncryptedColumn | undefined =>
    ENCRYPTED_COLUMNS.find(entry => entry.table === table && entry.column === column);

  async function plain(table: string, column: string, row: Record<string, unknown>): Promise<unknown> {
    const value = row[column];
    if (value === null || value === undefined) return null;
    const entry = registry(table, column);
    if (entry && Buffer.isBuffer(value)) {
      const recordId = entry.recordId ? entry.recordId(row) : String(row[(entry.key ?? ['id'])[0]!]);
      try {
        return fieldCipher.decryptField(value, await dekFor(entry.purpose), {
          installationId: deps.installationId, tableName: entry.aadTable ?? entry.table, recordId, fieldName: entry.fieldName
        });
      } catch { return { error: 'not_decryptable' }; }
    }
    if (Buffer.isBuffer(value)) return { base64: value.toString('base64') };
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'bigint') return value.toString();
    return value;
  }

  const convert = async (section: { table: string; columns: readonly string[] }, row: Record<string, unknown>) => {
    const entry: Record<string, unknown> = {};
    for (const column of section.columns) entry[column.replace(/_enc$/, '')] = await plain(section.table, column, row);
    return entry;
  };
  const json = (value: unknown) => JSON.stringify(value);

  const truncated: string[] = [];
  const ownTicketIds: string[] = [];
  yield `{"format":"ticket-system-personal-data-1","exportedAt":${json(new Date().toISOString())},"subject":${json(uid)}`;
  for (const section of SECTIONS) {
    const single = section.key === 'account' || section.key === 'preferences';
    const page = (offset: number, limit: number) => {
      let query = (deps.db as Kysely<any>).selectFrom(section.table).select([...section.columns]).where(section.owner, '=', uid);
      if (section.orderBy) query = query.orderBy(section.orderBy, 'desc');
      // Eindeutige Reihenfolge, sonst fehlen zwischen zwei Seiten Zeilen oder stehen doppelt da.
      if (!single) query = query.orderBy(section.unique ?? 'id');
      return query.limit(limit).offset(offset).execute() as Promise<Record<string, unknown>[]>;
    };
    yield `,${json(section.key)}:`;
    if (single) {
      const row = (await page(0, 1))[0];
      yield row ? json(await convert(section, row)) : 'null';
      continue;
    }
    yield '[';
    let count = 0;
    for await (const row of paged(page)) {
      if (count === EXPORT_ROW_LIMIT) { truncated.push(section.key); break; }
      if (section.key === 'tickets') ownTicketIds.push(String(row.id));
      yield `${count++ ? ',' : ''}\n${json(await convert(section, row))}`;
    }
    yield ']';
  }

  // Gespraech in den eigenen Tickets (auch Antworten des Supports, die die Person ohnehin sieht) --
  // keine internen Notizen.
  yield ',"ticketConversations":[';
  const conversation = { table: 'ticket_messages', columns: ['id', 'ticket_id', 'sender_username', 'sender_role', 'content', 'created_at', 'edited_at'] } as const;
  let count = 0;
  conversations: for (let index = 0; index < ownTicketIds.length; index += 100) {
    const ids = ownTicketIds.slice(index, index + 100);
    const page = (offset: number, limit: number) => deps.db.selectFrom('ticket_messages').select([...conversation.columns]).where('ticket_id', 'in', ids)
      .orderBy('ticket_id').orderBy('created_at').orderBy('id').limit(limit).offset(offset).execute() as Promise<Record<string, unknown>[]>;
    for await (const row of paged(page)) {
      if (count === EXPORT_ROW_LIMIT) { truncated.push('ticketConversations'); break conversations; }
      yield `${count++ ? ',' : ''}\n${json(await convert(conversation, row))}`;
    }
  }
  yield `],"truncated":${json(truncated)}}\n`;
}

// Zeilen seitenweise holen: im Arbeitsspeicher liegt immer nur eine Seite.
async function* paged(page: (offset: number, limit: number) => Promise<Record<string, unknown>[]>): AsyncGenerator<Record<string, unknown>> {
  for (let offset = 0; ; offset += PAGE_ROWS) {
    const rows = await page(offset, PAGE_ROWS);
    yield* rows;
    if (rows.length < PAGE_ROWS) return;
  }
}
