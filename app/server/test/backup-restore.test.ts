import { describe, expect, it } from 'vitest';
import { createRowRekeyer, implicitDefault, keyringFromBackup, planRestore, type LiveTable } from '../src/domain/backupRestore.js';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { ENCRYPTED_COLUMNS } from '../src/crypto/rotation.js';
import { TABLES } from '../src/db/schema.js';
import { testDek } from './helpers/testDek.js';

const key = (purpose: string, version: number, active: boolean, fill = version) =>
  ({ purpose, version, active, dek: Buffer.alloc(32, fill).toString('base64') });

describe('Schluesselbund einer Sicherung', () => {
  it('baut je Zweck alle Versionen mit genau einer aktiven auf', () => {
    const ring = keyringFromBackup([key('users.name', 1, false), key('users.name', 2, true), key('users.email', 1, true, 9)]);
    expect(ring.get('users.name')).toMatchObject({ keyVersion: 2 });
    expect(ring.get('users.name')!.keys.size).toBe(2);
    expect(ring.get('users.email')!.rawDek).toEqual(Buffer.alloc(32, 9));
    expect(keyringFromBackup([]).size).toBe(0);
  });

  it('lehnt unvollstaendige, doppelte oder fremde Eintraege ab', () => {
    const bad = [
      null, 'x', [{ ...key('a', 1, true), dek: Buffer.alloc(16).toString('base64') }],
      [key('a', 1, false)], [key('a', 1, true), key('a', 2, true)], [key('a', 1, true), key('a', 1, false)],
      [{ ...key('a', 1, true), purpose: '../x' }], [{ ...key('a', 1, true), version: 0 }], [{ ...key('a', 1, true), active: 1 }]
    ];
    for (const value of bad) expect(() => keyringFromBackup(value), JSON.stringify(value)).toThrow('backup_invalid_content');
  });
});

describe('Sicherungen anderer Versionen', () => {
  const live = new Map<string, LiveTable>([
    ['users', { name: 'users', columns: ['id', 'username', 'name_enc', 'new_flag'], primaryKey: ['id'], required: ['id', 'username', 'new_flag'], types: { new_flag: 'tinyint' } }],
    ['tickets', { name: 'tickets', columns: ['id', 'title'], primaryKey: ['id'], required: ['id', 'title'], types: { title: 'varbinary' } }]
  ]);

  it('verlangt bei gleicher Version eine exakt passende Sicherung', () => {
    expect(() => planRestore([{ name: 'users', columns: ['id', 'username', 'name_enc'] }], live, 'same')).toThrow('backup_schema_mismatch');
    const plan = planRestore([{ name: 'users', columns: ['id', 'username', 'name_enc', 'new_flag'] }], live, 'same');
    expect(plan.tables.get('users')!.keep).toEqual([true, true, true, true]);
  });

  it('passt aeltere Sicherungen wie ein Update an', () => {
    const plan = planRestore([
      { name: 'users', columns: ['id', 'username', 'name_enc', 'legacy_column'] },
      { name: 'legacy_table', columns: ['id'] }
    ], live, 'older');
    expect(plan.skippedColumns).toEqual(['users.legacy_column']);
    expect(plan.skippedTables).toEqual(['legacy_table']);
    expect(plan.filledColumns).toEqual(['users.new_flag']);
    expect(plan.tables.get('users')).toMatchObject({ keep: [true, true, true, false], fill: { new_flag: 0 } });
  });

  it('verwirft nie Daten, die der laufende Code noch kennt', () => {
    // "users.email_enc" ist im aktuellen Schema bekannt -- fehlt die Spalte in der Datenbank, waere das ein Fehler, kein Altbestand.
    expect(() => planRestore([{ name: 'users', columns: ['id', 'username', 'email_enc', 'new_flag'] }], live, 'older')).toThrow('backup_schema_mismatch');
    // Eine bekannte Tabelle, die in der Datenbank fehlt, ebenso.
    const known = TABLES.find(table => !live.has(table.name))!.name;
    expect(() => planRestore([{ name: known, columns: ['id'] }], live, 'older')).toThrow('backup_schema_mismatch');
    // Neue Pflichtspalte ohne darstellbaren Standardwert oder als Primaerschluessel.
    const odd = new Map(live);
    odd.set('tickets', { ...live.get('tickets')!, columns: ['id', 'title', 'due'], required: ['id', 'title', 'due'], types: { due: 'datetime' } });
    expect(() => planRestore([{ name: 'tickets', columns: ['id', 'title'] }], odd, 'older')).toThrow('backup_schema_mismatch');
    expect(() => planRestore([{ name: 'tickets', columns: ['title'] }], live, 'older')).toThrow('backup_schema_mismatch');
  });

  it('lehnt Sicherungen neuerer Versionen und ungueltige Tabellenangaben ab', () => {
    expect(() => planRestore([{ name: 'users', columns: ['id'] }], live, 'newer')).toThrow('backup_newer_version');
    for (const meta of [null, [{ name: 'users; DROP', columns: ['id'] }], [{ name: 'users', columns: ['id', 'id'] }],
      [{ name: 'users', columns: [] }], [{ name: 'users', columns: ['id'] }, { name: 'users', columns: ['id'] }]]) {
      expect(() => planRestore(meta, live, 'older'), JSON.stringify(meta)).toThrow('backup_invalid_content');
    }
  });

  it('setzt dieselben Standardwerte wie der Schema-Abgleich', () => {
    expect(implicitDefault('int')).toBe(0);
    expect(implicitDefault('varchar')).toBe('');
    expect(implicitDefault('mediumblob')).toEqual(Buffer.alloc(0));
    expect(implicitDefault('datetime')).toBeUndefined();
    expect(implicitDefault('enum')).toBeUndefined();
  });
});

describe('Umschluesseln fuer eine andere Installation', () => {
  const dek = (purpose: string) => testDek(5, 3, purpose);
  const ring = new Map(ENCRYPTED_COLUMNS.map(column => [column.purpose, dek(column.purpose)]));
  const seal = (installationId: string, tableName: string, recordId: string, fieldName: string, text: string, purpose: string) =>
    fieldCipher.encryptField(text, ring.get(purpose)!, { installationId, tableName, recordId, fieldName });
  const open = (installationId: string, tableName: string, recordId: string, fieldName: string, value: unknown, purpose: string) =>
    fieldCipher.decryptField(value as Buffer, ring.get(purpose)!, { installationId, tableName, recordId, fieldName });

  it('bindet jedes Feld an die Zielinstallation und schreibt Verweise um', () => {
    const rekey = createRowRekeyer('src', 'dst', ring);
    const user: Record<string, unknown> = {
      id: 'u1', installation_id: 'src', username: 'max',
      name_enc: seal('src', 'users', 'u1', 'name', 'Max Muster', 'users.name'),
      totp_secret_enc: seal('src', 'users', 'u1', 'totp_secret', 'JBSWY3DP', 'users.totp_secret'),
      totp_pending_secret_enc: seal('src', 'users', 'u1', 'totp_secret', 'PENDING', 'users.totp_secret'),
      phone: null
    };
    rekey.apply('users', user);
    expect(user.installation_id).toBe('dst');
    expect(open('dst', 'users', 'u1', 'name', user.name_enc, 'users.name')).toBe('Max Muster');
    expect(open('dst', 'users', 'u1', 'totp_secret', user.totp_pending_secret_enc, 'users.totp_secret')).toBe('PENDING');
    expect(() => open('src', 'users', 'u1', 'name', user.name_enc, 'users.name')).toThrow();
    const chunk: Record<string, unknown> = { upload_id: 'up', part: 2, data_enc: seal('src', 'file_uploads', 'up:2', 'data', 'QUJD', 'file_uploads.data') };
    rekey.apply('file_upload_chunks', chunk);
    expect(open('dst', 'file_uploads', 'up:2', 'data', chunk.data_enc, 'file_uploads.data')).toBe('QUJD');
    const preference: Record<string, unknown> = { user_id: 'u1', value_enc: seal('src', 'user_preferences', 'u1', 'value', '{}', 'users.preferences') };
    rekey.apply('user_preferences', preference);
    expect(open('dst', 'user_preferences', 'u1', 'value', preference.value_enc, 'users.preferences')).toBe('{}');
    const installation: Record<string, unknown> = { id: 'src' };
    rekey.apply('installations', installation);
    expect(installation.id).toBe('dst');
    expect(rekey.stats()).toEqual({ reencrypted: 5, failed: 0 });
  });

  it('laesst unlesbare Werte unveraendert und zaehlt sie', () => {
    const rekey = createRowRekeyer('src', 'dst', ring);
    const broken = Buffer.from('not encrypted at all, definitely not');
    const row: Record<string, unknown> = { id: 't1', title: broken, description: seal('other', 'tickets', 't1', 'description', 'x', 'tickets.description') };
    rekey.apply('tickets', row);
    expect(row.title).toBe(broken);
    expect(rekey.stats()).toEqual({ reencrypted: 0, failed: 2 });
    const missing = createRowRekeyer('src', 'dst', new Map());
    const user: Record<string, unknown> = { id: 'u1', name_enc: seal('src', 'users', 'u1', 'name', 'x', 'users.name') };
    missing.apply('users', user);
    expect(missing.stats().failed).toBe(1);
  });

  it('aendert in derselben Installation nichts', () => {
    const rekey = createRowRekeyer('same', 'same', ring);
    const value = seal('same', 'users', 'u1', 'name', 'x', 'users.name');
    const user: Record<string, unknown> = { id: 'u1', installation_id: 'same', name_enc: value };
    rekey.apply('users', user);
    expect(user.name_enc).toBe(value);
    expect(rekey.changesInstallation).toBe(false);
  });
});

describe('Verzeichnis der verschluesselten Spalten', () => {
  it('enthaelt jede *_enc-Spalte des Schemas', () => {
    const listed = new Set(ENCRYPTED_COLUMNS.map(column => `${column.table}.${column.column}`));
    for (const table of TABLES) {
      for (const [column] of table.columns) {
        if (column.endsWith('_enc')) expect(listed.has(`${table.name}.${column}`), `${table.name}.${column}`).toBe(true);
      }
    }
  });
});
