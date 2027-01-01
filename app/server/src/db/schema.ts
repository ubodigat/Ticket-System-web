/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Das vollstaendige Datenbankschema an einer Stelle -- es gibt keine Migrationsdateien.
// db/schemaSync.ts gleicht eine Datenbank damit ab: fehlende Tabellen, Spalten, Indizes und
// Fremdschluessel werden angelegt, Spalten nur verlustfrei erweitert. Geloescht werden nur die unten genannten Reste entfernter Funktionen.
// Eine Aenderung am Schema ist eine Aenderung an dieser Datei; der naechste Installer- oder
// Update-Lauf bringt jede bestehende Datenbank auf diesen Stand, ohne vorhandene Daten anzutasten.

export type ReferentialAction = 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION';

export interface IndexDefinition {
  readonly name: string;
  readonly columns: readonly string[];
  readonly unique?: boolean;
}

export interface ForeignKeyDefinition {
  readonly columns: readonly string[];
  readonly references: string;
  readonly referencedColumns: readonly string[];
  readonly onDelete?: ReferentialAction;
  readonly onUpdate?: ReferentialAction;
}

export interface TableDefinition {
  readonly name: string;
  // [Spaltenname, SQL-Definition ohne Namen]
  readonly columns: readonly (readonly [string, string])[];
  readonly primaryKey: readonly string[];
  readonly indexes?: readonly IndexDefinition[];
  readonly foreignKeys?: readonly ForeignKeyDefinition[];
}

// Pflichtzeilen, die jede Installation braucht (idempotent per INSERT IGNORE).
export const SEED_ROWS: readonly { readonly table: string; readonly values: Readonly<Record<string, string | number>> }[] = [
  { table: 'app_settings', values: { id: 1, company_name: '', portal_name: '' } }
];

// Reste entfernter Funktionen, die beim Abgleich wirklich geloescht werden: Verwaltungstabellen sowie Daten und
// Zugangsdaten der frueheren Outlook-Anbindung (Zugriffsschluessel sollen nicht ungenutzt liegen bleiben).
export const OBSOLETE_TABLES: readonly string[] = ['kysely_migration', 'kysely_migration_lock', 'encryption_checkpoints', 'ticket_calendar_events'];
export const OBSOLETE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  app_settings: ['outlook_client_secret_enc'],
  users: ['outlook_refresh_token_enc', 'outlook_account_email', 'outlook_connected_at']
};

export const TABLES: readonly TableDefinition[] = [
  {
    name: 'account_requests',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varbinary(1024) NOT NULL'],
      ['email', 'varbinary(1024) NOT NULL'],
      ['company', 'varbinary(2048) DEFAULT NULL'],
      ['reason', 'mediumblob DEFAULT NULL'],
      ['status', 'varchar(32) NOT NULL DEFAULT \'pending\''],
      ['reviewed_by_user_id', 'char(36) DEFAULT NULL'],
      ['installation_id', 'char(36) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'admin_todo_members',
    columns: [
      ['todo_id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['hidden', 'tinyint(1) NOT NULL DEFAULT 0']
    ],
    primaryKey: ['todo_id', 'user_id'],
    indexes: [
      { name: 'admin_todo_member_user_idx', columns: ['user_id', 'hidden'] }
    ],
    foreignKeys: [
      { columns: ['todo_id'], references: 'admin_todos', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'admin_todos',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['due_at', 'datetime DEFAULT NULL'],
      ['done', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['done_at', 'timestamp NULL DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'created_by_user_id', columns: ['created_by_user_id'] }
    ],
    foreignKeys: [
      { columns: ['created_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    name: 'app_settings',
    columns: [
      ['id', 'int(11) NOT NULL'],
      ['company_name', 'varchar(255) NOT NULL DEFAULT \'\''],
      ['portal_name', 'varchar(255) NOT NULL DEFAULT \'\''],
      ['setup_completed_at', 'timestamp NULL DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['config_json', 'mediumtext DEFAULT NULL'],
      ['smtp_host', 'varchar(255) DEFAULT NULL'],
      ['smtp_port', 'int(11) DEFAULT NULL'],
      ['smtp_secure', 'tinyint(1) DEFAULT NULL'],
      ['smtp_user', 'varchar(255) DEFAULT NULL'],
      ['smtp_password_enc', 'varbinary(1024) DEFAULT NULL'],
      ['smtp_from', 'varchar(255) DEFAULT NULL'],
      ['smtp_from_name', 'varchar(255) DEFAULT NULL'],
      ['ldap_enabled', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['ldap_url', 'varchar(255) DEFAULT NULL'],
      ['ldap_bind_dn', 'varchar(255) DEFAULT NULL'],
      ['ldap_bind_password_enc', 'varbinary(1024) DEFAULT NULL'],
      ['ldap_base_dn', 'varchar(255) DEFAULT NULL'],
      ['ldap_user_filter', 'varchar(255) DEFAULT NULL'],
      // Stammzertifikat der eigenen Zertifizierungsstelle (PEM, nicht geheim) fuer LDAPS und StartTLS.
      ['ldap_ca_pem', 'text DEFAULT NULL'],
      ['mail_secrets_enc', 'mediumblob DEFAULT NULL'],
      ['audit_forward_json', 'text DEFAULT NULL'],
      ['audit_forward_cursor', 'varchar(64) DEFAULT NULL'],
      // Monitoring-Anzeige ohne Anmeldung (Wandbildschirm): nur der SHA-256 des Freigabeschluessels.
      ['monitoring_token_hash', 'char(64) DEFAULT NULL']
    ],
    primaryKey: ['id']
  },
  {
    name: 'attachments',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) DEFAULT NULL'],
      ['message_id', 'char(36) DEFAULT NULL'],
      ['note_id', 'char(36) DEFAULT NULL'],
      ['uploaded_by_user_id', 'char(36) DEFAULT NULL'],
      ['uploaded_by_username', 'varchar(64) NOT NULL'],
      ['filename', 'varbinary(1024) NOT NULL'],
      ['mime_type', 'varchar(255) NOT NULL'],
      ['size_bytes', 'int(11) NOT NULL'],
      ['data_b64', 'longblob NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_id', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'categories',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['auto_assign_group_id', 'char(36) DEFAULT NULL'],
      ['custom_fields_json', 'text DEFAULT NULL'],
      ['locked', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      // Kachel in der Themenleiste des Benutzer-Dashboards ("Wie koennen wir helfen?").
      ['show_in_portal', 'tinyint(1) NOT NULL DEFAULT 1'],
      // Schnelle Tipps (F&A) vor dem Ticketformular, siehe domain/categoryFaq.ts.
      ['faq_json', 'mediumtext DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'name', columns: ['name'], unique: true }
    ]
  },
  {
    name: 'crypto_jobs',
    columns: [
      ['job_key', 'varchar(191) NOT NULL'],
      ['last_id', 'varchar(255) DEFAULT NULL'],
      ['processed', 'int(11) NOT NULL DEFAULT 0'],
      ['failed', 'int(11) NOT NULL DEFAULT 0'],
      ['target_version', 'int(11) NOT NULL DEFAULT 0'],
      ['done_at', 'timestamp NULL DEFAULT NULL'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp()']
    ],
    primaryKey: ['job_key']
  },
  {
    name: 'data_encryption_keys',
    columns: [
      ['id', 'int(11) NOT NULL AUTO_INCREMENT'],
      ['purpose', 'varchar(128) NOT NULL'],
      ['key_version', 'int(11) NOT NULL'],
      ['wrapped_dek', 'varbinary(255) NOT NULL'],
      ['active', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['kek_version', 'int(11) NOT NULL DEFAULT 1'],
      ['wrap_format', 'tinyint(4) NOT NULL DEFAULT 0']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_dek_purpose_version', columns: ['purpose', 'key_version'], unique: true }
    ]
  },
  {
    name: 'file_upload_chunks',
    columns: [
      ['upload_id', 'char(36) NOT NULL'],
      ['part', 'int(11) NOT NULL'],
      ['data_enc', 'longblob NOT NULL']
    ],
    primaryKey: ['upload_id', 'part'],
    foreignKeys: [
      { columns: ['upload_id'], references: 'file_uploads', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'file_uploads',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['owner_user_id', 'char(36) DEFAULT NULL'],
      ['ticket_id', 'char(36) DEFAULT NULL'],
      ['article_id', 'char(36) DEFAULT NULL'],
      ['filename', 'blob NOT NULL'],
      ['mime_type', 'varchar(255) NOT NULL'],
      ['size_bytes', 'int(11) NOT NULL'],
      ['received_bytes', 'int(11) NOT NULL DEFAULT 0'],
      ['completed', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['message_id', 'char(36) DEFAULT NULL'],
      ['note_id', 'char(36) DEFAULT NULL'],
      // Uploads ohne Ticket/Artikel, z. B. 'company_logo' (domain/companyLogo.ts).
      ['purpose', 'varchar(32) DEFAULT NULL'],
      // Datei am Geraet (Asset-Verwaltung, device_files).
      ['device_id', 'char(36) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_id', columns: ['ticket_id'] },
      { name: 'article_id', columns: ['article_id'] },
      { name: 'file_uploads_purpose', columns: ['purpose'] },
      { name: 'file_uploads_owner_created', columns: ['owner_user_id', 'created_at'] },
      { name: 'file_uploads_device', columns: ['device_id'] }
    ],
    foreignKeys: [
      { columns: ['owner_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['article_id'], references: 'kb_articles', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'global_audit_log',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['actor_user_id', 'char(36) DEFAULT NULL'],
      ['actor_username', 'varchar(64) NOT NULL'],
      ['action', 'varchar(128) NOT NULL'],
      ['target_type', 'varchar(64) DEFAULT NULL'],
      ['target_id', 'varchar(128) DEFAULT NULL'],
      ['detail_json', 'text DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_global_audit_log_created', columns: ['created_at', 'id'] }
    ]
  },
  {
    name: 'groups',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['is_default', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['parent_id', 'char(36) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'fk_groups_parent', columns: ['parent_id'] }
    ],
    foreignKeys: [
      { columns: ['parent_id'], references: 'groups', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    name: 'installations',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'job_dead_letter',
    columns: [
      ['id', 'int(11) NOT NULL AUTO_INCREMENT'],
      ['job_id', 'int(11) NOT NULL'],
      ['type', 'varchar(64) NOT NULL'],
      ['payload_json', 'longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`payload_json`))'],
      ['last_error', 'text NOT NULL'],
      ['attempts', 'int(11) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'jobs',
    columns: [
      ['id', 'int(11) NOT NULL AUTO_INCREMENT'],
      ['type', 'varchar(64) NOT NULL'],
      ['payload_json', 'longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`payload_json`))'],
      ['status', 'varchar(16) NOT NULL DEFAULT \'queued\''],
      ['attempts', 'int(11) NOT NULL DEFAULT 0'],
      ['max_attempts', 'int(11) NOT NULL DEFAULT 5'],
      ['idempotency_key', 'varchar(255) NOT NULL'],
      ['run_after', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['locked_by', 'varchar(64) DEFAULT NULL'],
      ['locked_at', 'timestamp NULL DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idempotency_key', columns: ['idempotency_key'], unique: true },
      { name: 'idx_jobs_status_run_after', columns: ['status', 'run_after'] }
    ]
  },
  {
    name: 'kb_article_attachments',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['kb_article_id', 'char(36) NOT NULL'],
      ['uploaded_by_user_id', 'char(36) DEFAULT NULL'],
      ['uploaded_by_username', 'varchar(64) NOT NULL'],
      ['filename', 'varbinary(1024) NOT NULL'],
      ['mime_type', 'varchar(255) NOT NULL'],
      ['size_bytes', 'int(11) NOT NULL'],
      ['data_b64', 'longblob NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'kb_article_attachments_article_idx', columns: ['kb_article_id'] }
    ],
    foreignKeys: [
      { columns: ['kb_article_id'], references: 'kb_articles', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'kb_articles',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['title', 'varbinary(1024) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['source_ticket_id', 'char(36) DEFAULT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['category', 'varchar(128) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_kb_articles_category', columns: ['category'] }
    ]
  },
  {
    name: 'kb_categories',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'name', columns: ['name'], unique: true }
    ]
  },
  {
    // Mehrere Kategorien je Wissensartikel (Ticket- oder Wissensdatenbank-Kategorie, per Name).
    // kb_articles.category haelt weiterhin die erste davon (Sortierung/aeltere Artikel).
    name: 'kb_article_categories',
    columns: [
      ['article_id', 'char(36) NOT NULL'],
      ['category', 'varchar(128) NOT NULL'],
      ['position', 'smallint(6) NOT NULL DEFAULT 0']
    ],
    primaryKey: ['article_id', 'category'],
    indexes: [
      { name: 'idx_kb_article_categories_category', columns: ['category'] }
    ],
    foreignKeys: [
      { columns: ['article_id'], references: 'kb_articles', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'key_rotation_log',
    columns: [
      ['id', 'int(11) NOT NULL AUTO_INCREMENT'],
      ['purpose', 'varchar(128) NOT NULL'],
      ['old_key_version', 'int(11) DEFAULT NULL'],
      ['new_key_version', 'int(11) NOT NULL'],
      ['reason', 'varchar(255) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'list_views',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(255) NOT NULL'],
      ['owner_user_id', 'char(36) NOT NULL'],
      ['filters_json', 'text NOT NULL'],
      ['is_shared', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'login_failure_sources',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['source_prefix', 'varchar(64) NOT NULL'],
      ['failure_count', 'int(11) NOT NULL DEFAULT 0'],
      ['locked_until', 'timestamp NULL DEFAULT NULL'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['user_id', 'source_prefix'],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'mfa_devices',
    columns: [
      ['token_hash', 'char(64) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['verified_at', 'datetime NOT NULL']
    ],
    primaryKey: ['token_hash'],
    indexes: [
      { name: 'user_id', columns: ['user_id'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'mfa_flows',
    columns: [
      ['token_hash', 'char(64) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['purpose', 'varchar(16) NOT NULL'],
      ['state_json', 'text NOT NULL'],
      ['expires_at', 'datetime NOT NULL']
    ],
    primaryKey: ['token_hash'],
    indexes: [
      { name: 'user_id', columns: ['user_id'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'mfa_recovery_codes',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['code_hash', 'char(64) NOT NULL']
    ],
    primaryKey: ['user_id', 'code_hash'],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'notifications',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['recipient_user_id', 'char(36) DEFAULT NULL'],
      ['recipient_username', 'varchar(64) NOT NULL'],
      ['type', 'varchar(64) NOT NULL'],
      ['ticket_id', 'char(36) DEFAULT NULL'],
      ['ticket_number', 'varchar(32) DEFAULT NULL'],
      ['message', 'mediumblob DEFAULT NULL'],
      ['is_read', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['web_enabled', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['mobile_enabled', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'fk_notification_recipient', columns: ['recipient_user_id'] }
    ],
    foreignKeys: [
      { columns: ['recipient_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'rate_limit_counters',
    columns: [
      ['rate_key', 'varchar(255) NOT NULL'],
      ['window_start', 'timestamp NOT NULL'],
      ['count', 'int(11) NOT NULL DEFAULT 1']
    ],
    primaryKey: ['rate_key', 'window_start']
  },
  {
    name: 'recurring_admin_todos',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['created_by_user_id', 'char(36) NOT NULL'],
      ['recipient_ids_json', 'text NOT NULL'],
      ['interval_unit', 'varchar(10) NOT NULL'],
      ['interval_count', 'int(11) NOT NULL'],
      ['due_after_hours', 'int(11) DEFAULT NULL'],
      ['next_run_at', 'datetime NOT NULL'],
      ['active', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'created_by_user_id', columns: ['created_by_user_id'] },
      { name: 'recurring_admin_todos_due', columns: ['active', 'next_run_at'] }
    ],
    foreignKeys: [
      { columns: ['created_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'recurring_ticket_rules',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['title', 'varbinary(2048) DEFAULT NULL'],
      ['description', 'mediumblob DEFAULT NULL'],
      ['category', 'varchar(128) DEFAULT NULL'],
      ['priority', 'varchar(32) NOT NULL DEFAULT \'Normal\''],
      ['interval_unit', 'varchar(16) NOT NULL'],
      ['interval_count', 'int(11) NOT NULL DEFAULT 1'],
      ['next_run_at', 'timestamp NOT NULL'],
      ['active', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'schema_state',
    columns: [
      ['id', 'int(11) NOT NULL'],
      ['fingerprint', 'char(64) NOT NULL'],
      ['applied_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'sessions',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['user_agent', 'varchar(512) DEFAULT NULL'],
      ['ip_address', 'varchar(64) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['expires_at', 'timestamp NOT NULL'],
      ['revoked_at', 'timestamp NULL DEFAULT NULL'],
      ['last_seen_at', 'timestamp NULL DEFAULT NULL'],
      // Gesetzt, wenn die Sitzung an einen registrierten Geraeteschluessel der Mobil-App gebunden ist (mobile_devices).
      ['mobile_device_id', 'char(36) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_sessions_active', columns: ['revoked_at', 'expires_at', 'user_id'] },
      { name: 'idx_sessions_mobile_device', columns: ['mobile_device_id'] }
    ]
  },
  {
    // Geraetegebundene Mobil-Sitzungen (http/routes/mobile.ts): oeffentlicher P-256-Schluessel aus Android Keystore bzw.
    // iOS Secure Enclave. Der private Schluessel verlaesst das Geraet nie; eine neue Sitzung gibt es nur gegen eine
    // Signatur ueber eine einmalige Server-Challenge. Passwort-/MFA-Reset, Sperre und Abmelden widerrufen das Geraet.
    name: 'mobile_devices',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['public_key', 'varbinary(200) NOT NULL'],
      ['key_thumbprint', 'char(64) NOT NULL'],
      ['platform', 'varchar(16) NOT NULL'],
      ['label', 'varchar(100) NOT NULL'],
      ['credential_version', 'char(64) NOT NULL'],
      // Security-Audit R-51: Anmeldelage beim Binden. Wird 2FA spaeter Pflicht oder das Konto befoerdert, darf ein ohne
      // zweiten Faktor gebundenes Geraet nicht weiter verlaengern; LDAP-Konten fragt die Verlaengerung im Verzeichnis nach.
      ['registered_with_mfa', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['auth_source', "varchar(8) NOT NULL DEFAULT 'local'"],
      ['challenge_hash', 'char(64) DEFAULT NULL'],
      ['challenge_expires_at', 'datetime DEFAULT NULL'],
      ['created_at', 'datetime NOT NULL DEFAULT current_timestamp()'],
      ['last_renewed_at', 'datetime NOT NULL DEFAULT current_timestamp()'],
      ['revoked_at', 'datetime DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'mobile_devices_thumbprint', columns: ['key_thumbprint'], unique: true },
      { name: 'mobile_devices_user', columns: ['user_id', 'revoked_at'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Web-Push-Abonnement (RFC 8030/8291, z. B. UnifiedPush) je Geraet. Endpunkt und Schluessel verschluesselt; der
    // Server schickt nur ein inhaltsleeres Wecksignal, die App laedt Inhalte danach angemeldet nach.
    name: 'mobile_push_endpoints',
    columns: [
      ['device_id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['subscription_enc', 'blob NOT NULL'],
      ['created_at', 'datetime NOT NULL DEFAULT current_timestamp()'],
      ['last_success_at', 'datetime DEFAULT NULL'],
      ['failure_count', 'int NOT NULL DEFAULT 0']
    ],
    primaryKey: ['device_id'],
    indexes: [{ name: 'mobile_push_user', columns: ['user_id'] }],
    foreignKeys: [
      { columns: ['device_id'], references: 'mobile_devices', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // VAPID-Schluesselpaar des Servers (RFC 8292); privater Teil verschluesselt.
    name: 'push_vapid_keys',
    columns: [
      ['id', 'tinyint NOT NULL'],
      ['public_key', 'varbinary(65) NOT NULL'],
      ['private_key_enc', 'blob NOT NULL'],
      ['created_at', 'datetime NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'text_blocks',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['title', 'varchar(255) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    name: 'ticket_approvals',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['requested_by_user_id', 'char(36) DEFAULT NULL'],
      ['requested_by_username', 'varchar(255) DEFAULT NULL'],
      ['approver_user_id', 'char(36) DEFAULT NULL'],
      ['approver_username', 'varchar(255) DEFAULT NULL'],
      ['request_text_enc', 'mediumblob DEFAULT NULL'],
      ['status', 'varchar(16) NOT NULL DEFAULT \'pending\''],
      ['decided_by_user_id', 'char(36) DEFAULT NULL'],
      ['decided_by_username', 'varchar(255) DEFAULT NULL'],
      ['decision_text_enc', 'mediumblob DEFAULT NULL'],
      ['requested_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['decided_at', 'datetime DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_ticket_approvals_ticket', columns: ['ticket_id', 'requested_at'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_audit_log',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['actor_user_id', 'char(36) DEFAULT NULL'],
      ['actor_username', 'varchar(64) NOT NULL'],
      ['action', 'varchar(128) NOT NULL'],
      ['field', 'varchar(64) DEFAULT NULL'],
      ['old_value', 'text DEFAULT NULL'],
      ['new_value', 'text DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_id', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_kb_links',
    columns: [
      ['ticket_id', 'char(36) NOT NULL'],
      ['article_id', 'char(36) NOT NULL'],
      ['linked_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['ticket_id', 'article_id'],
    indexes: [
      { name: 'idx_ticket_kb_links_article', columns: ['article_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['article_id'], references: 'kb_articles', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_messages',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['sender_user_id', 'char(36) DEFAULT NULL'],
      ['sender_username', 'varchar(64) NOT NULL'],
      ['sender_name', 'varchar(255) NOT NULL'],
      ['sender_role', 'varchar(16) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['content_html', 'mediumblob DEFAULT NULL'],
      ['has_attachments', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['edited_at', 'timestamp NULL DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_id', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_notes',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['author_user_id', 'char(36) DEFAULT NULL'],
      ['author_username', 'varchar(64) NOT NULL'],
      ['author_name', 'varchar(255) NOT NULL'],
      ['stream', 'varchar(32) NOT NULL'],
      ['note_type', 'varchar(64) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['is_pinned', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['is_resolution', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['has_attachments', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['edited_at', 'timestamp NULL DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_id', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_participants',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['username', 'varchar(64) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_ticket_participants_unique', columns: ['ticket_id', 'user_id'], unique: true },
      { name: 'idx_ticket_participants_ticket', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_relations',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['related_ticket_id', 'char(36) NOT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_ticket_relations_unique', columns: ['ticket_id', 'related_ticket_id'], unique: true },
      { name: 'idx_ticket_relations_ticket', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_time_entries',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) DEFAULT NULL'],
      ['username', 'varchar(64) NOT NULL'],
      ['minutes', 'int(11) NOT NULL'],
      ['note', 'varchar(512) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['note_enc', 'mediumblob DEFAULT NULL'],
      ['started_at', 'datetime DEFAULT NULL'],
      ['ended_at', 'datetime DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_id', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_todos',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['content', 'mediumblob NOT NULL'],
      ['assignee_user_id', 'char(36) DEFAULT NULL'],
      ['assignee_username', 'varchar(64) DEFAULT NULL'],
      ['done', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['done_at', 'timestamp NULL DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_ticket_todos_ticket', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'ticket_work_timers',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) DEFAULT NULL'],
      ['todo_id', 'char(36) DEFAULT NULL'],
      ['started_at', 'datetime NOT NULL'],
      ['stopped_at', 'datetime DEFAULT NULL'],
      // Pause: laufende Pause seit paused_at; paused_ms = Summe abgeschlossener Pausen (zaehlt nicht als Arbeitszeit).
      ['paused_at', 'datetime DEFAULT NULL'],
      ['paused_ms', 'int NOT NULL DEFAULT 0'],
      // Steigt mit jeder Aenderung; Geraete senden sie als If-Match und bekommen 412 statt auf veraltetem Stand zu handeln.
      ['revision', 'int NOT NULL DEFAULT 1']
    ],
    primaryKey: ['user_id'],
    indexes: [
      { name: 'id', columns: ['id'], unique: true },
      { name: 'ticket_id', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'] },
      { columns: ['todo_id'], references: 'admin_todos', referencedColumns: ['id'] }
    ]
  },
  {
    name: 'admin_todo_time_entries',
    columns: [
      ['id', 'char(36) NOT NULL'], ['todo_id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) DEFAULT NULL'], ['username', 'varchar(64) NOT NULL'],
      ['minutes', 'int NOT NULL'], ['note_enc', 'mediumblob DEFAULT NULL'],
      ['created_at', 'datetime NOT NULL DEFAULT current_timestamp()'],
      ['started_at', 'datetime DEFAULT NULL'], ['ended_at', 'datetime DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [{ name: 'todo_time_idx', columns: ['todo_id', 'created_at'] }],
    foreignKeys: [
      { columns: ['todo_id'], references: 'admin_todos', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    name: 'tickets',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_number', 'varchar(32) NOT NULL'],
      ['title', 'varbinary(1024) NOT NULL'],
      ['description', 'mediumblob NOT NULL'],
      ['status', 'varchar(64) NOT NULL DEFAULT \'Neu\''],
      ['priority', 'varchar(32) NOT NULL DEFAULT \'Normal\''],
      ['category', 'varchar(128) DEFAULT NULL'],
      ['type', 'varchar(32) NOT NULL DEFAULT \'ticket\''],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_by_username', 'varchar(64) NOT NULL'],
      ['assigned_to_user_id', 'char(36) DEFAULT NULL'],
      ['assigned_to_username', 'varchar(64) DEFAULT NULL'],
      ['assigned_group_id', 'char(36) DEFAULT NULL'],
      ['sla_due_at', 'datetime DEFAULT NULL'],
      // Geschaeftszeit in Millisekunden, die das Ticket auf eine Antwort gewartet hat (verlaengert die Frist).
      ['sla_paused_ms', 'bigint(20) NOT NULL DEFAULT 0'],
      // Erste Antwort des Supports -- einmal festgehalten statt bei jeder Auswertung gesucht.
      ['first_response_at', 'datetime DEFAULT NULL'],
      ['custom_due_at', 'datetime DEFAULT NULL'],
      ['archived_at', 'datetime DEFAULT NULL'],
      ['closed_at', 'datetime DEFAULT NULL'],
      ['approval_status', 'varchar(32) DEFAULT NULL'],
      ['approval_requested_by', 'varchar(64) DEFAULT NULL'],
      ['approval_text', 'mediumblob DEFAULT NULL'],
      ['approval_reviewer_id', 'char(36) DEFAULT NULL'],
      ['incident_id', 'char(36) DEFAULT NULL'],
      ['custom_fields_json', 'mediumblob DEFAULT NULL'],
      ['installation_id', 'char(36) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['incident_notice', 'varbinary(2048) DEFAULT NULL'],
      ['filed_by_user_id', 'char(36) DEFAULT NULL'],
      ['filed_by_username', 'varchar(64) DEFAULT NULL'],
      ['waiting_since', 'timestamp NULL DEFAULT NULL'],
      ['waiting_message', 'mediumblob DEFAULT NULL'],
      ['waiting_reminder_sent', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['merged_into_ticket_id', 'char(36) DEFAULT NULL'],
      ['archived_author_ack', 'tinyint(1) NOT NULL DEFAULT 0'],
      // Angaben der anfragenden Person (1..3): wer betroffen ist und wie dringend es ist.
      ['impact', 'tinyint(1) DEFAULT NULL'],
      ['urgency', 'tinyint(1) DEFAULT NULL'],
      // Aufbewahrung (domain/retention.ts): Loeschsperre und Zeitpunkt der Anonymisierung.
      ['retention_hold', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['anonymized_at', 'datetime DEFAULT NULL'],
      // Standort, fuer den das Ticket gilt (Systemeinstellungen > Standorte, Tabelle locations).
      ['location_id', 'char(36) DEFAULT NULL'],
      // Webhooks (domain/webhooks.ts): Frist, fuer die die Ueberschreitung schon gemeldet wurde.
      ['sla_alerted_for', 'datetime DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'ticket_number', columns: ['ticket_number'], unique: true },
      // Listen (neueste zuerst bzw. Archiv), Auswertung nach Zeitraum, Sichtbarkeit und Loeschfristen.
      { name: 'idx_tickets_list', columns: ['archived_at', 'created_at', 'id'] },
      { name: 'idx_tickets_priority_list', columns: ['archived_at', 'priority', 'created_at', 'id'] },
      { name: 'idx_tickets_category_list', columns: ['archived_at', 'category', 'created_at', 'id'] },
      { name: 'idx_tickets_location_list', columns: ['location_id', 'archived_at', 'created_at', 'id'] },
      { name: 'idx_tickets_created', columns: ['created_at'] },
      { name: 'idx_tickets_closed', columns: ['closed_at'] },
      { name: 'idx_tickets_author', columns: ['created_by_user_id', 'created_at'] },
      { name: 'idx_tickets_assignee', columns: ['assigned_to_user_id'] },
      { name: 'idx_tickets_group', columns: ['assigned_group_id'] },
      { name: 'idx_tickets_incident', columns: ['incident_id'] },
      { name: 'idx_tickets_location', columns: ['location_id'] }
    ],
    foreignKeys: [
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Fortlaufende Nummern. Vergeben wird nur in einer Transaktion (domain/ticketCounter.ts).
    name: 'counters',
    columns: [
      ['name', 'varchar(64) NOT NULL'],
      ['value', 'bigint(20) unsigned NOT NULL DEFAULT 0']
    ],
    primaryKey: ['name']
  },
  {
    name: 'user_absences',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['active', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['from_at', 'timestamp NULL DEFAULT NULL'],
      ['until_at', 'timestamp NULL DEFAULT NULL'],
      ['substitute_user_id', 'char(36) DEFAULT NULL'],
      ['visible', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['ended_at', 'timestamp NULL DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_user_absences_user_active', columns: ['user_id', 'active'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'user_groups',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['group_id', 'char(36) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['user_id', 'group_id'],
    indexes: [
      { name: 'idx_user_groups_group', columns: ['group_id'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['group_id'], references: 'groups', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Standorte (Systemeinstellungen > Standorte). Eine Person kann mehreren Standorten angehoeren
    // (user_locations); bei mehreren waehlt sie beim Anlegen eines Tickets den passenden aus. Standorte bilden
    // einen Baum (Standort > Gebaeude > Etage > Raum > Lager > Regal); Geraete stehen an jedem Knoten.
    name: 'locations',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['address', 'varchar(255) DEFAULT NULL'],
      ['archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['parent_id', 'char(36) DEFAULT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'site\''],
      ['code', 'varchar(64) DEFAULT NULL'],
      // Raumplan (domain/floorPlans.ts): Groesse des eigenen Plans und Lage als Flaeche im Plan des uebergeordneten Standorts.
      ['plan_width', 'int(11) DEFAULT NULL'],
      ['plan_height', 'int(11) DEFAULT NULL'],
      ['plan_x', 'decimal(8,2) DEFAULT NULL'],
      ['plan_y', 'decimal(8,2) DEFAULT NULL'],
      ['plan_w', 'decimal(8,2) DEFAULT NULL'],
      ['plan_h', 'decimal(8,2) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_locations_parent_name', columns: ['parent_id', 'name'], unique: true },
      { name: 'idx_locations_code', columns: ['code'] }
    ],
    foreignKeys: [
      { columns: ['parent_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    name: 'user_locations',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['location_id', 'char(36) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['user_id', 'location_id'],
    indexes: [
      { name: 'idx_user_locations_location', columns: ['location_id'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Asset-Verwaltung: Organisationseinheiten (Unternehmen > Abteilung > Team), unabhaengig von den Standorten,
    // weil sich eine Abteilung ueber mehrere Standorte erstrecken kann.
    name: 'org_units',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['parent_id', 'char(36) DEFAULT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'department\''],
      ['cost_center', 'varchar(64) DEFAULT NULL'],
      ['archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_org_units_parent_name', columns: ['parent_id', 'name'], unique: true }
    ],
    foreignKeys: [
      { columns: ['parent_id'], references: 'org_units', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Geraetekategorien mit frei definierbaren Feldern (fields_json, Pruefung in domain/devices.ts).
    name: 'asset_categories',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['icon', 'varchar(32) NOT NULL DEFAULT \'box\''],
      ['inventory_prefix', 'varchar(16) DEFAULT NULL'],
      ['fields_json', 'mediumtext DEFAULT NULL'],
      ['label_template_id', 'char(36) DEFAULT NULL'],
      ['sort_order', 'int(11) NOT NULL DEFAULT 0'],
      ['archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_asset_categories_name', columns: ['name'], unique: true }
    ]
  },
  {
    // Modul "Geraeteverwaltung" (inventar.html): Geraete und Betriebsmittel aller Art.
    name: 'devices',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['inventory_number', 'varchar(64) NOT NULL'],
      ['name', 'varchar(255) NOT NULL'],
      ['category_id', 'char(36) DEFAULT NULL'],
      ['manufacturer', 'varchar(128) DEFAULT NULL'],
      ['model', 'varchar(128) DEFAULT NULL'],
      ['serial_number', 'varchar(128) DEFAULT NULL'],
      ['status', 'varchar(32) NOT NULL DEFAULT \'in_stock\''],
      ['asset_condition', 'varchar(16) DEFAULT NULL'],
      ['location_id', 'char(36) DEFAULT NULL'],
      ['location_detail', 'varchar(128) DEFAULT NULL'],
      ['assigned_user_id', 'char(36) DEFAULT NULL'],
      ['org_unit_id', 'char(36) DEFAULT NULL'],
      ['cost_center', 'varchar(64) DEFAULT NULL'],
      ['supplier', 'varchar(128) DEFAULT NULL'],
      ['purchase_date', 'date DEFAULT NULL'],
      ['purchase_price', 'decimal(12,2) DEFAULT NULL'],
      ['currency', 'char(3) DEFAULT NULL'],
      ['warranty_until', 'date DEFAULT NULL'],
      ['warranty_reminded_for', 'date DEFAULT NULL'],
      ['parent_device_id', 'char(36) DEFAULT NULL'],
      ['custom_json', 'mediumtext DEFAULT NULL'],
      ['notes_enc', 'mediumblob DEFAULT NULL'],
      ['archived_at', 'datetime DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      // Lage im Raumplan als Anteil (0..1) der Flaeche seines Standorts; leer = automatisch angeordnet.
      ['plan_x', 'decimal(6,4) DEFAULT NULL'],
      ['plan_y', 'decimal(6,4) DEFAULT NULL'],
      // Eigenes Symbol des Geraets (domain/assetIcons.ts): Symbolname oder "img:<id>" aus asset_icons; leer = Symbol der Kategorie.
      ['icon', 'varchar(64) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_devices_inventory_number', columns: ['inventory_number'], unique: true },
      { name: 'idx_devices_user', columns: ['assigned_user_id'] },
      { name: 'idx_devices_location', columns: ['location_id'] },
      { name: 'idx_devices_serial', columns: ['serial_number'] },
      { name: 'idx_devices_category', columns: ['category_id'] },
      { name: 'idx_devices_status', columns: ['status'] },
      { name: 'idx_devices_org_unit', columns: ['org_unit_id'] },
      { name: 'idx_devices_parent', columns: ['parent_device_id'] },
      { name: 'idx_devices_archived', columns: ['archived_at'] },
      { name: 'idx_devices_warranty', columns: ['warranty_until'] }
    ],
    foreignKeys: [
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['assigned_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['category_id'], references: 'asset_categories', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['org_unit_id'], references: 'org_units', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['parent_device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Dateien am Geraet (Bilder, Rechnungen, Anleitungen, Pruefprotokolle). Inhalt wie bei Ticket-Anhaengen in
    // file_upload_chunks; data_b64 haelt nur das verschluesselte Verzeichnis der Teilstuecke.
    name: 'device_files',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['device_id', 'char(36) NOT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'other\''],
      ['uploaded_by_user_id', 'char(36) DEFAULT NULL'],
      ['uploaded_by_username', 'varchar(64) NOT NULL'],
      ['filename', 'varbinary(1024) NOT NULL'],
      ['mime_type', 'varchar(255) NOT NULL'],
      ['size_bytes', 'int(11) NOT NULL'],
      ['data_b64', 'longblob NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_device_files_device', columns: ['device_id'] }
    ],
    foreignKeys: [
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['uploaded_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Wiederkehrende Wartungen und Pruefungen je Geraet (Intervall in Monaten, Erinnerung vor Faelligkeit).
    name: 'asset_maintenance_plans',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['device_id', 'char(36) NOT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'maintenance\''],
      ['title', 'varchar(200) NOT NULL'],
      ['interval_months', 'int(11) NOT NULL'],
      ['next_due', 'date NOT NULL'],
      ['last_done', 'date DEFAULT NULL'],
      ['responsible_user_id', 'char(36) DEFAULT NULL'],
      ['reminder_days', 'int(11) NOT NULL DEFAULT 14'],
      ['reminded_for', 'date DEFAULT NULL'],
      ['checklist_json', 'text DEFAULT NULL'],
      ['active', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_asset_plans_device', columns: ['device_id'] },
      { name: 'idx_asset_plans_due', columns: ['active', 'next_due'] }
    ],
    foreignKeys: [
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['responsible_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Durchgefuehrte Wartungen, Pruefungen und Reparaturen (Pruefprotokoll mit Ergebnis, Checkliste und Kosten).
    name: 'asset_maintenance_records',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['device_id', 'char(36) NOT NULL'],
      ['plan_id', 'char(36) DEFAULT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'maintenance\''],
      ['title', 'varchar(200) NOT NULL'],
      ['performed_on', 'date NOT NULL'],
      ['result', 'varchar(16) NOT NULL DEFAULT \'done\''],
      ['cost', 'decimal(12,2) DEFAULT NULL'],
      ['performed_by', 'varchar(128) DEFAULT NULL'],
      ['checklist_json', 'text DEFAULT NULL'],
      ['notes_enc', 'mediumblob DEFAULT NULL'],
      ['ticket_id', 'char(36) DEFAULT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_by_username', 'varchar(64) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_asset_records_device', columns: ['device_id', 'performed_on'] },
      { name: 'idx_asset_records_plan', columns: ['plan_id'] },
      { name: 'idx_asset_records_ticket', columns: ['ticket_id'] }
    ],
    foreignKeys: [
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['plan_id'], references: 'asset_maintenance_plans', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['created_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Leasing-, Garantie-, Service-, Miet- und Lizenzvertraege mit Laufzeit, Kuendigungsfrist und Kosten.
    name: 'asset_contracts',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'service\''],
      ['title', 'varchar(200) NOT NULL'],
      ['contract_number', 'varchar(128) DEFAULT NULL'],
      ['supplier', 'varchar(128) DEFAULT NULL'],
      ['starts_on', 'date DEFAULT NULL'],
      ['ends_on', 'date DEFAULT NULL'],
      ['notice_days', 'int(11) DEFAULT NULL'],
      ['cost', 'decimal(12,2) DEFAULT NULL'],
      ['cost_interval', 'varchar(16) NOT NULL DEFAULT \'once\''],
      ['currency', 'char(3) DEFAULT NULL'],
      ['notes_enc', 'mediumblob DEFAULT NULL'],
      ['reminded_for', 'date DEFAULT NULL'],
      ['archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_asset_contracts_end', columns: ['archived', 'ends_on'] }
    ]
  },
  {
    name: 'asset_contract_devices',
    columns: [
      ['contract_id', 'char(36) NOT NULL'],
      ['device_id', 'char(36) NOT NULL']
    ],
    primaryKey: ['contract_id', 'device_id'],
    indexes: [
      { name: 'idx_asset_contract_devices_device', columns: ['device_id'] }
    ],
    foreignKeys: [
      { columns: ['contract_id'], references: 'asset_contracts', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Inventur: Soll-Bestand beim Start (expected = 1), erfasste Geraete (found_at) und unbekannte Codes.
    name: 'inventory_audits',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['title', 'varchar(200) NOT NULL'],
      ['location_id', 'char(36) DEFAULT NULL'],
      ['category_id', 'char(36) DEFAULT NULL'],
      ['status', 'varchar(16) NOT NULL DEFAULT \'open\''],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_by_username', 'varchar(64) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['closed_at', 'datetime DEFAULT NULL'],
      ['closed_by_username', 'varchar(64) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_inventory_audits_status', columns: ['status', 'created_at'] }
    ],
    foreignKeys: [
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['category_id'], references: 'asset_categories', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['created_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    name: 'inventory_audit_items',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['audit_id', 'char(36) NOT NULL'],
      ['device_id', 'char(36) DEFAULT NULL'],
      ['scanned_code', 'varchar(128) DEFAULT NULL'],
      ['expected', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['expected_location_id', 'char(36) DEFAULT NULL'],
      ['found_at', 'datetime DEFAULT NULL'],
      ['found_by_username', 'varchar(64) DEFAULT NULL'],
      ['found_location_id', 'char(36) DEFAULT NULL'],
      ['asset_condition', 'varchar(16) DEFAULT NULL'],
      ['note', 'varchar(255) DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_inventory_audit_items_device', columns: ['audit_id', 'device_id'], unique: true },
      { name: 'idx_inventory_audit_items_audit', columns: ['audit_id', 'found_at'] }
    ],
    foreignKeys: [
      { columns: ['audit_id'], references: 'inventory_audits', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['expected_location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['found_location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Label-Designer: Vorlagen (Abmessungen und Elemente als JSON) mit allen frueheren Fassungen.
    name: 'label_templates',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(128) NOT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'asset\''],
      ['design_json', 'mediumtext NOT NULL'],
      ['version', 'int(11) NOT NULL DEFAULT 1'],
      ['is_default', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['updated_by_username', 'varchar(64) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_label_templates_kind', columns: ['kind', 'archived'] }
    ]
  },
  {
    name: 'label_template_versions',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['template_id', 'char(36) NOT NULL'],
      ['version', 'int(11) NOT NULL'],
      ['design_json', 'mediumtext NOT NULL'],
      ['created_by_username', 'varchar(64) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_label_template_versions', columns: ['template_id', 'version'], unique: true }
    ],
    foreignKeys: [
      { columns: ['template_id'], references: 'label_templates', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Druckhistorie: wer wann welche Vorlage fuer welche Geraete oder Orte ausgegeben hat.
    name: 'label_print_jobs',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['template_id', 'char(36) DEFAULT NULL'],
      ['template_name', 'varchar(128) NOT NULL'],
      ['template_version', 'int(11) NOT NULL'],
      ['target_type', 'varchar(16) NOT NULL'],
      ['item_count', 'int(11) NOT NULL'],
      ['output', 'varchar(16) NOT NULL'],
      ['items_json', 'mediumtext DEFAULT NULL'],
      ['printed_by_user_id', 'char(36) DEFAULT NULL'],
      ['printed_by_username', 'varchar(64) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_label_print_jobs_created', columns: ['created_at'] }
    ],
    foreignKeys: [
      { columns: ['template_id'], references: 'label_templates', referencedColumns: ['id'], onDelete: 'SET NULL' },
      { columns: ['printed_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Etikettendrucker im Netzwerk (RAW/JetDirect, Port 9100-9109). Nur Superadmins legen sie an.
    name: 'label_printers',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(64) NOT NULL'],
      ['language', 'varchar(8) NOT NULL'],
      ['dpi', 'smallint(6) NOT NULL'],
      ['host', 'varchar(253) NOT NULL'],
      ['port', 'int(11) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: []
  },
  {
    // Betroffene Geraete eines Tickets.
    name: 'ticket_devices',
    columns: [
      ['ticket_id', 'char(36) NOT NULL'],
      ['device_id', 'char(36) NOT NULL'],
      ['linked_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['ticket_id', 'device_id'],
    indexes: [
      { name: 'idx_ticket_devices_device', columns: ['device_id'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['device_id'], references: 'devices', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['linked_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Eigene Symbole (Bilder) fuer Geraete und Plan-Objekte: PNG, JPEG oder WebP, Signatur geprueft, hoechstens 256 KB.
    name: 'asset_icons',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(64) NOT NULL'],
      ['mime_type', 'varchar(32) NOT NULL'],
      ['data', 'mediumblob NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: []
  },
  {
    // Moebel und Ausstattung im Raumplan (Schreibtisch, Schrank, Tuer, Drucker ...): Rechteck in Plan-Einheiten mit Drehung.
    name: 'location_plan_items',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['location_id', 'char(36) NOT NULL'],
      ['kind', 'varchar(24) NOT NULL'],
      ['label', 'varchar(64) DEFAULT NULL'],
      ['icon', 'varchar(64) DEFAULT NULL'],
      ['x', 'decimal(8,2) NOT NULL'],
      ['y', 'decimal(8,2) NOT NULL'],
      ['w', 'decimal(8,2) NOT NULL'],
      ['h', 'decimal(8,2) NOT NULL'],
      ['rotation', 'smallint(6) NOT NULL DEFAULT 0'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_location_plan_items_location', columns: ['location_id'] }
    ],
    foreignKeys: [
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Grundriss als Hintergrund eines Raumplans (PNG, JPEG oder WebP, Signatur geprueft, hoechstens 4 MB).
    name: 'location_plan_images',
    columns: [
      ['location_id', 'char(36) NOT NULL'],
      ['mime_type', 'varchar(32) NOT NULL'],
      ['data', 'mediumblob NOT NULL'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['location_id'],
    foreignKeys: [
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Webhooks (Systemeinstellungen > Webhooks): Ziel-Adresse und Signaturschluessel verschluesselt,
    // weil die Adresse selbst als Zugangsschluessel dient (Discord, Slack, Teams).
    name: 'webhooks',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['name', 'varchar(100) NOT NULL'],
      ['kind', 'varchar(16) NOT NULL DEFAULT \'generic\''],
      ['url_enc', 'varbinary(4096) NOT NULL'],
      ['url_hint', 'varchar(120) NOT NULL DEFAULT \'\''],
      ['secret_enc', 'varbinary(1024) DEFAULT NULL'],
      ['events_json', 'text NOT NULL'],
      ['min_priority', 'varchar(16) DEFAULT NULL'],
      ['include_details', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['language', 'varchar(2) NOT NULL DEFAULT \'de\''],
      ['allow_internal', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['daily_hour', 'tinyint(2) DEFAULT NULL'],
      ['daily_sent_for', 'date DEFAULT NULL'],
      ['active', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['last_sent_at', 'datetime DEFAULT NULL'],
      ['last_status', 'int(11) DEFAULT NULL'],
      ['last_error', 'varchar(255) DEFAULT NULL'],
      ['failures', 'int(11) NOT NULL DEFAULT 0'],
      ['created_by_username', 'varchar(64) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id']
  },
  {
    // Ausgang der Webhooks: ein Eintrag je Ereignis und Ziel, mit Wiederholungen. Gespeichert werden nur Verweise
    // und Kennzahlen; Titel werden erst beim Senden entschluesselt (und nur, wenn das Ziel sie bekommen soll).
    name: 'webhook_deliveries',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['webhook_id', 'char(36) NOT NULL'],
      ['event', 'varchar(48) NOT NULL'],
      ['payload_json', 'text NOT NULL'],
      ['attempts', 'int(11) NOT NULL DEFAULT 0'],
      ['next_attempt_at', 'datetime NOT NULL'],
      ['delivered_at', 'datetime DEFAULT NULL'],
      ['failed_at', 'datetime DEFAULT NULL'],
      ['status_code', 'int(11) DEFAULT NULL'],
      ['error', 'varchar(255) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_webhook_deliveries_due', columns: ['delivered_at', 'failed_at', 'next_attempt_at'] },
      { name: 'idx_webhook_deliveries_hook', columns: ['webhook_id', 'created_at'] }
    ],
    foreignKeys: [
      { columns: ['webhook_id'], references: 'webhooks', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Modul "Zufriedenheitsumfrage": eine Bewertung (1..5) je geschlossenem Ticket durch die anfragende Person.
    name: 'ticket_feedback',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['ticket_id', 'char(36) NOT NULL'],
      ['user_id', 'char(36) DEFAULT NULL'],
      ['rating', 'tinyint(1) NOT NULL'],
      ['comment_enc', 'mediumblob DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'uq_ticket_feedback_ticket', columns: ['ticket_id'], unique: true },
      { name: 'idx_ticket_feedback_created', columns: ['created_at'] }
    ],
    foreignKeys: [
      { columns: ['ticket_id'], references: 'tickets', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Modul "Ankuendigungen": Hinweise (Wartung, Neuigkeiten, Warnungen) mit Zeitraum, optional nur fuer einen Standort.
    name: 'announcements',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['title', 'varchar(200) NOT NULL'],
      ['body', 'text NOT NULL'],
      ['level', 'varchar(16) NOT NULL DEFAULT \'info\''],
      ['audience', 'varchar(16) NOT NULL DEFAULT \'all\''],
      ['location_id', 'char(36) DEFAULT NULL'],
      ['starts_at', 'datetime DEFAULT NULL'],
      ['ends_at', 'datetime DEFAULT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_by_username', 'varchar(64) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_announcements_period', columns: ['ends_at', 'starts_at'] }
    ],
    foreignKeys: [
      { columns: ['location_id'], references: 'locations', referencedColumns: ['id'], onDelete: 'CASCADE' },
      { columns: ['created_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'SET NULL' }
    ]
  },
  {
    // Modul "PassLink": nur Chiffretext (AES-256-GCM im Browser). Schluessel und Passwort kennt der Server nie;
    // auth_hash ist SHA-256 eines aus dem Passwort abgeleiteten Nachweises. Kennungen sind base64url (Gross-/Kleinschreibung).
    name: 'secrets',
    columns: [
      ['id', 'char(22) CHARACTER SET ascii COLLATE ascii_bin NOT NULL'],
      ['ciphertext', 'mediumtext CHARACTER SET ascii COLLATE ascii_bin NOT NULL'],
      ['iv', 'char(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL'],
      ['salt', 'char(22) CHARACTER SET ascii COLLATE ascii_bin NOT NULL'],
      ['auth_hash', 'char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL'],
      ['failed_attempts', 'tinyint unsigned NOT NULL DEFAULT 0'],
      // SHA-256 des aus dem Link-Schluessel abgeleiteten Zugangsnachweises; ohne ihn gibt es die Nachricht nicht.
      ['access_hash', 'char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL'],
      // Nach dem ersten erfolgreichen Abruf loeschen.
      ['burn_after_reading', 'tinyint(1) NOT NULL DEFAULT 1'],
      ['expiry', 'varchar(4) NOT NULL'],
      ['expires_at', 'datetime NOT NULL'],
      ['created_by_user_id', 'char(36) DEFAULT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'idx_secrets_expires', columns: ['expires_at'] },
      { name: 'idx_secrets_creator', columns: ['created_by_user_id', 'expires_at'] }
    ],
    foreignKeys: [
      { columns: ['created_by_user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'user_passkeys',
    columns: [
      ['id', 'varchar(700) CHARACTER SET ascii COLLATE ascii_bin NOT NULL'],
      ['user_id', 'char(36) NOT NULL'],
      ['public_key', 'blob NOT NULL'],
      ['counter', 'bigint(20) NOT NULL'],
      ['label', 'varchar(100) NOT NULL'],
      ['transports_json', 'text NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'user_id', columns: ['user_id'] }
    ],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    // Wiederholte Anfragen mit gleichem Idempotency-Key (Mobil-App bei Netzabbruch) liefern die erste Antwort erneut,
    // statt doppelt zu buchen. Antwort verschluesselt, Eintraege verfallen nach 24 Stunden (http/idempotency.ts).
    name: 'idempotency_keys',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['idem_key', 'varchar(64) NOT NULL'],
      ['fingerprint', 'char(64) NOT NULL'],
      ['status', 'smallint DEFAULT NULL'],
      ['response_enc', 'mediumblob DEFAULT NULL'],
      ['created_at', 'datetime NOT NULL DEFAULT current_timestamp()']
    ],
    primaryKey: ['user_id', 'idem_key'],
    indexes: [{ name: 'idempotency_created', columns: ['created_at'] }],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'user_preferences',
    columns: [
      ['user_id', 'char(36) NOT NULL'],
      ['value_enc', 'mediumblob NOT NULL']
    ],
    primaryKey: ['user_id'],
    foreignKeys: [
      { columns: ['user_id'], references: 'users', referencedColumns: ['id'], onDelete: 'CASCADE' }
    ]
  },
  {
    name: 'users',
    columns: [
      ['id', 'char(36) NOT NULL'],
      ['username', 'varchar(64) NOT NULL'],
      ['name_enc', 'varbinary(1024) NOT NULL'],
      ['email_enc', 'varbinary(1024) NOT NULL'],
      ['email_blind_idx', 'char(64) NOT NULL'],
      ['password_hash', 'varchar(255) NOT NULL'],
      ['role', 'varchar(16) NOT NULL'],
      ['account_archived', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['locked_until', 'timestamp NULL DEFAULT NULL'],
      ['locked_permanent', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['installation_id', 'char(36) NOT NULL'],
      ['created_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['updated_at', 'timestamp NOT NULL DEFAULT current_timestamp()'],
      ['totp_secret_enc', 'varbinary(1024) DEFAULT NULL'],
      ['totp_enabled', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['failed_login_count', 'int(11) NOT NULL DEFAULT 0'],
      ['supervisor_user_id', 'char(36) DEFAULT NULL'],
      ['department', 'varchar(255) DEFAULT NULL'],
      ['permissions_json', 'text DEFAULT NULL'],
      ['notif_prefs_json', 'text DEFAULT NULL'],
      ['phone', 'varbinary(2048) DEFAULT NULL'],
      ['mobile', 'varbinary(2048) DEFAULT NULL'],
      ['job_title', 'varbinary(2048) DEFAULT NULL'],
      ['office_location', 'varbinary(2048) DEFAULT NULL'],
      ['totp_pending_secret_enc', 'varbinary(1024) DEFAULT NULL'],
      ['totp_last_step', 'bigint(20) DEFAULT NULL'],
      ['ldap_login_enabled', 'tinyint(1) NOT NULL DEFAULT 0'],
      ['account_valid_until', 'date DEFAULT NULL'],
      ['failed_login_last_at', 'timestamp NULL DEFAULT NULL'],
      ['avatar_preset', 'tinyint(4) DEFAULT NULL'],
      ['avatar_image_enc', 'mediumblob DEFAULT NULL'],
      ['avatar_mime', 'varchar(32) DEFAULT NULL'],
      ['avatar_updated_at', 'datetime DEFAULT NULL'],
      ['mfa_failed_count', 'int(11) NOT NULL DEFAULT 0'],
      ['mfa_failed_last_at', 'timestamp NULL DEFAULT NULL'],
      ['mfa_enroll_code_hash', 'char(64) DEFAULT NULL'],
      ['mfa_enroll_code_expires_at', 'timestamp NULL DEFAULT NULL'],
      ['profile_enc', 'mediumblob DEFAULT NULL'],
      ['account_archived_at', 'datetime DEFAULT NULL']
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'username', columns: ['username'], unique: true },
      { name: 'email_blind_idx', columns: ['email_blind_idx'], unique: true },
      { name: 'installation_id', columns: ['installation_id'] }
    ],
    foreignKeys: [
      { columns: ['installation_id'], references: 'installations', referencedColumns: ['id'] }
    ]
  }
];
