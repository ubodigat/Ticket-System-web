import Fastify from 'fastify';
import { APP_RELEASE } from '../src/version.js';
import { createHash, randomFillSync } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_MAX_BYTES, BackupError, backupPassphraseProblem, createBackupWriter, decodeValue, encodeValue, fileSha256, generateBackupPassphrase, hashMatches, normalizeHash, openBackup, readBackupHeader
} from '../src/domain/backup.js';
import { createPendingDownloads } from '../src/domain/pendingDownloads.js';
import { backupPreview, registerBackupRoutes } from '../src/http/routes/backup.js';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { testDek } from './helpers/testDek.js';

vi.mock('argon2', () => ({ verify: async (_hash: string, password: string) => password === 'correct-password' }));
vi.mock('../src/crypto/dekService.js', () => ({ ensureDek: async () => ({ purpose: 'test', keyVersion: 1, rawDek: Buffer.alloc(32, 7), keys: new Map([[1, Buffer.alloc(32, 7)]]) }) }));
vi.mock('../src/domain/totp.js', () => ({ verifyAndConsumeTotp: async (_db: unknown, _uid: string, _secret: string, code: string) => code === '123456' }));

const FAST = { N: 2 ** 14, r: 8, p: 1 };
const PASS = 'a very long backup passphrase';
const meta = { installationId: 'install-a', schemaFingerprint: 'fp-1', appRelease: APP_RELEASE };
// Lang genug, dass er nicht zufaellig im Chiffretext vorkommt (zwei Bytes wie "IT" tun das regelmaessig).
const PLAINTEXT_MARKER = 'plaintext-marker-6f1c9a2e4b7d3058aa';

let dir = '';
let files = 0;
const newPath = () => join(dir, `${++files}.tsbackup`);
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'backup-test-')); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const sha256Hex = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const stored = async (data: Buffer) => { const path = newPath(); await writeFile(path, data); return path; };
const openBuffer = async (data: Buffer, passphrase: string) => openBackup(await stored(data), passphrase);
const headerOf = async (data: Buffer) => (await readBackupHeader(await stored(data))).header;

async function sampleBackup(passphrase = PASS, header = meta) {
  const writer = await createBackupWriter(newPath(), passphrase, header, FAST);
  await writer.write({ kind: 'meta', tables: [{ name: 'groups', columns: ['id', 'name', 'blob', 'created_at'] }] });
  await writer.write({ t: 'groups', r: ['g1', PLAINTEXT_MARKER, Buffer.from([1, 2, 3]), new Date('2026-10-31T10:00:00Z')].map(encodeValue) });
  const sealed = await writer.finish();
  const file = await readFile(sealed.path);
  expect(sealed.size).toBe(file.length);
  expect(sealed.sha256).toBe(sha256Hex(file));
  expect(await fileSha256(sealed.path)).toBe(sealed.sha256);
  return file;
}

describe('backup file format', () => {
  it('round-trips the encrypted payload and keeps the header readable', async () => {
    const file = await sampleBackup();
    expect(await headerOf(file)).toMatchObject({ format: 2, installationId: 'install-a', schemaFingerprint: 'fp-1', appRelease: APP_RELEASE });
    // Der Ersteller steht ab Format 2 nur noch verschluesselt im Inhalt.
    expect((await headerOf(file)).createdBy).toBeUndefined();
    expect(file.includes(Buffer.from(PLAINTEXT_MARKER))).toBe(false);
    const opened = await openBuffer(file, PASS);
    // Jeder Durchlauf entschluesselt erneut (Pruefen, dann Schreiben).
    for (let pass = 0; pass < 2; pass++) {
      const lines = [];
      for await (const line of opened.lines()) lines.push(line);
      expect(lines).toHaveLength(2);
    }
    const lines = [];
    for await (const line of opened.lines()) lines.push(line);
    const row = (lines[1] as { r: unknown[] }).r.map(decodeValue);
    expect(row[1]).toBe(PLAINTEXT_MARKER);
    expect(row[2]).toEqual(Buffer.from([1, 2, 3]));
    expect((row[3] as Date).toISOString()).toBe('2026-10-31T10:00:00.000Z');
  });

  it('rejects a wrong passphrase, a modified header and a modified body', async () => {
    const file = await sampleBackup();
    await expect(openBuffer(file, 'another long passphrase!!')).rejects.toMatchObject({ code: 'backup_decrypt_failed' });
    const header = Buffer.from(file);
    const at = header.indexOf(Buffer.from('install-a'));
    header[at] = 'X'.charCodeAt(0);
    await expect(openBuffer(header, 'a very long backup passphrase')).rejects.toMatchObject({ code: 'backup_decrypt_failed' });
    const body = Buffer.from(file);
    body[body.length - 20] ^= 0xff;
    await expect(openBuffer(body, 'a very long backup passphrase')).rejects.toMatchObject({ code: 'backup_decrypt_failed' });
  });

  it('refuses short passphrases, foreign files and expensive key-derivation headers', async () => {
    await expect(createBackupWriter(newPath(), 'short', meta, FAST)).rejects.toBeInstanceOf(BackupError);
    for (const text of ['', 'x', 'not a backup at all, definitely not', 'TICKETSYSTEM-BACKUP-1\n\xff\xff\xff\xff----------------']) {
      await expect(headerOf(Buffer.from(text, 'latin1'))).rejects.toMatchObject({ code: 'backup_invalid_file' });
    }
    const file = await sampleBackup();
    for (const params of ['"N":1048577', '"N":1048576']) {
      await expect(headerOf(Buffer.from(file.toString('latin1').replace('"N":16384', params), 'latin1'))).rejects.toMatchObject({ code: 'backup_invalid_file' });
    }
  });

  it('stops at the size limit instead of collecting an oversized file (R-29)', async () => {
    const limit = 4 * 1024 * 1024;
    const writer = await createBackupWriter(newPath(), PASS, meta, FAST, limit);
    await writer.write({ kind: 'meta', tables: [{ name: 'blobs', columns: ['data'] }] });
    const noise = Buffer.alloc(1024 * 1024);
    let rejected: unknown = null;
    try {
      for (let written = 0; written <= 2 * limit; written += noise.length) {
        // Zufallsdaten lassen sich nicht komprimieren -- die Datei waechst wie der Inhalt.
        randomFillSync(noise);
        await writer.write({ t: 'blobs', r: [encodeValue(noise)] });
      }
      await writer.finish();
    } catch (error) { rejected = error; }
    expect(rejected).toMatchObject({ code: 'backup_too_large' });
    expect(BACKUP_MAX_BYTES).toBe(512 * 1024 * 1024);
  });

  it('reports a file that cannot be written instead of hanging, and closes it on abort', async () => {
    const writer = await createBackupWriter(join(dir, 'missing', 'x.tsbackup'), PASS, meta, FAST);
    await expect((async () => { await writer.write({ kind: 'meta', tables: [] }); await writer.finish(); })()).rejects.toMatchObject({ code: 'ENOENT' });
    const aborted = newPath();
    const second = await createBackupWriter(aborted, PASS, meta, FAST);
    await second.abort();
    await expect(second.finish()).rejects.toBeInstanceOf(BackupError);
    await rm(aborted);
  });

  it('compares the SHA-256 hash exactly, ignoring only formatting', async () => {
    const hash = sha256Hex(Buffer.from('backup'));
    expect(hashMatches(hash, hash.toUpperCase().match(/.{1,8}/g)!.join(' '))).toBe(true);
    expect(hashMatches(hash, hash.slice(0, 63) + (hash.endsWith('0') ? '1' : '0'))).toBe(false);
    expect(normalizeHash('xyz')).toBeNull();
  });

  it('only accepts the known value encodings', () => {
    expect(() => decodeValue({ $x: 'a' })).toThrow(BackupError);
    expect(() => decodeValue({ $b: 'a', $d: 'b' })).toThrow(BackupError);
    expect(() => decodeValue([1])).toThrow(BackupError);
    expect(() => encodeValue({ nested: true })).toThrow(BackupError);
    expect(decodeValue({ $n: '12345678901234567890' })).toBe('12345678901234567890');
  });
});

function backupApp(role: 'user' | 'admin' | 'superadmin', totpEnabled: boolean, env: Record<string, unknown> = {}) {
  const audit: any[] = [];
  const totpSecret = fieldCipher.encryptField('SECRET', testDek(), {
    installationId: 'install-a', tableName: 'users', recordId: 'root-id', fieldName: 'totp_secret'
  });
  const db: any = {
    selectFrom: () => {
      const chain: any = { select: () => chain, where: () => chain, forUpdate: () => chain, executeTakeFirst: async () => undefined,
        executeTakeFirstOrThrow: async () => ({ password_hash: 'x', totp_enabled: totpEnabled, totp_secret_enc: totpEnabled ? totpSecret : null }) };
      return chain;
    },
    insertInto: (table: string) => ({ values: (values: any) => ({ execute: async () => { if (table === 'global_audit_log') audit.push(values); } }) }),
    updateTable: () => { const update: any = { set: () => update, where: () => update, execute: async () => [] }; return update; },
    transaction: () => ({ execute: (callback: any) => callback(db) })
  };
  const app = Fastify();
  app.decorate('db', db);
  app.addHook('onRequest', async req => { req.ticketSession = { uid: 'root-id', username: 'root', role }; });
  registerBackupRoutes(app, { env: { INSTALLATION_ID: 'install-a', ...env } as any, keyProvider: {} as any });
  return { app, audit };
}

describe('pending downloads', () => {
  it('hands a file out once, only to the account that created it, and deletes what nobody fetches', () => {
    vi.useFakeTimers();
    try {
      const removed: string[] = [];
      const downloads = createPendingDownloads(async path => { removed.push(path); }, 1000);
      const file = (uid: string, path: string) => ({ uid, path, name: 'x.tsbackup', size: 1 });
      const first = downloads.add(file('a', '/1'));
      expect(downloads.take(first, 'b')).toBeNull();
      expect(downloads.take(first, 'a')).toMatchObject({ path: '/1' });
      expect(downloads.take(first, 'a')).toBeNull();
      const second = downloads.add(file('a', '/2'));
      const other = downloads.add(file('b', '/3'));
      const third = downloads.add(file('a', '/4'));
      expect(removed).toEqual(['/2']);
      expect(downloads.take(second, 'a')).toBeNull();
      vi.advanceTimersByTime(1001);
      expect(removed.sort()).toEqual(['/2', '/3', '/4']);
      expect(downloads.take(third, 'a')).toBeNull();
      expect(downloads.take(other, 'b')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('answers 404 for unknown files and 403 for other roles', async () => {
    for (const [role, status] of [['superadmin', 404], ['admin', 403]] as const) {
      const { app } = backupApp(role, true);
      expect((await app.inject(`/api/v2/system/backup/download/${'a'.repeat(36)}`)).statusCode).toBe(status);
      await app.close();
    }
  });
});

describe('backup routes', () => {
  const stepUp = { password: 'correct-password', totp_code: '123456' };

  it('is reserved for superadmins, also before an upload body is read', async () => {
    for (const role of ['user', 'admin'] as const) {
      const { app } = backupApp(role, true);
      expect((await app.inject({ method: 'POST', url: '/api/v2/system/backup', payload: stepUp })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('x') })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: '/api/v2/system/backup/restore', payload: {} })).statusCode).toBe(403);
      await app.close();
    }
  });

  it('requires the current password and an enabled two-factor authentication', async () => {
    const withoutMfa = backupApp('superadmin', false);
    const noMfa = await withoutMfa.app.inject({ method: 'POST', url: '/api/v2/system/backup', payload: { password: 'correct-password' } });
    expect(noMfa.statusCode).toBe(403);
    expect(noMfa.json().error).toBe('mfa_required');
    await withoutMfa.app.close();
    const { app } = backupApp('superadmin', true);
    expect((await app.inject({ method: 'POST', url: '/api/v2/system/backup', payload: { password: 'wrong', totp_code: '123456' } })).json().error).toBe('wrong_password');
    expect((await app.inject({ method: 'POST', url: '/api/v2/system/backup', payload: { password: 'correct-password', totp_code: '000000' } })).json().error).toBe('invalid_totp_code');
    await app.close();
  });

  it('refuses a restore without the exact hash, confirmation and confirmed differences -- and logs each attempt', async () => {
    const { app, audit } = backupApp('superadmin', true);
    const file = await sampleBackup(PASS, { ...meta, installationId: 'install-b' });
    const upload = await app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: file });
    expect(upload.statusCode).toBe(200);
    expect(upload.body).not.toContain(sha256Hex(file));
    // Andere Installation: einspielbar, aber nur nach ausdruecklicher Bestaetigung.
    expect(upload.json()).toMatchObject({ format: 2, sameInstallation: false, relation: 'same', blocker: null, differences: true, backupRelease: APP_RELEASE });
    const base = { ...stepUp, passphrase: 'a very long backup passphrase', confirm: 'WIEDERHERSTELLEN' };
    const restore = (payload: any) => app.inject({ method: 'POST', url: '/api/v2/system/backup/restore', payload });
    expect((await restore({ ...base, confirm: 'ja', sha256: sha256Hex(file) })).json().error).toBe('confirmation_required');
    expect((await restore({ ...base, sha256: 'f'.repeat(64) })).json().error).toBe('backup_hash_mismatch');
    expect((await restore({ ...base, sha256: sha256Hex(file) })).json().error).toBe('backup_differences_unconfirmed');
    expect((await restore({ ...base, sha256: sha256Hex(file), accept_differences: 'yes' })).json().error).toBe('backup_differences_unconfirmed');
    expect(audit.map(entry => JSON.parse(entry.detail_json).reason)).toEqual(['confirmation_required', 'backup_hash_mismatch', 'backup_differences_unconfirmed', 'backup_differences_unconfirmed']);
    await app.close();
  });

  it('rejects uploads that are not backup files', async () => {
    const { app } = backupApp('superadmin', true);
    const response = await app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('<html>no backup</html>') });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('backup_invalid_file');
    await app.close();
  });

  it('never takes a file path from the request', async () => {
    const { app } = backupApp('superadmin', true);
    const victim = join(dir, 'victim.tsbackup');
    await writeFile(victim, await sampleBackup());
    for (const payload of [{ path: victim }, { path: victim, size: 1 }]) {
      const response = await app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('backup_invalid_file');
    }
    const text = await app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'text/plain' }, payload: victim });
    expect(text.statusCode).toBe(400);
    expect(existsSync(victim)).toBe(true);
    await app.close();
  });

  it('refuses backups of a newer release before anything is decrypted', async () => {
    const { app, audit } = backupApp('superadmin', true);
    const file = await sampleBackup(PASS, { ...meta, appRelease: '2099.01.01' });
    const upload = await app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: file });
    expect(upload.json()).toMatchObject({ relation: 'newer', blocker: 'backup_newer_version', sameInstallation: true });
    const restore = await app.inject({ method: 'POST', url: '/api/v2/system/backup/restore',
      payload: { ...stepUp, passphrase: PASS, confirm: 'WIEDERHERSTELLEN', sha256: sha256Hex(file), accept_differences: true } });
    expect(restore.json().error).toBe('backup_newer_version');
    expect(JSON.parse(audit.at(-1).detail_json).reason).toBe('backup_newer_version');
    await app.close();
  });

  it('keeps uploads only as a file in its own directory and removes it again (I-2)', async () => {
    const data = await mkdtemp(join(dir, 'data-'));
    const { app } = backupApp('superadmin', true, { DATA_DIR: data });
    const listed = () => readdirSync(join(data, 'backup-tmp'));
    await app.ready();
    expect(listed()).toEqual([]);
    const put = (payload: Buffer) => app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload });
    const file = await sampleBackup();
    expect((await put(file)).json().size).toBe(file.length);
    expect(listed()).toHaveLength(1);
    // Ein neuer Upload ersetzt den alten, Unbrauchbares bleibt nicht liegen, Verwerfen loescht.
    expect((await put(file)).statusCode).toBe(200);
    expect((await put(Buffer.from('<html>'))).statusCode).toBe(400);
    expect(listed()).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: '/api/v2/system/backup/upload' })).statusCode).toBe(200);
    expect(listed()).toEqual([]);
    // Nach einem Fehlversuch bleibt die Datei fuer den naechsten, und nichts bleibt gesperrt.
    await put(file);
    const restore = () => app.inject({ method: 'POST', url: '/api/v2/system/backup/restore', payload: { ...stepUp, passphrase: PASS, confirm: 'WIEDERHERSTELLEN', sha256: 'f'.repeat(64) } });
    for (let attempt = 0; attempt < 2; attempt++) expect((await restore()).json().error).toBe('backup_hash_mismatch');
    expect(listed()).toHaveLength(1);
    await app.close();
    // Reste eines abgebrochenen Laufs verschwinden beim naechsten Start.
    const { app: next } = backupApp('superadmin', true, { DATA_DIR: data });
    await next.ready();
    expect(listed()).toEqual([]);
    await next.close();
  });
});

describe('backup passphrase and preview rules', () => {
  it('generates a new random passphrase for every backup (R-37)', () => {
    const values = Array.from({ length: 200 }, () => generateBackupPassphrase());
    expect(new Set(values).size).toBe(200);
    for (const value of values) {
      expect(value).toMatch(/^([A-HJ-NP-Za-km-z2-9]{5}-){5}[A-HJ-NP-Za-km-z2-9]{5}$/);
      expect(backupPassphraseProblem(value)).toBeNull();
    }
  });

  it('accepts strong passphrases only', () => {
    expect(backupPassphraseProblem('short')).toBe('passphrase_too_short');
    expect(backupPassphraseProblem('aaaaaaaaaaaaaaaaaaaa')).toBe('passphrase_too_weak');
    expect(backupPassphraseProblem('abcdefghijklmnopqrst')).toBe('passphrase_too_weak');
    expect(backupPassphraseProblem('1234567890123456')).toBe('passphrase_too_weak');
    expect(backupPassphraseProblem('passwortpasswort')).toBe('passphrase_too_weak');
    expect(backupPassphraseProblem('Kx7#mQ2v!Lp9@wRz')).toBeNull();
    expect(backupPassphraseProblem('tannenbaum fluss kerze wolke')).toBeNull();
    expect(backupPassphraseProblem(PASS)).toBeNull();
  });

  it('allows foreign installations only for the portable format and never newer releases', () => {
    const base = { installationId: 'a', schemaFingerprint: null, createdAt: '2026-11-01T00:00:00Z', kdf: { name: 'scrypt' as const, ...FAST, salt: '' }, iv: '' };
    expect(backupPreview({ ...base, format: 1, createdBy: 'root' }, 'a')).toMatchObject({ relation: 'older', blocker: null, differences: true });
    expect(backupPreview({ ...base, format: 1, createdBy: 'root' }, 'b').blocker).toBe('backup_installation_mismatch');
    expect(backupPreview({ ...base, format: 2, appRelease: APP_RELEASE }, 'a')).toMatchObject({ relation: 'same', blocker: null, differences: false });
    expect(backupPreview({ ...base, format: 2, appRelease: APP_RELEASE }, 'b')).toMatchObject({ blocker: null, differences: true, sameInstallation: false });
    expect(backupPreview({ ...base, format: 2, appRelease: '2099.01.01' }, 'a').blocker).toBe('backup_newer_version');
  });
});
