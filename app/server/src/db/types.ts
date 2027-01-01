/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { ColumnType, Generated } from 'kysely';

// Vollständige Typ-Definitionen für alle normalisierten Tabellen. Es gibt keinen Legacy-/
// Kompatibilitätsspeicher mehr -- alle Daten liegen ausschließlich in diesen Tabellen.

type CreatedAt = ColumnType<Date, string | Date | undefined, never>;
type UpdatedAt = ColumnType<Date, string | Date | undefined, string | Date>;
type NullableTimestamp = ColumnType<Date | null, string | Date | null | undefined, string | Date | null>;
type Nullable<T> = ColumnType<T | null, T | null | undefined, T | null>;

export interface InstallationsTable {
  id: string;
  created_at: CreatedAt;
}

export interface DataEncryptionKeysTable {
  id: Generated<number>;
  purpose: string;
  key_version: number;
  wrapped_dek: Buffer;
  active: ColumnType<boolean, boolean, boolean>;
  // KEK-Version, mit der die DEK umhuellt ist; wrap_format 1 = an Zweck und Version gebunden (AAD).
  kek_version: ColumnType<number, number | undefined, number>;
  wrap_format: ColumnType<number, number | undefined, number>;
  created_at: CreatedAt;
}

export interface KeyRotationLogTable {
  id: Generated<number>;
  purpose: string;
  old_key_version: number | null;
  new_key_version: number;
  reason: string;
  created_at: CreatedAt;
}

export interface GroupsTable {
  id: string;
  name: string;
  // Uebergeordnete Gruppe (Untergruppen, Migration 0057).
  parent_id: Nullable<string>;
  is_default: ColumnType<boolean, boolean, boolean>;
  created_at: CreatedAt;
}

export interface UsersTable {
  id: string;
  username: string;
  name_enc: Buffer;
  email_enc: Buffer;
  email_blind_idx: string;
  password_hash: string;
  role: 'user' | 'admin' | 'superadmin';
  // Profilbild (Migration 0059): Vorlage 1..6 oder eigenes, verschluesseltes Bild.
  avatar_preset: Nullable<number>;
  avatar_image_enc: Buffer | null;
  avatar_mime: Nullable<string>;
  avatar_updated_at: NullableTimestamp;
  department: Nullable<string>;
  // Security-Audit N7: LDAP ist standardmäßig AUS für jedes Konto (Opt-in durch einen
  // Superadmin), nicht mehr pauschal für alle lokal existierenden Konten erreichbar.
  ldap_login_enabled: ColumnType<boolean, boolean, boolean>;
  // Security-Audit N10: AES-256-GCM-verschlüsselt wie name/email (users.ts loadContactDeks).
  phone: Nullable<Buffer>;
  mobile: Nullable<Buffer>;
  job_title: Nullable<Buffer>;
  office_location: Nullable<Buffer>;
  // Weitere Angaben inkl. Arbeitszeiten, verschluesseltes JSON (Migration 0064).
  profile_enc: ColumnType<Buffer | null, Buffer | null | undefined, Buffer | null>;
  permissions_json: Nullable<string>;
  notif_prefs_json: Nullable<string>;
  supervisor_user_id: Nullable<string>;
  account_archived: ColumnType<boolean, boolean, boolean>;
  account_archived_at: NullableTimestamp;
  account_valid_until: NullableTimestamp;
  locked_until: NullableTimestamp;
  locked_permanent: ColumnType<boolean, boolean, boolean>;
  installation_id: string;
  // TOTP-Zweitfaktor: Secret AES-256-GCM-verschlüsselt, nie im Klartext (docs/CRYPTOGRAPHY.md).
  // totp_enabled bleibt false, bis der erste Code nach der Einrichtung bestätigt wurde.
  totp_secret_enc: Buffer | null;
  totp_enabled: ColumnType<boolean, boolean, boolean>;
  // Security-Audit B3: ein laufendes /mfa/setup darf das bereits aktive Secret nie direkt
  // überschreiben (sonst könnte eine kurz entwendete Session die 2FA des Opfers lautlos
  // abschalten) -- das neue Secret liegt hier, bis /confirm es per gültigem Code übernimmt.
  totp_pending_secret_enc: Buffer | null;
  // Security-Audit N6: zuletzt akzeptierter TOTP-Zeitschritt (siehe domain/totp.ts) -- verhindert
  // Mehrfachverwendung desselben Codes innerhalb seines ±30s-Gültigkeitsfensters.
  totp_last_step: Nullable<number>;
  // Brute-Force-Schutz (auth.ts): Fehlversuche in Folge, kontoweit (quellenunabhaengig).
  // Security-Audit R-11: treibt NICHT mehr direkt locked_until/locked_permanent -- nur noch
  // einen wachsenden Backoff (domain/loginThrottle.ts). Die eigentliche automatische Sperre
  // laeuft jetzt pro (Konto, Quellnetz) ueber login_failure_sources.
  failed_login_count: Generated<number>;
  failed_login_last_at: NullableTimestamp;
  // Security-Audit R-23/R-25 (Migration 0061): Zaehler fuer falsche Zwei-Faktor-Codes und
  // einmaliger Einrichtungscode (nur als HMAC).
  mfa_failed_count: Generated<number>;
  mfa_failed_last_at: NullableTimestamp;
  mfa_enroll_code_hash: Nullable<string>;
  mfa_enroll_code_expires_at: NullableTimestamp;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

// Security-Audit R-11: automatische Sperre nach Fehlversuchen pro (Konto, Quellnetz) statt
// global am Konto -- siehe domain/loginThrottle.ts.
export interface LoginFailureSourcesTable {
  user_id: string;
  source_prefix: string;
  failure_count: Generated<number>;
  locked_until: NullableTimestamp;
  updated_at: UpdatedAt;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  user_agent: string | null;
  ip_address: string | null;
  created_at: CreatedAt;
  expires_at: ColumnType<Date, string | Date, never>;
  revoked_at: NullableTimestamp;
  // Security-Audit: Idle-Timeout (siehe securityPolicy.ts idleTimeoutMinutes) -- unabhängig von
  // der absoluten Sitzungsdauer (expires_at).
  last_seen_at: NullableTimestamp;
  // Geraetegebundene Mobil-Sitzung (mobile_devices); null fuer Browser und ungebundene App-Sitzungen.
  mobile_device_id: Nullable<string>;
}

export interface MobileDevicesTable {
  id: string;
  user_id: string;
  public_key: Buffer;
  key_thumbprint: string;
  platform: string;
  label: string;
  credential_version: string;
  // Security-Audit R-51: ob beim Binden ein zweiter Faktor vorlag und ob das Konto ueber LDAP anmelden darf.
  registered_with_mfa: ColumnType<boolean, boolean | undefined, boolean>;
  auth_source: ColumnType<string, string | undefined, string>;
  challenge_hash: Nullable<string>;
  challenge_expires_at: NullableTimestamp;
  created_at: CreatedAt;
  last_renewed_at: ColumnType<Date, Date | undefined, Date>;
  revoked_at: NullableTimestamp;
}

export interface MobilePushEndpointsTable {
  device_id: string;
  user_id: string;
  subscription_enc: Buffer;
  created_at: CreatedAt;
  last_success_at: NullableTimestamp;
  failure_count: ColumnType<number, number | undefined, number>;
}

export interface PushVapidKeysTable {
  id: number;
  public_key: Buffer;
  private_key_enc: Buffer;
  created_at: CreatedAt;
}

export interface JobsTable {
  id: Generated<number>;
  type: string;
  payload_json: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'dead';
  attempts: Generated<number>;
  max_attempts: number;
  idempotency_key: string;
  run_after: UpdatedAt;
  locked_by: string | null;
  locked_at: NullableTimestamp;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface JobDeadLetterTable {
  id: Generated<number>;
  job_id: number;
  type: string;
  payload_json: string;
  last_error: string;
  attempts: number;
  created_at: CreatedAt;
}

export interface RateLimitCountersTable {
  rate_key: string;
  window_start: ColumnType<Date, string | Date, string | Date>;
  count: Generated<number>;
}

export interface AppSettingsTable {
  mail_secrets_enc: Nullable<Buffer>;
  id: number;
  company_name: string;
  portal_name: string;
  setup_completed_at: NullableTimestamp;
  // Erweiterbare Einstellungen (SLA-Stunden, Geschäftszeiten, Benachrichtigungs-Policy,
  // Konto-Selbstverwaltung, Ticketnummernformat, ...) als JSON-String -- siehe settings.ts.
  config_json: Nullable<string>;
  smtp_host: Nullable<string>;
  smtp_port: Nullable<number>;
  smtp_secure: Nullable<boolean>;
  smtp_user: Nullable<string>;
  smtp_password_enc: Nullable<Buffer>;
  smtp_from: Nullable<string>;
  smtp_from_name: Nullable<string>;
  ldap_enabled: Generated<boolean>;
  ldap_url: Nullable<string>;
  ldap_bind_dn: Nullable<string>;
  ldap_bind_password_enc: Nullable<Buffer>;
  ldap_base_dn: Nullable<string>;
  ldap_user_filter: Nullable<string>;
  ldap_ca_pem: Nullable<string>;
  // Uebertragung des Systemprotokolls an ein SIEM (domain/auditForward.ts): Einstellung und letzter uebertragener Eintrag.
  audit_forward_json: Nullable<string>;
  audit_forward_cursor: Nullable<string>;
  monitoring_token_hash: Nullable<string>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface CategoriesTable {
  id: string;
  name: string;
  auto_assign_group_id: Nullable<string>;
  custom_fields_json: Nullable<string>;
  locked: ColumnType<boolean, boolean, boolean>;
  archived: ColumnType<boolean, boolean, boolean>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  show_in_portal: ColumnType<boolean, boolean | undefined, boolean>;
  faq_json: Nullable<string>;
}

export interface UserAbsencesTable {
  id: string;
  user_id: string;
  active: ColumnType<boolean, boolean, boolean>;
  from_at: NullableTimestamp;
  until_at: NullableTimestamp;
  substitute_user_id: Nullable<string>;
  visible: ColumnType<boolean, boolean, boolean>;
  ended_at: NullableTimestamp;
  created_at: CreatedAt;
}

export interface TicketTimeEntriesTable {
  id: string;
  ticket_id: string;
  user_id: Nullable<string>;
  username: string;
  minutes: number;
  note: Nullable<string>;
  note_enc: Nullable<Buffer>;
  created_at: CreatedAt;
  // Erfasster Zeitraum; null bei Eintraegen von vor dessen Einfuehrung.
  started_at: NullableTimestamp;
  ended_at: NullableTimestamp;
}

export interface UserPreferencesTable { user_id: string; value_enc: Buffer; }
export interface IdempotencyKeysTable {
  user_id: string;
  idem_key: string;
  fingerprint: string;
  status: ColumnType<number | null, number | null | undefined, number | null>;
  response_enc: ColumnType<Buffer | null, Buffer | null | undefined, Buffer | null>;
  created_at: ColumnType<Date, Date | undefined, never>;
}
export interface TicketWorkTimersTable {
  user_id: string;
  id: string;
  ticket_id: Nullable<string>;
  todo_id: Nullable<string>;
  started_at: ColumnType<Date, Date, never>;
  stopped_at: ColumnType<Date | null, Date | null, Date | null>;
  paused_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  paused_ms: ColumnType<number, number | undefined, number>;
  revision: ColumnType<number, number | undefined, number>;
}

export interface TextBlocksTable {
  id: string;
  title: string;
  content: Buffer;
  created_by_user_id: Nullable<string>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface KbArticlesTable {
  id: string;
  title: Buffer;
  content: Buffer;
  category: Nullable<string>;
  source_ticket_id: Nullable<string>;
  created_by_user_id: Nullable<string>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

// Zusaetzliche, nur fuer die Wissensdatenbank gedachte Kategorien (neben den Ticket-Kategorien).
export interface KbCategoriesTable {
  id: string;
  name: string;
  created_by_user_id: Nullable<string>;
  created_at: CreatedAt;
}

// Kategorien eines Wissensartikels (mehrere moeglich, position 0 = erste).
export interface KbArticleCategoriesTable {
  article_id: string;
  category: string;
  position: Generated<number>;
}

export interface RecurringTicketRulesTable {
  id: string;
  title: Buffer;
  description: Buffer;
  category: Nullable<string>;
  priority: string;
  interval_unit: 'day' | 'week' | 'month';
  interval_count: number;
  next_run_at: ColumnType<Date, string | Date, string | Date>;
  active: ColumnType<boolean, boolean, boolean>;
  created_by_user_id: Nullable<string>;
  created_at: CreatedAt;
}

// Vollständig normalisierte Ticket-Tabellen
export interface TicketsTable {
  id: string;
  ticket_number: string;
  title: Buffer;
  description: Buffer;
  status: string;
  priority: string;
  category: Nullable<string>;
  type: string;
  created_by_user_id: Nullable<string>;
  created_by_username: string;
  assigned_to_user_id: Nullable<string>;
  assigned_to_username: Nullable<string>;
  assigned_group_id: Nullable<string>;
  sla_due_at: NullableTimestamp;
  sla_paused_ms: Generated<number>;
  first_response_at: NullableTimestamp;
  custom_due_at: NullableTimestamp;
  archived_at: NullableTimestamp;
  closed_at: NullableTimestamp;
  archived_author_ack: Generated<boolean>;
  approval_status: Nullable<string>;
  approval_requested_by: Nullable<string>;
  // Security-Audit N10: AES-256-GCM-verschlüsselt wie title/description/incident_notice.
  approval_text: Nullable<Buffer>;
  approval_reviewer_id: Nullable<string>;
  incident_id: Nullable<string>;
  incident_notice: Nullable<Buffer>;
  filed_by_user_id: Nullable<string>;
  filed_by_username: Nullable<string>;
  waiting_since: NullableTimestamp;
  // Security-Audit N10: AES-256-GCM-verschlüsselt wie title/description/incident_notice.
  waiting_message: Nullable<Buffer>;
  waiting_reminder_sent: Generated<boolean>;
  merged_into_ticket_id: Nullable<string>;
  impact: Nullable<number>;
  urgency: Nullable<number>;
  retention_hold: Generated<boolean>;
  anonymized_at: NullableTimestamp;
  location_id: Nullable<string>;
  sla_alerted_for: NullableTimestamp;
  // Security-Audit N10-Rest: AES-256-GCM-verschlüsselt, Inhalt ist das JSON der tatsächlichen
  // Freitext-/Auswahlwerte (nicht die Feld-Definitionen -- die bleiben in categories.custom_fields_json
  // als Schema-Metadaten unverschlüsselt).
  custom_fields_json: Nullable<Buffer>;
  installation_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface CountersTable {
  name: string;
  value: number;
}

export interface TicketMessagesTable {
  id: string;
  ticket_id: string;
  sender_user_id: Nullable<string>;
  sender_username: string;
  sender_name: string;
  sender_role: string;
  content: Buffer;
  content_html: Nullable<Buffer>;
  has_attachments: ColumnType<boolean, boolean, boolean>;
  edited_at: NullableTimestamp;
  created_at: CreatedAt;
}

export interface TicketNotesTable {
  id: string;
  ticket_id: string;
  author_user_id: Nullable<string>;
  author_username: string;
  author_name: string;
  stream: string;
  note_type: string;
  content: Buffer;
  is_pinned: ColumnType<boolean, boolean, boolean>;
  is_resolution: ColumnType<boolean, boolean, boolean>;
  has_attachments: ColumnType<boolean, boolean, boolean>;
  edited_at: NullableTimestamp;
  created_at: CreatedAt;
}

export interface TicketTodosTable {
  id: string;
  ticket_id: string;
  content: Buffer;
  assignee_user_id: Nullable<string>;
  assignee_username: Nullable<string>;
  done: ColumnType<boolean, boolean, boolean>;
  // Zeitpunkt, an dem "done" zuletzt auf true gesetzt wurde -- wird neben dem Text angezeigt.
  done_at: NullableTimestamp;
  created_by_user_id: Nullable<string>;
  created_at: CreatedAt;
}

export interface TicketParticipantsTable {
  id: string;
  ticket_id: string;
  user_id: string;
  username: string;
  created_at: CreatedAt;
}

export interface TicketApprovalsTable {
  id: string;
  ticket_id: string;
  requested_by_user_id: Nullable<string>;
  requested_by_username: Nullable<string>;
  approver_user_id: Nullable<string>;
  approver_username: Nullable<string>;
  request_text_enc: Buffer | null;
  status: ColumnType<string, string | undefined, string>;
  decided_by_user_id: Nullable<string>;
  decided_by_username: Nullable<string>;
  decision_text_enc: Buffer | null;
  requested_at: CreatedAt;
  decided_at: NullableTimestamp;
}

export interface TicketRelationsTable {
  id: string;
  ticket_id: string;
  related_ticket_id: string;
}

export interface AttachmentsTable {
  id: string;
  ticket_id: Nullable<string>;
  message_id: Nullable<string>;
  note_id: Nullable<string>;
  uploaded_by_user_id: Nullable<string>;
  uploaded_by_username: string;
  filename: Buffer;
  mime_type: string;
  size_bytes: number;
  data_b64: Buffer;
  created_at: CreatedAt;
}

export interface KbArticleAttachmentsTable {
  id: string;
  kb_article_id: string;
  uploaded_by_user_id: Nullable<string>;
  uploaded_by_username: string;
  filename: Buffer;
  mime_type: string;
  size_bytes: number;
  data_b64: Buffer;
  created_at: CreatedAt;
}

export interface TicketAuditLogTable {
  id: string;
  ticket_id: string;
  actor_user_id: Nullable<string>;
  actor_username: string;
  action: string;
  field: Nullable<string>;
  old_value: Nullable<string>;
  new_value: Nullable<string>;
  created_at: CreatedAt;
}

export interface AccountRequestsTable {
  id: string;
  name: Buffer;
  email: Buffer;
  company: Nullable<Buffer>;
  reason: Nullable<Buffer>;
  status: string;
  reviewed_by_user_id: Nullable<string>;
  installation_id: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface NotificationsTable {
  id: string;
  recipient_user_id: Nullable<string>;
  recipient_username: string;
  type: string;
  ticket_id: Nullable<string>;
  ticket_number: Nullable<string>;
  message: Nullable<Buffer>;
  is_read: ColumnType<boolean, boolean, boolean>;
  web_enabled: Generated<boolean>;
  mobile_enabled: Generated<boolean>;
  created_at: CreatedAt;
}

export interface ListViewsTable {
  id: string;
  name: string;
  owner_user_id: string;
  filters_json: string;
  is_shared: ColumnType<boolean, boolean, boolean>;
  created_at: CreatedAt;
}

export interface GlobalAuditLogTable {
  id: string;
  actor_user_id: Nullable<string>;
  actor_username: string;
  action: string;
  target_type: Nullable<string>;
  target_id: Nullable<string>;
  detail_json: Nullable<string>;
  created_at: CreatedAt;
}

export interface Database {
  file_uploads: {
    id: string; owner_user_id: string | null; ticket_id: string | null; article_id: string | null;
    message_id: Generated<string | null>; note_id: Generated<string | null>; purpose: Generated<string | null>; device_id: Generated<string | null>;
    filename: Buffer; mime_type: string; size_bytes: number; received_bytes: Generated<number>;
    completed: Generated<boolean>; created_at: CreatedAt;
  };
  file_upload_chunks: { upload_id: string; part: number; data_enc: Buffer };
  // Fortschritt der Neuverschluesselung je Spalte (crypto/rotation.ts).
  crypto_jobs: {
    job_key: string; last_id: string | null; processed: Generated<number>; failed: Generated<number>;
    target_version: Generated<number>; done_at: Date | null; updated_at: Generated<Date>;
  };
  // Fingerabdruck des zuletzt angewendeten Schemas (db/schemaSync.ts).
  schema_state: { id: number; fingerprint: string; applied_at: Generated<Date> };
  recurring_admin_todos: {
    id: string;
    content: Buffer;
    created_by_user_id: string;
    recipient_ids_json: string;
    interval_unit: 'day' | 'week' | 'month' | 'year';
    interval_count: number;
    due_after_hours: Nullable<number>;
    next_run_at: ColumnType<Date, string | Date, string | Date>;
    active: ColumnType<boolean, boolean, boolean>;
    created_at: CreatedAt;
  };
  admin_todos: {
    id: string;
    content: Buffer;
    created_by_user_id: Nullable<string>;
    due_at: NullableTimestamp;
    done: ColumnType<boolean, boolean, boolean>;
    done_at: NullableTimestamp;
    created_at: CreatedAt;
  };
  admin_todo_time_entries: {
    id: string; todo_id: string; user_id: Nullable<string>; username: string;
    minutes: number; note_enc: Nullable<Buffer>; created_at: CreatedAt;
    started_at: NullableTimestamp; ended_at: NullableTimestamp;
  };
  admin_todo_members: {
    todo_id: string;
    user_id: string;
    hidden: ColumnType<boolean, boolean, boolean>;
  };
  // Kern
  installations: InstallationsTable;
  data_encryption_keys: DataEncryptionKeysTable;
  key_rotation_log: KeyRotationLogTable;
  groups: GroupsTable;
  users: UsersTable;
  // Gruppenmitgliedschaften (Migration 0058) -- eine Person kann mehreren Gruppen angehoeren.
  user_groups: { user_id: string; group_id: string; created_at: CreatedAt };
  // Standorte (Baum) und Zuordnung von Personen (mehrere je Person moeglich).
  locations: {
    id: string; name: string; address: Nullable<string>; archived: ColumnType<boolean, boolean | undefined, boolean>; created_at: CreatedAt;
    parent_id: Nullable<string>; kind: Generated<string>; code: Nullable<string>;
    plan_width: Nullable<number>; plan_height: Nullable<number>;
    plan_x: ColumnType<string | null, string | number | null | undefined, string | number | null>; plan_y: ColumnType<string | null, string | number | null | undefined, string | number | null>;
    plan_w: ColumnType<string | null, string | number | null | undefined, string | number | null>; plan_h: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  };
  user_locations: { user_id: string; location_id: string; created_at: CreatedAt };
  // Asset-Verwaltung (Modul Geraeteverwaltung).
  org_units: {
    id: string; parent_id: Nullable<string>; name: string; kind: Generated<string>; cost_center: Nullable<string>;
    archived: ColumnType<boolean, boolean | undefined, boolean>; created_at: CreatedAt;
  };
  asset_categories: {
    id: string; name: string; icon: Generated<string>; inventory_prefix: Nullable<string>; fields_json: Nullable<string>;
    label_template_id: Nullable<string>; sort_order: Generated<number>; archived: ColumnType<boolean, boolean | undefined, boolean>;
    created_at: CreatedAt; updated_at: UpdatedAt;
  };
  devices: {
    id: string; inventory_number: string; name: string; category_id: Nullable<string>; manufacturer: Nullable<string>; model: Nullable<string>;
    serial_number: Nullable<string>; status: Generated<string>; asset_condition: Nullable<string>; location_id: Nullable<string>;
    location_detail: Nullable<string>; assigned_user_id: Nullable<string>; org_unit_id: Nullable<string>; cost_center: Nullable<string>;
    supplier: Nullable<string>; purchase_date: NullableTimestamp; purchase_price: ColumnType<string | null, string | number | null | undefined, string | number | null>;
    currency: Nullable<string>; warranty_until: NullableTimestamp; warranty_reminded_for: NullableTimestamp; parent_device_id: Nullable<string>;
    custom_json: Nullable<string>; notes_enc: Nullable<Buffer>; archived_at: NullableTimestamp; created_at: CreatedAt; updated_at: UpdatedAt;
    plan_x: ColumnType<string | null, string | number | null | undefined, string | number | null>; plan_y: ColumnType<string | null, string | number | null | undefined, string | number | null>;
    icon: Nullable<string>;
  };
  device_files: {
    id: string; device_id: string; kind: Generated<string>; uploaded_by_user_id: Nullable<string>; uploaded_by_username: string;
    filename: Buffer; mime_type: string; size_bytes: number; data_b64: Buffer; created_at: CreatedAt;
  };
  asset_maintenance_plans: {
    id: string; device_id: string; kind: Generated<string>; title: string; interval_months: number; next_due: ColumnType<Date, string | Date, string | Date>;
    last_done: NullableTimestamp; responsible_user_id: Nullable<string>; reminder_days: Generated<number>; reminded_for: NullableTimestamp;
    checklist_json: Nullable<string>; active: ColumnType<boolean, boolean | undefined, boolean>; created_at: CreatedAt;
  };
  asset_maintenance_records: {
    id: string; device_id: string; plan_id: Nullable<string>; kind: Generated<string>; title: string; performed_on: ColumnType<Date, string | Date, string | Date>;
    result: Generated<string>; cost: ColumnType<string | null, string | number | null | undefined, string | number | null>; performed_by: Nullable<string>;
    checklist_json: Nullable<string>; notes_enc: Nullable<Buffer>; ticket_id: Nullable<string>; created_by_user_id: Nullable<string>;
    created_by_username: string; created_at: CreatedAt;
  };
  asset_contracts: {
    id: string; kind: Generated<string>; title: string; contract_number: Nullable<string>; supplier: Nullable<string>; starts_on: NullableTimestamp;
    ends_on: NullableTimestamp; notice_days: Nullable<number>; cost: ColumnType<string | null, string | number | null | undefined, string | number | null>;
    cost_interval: Generated<string>; currency: Nullable<string>; notes_enc: Nullable<Buffer>; reminded_for: NullableTimestamp;
    archived: ColumnType<boolean, boolean | undefined, boolean>; created_at: CreatedAt; updated_at: UpdatedAt;
  };
  asset_contract_devices: { contract_id: string; device_id: string };
  inventory_audits: {
    id: string; title: string; location_id: Nullable<string>; category_id: Nullable<string>; status: Generated<string>;
    created_by_user_id: Nullable<string>; created_by_username: string; created_at: CreatedAt; closed_at: NullableTimestamp; closed_by_username: Nullable<string>;
  };
  inventory_audit_items: {
    id: string; audit_id: string; device_id: Nullable<string>; scanned_code: Nullable<string>; expected: ColumnType<boolean, boolean | undefined, boolean>;
    expected_location_id: Nullable<string>; found_at: NullableTimestamp; found_by_username: Nullable<string>; found_location_id: Nullable<string>;
    asset_condition: Nullable<string>; note: Nullable<string>;
  };
  label_templates: {
    id: string; name: string; kind: Generated<string>; design_json: string; version: Generated<number>;
    is_default: ColumnType<boolean, boolean | undefined, boolean>; archived: ColumnType<boolean, boolean | undefined, boolean>;
    updated_by_username: Nullable<string>; created_at: CreatedAt; updated_at: UpdatedAt;
  };
  label_template_versions: { id: string; template_id: string; version: number; design_json: string; created_by_username: Nullable<string>; created_at: CreatedAt };
  label_print_jobs: {
    id: string; template_id: Nullable<string>; template_name: string; template_version: number; target_type: string; item_count: number;
    output: string; items_json: Nullable<string>; printed_by_user_id: Nullable<string>; printed_by_username: string; created_at: CreatedAt;
  };
  label_printers: { id: string; name: string; language: string; dpi: number; host: string; port: number; created_at: CreatedAt };
  ticket_devices: { ticket_id: string; device_id: string; linked_by_user_id: Nullable<string>; created_at: CreatedAt };
  location_plan_images: { location_id: string; mime_type: string; data: Buffer; updated_at: UpdatedAt };
  asset_icons: { id: string; name: string; mime_type: string; data: Buffer; created_at: CreatedAt };
  location_plan_items: {
    id: string; location_id: string; kind: string; label: Nullable<string>; icon: Nullable<string>;
    x: ColumnType<string, string | number, string | number>; y: ColumnType<string, string | number, string | number>;
    w: ColumnType<string, string | number, string | number>; h: ColumnType<string, string | number, string | number>;
    rotation: Generated<number>; created_at: CreatedAt;
  };
  webhooks: {
    id: string; name: string; kind: Generated<string>; url_enc: Buffer; url_hint: Generated<string>; secret_enc: Nullable<Buffer>; events_json: string;
    min_priority: Nullable<string>; include_details: ColumnType<boolean, boolean | undefined, boolean>; language: Generated<string>; allow_internal: ColumnType<boolean, boolean | undefined, boolean>;
    daily_hour: Nullable<number>; daily_sent_for: NullableTimestamp; active: ColumnType<boolean, boolean | undefined, boolean>;
    last_sent_at: NullableTimestamp; last_status: Nullable<number>; last_error: Nullable<string>; failures: Generated<number>;
    created_by_username: string; created_at: CreatedAt; updated_at: UpdatedAt;
  };
  webhook_deliveries: {
    id: string; webhook_id: string; event: string; payload_json: string; attempts: Generated<number>; next_attempt_at: ColumnType<Date, Date | string, Date | string>;
    delivered_at: NullableTimestamp; failed_at: NullableTimestamp; status_code: Nullable<number>; error: Nullable<string>; created_at: CreatedAt;
  };
  // Modul Zufriedenheitsumfrage.
  ticket_feedback: { id: string; ticket_id: string; user_id: Nullable<string>; rating: number; comment_enc: Nullable<Buffer>; created_at: CreatedAt };
  // Modul Ankuendigungen.
  announcements: {
    id: string; title: string; body: string; level: Generated<string>; audience: Generated<string>; location_id: Nullable<string>;
    starts_at: NullableTimestamp; ends_at: NullableTimestamp; created_by_user_id: Nullable<string>; created_by_username: string;
    created_at: CreatedAt; updated_at: UpdatedAt;
  };
  // Modul PassLink (nur Chiffretext, siehe schema.ts).
  secrets: {
    id: string; ciphertext: string; iv: string; salt: string; auth_hash: Nullable<string>; failed_attempts: Generated<number>;
    access_hash: Nullable<string>; burn_after_reading: ColumnType<boolean, boolean | undefined, boolean>;
    expiry: string; expires_at: ColumnType<Date, Date | string, Date | string>; created_by_user_id: Nullable<string>; created_at: CreatedAt;
  };
  // Wissensdatenbank-Loesungen, die einem Ticket zugeordnet sind (Migration 0060).
  ticket_kb_links: { ticket_id: string; article_id: string; linked_by_user_id: Nullable<string>; created_at: CreatedAt };
  login_failure_sources: LoginFailureSourcesTable;
  sessions: SessionsTable;
  mobile_devices: MobileDevicesTable;
  mobile_push_endpoints: MobilePushEndpointsTable;
  push_vapid_keys: PushVapidKeysTable;
  jobs: JobsTable;
  job_dead_letter: JobDeadLetterTable;
  rate_limit_counters: RateLimitCountersTable;
  app_settings: AppSettingsTable;
  categories: CategoriesTable;

  // Normalisiert
  tickets: TicketsTable;
  ticket_messages: TicketMessagesTable;
  counters: CountersTable;
  ticket_notes: TicketNotesTable;
  ticket_todos: TicketTodosTable;
  ticket_participants: TicketParticipantsTable;
  ticket_approvals: TicketApprovalsTable;
  ticket_relations: TicketRelationsTable;
  ticket_time_entries: TicketTimeEntriesTable;
  user_preferences: UserPreferencesTable;
  user_passkeys: { id: string; user_id: string; public_key: Buffer; counter: number; label: string; transports_json: string; created_at: CreatedAt };
  mfa_flows: { token_hash: string; user_id: string; purpose: string; state_json: string; expires_at: ColumnType<Date, Date, never> };
  mfa_devices: { token_hash: string; user_id: string; verified_at: ColumnType<Date, Date, Date> };
  mfa_recovery_codes: { user_id: string; code_hash: string };
  ticket_work_timers: TicketWorkTimersTable;
  idempotency_keys: IdempotencyKeysTable;
  attachments: AttachmentsTable;
  kb_article_attachments: KbArticleAttachmentsTable;
  ticket_audit_log: TicketAuditLogTable;
  account_requests: AccountRequestsTable;
  notifications: NotificationsTable;
  list_views: ListViewsTable;
  global_audit_log: GlobalAuditLogTable;
  user_absences: UserAbsencesTable;
  text_blocks: TextBlocksTable;
  kb_articles: KbArticlesTable;
  kb_categories: KbCategoriesTable;
  kb_article_categories: KbArticleCategoriesTable;
  recurring_ticket_rules: RecurringTicketRulesTable;
}
