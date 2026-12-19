// Destructive ONLY inside the explicitly named disposable CI test database.
// Prueft gegen eine echte MariaDB (in CI zusaetzlich mit TZ=Europe/Berlin fuer MariaDB und Node):
// Upgrade einer bestehenden Installation ohne Datenverlust, Neuinstallation, Gleichheit beider Wege,
// Lesbarkeit und Neuverschluesselung des alten Feldformats, DEK-/KEK-Rotation, Blind-Index-Neuaufbau,
// UTC-Sitzungszeitzone und die dauerhafte Mail-Warteschlange.
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { loadEnv } from '../server/dist/config/env.js';
import { createDb } from '../server/dist/db/connection.js';
import { syncSchema, planSchemaSync, SCHEMA_FINGERPRINT, appliedSchemaFingerprint } from '../server/dist/db/schemaSync.js';
import { appendKekVersion, createFileKeyProvider, retireKekVersions } from '../server/dist/crypto/keyProvider.js';
import { ensureDek } from '../server/dist/crypto/dekService.js';
import { computeBlindIndex, describeStoredField, fieldCipher } from '../server/dist/crypto/fieldCrypto.js';
import { cryptoStatus, pruneRetiredDeks, reencryptAll, rewrapAllDeks, rotateDek } from '../server/dist/crypto/rotation.js';
import { queueMail, drainMailQueue } from '../server/dist/mail/queue.js';
import { isAccountExpired } from '../server/dist/domain/accountValidity.js';
import { forwardAuditLog } from '../server/dist/domain/auditForward.js';
import { createRateLimitStore } from '../server/dist/http/rateLimitStore.js';
import { withTicketSequence } from '../server/dist/domain/ticketCounter.js';
import { afterCursor, visibleTickets } from '../server/dist/domain/ticketQuery.js';
import { applyRetention, DEFAULT_RETENTION, previewRetention, runLogRetention } from '../server/dist/domain/retention.js';
import { backfillFirstResponses, reportGroup, reportSummary } from '../server/dist/domain/reports.js';
import { removeOutlookLeftovers } from '../server/dist/jobs/maintenance.js';

assert.equal(process.env.DB_NAME, 'ticketsystem_security_ci', 'Use only the disposable CI database');
const temp = await mkdtemp(join(tmpdir(), 'ticket-security-ci-'));
process.env.KEK_FILE_PATH = join(temp, 'app.kek');
// Altes KEK-Format: eine einzige base64-Zeile (gilt als Version 1).
const legacyKek = randomBytes(32);
await writeFile(process.env.KEK_FILE_PATH, legacyKek.toString('base64') + '\n', { mode: 0o600 });
const env = loadEnv();
const db = createDb(env, 'schema');
const provider = () => createFileKeyProvider(env.KEK_FILE_PATH);
const inst = env.INSTALLATION_ID;

// --- Werkzeuge, die das bisherige Format nachbilden (Stand 11/2026) ---
const legacyDeks = new Map();
const gcm = (key, plaintext, aad) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
};
const legacyDek = async purpose => {
  if (!legacyDeks.has(purpose)) {
    const raw = randomBytes(32);
    legacyDeks.set(purpose, raw);
    await sql`INSERT INTO data_encryption_keys (purpose, key_version, wrapped_dek, active) VALUES (${purpose}, 1, ${gcm(legacyKek, raw, null)}, 1)`.execute(db);
  }
  return legacyDeks.get(purpose);
};
const legacyEncrypt = async (tableName, recordId, fieldName, value, purpose = `${tableName}.${fieldName}`) =>
  gcm(await legacyDek(purpose), Buffer.from(value, 'utf8'), Buffer.from([inst, '1', tableName, recordId, fieldName, '1'].join('\x1f'), 'utf8'));
const decrypt = async (purpose, tableName, recordId, fieldName, value) =>
  fieldCipher.decryptField(value, await ensureDek(db, provider(), purpose), { installationId: inst, tableName, recordId, fieldName });
const encrypt = async (purpose, tableName, recordId, fieldName, value) =>
  fieldCipher.encryptField(value, await ensureDek(db, provider(), purpose), { installationId: inst, tableName, recordId, fieldName });
const columnsOf = async () => (await sql`SELECT TABLE_NAME AS t, COLUMN_NAME AS c, COLUMN_TYPE AS type, IS_NULLABLE AS n
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, COLUMN_NAME`.execute(db)).rows;
// FOREIGN_KEY_CHECKS gilt je Verbindung -- deshalb auf einer festen Verbindung.
const withoutForeignKeys = work => db.connection().execute(async conn => {
  await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(conn);
  try { await work(conn); } finally { await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(conn); }
});
const dropAll = () => withoutForeignKeys(async conn => {
  for (const { t } of (await sql`SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`.execute(conn)).rows) {
    await sql`DROP TABLE ${sql.table(t)}`.execute(conn);
  }
});

try {
  await dropAll();
  // 1. Bestehende Installation im Stand 11/2026 mit Daten im alten Feldformat.
  const fixture = await readFile(new URL('./fixtures/legacy-schema-2026-11.sql', import.meta.url), 'utf8');
  await withoutForeignKeys(async conn => {
    for (const statement of fixture.split(/;\s*\n/).map(s => s.replace(/^--.*$/gm, '').trim()).filter(Boolean)) await sql.raw(statement).execute(conn);
  });
  await sql`INSERT INTO kysely_migration (name, timestamp) VALUES ('0064_user_profile', '2026-11-01')`.execute(db);
  await sql`INSERT INTO app_settings (id, company_name, portal_name) VALUES (1, 'Firma', 'Portal')`.execute(db);
  await sql`INSERT INTO installations (id, schema_version) VALUES (${inst}, 1)`.execute(db);
  const uid = '11111111-1111-4111-8111-111111111111';
  const ticketId = '22222222-2222-4222-8222-222222222222';
  const blindRaw = await legacyDek('blind-index.users.email');
  await sql`INSERT INTO users (id, username, name_enc, email_enc, email_blind_idx, password_hash, role, installation_id)
    VALUES (${uid}, 'legacy', ${await legacyEncrypt('users', uid, 'name', 'Legacy Person')}, ${await legacyEncrypt('users', uid, 'email', 'legacy@example.org')},
      ${computeBlindIndex(blindRaw, 'legacy@example.org')}, 'unused', 'superadmin', ${inst})`.execute(db);
  await sql`INSERT INTO tickets (id, ticket_number, title, description, created_by_user_id, created_by_username, status, priority, type, waiting_message, installation_id)
    VALUES (${ticketId}, '00001', ${await legacyEncrypt('tickets', ticketId, 'title', 'Drucker defekt')}, ${await legacyEncrypt('tickets', ticketId, 'description', 'Beschreibung')},
      ${uid}, 'legacy', 'Neu', 'Normal', 'ticket', ${await legacyEncrypt('tickets', ticketId, 'waiting_message', 'Rueckfrage')}, ${inst})`.execute(db);
  const before = { users: 1, tickets: 1 };

  // 2. Abgleich: legt Neues an, entfernt die Migrationsverwaltung, laesst Daten unangetastet.
  assert.equal(Number((await sql`SELECT COUNT(*) AS n FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ticket_work_timers' AND COLUMN_NAME = 'todo_id'`.execute(db)).rows[0].n), 0,
    'Upgrade-Fixture muss den fehlenden Todo-Fremdschluessel abdecken');
  const report = await syncSchema(db);
  const addTodoColumn = report.actions.findIndex(action => action.includes('ticket_work_timers.todo_id angelegt'));
  const addTodoForeignKey = report.actions.findIndex(action => action.includes('fk_ticket_work_timers_todo_id'));
  assert.ok(addTodoColumn >= 0 && addTodoForeignKey > addTodoColumn, 'Todo-Spalte vor Fremdschluessel anlegen');
  const todoForeignKey = (await sql`SELECT REFERENCED_TABLE_NAME AS parent_table
    FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ticket_work_timers' AND COLUMN_NAME = 'todo_id' AND REFERENCED_TABLE_NAME IS NOT NULL`.execute(db)).rows;
  assert.deepEqual(todoForeignKey.map(row => row.parent_table), ['admin_todos']);
  assert.ok(report.actions.some(a => a.includes('data_encryption_keys.kek_version')), 'neue Spalte angelegt');
  assert.ok(report.actions.some(a => a.includes('crypto_jobs')) && report.actions.some(a => a.includes('schema_state')));
  assert.ok(report.actions.some(a => a.includes('kysely_migration')), 'Migrationsverwaltung entfernt');
  assert.ok(report.actions.some(a => a.includes('users.name_enc angepasst')), 'zu knappe Spalte verlustfrei erweitert');
  assert.ok(report.warnings.some(w => w.includes('installations.schema_version')), 'nicht mehr genutzte Spalte bleibt erhalten');
  assert.ok(report.actions.some(a => a.includes('ticket_calendar_events')), 'Tabelle der entfernten Outlook-Anbindung geloescht');
  assert.equal(Number((await sql`SELECT COUNT(*) AS n FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME LIKE 'outlook%'`.execute(db)).rows[0].n), 0, 'Outlook-Zugangsdaten geloescht');
  await sql`UPDATE app_settings SET config_json = JSON_SET(COALESCE(config_json, '{}'), '$.outlookConfig', JSON_OBJECT('clientId', 'x'), '$.modules', JSON_OBJECT('sla', TRUE, 'outlook', TRUE)) WHERE id = 1`.execute(db);
  await legacyDek('users.outlook_refresh_token');
  await removeOutlookLeftovers(db);
  const cleaned = (await sql`SELECT config_json FROM app_settings WHERE id = 1`.execute(db)).rows[0].config_json;
  assert.doesNotMatch(typeof cleaned === 'string' ? cleaned : JSON.stringify(cleaned), /outlook/, 'Outlook-Einstellungen entfernt');
  assert.match(typeof cleaned === 'string' ? cleaned : JSON.stringify(cleaned), /sla/, 'andere Einstellungen bleiben');
  assert.equal(Number((await sql`SELECT COUNT(*) AS n FROM data_encryption_keys WHERE purpose LIKE '%outlook%'`.execute(db)).rows[0].n), 0);
  assert.equal(await appliedSchemaFingerprint(db), SCHEMA_FINGERPRINT);
  for (const [table, count] of Object.entries(before)) {
    assert.equal(Number((await sql`SELECT COUNT(*) AS n FROM ${sql.table(table)}`.execute(db)).rows[0].n), count, `${table} vollstaendig`);
  }
  assert.equal((await syncSchema(db)).actions.length, 0, 'zweiter Lauf findet nichts mehr');
  assert.equal((await planSchemaSync(db)).steps.length, 0);

  // 3. Altes Format bleibt lesbar (DEK ohne AAD-Bindung, KEK-Datei im alten Format).
  const ticket = await db.selectFrom('tickets').selectAll().where('id', '=', ticketId).executeTakeFirstOrThrow();
  assert.equal(describeStoredField(ticket.title).format, 0);
  assert.equal(await decrypt('tickets.title', 'tickets', ticketId, 'title', ticket.title), 'Drucker defekt');

  // 4. Neuverschluesselung bringt alles ins aktuelle Format und setzt nach einem Abbruch fort.
  const partial = await reencryptAll({ db, keyProvider: provider(), installationId: inst }, 0);
  assert.equal(partial.complete, false);
  const full = await reencryptAll({ db, keyProvider: provider(), installationId: inst });
  assert.equal(full.complete, true); assert.equal(full.failed, 0); assert.ok(full.updated >= 5);
  const converted = await db.selectFrom('tickets').selectAll().where('id', '=', ticketId).executeTakeFirstOrThrow();
  assert.deepEqual(describeStoredField(converted.title), { format: 1, keyVersion: 1 });
  assert.equal(await decrypt('tickets.title', 'tickets', ticketId, 'title', converted.title), 'Drucker defekt');
  assert.equal(await decrypt('tickets.waiting_message', 'tickets', ticketId, 'waiting_message', converted.waiting_message), 'Rueckfrage');
  assert.equal((await reencryptAll({ db, keyProvider: provider(), installationId: inst })).updated, 0);

  // 5. DEK-Rotation: alte Werte bleiben lesbar, Neuverschluesselung hebt sie auf die neue Version.
  assert.equal(await rotateDek(db, provider(), 'tickets.title', 'ci'), 2);
  assert.equal(await decrypt('tickets.title', 'tickets', ticketId, 'title', converted.title), 'Drucker defekt');
  await reencryptAll({ db, keyProvider: provider(), installationId: inst });
  const rotated = await db.selectFrom('tickets').select('title').where('id', '=', ticketId).executeTakeFirstOrThrow();
  assert.equal(describeStoredField(rotated.title).keyVersion, 2);
  assert.equal(await pruneRetiredDeks(db), 1);
  assert.equal(await decrypt('tickets.title', 'tickets', ticketId, 'title', rotated.title), 'Drucker defekt');

  // 6. Blind-Index-Rotation: Index wird neu berechnet, Suche trifft weiter.
  await rotateDek(db, provider(), 'blind-index.users.email', 'ci');
  await reencryptAll({ db, keyProvider: provider(), installationId: inst });
  const blind = await ensureDek(db, provider(), 'blind-index.users.email');
  const userRow = await db.selectFrom('users').select('email_blind_idx').where('id', '=', uid).executeTakeFirstOrThrow();
  assert.equal(userRow.email_blind_idx, computeBlindIndex(blind.rawDek, 'legacy@example.org'));

  // 7. KEK-Rotation: neue KEK, alle DEKs neu umhuellt und an Zweck/Version gebunden, alte KEK entfernt.
  assert.equal(await appendKekVersion(env.KEK_FILE_PATH), 2);
  assert.ok(await rewrapAllDeks(db, provider()) > 0);
  const status = await cryptoStatus(db, provider());
  assert.deepEqual(status.dekKekVersions, [2]); assert.equal(status.unboundWraps, 0);
  assert.deepEqual(await retireKekVersions(env.KEK_FILE_PATH, new Set([2])), [1]);
  assert.equal(await decrypt('tickets.title', 'tickets', ticketId, 'title', rotated.title), 'Drucker defekt');
  // Eine DEK-Zeile laesst sich nicht als DEK eines anderen Zwecks ausgeben (AAD-Bindung).
  const titleRow = await db.selectFrom('data_encryption_keys').select('wrapped_dek').where('purpose', '=', 'tickets.title').where('active', '=', true).executeTakeFirstOrThrow();
  const descriptionRow = await db.selectFrom('data_encryption_keys').select('wrapped_dek').where('purpose', '=', 'tickets.description').executeTakeFirstOrThrow();
  await db.updateTable('data_encryption_keys').set({ wrapped_dek: titleRow.wrapped_dek }).where('purpose', '=', 'tickets.description').execute();
  await assert.rejects(ensureDek(db, provider(), 'tickets.description'));
  await db.updateTable('data_encryption_keys').set({ wrapped_dek: descriptionRow.wrapped_dek }).where('purpose', '=', 'tickets.description').execute();

  // 8. Manipulierte Werte werden gemeldet, nie ueberschrieben.
  await db.updateTable('tickets').set({ waiting_message: Buffer.from('manipuliert') }).where('id', '=', ticketId).execute();
  await rotateDek(db, provider(), 'tickets.waiting_message', 'ci');
  const tampered = await reencryptAll({ db, keyProvider: provider(), installationId: inst });
  assert.equal(tampered.failed, 1);
  assert.equal((await db.selectFrom('tickets').select('waiting_message').where('id', '=', ticketId).executeTakeFirstOrThrow()).waiting_message.toString(), 'manipuliert');
  await assert.rejects(pruneRetiredDeks(db), /nicht neu verschluesselt/);

  // 9. Sitzungszeitzone UTC, auch wenn MariaDB/Node in Europe/Berlin laufen.
  const tz = (await sql`SELECT @@session.time_zone AS tz, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS diff`.execute(db)).rows[0];
  assert.equal(tz.tz, '+00:00'); assert.equal(Number(tz.diff), 0);
  const noteId = '55555555-5555-4555-8555-555555555555';
  await db.insertInto('notifications').values({ id: noteId, recipient_user_id: uid, recipient_username: 'legacy', type: 'ci', ticket_id: null, message: await encrypt('notifications.message', 'notifications', noteId, 'message', 'Hallo') }).execute();
  const created = (await db.selectFrom('notifications').select('created_at').where('id', '=', noteId).executeTakeFirstOrThrow()).created_at;
  assert.ok(Math.abs(created.getTime() - Date.now()) < 60_000, `DEFAULT CURRENT_TIMESTAMP in UTC (${created.toISOString()})`);

  // 10. Constraints des Schemas auf echter MariaDB.
  const timerId = '33333333-3333-4333-8333-333333333333';
  await db.insertInto('ticket_work_timers').values({ id: timerId, user_id: uid, ticket_id: ticketId, started_at: new Date(), stopped_at: null }).execute();
  await assert.rejects(db.insertInto('ticket_work_timers').values({ id: 'duplicate', user_id: uid, ticket_id: ticketId, started_at: new Date(), stopped_at: null }).execute());
  await db.deleteFrom('ticket_work_timers').where('id', '=', timerId).execute();
  await db.insertInto('user_passkeys').values({ id: 'case-Sensitive-Key', user_id: uid, public_key: Buffer.from('test'), counter: 0, label: 'CI key', transports_json: '[]' }).execute();
  assert.equal(await db.selectFrom('user_passkeys').select('id').where('id', '=', 'case-sensitive-key').executeTakeFirst(), undefined);
  await db.deleteFrom('user_passkeys').where('user_id', '=', uid).execute();
  await db.updateTable('users').set({ account_valid_until: '2026-10-22' }).where('id', '=', uid).execute();
  const limited = await db.selectFrom('users').select('account_valid_until').where('id', '=', uid).executeTakeFirstOrThrow();
  assert.equal(isAccountExpired(limited.account_valid_until, new Date('2026-10-22T21:59:59Z')), false);
  assert.equal(isAccountExpired(limited.account_valid_until, new Date('2026-10-22T22:00:00Z')), true);
  const uploadOwner = '44444444-4444-4444-8444-444444444444';
  const uploadId = '77777777-7777-4777-8777-777777777777';
  await db.insertInto('users').values({ id: uploadOwner, username: 'upload-owner',
    name_enc: await encrypt('users.name', 'users', uploadOwner, 'name', 'Upload Owner'),
    email_enc: await encrypt('users.email', 'users', uploadOwner, 'email', 'upload-owner@example.org'),
    email_blind_idx: 'b'.repeat(64), password_hash: 'unused', role: 'user', installation_id: inst }).execute();
  const uploadBytes = Buffer.alloc(8 * 1024 * 1024, 65);
  await db.insertInto('file_uploads').values({ id: uploadId, owner_user_id: uploadOwner, ticket_id: ticketId, article_id: null,
    filename: await encrypt('file_uploads.filename', 'file_uploads', uploadId, 'filename', 'private.txt'), mime_type: 'text/plain',
    size_bytes: uploadBytes.length, received_bytes: uploadBytes.length, completed: true }).execute();
  await db.insertInto('file_upload_chunks').values({ upload_id: uploadId, part: 0,
    data_enc: await encrypt('file_uploads.data', 'file_uploads', uploadId + ':0', 'data', uploadBytes.toString('base64')) }).execute();
  await db.deleteFrom('users').where('id', '=', uploadOwner).execute();
  assert.equal((await db.selectFrom('file_uploads').select('owner_user_id').where('id', '=', uploadId).executeTakeFirstOrThrow()).owner_user_id, null);
  const chunk = await db.selectFrom('file_upload_chunks').select('data_enc').where('upload_id', '=', uploadId).executeTakeFirstOrThrow();
  assert.deepEqual(Buffer.from(await decrypt('file_uploads.data', 'file_uploads', uploadId + ':0', 'data', chunk.data_enc), 'base64'), uploadBytes);
  await db.deleteFrom('file_uploads').where('id', '=', uploadId).execute();
  assert.equal((await db.selectFrom('file_upload_chunks').select('part').where('upload_id', '=', uploadId).execute()).length, 0);

  // 11. Dauerhafte Mail-Warteschlange (run_after/attempts haengen an der Sitzungszeitzone).
  const deps = { db, env, keyProvider: provider() };
  await db.updateTable('app_settings').set({ smtp_host: '127.0.0.1', smtp_port: 1, smtp_from: 'test@example.org',
    config_json: JSON.stringify({ emailAdvancedConfig: { transportSecurity: 'opportunistic' } }) }).where('id', '=', 1).execute();
  await queueMail(deps, 'test@example.org', 'Queued subject', 'Private queued body');
  await drainMailQueue(deps);
  const job = await db.selectFrom('jobs').selectAll().where('type', '=', 'smtp.delivery').executeTakeFirstOrThrow();
  assert.equal(job.status, 'queued'); assert.equal(job.attempts, 1);
  assert.ok(!job.payload_json.includes('Private queued body'));
  const mail = JSON.parse(await decrypt('jobs.mail_payload', 'jobs', job.idempotency_key, 'mail_payload', Buffer.from(JSON.parse(job.payload_json).ciphertext, 'base64')));
  assert.deepEqual(mail, { to: 'test@example.org', subject: 'Queued subject', text: 'Private queued body' });

  // 12. Enge Rate-Limits zaehlen in der Datenbank und ueberstehen einen Neustart (Review Punkt 10).
  const incr = store => new Promise((resolve, reject) => store.incr('203.0.113.7', (e, r) => e ? reject(e) : resolve(r), 60_000, 5));
  const route = { routeInfo: { method: 'POST', url: '/api/v1/auth/login' } };
  const loginLimit = new (createRateLimitStore(db))().child(route);
  await incr(loginLimit); await incr(loginLimit);
  const afterRestart = new (createRateLimitStore(db))().child(route);
  assert.equal((await incr(afterRestart)).current, 3);
  assert.ok(!(await sql`SELECT rate_key FROM rate_limit_counters`.execute(db)).rows.some(r => r.rate_key.includes('203.0.113.7')), 'IP nicht im Klartext');

  // 13. Gleichzeitiges Anlegen: jede Anfrage bekommt eine eigene Nummer. Fehlgeschlagenes verbraucht keine.
  const agent = '55555555-5555-4555-8555-555555555555', author = '66666666-6666-4666-8666-666666666666';
  for (const [id, role] of [[agent, 'admin'], [author, 'user']]) {
    await db.insertInto('users').values({ id, username: `report-${role}`, name_enc: await encrypt('users.name', 'users', id, 'name', role),
      email_enc: await encrypt('users.email', 'users', id, 'email', `${role}@example.org`), email_blind_idx: id.replaceAll('-', '').padEnd(64, '0'),
      password_hash: 'unused', role, installation_id: inst }).execute();
  }
  // Alle am selben Zeitpunkt erstellt: so faellt auf, wenn das Blaettern nur nach der Zeit geht.
  const createdAt = new Date('2026-06-01T08:00:00Z');
  const ids = Array.from({ length: 25 }, (_, index) => `88888888-8888-4888-8888-8888888888${String(index).padStart(2, '0')}`);
  const secret = { title: await encrypt('tickets.title', 'tickets', 'x', 'title', 'x'), description: await encrypt('tickets.description', 'tickets', 'x', 'description', 'x') };
  const sequences = [];
  await assert.rejects(withTicketSequence(db, async () => { throw new Error('abgebrochen'); }), /abgebrochen/);
  await Promise.all(ids.map((id, index) => withTicketSequence(db, async (trx, sequence) => {
    sequences.push(sequence);
    await trx.insertInto('tickets').values({ id, ticket_number: `REP-${sequence}`, ...secret, priority: 'Normal', category: index % 2 ? 'IT' : 'Personal', type: 'ticket',
      created_by_user_id: author, created_by_username: 'report-user', assigned_to_user_id: agent, assigned_to_username: 'report-admin', status: 'Neu',
      created_at: createdAt, sla_due_at: new Date('2026-06-02T08:00:00Z'), installation_id: inst }).execute();
  })));
  assert.equal(new Set(sequences).size, ids.length, 'Ticketnummern sind eindeutig');
  assert.equal(Math.max(...sequences) - Math.min(...sequences), ids.length - 1, 'und lueckenlos');

  // 14. Blaettern liefert jedes sichtbare Ticket genau einmal, fremde nie.
  const scopeOf = (uid, role) => ({ uid, role, all: false, visibleGroupIds: new Set(), participantTicketIds: new Set() });
  const pages = async scope => {
    const found = [];
    for (let cursor = null; ;) {
      let query = db.selectFrom('tickets').select(['id', 'created_at']).where('created_at', '=', createdAt).where(visibleTickets(scope));
      if (cursor) query = query.where(afterCursor('tickets.created_at', cursor));
      const rows = await query.orderBy('created_at', 'desc').orderBy('tickets.id', 'desc').limit(7).execute();
      if (!rows.length) return found;
      found.push(...rows.map(row => row.id));
      cursor = { at: new Date(rows.at(-1).created_at).toISOString(), id: rows.at(-1).id };
    }
  };
  assert.deepEqual(await pages(scopeOf(author, 'user')), [...ids].reverse());
  assert.deepEqual(await pages(scopeOf(agent, 'admin')), [...ids].reverse());
  assert.deepEqual(await pages(scopeOf(uploadOwner, 'user')), []);

  // 15. Auswertung: erste Antwort nachgetragen, Fristen, archivierte zaehlen mit, zusammengefuehrte nicht.
  const message = async (ticket, sender, role, at) => db.insertInto('ticket_messages').values({ id: `99999999-9999-4999-8999-${role === 'user' ? '1' : '2'}${ticket.slice(-11)}`,
    ticket_id: ticket, sender_user_id: sender, sender_username: role, sender_name: role, sender_role: role, content: await encrypt('ticket_messages.content', 'ticket_messages', 'x', 'content', 'x'), created_at: new Date(at) }).execute();
  await message(ids[0], author, 'user', '2026-06-01T08:10:00Z');
  await message(ids[0], agent, 'admin', '2026-06-01T09:00:00Z');
  assert.equal(await backfillFirstResponses(db), 1);
  assert.equal(await backfillFirstResponses(db), 0, 'nur einmal');
  await db.updateTable('tickets').set({ status: 'Geschlossen', closed_at: new Date('2026-06-01T10:00:00Z'), archived_at: new Date('2026-06-05T10:00:00Z') }).where('id', '=', ids[0]).execute();
  await db.updateTable('tickets').set({ status: 'Geschlossen', closed_at: new Date('2026-06-03T08:00:00Z') }).where('id', '=', ids[1]).execute();
  await db.updateTable('tickets').set({ merged_into_ticket_id: ids[0] }).where('id', '=', ids[2]).execute();
  const june = { since: new Date('2026-06-01T00:00:00Z'), until: new Date('2026-07-01T00:00:00Z') };
  assert.deepEqual(await reportSummary(db, scopeOf(author, 'user'), june, new Date('2026-06-04T08:00:00Z')), {
    created: 24, closed: 2, avgFirstResponseSeconds: 3600, avgResolutionSeconds: 25 * 3600, withDeadline: 2, deadlineMet: 1, open: 22, overdue: 22 });
  assert.deepEqual((await reportGroup(db, scopeOf(author, 'user'), june, { group: 'category', limit: 1, offset: 0 })), { rows: [{ key: 'IT', count: 12 }], nextOffset: 1 });
  assert.deepEqual((await reportGroup(db, scopeOf(author, 'user'), june, { group: 'staff', limit: 5, offset: 0 })).rows,
    [{ key: 'report-admin', count: 24, closed: 2, avgFirstResponseSeconds: 3600 }]);

  // 16. Aufbewahrung: Anonymisieren erhaelt die Auswertung, Loeschen entfernt alles, eine Loeschsperre schuetzt.
  const later = new Date('2026-12-01T00:00:00Z');
  const retention = async config => {
    const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirstOrThrow();
    await db.updateTable('app_settings').set({ config_json: JSON.stringify({ ...JSON.parse(row.config_json || '{}'), retentionConfig: config }) }).where('id', '=', 1).execute();
  };
  const anonymize = { ...DEFAULT_RETENTION, tickets: { action: 'anonymize', days: 30 } };
  await db.updateTable('tickets').set({ retention_hold: true }).where('id', '=', ids[1]).execute();
  // ids[0] ist beendet und ids[2] darin zusammengefuehrt (nie geschlossen oder archiviert); ids[1] ist gesperrt.
  const previewBefore = await previewRetention(db, anonymize, later);
  assert.equal(previewBefore.held, 1);
  await retention(anonymize);
  const anonymized = await applyRetention({ db, env, keyProvider: provider() }, later);
  assert.equal(anonymized.tickets_anonymized, previewBefore.anonymize, 'Vorschau und Ausfuehrung stimmen ueberein');
  const row0 = await db.selectFrom('tickets').selectAll().where('id', '=', ids[0]).executeTakeFirstOrThrow();
  assert.equal(row0.created_by_user_id, null);
  assert.equal(await decrypt('tickets.title', 'tickets', ids[0], 'title', row0.title), 'Anonymisiert');
  assert.equal((await db.selectFrom('ticket_messages').select('id').where('ticket_id', '=', ids[0]).execute()).length, 0);
  assert.equal((await db.selectFrom('tickets').select('created_by_user_id').where('id', '=', ids[1]).executeTakeFirstOrThrow()).created_by_user_id, author);
  const everything = { uid: 'boss', role: 'superadmin', all: true, visibleGroupIds: new Set(), participantTicketIds: new Set() };
  assert.equal((await reportSummary(db, everything, june, later)).closed, 2, 'Auswertung bleibt vollstaendig');
  assert.deepEqual(await applyRetention({ db, env, keyProvider: provider() }, later), { tickets_anonymized: 0 }, 'nur einmal');
  await retention({ ...DEFAULT_RETENTION, tickets: { action: 'delete', days: 30 } });
  await applyRetention({ db, env, keyProvider: provider() }, later);
  assert.deepEqual((await db.selectFrom('tickets').select('id').where('id', 'in', [ids[0], ids[1]]).execute()).map(row => row.id), [ids[1]]);
  await runLogRetention({ db });
  await retention(undefined);

  // Protokolluebertragung (SIEM): jeder Eintrag genau einmal und in der richtigen Reihenfolge, auch bei gleichem Zeitpunkt.
  await db.updateTable('app_settings').set({ audit_forward_json: JSON.stringify({ enabled: true, host: 'siem.example.com', port: 6514, caPem: '' }), audit_forward_cursor: '2019-12-31 23:59:59|' }).where('id', '=', 1).execute();
  const auditIds = [...Array(1200)].map(() => randomUUID());
  for (let i = 0; i < auditIds.length; i += 300) {
    await db.insertInto('global_audit_log').values(auditIds.slice(i, i + 300).map((id, index) => ({ id, actor_username: 'siem', action: 'siem.test', created_at: new Date(Date.UTC(2020, 0, 1, 0, 0, Math.floor((i + index) / 400))) }))).execute();
  }
  const forwarded = [];
  await forwardAuditLog(db, 'localhost', async (_config, messages) => { forwarded.push(...messages.map(message => JSON.parse(message.slice(message.indexOf('{'))))); });
  const mine = forwarded.filter(entry => entry.action === 'siem.test');
  assert.deepEqual(mine.map(entry => entry.id).sort(), [...auditIds].sort());
  assert.deepEqual(mine.map(entry => entry.time), mine.map(entry => entry.time).sort());
  assert.equal(await forwardAuditLog(db, 'localhost', async () => { throw new Error('nichts mehr zu senden'); }), 0);
  await db.updateTable('app_settings').set({ audit_forward_json: null, audit_forward_cursor: null }).where('id', '=', 1).execute();

  // 17. Neuinstallation ergibt exakt dasselbe Schema wie die aktualisierte Installation
  // (bis auf die bewusst behaltene, nicht mehr genutzte Spalte).
  const upgraded = (await columnsOf()).filter(c => !(c.t === 'installations' && c.c === 'schema_version'));
  await dropAll();
  await syncSchema(db);
  const freshTodoForeignKeys = (await sql`SELECT REFERENCED_TABLE_NAME AS parent_table
    FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ticket_work_timers' AND COLUMN_NAME = 'todo_id' AND REFERENCED_TABLE_NAME IS NOT NULL`.execute(db)).rows;
  assert.deepEqual(freshTodoForeignKeys.map(row => row.parent_table), ['admin_todos'], 'Todo-Fremdschluessel auch bei Neuinstallation vorhanden');
  assert.deepEqual(await columnsOf(), upgraded);
  assert.equal(Number((await sql`SELECT COUNT(*) AS n FROM app_settings WHERE id = 1`.execute(db)).rows[0].n), 1);
  console.log(`MariaDB schema sync, upgrade without data loss, format conversion, key rotation, UTC sessions and mail retry: OK (TZ=${process.env.TZ || 'unset'})`);
} finally {
  await db.destroy(); await rm(temp, { recursive: true, force: true });
}
