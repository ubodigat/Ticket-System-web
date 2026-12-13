// Einspielen einer Sicherung in eine BELIEBIGE Installation und Version -- die reinen Regeln ohne
// Datenbankzugriff (Einbindung in http/routes/backup.ts), damit sie einzeln testbar sind.
//
// 1. Schluesselbund: Eine Sicherung im Format 2 bringt ihre Datenschluessel (DEKs) im verschluesselten
//    Inhalt mit. Sie werden streng geprueft und danach mit der KEK der Zielinstallation umhuellt.
// 2. Umschluesseln: Jedes verschluesselte Feld ist per AAD an die Installation gebunden
//    (crypto/fieldCrypto.ts). Stammt die Sicherung aus einer anderen Installation, wird jedes Feld
//    aus crypto/rotation.ts (ENCRYPTED_COLUMNS) mit der Kennung der Quelle entschluesselt und mit der
//    Kennung des Ziels neu verschluesselt; Verweise auf die Installation (installation_id) werden
//    umgeschrieben.
// 3. Versionen: Eine Sicherung aus einer AELTEREN Version wird wie bei einem Update angepasst
//    (Spalten/Tabellen, die der laufende Code nicht mehr kennt, entfallen; neue Pflichtspalten
//    bekommen den Standardwert, den auch der Schema-Abgleich beim Update setzt). Eine Sicherung aus
//    einer NEUEREN Version wird abgelehnt -- dafuer zuerst diese Installation aktualisieren.
import { fieldCipher, type ResolvedDek } from '../crypto/fieldCrypto.js';
import { ENCRYPTED_COLUMNS, type EncryptedColumn } from '../crypto/rotation.js';
import { TABLES } from '../db/schema.js';
import type { ReleaseRelation } from '../version.js';
import { BackupError, type BackupKey, type BackupTableMeta } from './backup.js';

export interface LiveTable {
  name: string;
  columns: string[];
  primaryKey: string[];
  // Spalten ohne Standardwert, die NOT NULL sind (ohne auto_increment).
  required: string[];
  // DATA_TYPE je Spalte (information_schema), fuer den Standardwert neuer Pflichtspalten.
  types: Record<string, string>;
}

const IDENT = /^[A-Za-z0-9_]{1,64}$/;
const PURPOSE = /^[a-z0-9_.-]{1,128}$/;
const MAX_KEYS = 10_000;

// --- 1. Schluesselbund -------------------------------------------------------------------------

export function keyringFromBackup(keys: unknown): Map<string, ResolvedDek> {
  if (!Array.isArray(keys) || keys.length > MAX_KEYS) throw new BackupError('backup_invalid_content');
  const byPurpose = new Map<string, { active: number | null; keys: Map<number, Buffer> }>();
  for (const entry of keys as BackupKey[]) {
    const valid = entry && typeof entry === 'object' && typeof entry.purpose === 'string' && PURPOSE.test(entry.purpose)
      && Number.isInteger(entry.version) && entry.version >= 1 && entry.version <= 1_000_000
      && typeof entry.active === 'boolean' && typeof entry.dek === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(entry.dek);
    if (!valid) throw new BackupError('backup_invalid_content');
    const raw = Buffer.from(entry.dek, 'base64');
    if (raw.length !== 32) throw new BackupError('backup_invalid_content');
    const slot = byPurpose.get(entry.purpose) ?? { active: null, keys: new Map<number, Buffer>() };
    if (slot.keys.has(entry.version)) throw new BackupError('backup_invalid_content');
    slot.keys.set(entry.version, raw);
    if (entry.active) {
      if (slot.active !== null) throw new BackupError('backup_invalid_content');
      slot.active = entry.version;
    }
    byPurpose.set(entry.purpose, slot);
  }
  const ring = new Map<string, ResolvedDek>();
  for (const [purpose, slot] of byPurpose) {
    if (slot.active === null) throw new BackupError('backup_invalid_content');
    ring.set(purpose, { purpose, keyVersion: slot.active, rawDek: slot.keys.get(slot.active)!, keys: slot.keys });
  }
  return ring;
}

// --- 3. Versionen ------------------------------------------------------------------------------

export interface RestoreTablePlan {
  columns: string[];
  // Je Spalte der Sicherung: uebernehmen (true) oder verwerfen (Spalte gibt es nicht mehr).
  keep: boolean[];
  // Neue Pflichtspalten mit Standardwert.
  fill: Record<string, unknown>;
}

export interface RestorePlan {
  tables: Map<string, RestoreTablePlan>;
  skippedTables: string[];
  skippedColumns: string[];
  filledColumns: string[];
}

// Standardwert einer neuen NOT-NULL-Spalte ohne DEFAULT -- derselbe Wert, den MariaDB beim
// Schema-Abgleich (ALTER TABLE ... ADD COLUMN) fuer vorhandene Zeilen einsetzt.
export function implicitDefault(dataType: string | undefined): unknown {
  const type = String(dataType ?? '').toLowerCase();
  if (/^(tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real)$/.test(type)) return 0;
  if (/^(char|varchar|tinytext|text|mediumtext|longtext)$/.test(type)) return '';
  if (/^(binary|varbinary|tinyblob|blob|mediumblob|longblob)$/.test(type)) return Buffer.alloc(0);
  return undefined;
}

export function planRestore(meta: unknown, live: ReadonlyMap<string, LiveTable>, relation: ReleaseRelation): RestorePlan {
  if (!Array.isArray(meta)) throw new BackupError('backup_invalid_content');
  for (const table of meta as BackupTableMeta[]) {
    const ok = table && typeof table.name === 'string' && IDENT.test(table.name) && Array.isArray(table.columns)
      && table.columns.length > 0 && table.columns.every(column => typeof column === 'string' && IDENT.test(column))
      && new Set(table.columns).size === table.columns.length;
    if (!ok) throw new BackupError('backup_invalid_content');
  }
  if (new Set((meta as BackupTableMeta[]).map(table => table.name)).size !== meta.length) throw new BackupError('backup_invalid_content');
  if (relation === 'newer') throw new BackupError('backup_newer_version');
  // Nur bei einer nachweislich aelteren Sicherung wird angepasst; sonst muss sie exakt passen.
  const tolerant = relation === 'older';
  const known = new Map(TABLES.map(table => [table.name, new Set(table.columns.map(([name]) => name))]));
  const plan: RestorePlan = { tables: new Map(), skippedTables: [], skippedColumns: [], filledColumns: [] };
  for (const table of meta as BackupTableMeta[]) {
    const target = live.get(table.name);
    if (!target) {
      if (tolerant && !known.has(table.name)) { plan.skippedTables.push(table.name); continue; }
      throw new BackupError('backup_schema_mismatch');
    }
    const liveColumns = new Set(target.columns);
    const keep = table.columns.map(column => {
      if (liveColumns.has(column)) return true;
      if (tolerant && !known.get(table.name)?.has(column)) { plan.skippedColumns.push(`${table.name}.${column}`); return false; }
      throw new BackupError('backup_schema_mismatch');
    });
    const fill: Record<string, unknown> = {};
    for (const column of target.required) {
      if (table.columns.includes(column)) continue;
      const value = implicitDefault(target.types[column]);
      if (!tolerant || value === undefined || target.primaryKey.includes(column)) throw new BackupError('backup_schema_mismatch');
      fill[column] = value;
      plan.filledColumns.push(`${table.name}.${column}`);
    }
    plan.tables.set(table.name, { columns: table.columns, keep, fill });
  }
  return plan;
}

// --- 2. Umschluesseln --------------------------------------------------------------------------

const ENCRYPTED_BY_TABLE = ENCRYPTED_COLUMNS.reduce((map, column) => {
  map.set(column.table, [...(map.get(column.table) ?? []), column]);
  return map;
}, new Map<string, EncryptedColumn[]>());

export interface RowRekeyer {
  readonly changesInstallation: boolean;
  apply(table: string, record: Record<string, unknown>): void;
  stats(): { reencrypted: number; failed: number };
}

// Schreibt eine Zeile (bereits dekodiert, Spaltenname -> Wert) auf die Zielinstallation um. Werte,
// die sich nicht entschluesseln lassen (z. B. Klartext aus der Zeit vor einer Verschluesselung oder
// schon in der Quelle beschaedigt), bleiben unveraendert und werden gezaehlt.
export function createRowRekeyer(sourceId: string, targetId: string, keys: ReadonlyMap<string, ResolvedDek>): RowRekeyer {
  const changesInstallation = sourceId !== targetId;
  let reencrypted = 0;
  let failed = 0;
  return {
    changesInstallation,
    apply(table, record) {
      if (!changesInstallation) return;
      if (table === 'installations' && record.id === sourceId) record.id = targetId;
      if ('installation_id' in record && record.installation_id === sourceId) record.installation_id = targetId;
      for (const column of ENCRYPTED_BY_TABLE.get(table) ?? []) {
        const stored = record[column.column];
        if (!Buffer.isBuffer(stored) || !stored.length) continue;
        const dek = keys.get(column.purpose);
        const keyColumns = column.key ?? ['id'];
        if (!dek || keyColumns.some(key => record[key] === undefined || record[key] === null)) { failed++; continue; }
        const recordId = column.recordId ? column.recordId(record) : String(record[keyColumns[0]!]);
        const context = { tableName: column.aadTable ?? column.table, recordId, fieldName: column.fieldName };
        try {
          const plain = fieldCipher.decryptField(stored, dek, { ...context, installationId: sourceId });
          record[column.column] = fieldCipher.encryptField(plain, dek, { ...context, installationId: targetId });
          reencrypted++;
        } catch {
          failed++;
        }
      }
    },
    stats: () => ({ reencrypted, failed })
  };
}
