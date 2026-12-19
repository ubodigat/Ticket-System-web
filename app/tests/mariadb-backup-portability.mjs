// Destructive ONLY inside the explicitly named disposable CI test database.
// Prueft gegen eine echte MariaDB: Eine Sicherung der Installation A (eigene KEK, eigene
// Installationskennung) laesst sich ueber die echten Routen (Passwort + 2FA) in eine frisch
// eingerichtete Installation B einspielen. Danach muessen alle verschluesselten Werte mit der KEK und
// der Kennung von B lesbar sein, Verweise auf A umgeschrieben, Schluessel neu umhuellt, die
// Neuverschluesselung zurueckgesetzt und Sitzungen verworfen sein. Zusaetzlich: eine Sicherung einer
// AELTEREN Version (mit inzwischen entfallener Spalte) wird angepasst eingespielt, eine NEUERE abgelehnt,
// und eine Sicherung im alten Format 1 laesst sich weiter in derselben Installation einspielen.
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import * as argon2 from 'argon2';
import { TOTP, Secret } from 'otpauth';
import { sql } from 'kysely';
import { loadEnv } from '../server/dist/config/env.js';
import { createDb } from '../server/dist/db/connection.js';
import { syncSchema } from '../server/dist/db/schemaSync.js';
import { createFileKeyProvider, generateNewKekMaterial } from '../server/dist/crypto/keyProvider.js';
import { ensureDek, unwrapDekRow } from '../server/dist/crypto/dekService.js';
import { computeBlindIndex, fieldCipher } from '../server/dist/crypto/fieldCrypto.js';
import { loadTableSchemas, registerBackupRoutes } from '../server/dist/http/routes/backup.js';
import { createBackupWriter, encodeValue, openBackup, readBackupHeader } from '../server/dist/domain/backup.js';

assert.equal(process.env.DB_NAME, 'ticketsystem_security_ci', 'Use only the disposable CI database');
const temp = await mkdtemp(join(tmpdir(), 'ticket-backup-ci-'));
const base = loadEnv({ ...process.env, KEK_FILE_PATH: join(temp, 'unused.kek') });
const db = createDb(base, 'schema');
const PASSWORD = 'Correct-Horse-Battery-9';
const PASSPHRASE = 'Kx7#mQ2v!Lp9@wRz-portable';

async function wipe() {
  await db.connection().execute(async conn => {
    await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(conn);
    const tables = (await sql`SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`.execute(conn)).rows;
    for (const { t } of tables) await sql`DROP TABLE ${sql.table(t)}`.execute(conn);
    await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(conn);
  });
}

// Eine Installation: eigene KEK-Datei und Kennung, frisches Schema, ein Superadmin mit Passwort und TOTP.
async function installation(name) {
  const id = randomUUID();
  const kekPath = join(temp, `${name}.kek`);
  await writeFile(kekPath, generateNewKekMaterial(), { mode: 0o600 });
  const env = { ...base, DATA_DIR: join(temp, name), INSTALLATION_ID: id, KEK_FILE_PATH: kekPath, WEBAUTHN_ORIGIN: `https://${name}.example.test` };
  const keyProvider = createFileKeyProvider(kekPath);
  await wipe();
  await syncSchema(db);
  await db.insertInto('installations').values({ id }).execute();
  const ctx = (tableName, recordId, fieldName) => ({ installationId: id, tableName, recordId, fieldName });
  const enc = async (purpose, tableName, recordId, fieldName, value) =>
    fieldCipher.encryptField(value, await ensureDek(db, keyProvider, purpose), ctx(tableName, recordId, fieldName));
  const dec = async (purpose, tableName, recordId, fieldName, value) =>
    fieldCipher.decryptField(value, await ensureDek(db, keyProvider, purpose), ctx(tableName, recordId, fieldName));
  const totpSecret = new Secret({ size: 20 }).base32;
  const uid = randomUUID();
  const email = `${name}@example.test`;
  const blind = await ensureDek(db, keyProvider, 'blind-index.users.email');
  await db.insertInto('users').values({
    id: uid, username: `root-${name}`, role: 'superadmin', installation_id: id,
    password_hash: await argon2.hash(PASSWORD, { type: argon2.argon2id }),
    name_enc: await enc('users.name', 'users', uid, 'name', `Admin ${name}`),
    email_enc: await enc('users.email', 'users', uid, 'email', email),
    email_blind_idx: computeBlindIndex(blind.rawDek, email),
    totp_enabled: true, totp_secret_enc: await enc('users.totp_secret', 'users', uid, 'totp_secret', totpSecret)
  }).execute();
  const app = Fastify();
  app.decorate('db', db);
  app.addHook('onRequest', async req => { req.ticketSession = { uid: app.sessionUid, username: app.sessionName, role: 'superadmin' }; });
  app.sessionUid = uid; app.sessionName = `root-${name}`;
  registerBackupRoutes(app, { env, keyProvider });
  return { id, env, keyProvider, app, uid, totpSecret, enc, dec };
}

// Jeder TOTP-Schritt ist nur einmal gueltig -- vor jedem Step-up den letzten Schritt zuruecksetzen.
async function stepUp(uid, secret) {
  await db.updateTable('users').set({ totp_last_step: null }).where('id', '=', uid).execute();
  return { password: PASSWORD, totp_code: new TOTP({ secret, digits: 6, period: 30 }).generate() };
}
const recoveryHash = (uid, code) => createHash('sha256').update(`mfa-recovery-v2:${uid}:${code}`).digest('hex');

try {
  // --- Installation A mit Daten ---
  const a = await installation('a');
  const ticketId = randomUUID();
  await db.insertInto('tickets').values({
    id: ticketId, ticket_number: 'T-1', created_by_username: 'root-a', installation_id: a.id,
    title: await a.enc('tickets.title', 'tickets', ticketId, 'title', 'Drucker defekt'),
    description: await a.enc('tickets.description', 'tickets', ticketId, 'description', 'Seit heute morgen')
  }).execute();
  await db.insertInto('user_preferences').values({ user_id: a.uid, value_enc: await a.enc('users.preferences', 'user_preferences', a.uid, 'value', '{"theme":"dark"}') }).execute();
  const uploadId = randomUUID();
  await db.insertInto('file_uploads').values({ id: uploadId, filename: await a.enc('file_uploads.filename', 'file_uploads', uploadId, 'filename', 'plan.pdf'), mime_type: 'application/pdf', size_bytes: 3 }).execute();
  await db.insertInto('file_upload_chunks').values({ upload_id: uploadId, part: 0, data_enc: await a.enc('file_uploads.data', 'file_uploads', `${uploadId}:0`, 'data', 'QUJD') }).execute();
  await db.insertInto('mfa_recovery_codes').values({ user_id: a.uid, code_hash: recoveryHash(a.uid, 'aaaabbbbccccddddeeeeffff00001111') }).execute();
  await db.insertInto('user_passkeys').values({ id: 'cred-1', user_id: a.uid, public_key: Buffer.from([1, 2, 3]), counter: 0, label: 'Laptop', transports_json: '[]' }).execute();
  await db.insertInto('sessions').values({ id: randomUUID(), user_id: a.uid, expires_at: new Date(Date.now() + 3600_000) }).execute();

  // Sicherung ueber die echte Route (Passwort + 2FA); die Passphrase erzeugt immer der Server.
  const created = await a.app.inject({ method: 'POST', url: '/api/v2/system/backup', payload: { ...(await stepUp(a.uid, a.totpSecret)), passphrase: 'wird ignoriert' } });
  assert.equal(created.statusCode, 200, created.body);
  const { id: downloadId, passphrase: GENERATED, sha256 } = created.json();
  assert.equal(created.headers['x-backup-passphrase'], undefined);
  assert.equal((await a.app.inject({ method: 'GET', url: `/api/v2/system/backup/download/${randomUUID()}` })).statusCode, 404);
  const download = await a.app.inject({ method: 'GET', url: `/api/v2/system/backup/download/${downloadId}` });
  assert.equal(download.statusCode, 200, download.body);
  const file = download.rawPayload;
  assert.equal((await a.app.inject({ method: 'GET', url: `/api/v2/system/backup/download/${downloadId}` })).statusCode, 404, 'Sicherung zweimal abholbar');
  assert.match(GENERATED, /^([A-Za-z2-9]{5}-){5}[A-Za-z2-9]{5}$/);
  // Geloescht wird unmittelbar nach dem Ende des Downloads.
  for (let i = 0; i < 40 && (await readdir(join(temp, 'a', 'backup-tmp'))).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(await readdir(join(temp, 'a', 'backup-tmp')), [], 'Sicherungsdatei blieb auf dem Server liegen');
  assert.ok(!JSON.stringify(await db.selectFrom('global_audit_log').selectAll().execute()).includes(GENERATED), 'Passphrase im Protokoll');
  const path = join(temp, 'backup.tsbackup');
  await writeFile(path, file);
  const { header: createdHeader } = await readBackupHeader(path);
  assert.equal(createdHeader.format, 2);
  assert.equal(createdHeader.kdf.N, 2 ** 18);
  assert.ok(!file.includes(Buffer.from('Drucker defekt')) && !file.includes(Buffer.from('root-a')), 'Klartext in der Sicherungsdatei');

  // --- Installation B (andere KEK, andere Kennung) ---
  const b = await installation('b');
  // Abgeschlossene Neuverschluesselung in B: darf nach dem Einspielen nicht als erledigt stehen bleiben.
  await db.insertInto('crypto_jobs').values({ job_key: 'tickets.title', last_id: null, processed: 1, failed: 0, target_version: 1, done_at: new Date() }).execute();
  const restore = async payload => b.app.inject({ method: 'POST', url: '/api/v2/system/backup/restore',
    payload: { ...(await stepUp(b.app.sessionUid, b.app.sessionSecret ?? b.totpSecret)), passphrase: GENERATED, sha256, confirm: 'WIEDERHERSTELLEN', ...payload } });
  const upload = await b.app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: file });
  assert.equal(upload.statusCode, 200, upload.body);
  assert.deepEqual({ same: upload.json().sameInstallation, blocker: upload.json().blocker, differences: upload.json().differences }, { same: false, blocker: null, differences: true });
  assert.equal((await restore({})).json().error, 'backup_differences_unconfirmed');
  const restored = await restore({ accept_differences: true });
  assert.equal(restored.statusCode, 200, restored.body);
  const warnings = restored.json().warnings;
  assert.equal(warnings.otherInstallation, true);
  assert.equal(warnings.reencryptFailed, 0);
  // Name, E-Mail, TOTP-Secret, Ticket-Titel und -Beschreibung, Einstellungen, Dateiname und Dateiteil.
  assert.equal(warnings.reencrypted, 8);
  assert.equal(warnings.passkeysOtherAddress, true);

  // Alles mit KEK und Kennung von B lesbar, nichts mehr an A gebunden.
  const user = await db.selectFrom('users').selectAll().where('id', '=', a.uid).executeTakeFirstOrThrow();
  assert.equal(user.installation_id, b.id);
  assert.equal(await b.dec('users.name', 'users', a.uid, 'name', user.name_enc), 'Admin a');
  assert.equal(await b.dec('users.email', 'users', a.uid, 'email', user.email_enc), 'a@example.test');
  assert.equal(await b.dec('users.totp_secret', 'users', a.uid, 'totp_secret', user.totp_secret_enc), a.totpSecret);
  const blind = await ensureDek(db, b.keyProvider, 'blind-index.users.email');
  assert.equal(computeBlindIndex(blind.rawDek, 'a@example.test'), user.email_blind_idx);
  const ticket = await db.selectFrom('tickets').selectAll().where('id', '=', ticketId).executeTakeFirstOrThrow();
  assert.equal(ticket.installation_id, b.id);
  assert.equal(await b.dec('tickets.title', 'tickets', ticketId, 'title', ticket.title), 'Drucker defekt');
  const pref = await db.selectFrom('user_preferences').selectAll().where('user_id', '=', a.uid).executeTakeFirstOrThrow();
  assert.equal(await b.dec('users.preferences', 'user_preferences', a.uid, 'value', pref.value_enc), '{"theme":"dark"}');
  const chunk = await db.selectFrom('file_upload_chunks').selectAll().where('upload_id', '=', uploadId).executeTakeFirstOrThrow();
  assert.equal(await b.dec('file_uploads.data', 'file_uploads', `${uploadId}:0`, 'data', chunk.data_enc), 'QUJD');
  assert.throws(() => fieldCipher.decryptField(ticket.title, { purpose: 'x', keyVersion: 1, rawDek: Buffer.alloc(32), keys: new Map([[1, Buffer.alloc(32)]]) },
    { installationId: a.id, tableName: 'tickets', recordId: ticketId, fieldName: 'title' }));
  const installations = (await db.selectFrom('installations').select('id').execute()).map(row => row.id);
  assert.deepEqual(installations, [b.id]);
  // Schluessel mit der KEK von B umhuellt (die KEK von A wird nicht gebraucht).
  for (const row of await db.selectFrom('data_encryption_keys').selectAll().execute()) await unwrapDekRow(b.keyProvider, row.purpose, row);
  assert.equal(Number((await db.selectFrom('crypto_jobs').select(eb => eb.fn.countAll().as('n')).executeTakeFirst()).n), 0);
  assert.equal(Number((await db.selectFrom('sessions').select(eb => eb.fn.countAll().as('n')).executeTakeFirst()).n), 0);
  assert.ok(await db.selectFrom('mfa_recovery_codes').select('user_id').where('code_hash', '=', recoveryHash(a.uid, 'aaaabbbbccccddddeeeeffff00001111')).executeTakeFirst());
  // Der eingespielte Superadmin kann sich in B mit Passwort und 2FA bestaetigen (TOTP-Secret umgeschluesselt).
  b.app.sessionUid = a.uid; b.app.sessionName = 'root-a'; b.app.sessionSecret = a.totpSecret;

  // --- Sicherung einer AELTEREN Version mit inzwischen entfallener Spalte: angepasst eingespielt ---
  const opened = await openBackup(path, GENERATED);
  const old = await createBackupWriter(join(temp, 'old.tsbackup'), PASSPHRASE, { installationId: a.id, schemaFingerprint: null, appRelease: '2026.11.01' });
  let meta = null;
  for await (const line of opened.lines()) {
    if (!meta) {
      meta = line;
      await old.write({ ...line, tables: line.tables.map(t => t.name === 'tickets' ? { ...t, columns: [...t.columns, 'legacy_flag'] } : t) });
      continue;
    }
    await old.write(line.t === 'tickets' ? { ...line, r: [...line.r, encodeValue(1)] } : line);
  }
  const oldFile = await readFile((await old.finish()).path);
  const oldUpload = await b.app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: oldFile });
  assert.equal(oldUpload.json().relation, 'older');
  const oldRestore = await b.app.inject({ method: 'POST', url: '/api/v2/system/backup/restore', payload: { ...(await stepUp(a.uid, a.totpSecret)), passphrase: PASSPHRASE,
    sha256: createHash('sha256').update(oldFile).digest('hex'), confirm: 'WIEDERHERSTELLEN', accept_differences: true } });
  assert.equal(oldRestore.statusCode, 200, oldRestore.body);
  assert.deepEqual(oldRestore.json().warnings.skippedColumns, ['tickets.legacy_flag']);
  const again = await db.selectFrom('tickets').selectAll().where('id', '=', ticketId).executeTakeFirstOrThrow();
  assert.equal(await b.dec('tickets.title', 'tickets', ticketId, 'title', again.title), 'Drucker defekt');

  // --- Sicherung einer NEUEREN Version: abgelehnt, nichts geaendert ---
  const newer = await createBackupWriter(join(temp, 'newer.tsbackup'), PASSPHRASE, { installationId: b.id, schemaFingerprint: null, appRelease: '2099.01.01' });
  await newer.write({ kind: 'meta', tables: [], keys: [] });
  const newerFile = await readFile((await newer.finish()).path);
  await b.app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: newerFile });
  const newerRestore = await b.app.inject({ method: 'POST', url: '/api/v2/system/backup/restore', payload: { ...(await stepUp(a.uid, a.totpSecret)), passphrase: PASSPHRASE,
    sha256: createHash('sha256').update(newerFile).digest('hex'), confirm: 'WIEDERHERSTELLEN', accept_differences: true } });
  assert.equal(newerRestore.json().error, 'backup_newer_version');
  assert.ok(await db.selectFrom('tickets').select('id').where('id', '=', ticketId).executeTakeFirst());

  // --- Sicherung im alten Format 1 (bis 2026.11.29: DEKs mit der KEK umhuellt, als Tabellenzeilen) ---
  // Wird nachgebaut wie damals erzeugt: in DERSELBEN Installation einspielbar, die Schluessel werden mit
  // der KEK dieser Installation ausgepackt.
  const legacyFile = await (async () => {
    const tables = (await loadTableSchemas(db)).map(({ name, columns }) => ({ name, columns }));
    const keyColumns = ['id', 'purpose', 'key_version', 'wrapped_dek', 'active', 'created_at', 'kek_version', 'wrap_format'];
    tables.push({ name: 'data_encryption_keys', columns: keyColumns });
    const lines = [JSON.stringify({ kind: 'meta', tables })];
    for (const table of tables) {
      for (const row of await db.selectFrom(table.name).selectAll().execute()) {
        lines.push(JSON.stringify({ t: table.name, r: table.columns.map(column => encodeValue(row[column])) }));
      }
    }
    const salt = randomBytes(16); const iv = randomBytes(12); const kdf = { N: 2 ** 14, r: 8, p: 1 };
    const header = Buffer.from(JSON.stringify({ format: 1, installationId: b.id, schemaFingerprint: null, createdAt: new Date().toISOString(),
      createdBy: 'root-a', kdf: { name: 'scrypt', ...kdf, salt: salt.toString('base64') }, iv: iv.toString('base64') }));
    const length = Buffer.alloc(4); length.writeUInt32BE(header.length);
    const prefix = Buffer.concat([Buffer.from('TICKETSYSTEM-BACKUP-1\n', 'ascii'), length, header]);
    const key = scryptSync(PASSPHRASE.normalize('NFC'), salt, 32, { ...kdf, maxmem: 512 * 1024 * 1024 });
    const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(prefix);
    const body = Buffer.concat([cipher.update(gzipSync(lines.join('\n') + '\n')), cipher.final()]);
    return Buffer.concat([prefix, body, cipher.getAuthTag()]);
  })();
  const legacyUpload = await b.app.inject({ method: 'PUT', url: '/api/v2/system/backup/upload', headers: { 'content-type': 'application/octet-stream' }, payload: legacyFile });
  assert.deepEqual({ format: legacyUpload.json().format, relation: legacyUpload.json().relation, blocker: legacyUpload.json().blocker }, { format: 1, relation: 'older', blocker: null });
  const legacyRestore = await b.app.inject({ method: 'POST', url: '/api/v2/system/backup/restore', payload: { ...(await stepUp(a.uid, a.totpSecret)), passphrase: PASSPHRASE,
    sha256: createHash('sha256').update(legacyFile).digest('hex'), confirm: 'WIEDERHERSTELLEN', accept_differences: true } });
  assert.equal(legacyRestore.statusCode, 200, legacyRestore.body);
  const legacyTicket = await db.selectFrom('tickets').selectAll().where('id', '=', ticketId).executeTakeFirstOrThrow();
  assert.equal(await b.dec('tickets.title', 'tickets', ticketId, 'title', legacyTicket.title), 'Drucker defekt');

  await a.app.close(); await b.app.close();
  console.log('Backup portability: other installation (KEK + ID), older version adjusted, newer version refused, legacy format 1 restored: OK');
} finally {
  await db.destroy();
  await rm(temp, { recursive: true, force: true });
}
