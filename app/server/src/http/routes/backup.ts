// Datenbank-Sicherung erstellen und einspielen (Systemeinstellungen > Datensicherung).
// Schutzschichten, alle serverseitig erzwungen:
// 1. Nur Superadmin; der Upload wird schon vor dem Einlesen des Bodys abgewiesen.
// 2. Step-up mit aktuellem Passwort UND eingerichteter Zwei-Faktor-Authentifizierung (TOTP).
// 3. Sicherungs-Passphrase: die Datei ist mit AES-256-GCM verschluesselt, der Schluessel entsteht per scrypt
//    aus einer Passphrase, die der Server zufaellig erzeugt, genau einmal anzeigt und nirgends speichert.
//    Auf der Platte liegt nur diese verschluesselte Datei, und nur bis Download oder Einspielen vorbei sind.
// 4. SHA-256-Hash der Datei: beim Erstellen angezeigt, beim Einspielen exakt wieder anzugeben.
// 5. Andere Installation oder andere Version: nur mit ausdruecklicher Bestaetigung der angezeigten
//    Unterschiede; eine Sicherung aus einer NEUEREN Version wird abgelehnt (domain/backupRestore.ts).
// 6. Schriftliche Bestaetigung ("WIEDERHERSTELLEN"), Ratenbegrenzung, nur ein Vorgang gleichzeitig.
// 7. Vollstaendige Pruefung des Inhalts vor dem ersten Schreibzugriff; das Einspielen selbst
//    laeuft in einer Transaktion -- bei jedem Fehler bleibt der bisherige Stand unveraendert.
// 8. Danach werden alle Sitzungen, gemerkten MFA-Geraete und offenen Auftraege verworfen.
// 9. Jede Aktion (auch abgelehnte Versuche) landet im globalen Audit-Log.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createPendingDownloads } from '../../domain/pendingDownloads.js';
import { requireSuperadmin } from './session.js';
import { routeError } from './routeError.js';
import { requireStepUp } from './stepUp.js';
import {
  BACKUP_MAX_BYTES, BACKUP_PASSPHRASE_MIN, BackupError, type BackupHeader, type BackupKey, type BackupMetaLine, type BackupTableMeta,
  createBackupWriter, decodeValue, encodeValue, fileSha256, generateBackupPassphrase, hashMatches, openBackup, readBackupHeader
} from '../../domain/backup.js';
import { createRowRekeyer, keyringFromBackup, type LiveTable, planRestore } from '../../domain/backupRestore.js';
import { DEK_WRAP_FORMAT, dekWrapAad, unwrapDekRow } from '../../crypto/dekService.js';
import type { Database } from '../../db/types.js';
import { appliedSchemaFingerprint } from '../../db/schemaSync.js';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { delayRetention } from '../../domain/retention.js';
import { alignDerivedData } from '../../jobs/maintenance.js';
import { APP_RELEASE, compareRelease, type ReleaseRelation } from '../../version.js';

export interface BackupRouteDeps { env: Env; keyProvider: KeyProvider }

export const RESTORE_CONFIRMATION = 'WIEDERHERSTELLEN';
// Datenschluessel: nicht als Tabellenzeilen (die sind mit der KEK der Quelle umhuellt), sondern
// unverhuellt im verschluesselten Kopf des Inhalts (meta.keys) -- beim Einspielen neu umhuellt.
export const KEY_TABLE = 'data_encryption_keys';
// Nicht Teil der Sicherung: Schemastand (gehoert zum laufenden Code), Fortschritt der
// Neuverschluesselung, Sitzungen, gemerkte MFA-Geraete/-Ablaeufe (sonst lebten alte Anmeldungen wieder
// auf), Auftragswarteschlange und Sperr-/Zaehlerstaende der Anmeldedrosselung.
export const BACKUP_EXCLUDED_TABLES = new Set(['schema_state', 'crypto_jobs', 'sessions', 'mfa_flows', 'mfa_devices',
  'jobs', 'job_dead_letter', 'rate_limit_counters', 'login_failure_sources', KEY_TABLE]);
// crypto_jobs: Der Fortschritt der Neuverschluesselung gehoert zum ALTEN Datenbestand. Bliebe er
// stehen, gaelte die Neuverschluesselung als fertig und alte Schluesselversionen, die die
// eingespielten Daten noch brauchen, koennten entfernt werden.
const CLEARED_AFTER_RESTORE = ['sessions', 'mfa_flows', 'mfa_devices', 'jobs', 'crypto_jobs'] as const;
const STAGE_TTL_MS = 15 * 60 * 1000;
const DOWNLOAD_TTL_MS = 5 * 60 * 1000;
const INSERT_BATCH_ROWS = 200;
const INSERT_BATCH_BYTES = 2 * 1024 * 1024;

const passphraseSchema = z.string().min(BACKUP_PASSPHRASE_MIN).max(1024);
const restoreSchema = z.object({
  passphrase: passphraseSchema,
  sha256: z.string().trim().min(64).max(200),
  confirm: z.literal(RESTORE_CONFIRMATION),
  // Pflicht, sobald Installation oder Version abweichen (siehe backupPreview).
  accept_differences: z.boolean().optional()
}).passthrough();

// Aktuelle Tabellen/Spalten der Datenbank (ohne berechnete Spalten) -- Grundlage fuer Export und
// fuer den Abgleich beim Einspielen.
export async function loadTableSchemas(db: Kysely<Database>): Promise<LiveTable[]> {
  const rows = (await sql<{ table_name: string; column_name: string; column_key: string; extra: string; nullable: string; def: string | null; data_type: string }>`
    SELECT c.TABLE_NAME AS table_name, c.COLUMN_NAME AS column_name, c.COLUMN_KEY AS column_key, c.EXTRA AS extra,
      c.IS_NULLABLE AS nullable, c.COLUMN_DEFAULT AS def, c.DATA_TYPE AS data_type
    FROM information_schema.COLUMNS c
    JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
    WHERE c.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'
    ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`.execute(db)).rows;
  const tables = new Map<string, LiveTable>();
  for (const row of rows) {
    if (BACKUP_EXCLUDED_TABLES.has(row.table_name) || /GENERATED|VIRTUAL|PERSISTENT|STORED/i.test(row.extra || '')) continue;
    const table = tables.get(row.table_name) ?? { name: row.table_name, columns: [], primaryKey: [], required: [], types: {} };
    table.columns.push(row.column_name);
    table.types[row.column_name] = String(row.data_type || '').toLowerCase();
    if (row.nullable !== 'YES' && row.def === null && !/auto_increment/i.test(row.extra || '')) table.required.push(row.column_name);
    if (row.column_key === 'PRI') table.primaryKey.push(row.column_name);
    tables.set(row.table_name, table);
  }
  return [...tables.values()];
}

// Passt eine Sicherung GLEICHER Version exakt ins aktuelle Schema? (Aeltere Sicherungen passt
// planRestore an.) Jede gesicherte Tabelle und Spalte muss es noch geben; neue Spalten muessen einen
// Standardwert haben oder NULL erlauben.
export function backupFitsSchema(meta: BackupTableMeta[], current: Map<string, LiveTable>): boolean {
  try { planRestore(meta, current, 'same'); return true; } catch { return false; }
}

export interface BackupPreview {
  format: number;
  createdAt: string;
  backupRelease: string | null;
  currentRelease: string;
  relation: ReleaseRelation;
  sameInstallation: boolean;
  // Grund, warum die Sicherung hier nicht eingespielt werden kann (null = moeglich).
  blocker: 'backup_installation_mismatch' | 'backup_newer_version' | null;
  // Abweichungen, die vor dem Einspielen ausdruecklich bestaetigt werden muessen.
  differences: boolean;
}

// Was beim Einspielen anders ist -- aus dem unverschluesselten, aber authentifizierten Kopf.
export function backupPreview(header: BackupHeader, installationId: string): BackupPreview {
  const sameInstallation = header.installationId === installationId;
  // Format 1 stammt aus der Zeit vor der Versionskennung, also sicher aus einer aelteren Version.
  const relation: ReleaseRelation = header.format === 1 ? 'older' : compareRelease(header.appRelease);
  const blocker = header.format === 1 && !sameInstallation ? 'backup_installation_mismatch'
    : relation === 'newer' || relation === 'unknown' ? 'backup_newer_version' : null;
  return {
    format: header.format, createdAt: header.createdAt, backupRelease: header.appRelease ?? null, currentRelease: APP_RELEASE,
    relation, sameInstallation, blocker, differences: !sameInstallation || relation !== 'same'
  };
}

async function audit(app: FastifyInstance, session: { uid: string; username: string }, action: string, detail: Record<string, unknown>) {
  await app.db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
    action, target_type: 'system', target_id: null, detail_json: JSON.stringify(detail)
  }).execute().catch(err => app.log.error({ err }, 'Sicherungs-Aktion konnte nicht protokolliert werden'));
}

interface DekRowLike { purpose: string; key_version: number; wrapped_dek: Buffer; active: number | boolean; kek_version: number; wrap_format: number }

export function registerBackupRoutes(app: FastifyInstance, deps: BackupRouteDeps): void {
  let busy = false;
  // Arbeitsverzeichnis im Datenverzeichnis der App, nicht in /tmp (dort begrenzt und im Arbeitsspeicher).
  // Reste eines abgebrochenen Laufs verschwinden beim Start.
  let workDir: Promise<string> | null = null;
  const prepareDir = async () => {
    if (!deps.env.DATA_DIR) return mkdtemp(join(tmpdir(), 'ticket-backup-'));
    const dir = join(deps.env.DATA_DIR, 'backup-tmp');
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o700);
    return dir;
  };
  const newFile = async () => join(await (workDir ??= prepareDir()), `${randomUUID()}.tsbackup`);
  const removeFile = (path: string) => rm(path, { force: true }).catch(err => app.log.error({ err }, 'Sicherungsdatei konnte nicht geloescht werden'));
  const downloads = createPendingDownloads(removeFile, DOWNLOAD_TTL_MS);
  if (deps.env.DATA_DIR) app.addHook('onReady', async () => { await (workDir ??= prepareDir()); });
  app.addHook('onClose', async () => { if (workDir) await rm(await workDir, { recursive: true, force: true }); });

  interface StagedFile { uid: string; path: string; expiresAt: number }
  let staged: StagedFile | null = null;
  let restoring: StagedFile | null = null;
  // Eine nicht eingespielte Datei bleibt nicht liegen. Waehrend des Einspielens wird sie noch gelesen.
  const unstage = async (entry: StagedFile): Promise<void> => {
    if (restoring === entry) return;
    if (staged === entry) staged = null;
    await removeFile(entry.path);
  };
  const stage = async (uid: string, path: string) => {
    const previous = staged;
    const entry = { uid, path, expiresAt: Date.now() + STAGE_TTL_MS };
    staged = entry;
    if (previous) await unstage(previous);
    setTimeout(() => void unstage(entry), STAGE_TTL_MS).unref();
  };
  const stagedFor = (uid: string) => (staged && staged.expiresAt >= Date.now() && staged.uid === uid ? staged : null);
  const exclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    if (busy) throw { statusCode: 409, message: 'backup_busy' };
    busy = true;
    try { return await work(); } finally { busy = false; }
  };
  // Format 1: DEK-Zeilen sind mit der KEK DIESER Installation umhuellt -- auspacken, sonst ablehnen.
  const unwrapLegacyKey = async (row: DekRowLike): Promise<BackupKey> => {
    try {
      const raw = await unwrapDekRow(deps.keyProvider, row.purpose, row);
      return { purpose: row.purpose, version: Number(row.key_version), active: !!Number(row.active), dek: raw.toString('base64') };
    } catch {
      throw new BackupError('backup_keys_unavailable');
    }
  };

  // Sicherung erstellen. Hash und Passphrase stehen nur in dieser Antwort und werden nur dieses eine Mal angezeigt -- im Inhalt,
  // nicht in Kopfzeilen (Security-Audit I-10). Die verschluesselte Datei holt der Browser danach einmal ab.
  app.post('/api/v2/system/backup', { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: req => req.ticketSession?.uid ?? req.ip } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid, { requireTotp: true });
      const passphrase = generateBackupPassphrase();
      const path = await newFile();
      const result = await exclusive(async () => {
        const writer = await createBackupWriter(path, passphrase, {
          installationId: deps.env.INSTALLATION_ID, schemaFingerprint: await appliedSchemaFingerprint(app.db), appRelease: APP_RELEASE
        });
        let rowCount = 0;
        try {
          const tables = await loadTableSchemas(app.db);
          await app.db.transaction().setIsolationLevel('repeatable read').execute(async trx => {
            // Schluessel und Daten aus demselben Stand der Datenbank.
            const keyRows = await trx.selectFrom(KEY_TABLE)
              .select(['purpose', 'key_version', 'wrapped_dek', 'active', 'kek_version', 'wrap_format']).execute() as DekRowLike[];
            const keys: BackupKey[] = [];
            for (const row of keyRows) {
              const raw = await unwrapDekRow(deps.keyProvider, row.purpose, row);
              keys.push({ purpose: row.purpose, version: Number(row.key_version), active: !!Number(row.active), dek: raw.toString('base64') });
            }
            const meta: BackupMetaLine = {
              kind: 'meta', tables: tables.map(({ name, columns }) => ({ name, columns })), keys,
              createdBy: session.username, webauthnOrigin: deps.env.WEBAUTHN_ORIGIN ?? null
            };
            await writer.write(meta);
            for (const table of tables) {
              const pageSize = 500;
              for (let offset = 0; ; offset += pageSize) {
                let query = (trx as Kysely<any>).selectFrom(table.name).select(table.columns.map(column => sql.ref(column).as(column)));
                // Ohne Primaerschluessel in einem Rutsch, sonst stabil sortiert seitenweise.
                if (table.primaryKey.length) query = table.primaryKey.reduce((q, column) => q.orderBy(sql.ref(column)), query).limit(pageSize).offset(offset);
                const rows = await query.execute() as Record<string, unknown>[];
                for (const row of rows) await writer.write({ t: table.name, r: table.columns.map(column => encodeValue(row[column])) });
                rowCount += rows.length;
                if (!table.primaryKey.length || rows.length < pageSize) break;
              }
            }
          });
          return { file: await writer.finish(), rowCount, tableCount: tables.length };
        } catch (error) {
          await writer.abort();
          await removeFile(path);
          throw error;
        }
      });
      const hash = result.file.sha256;
      await audit(app, session, 'system.backup_created', { sha256: hash, size: result.file.size, tables: result.tableCount, rows: result.rowCount, release: APP_RELEASE });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const name = `ticketsystem-sicherung-${stamp}.tsbackup`;
      const id = downloads.add({ uid: session.uid, path, name, size: result.file.size });
      return reply.header('cache-control', 'no-store').send({ id, name, size: result.file.size, sha256: hash, passphrase });
    } catch (error) {
      if (error instanceof BackupError) return reply.code(error.code === 'backup_too_large' ? 413 : error.code === 'backup_storage_full' ? 507 : 400).send({ error: error.code });
      return routeError(app, reply, error);
    }
  });

  // Ohne HEAD-Route: sie wuerde die Datei verbrauchen, ohne sie auszuliefern.
  app.get<{ Params: { id: string } }>('/api/v2/system/backup/download/:id', { exposeHeadRoute: false }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const file = downloads.take(req.params.id, session.uid);
      if (!file) return reply.code(404).send({ error: 'backup_download_expired' });
      return reply
        .header('content-type', 'application/octet-stream')
        .header('content-disposition', `attachment; filename="${file.name}"`)
        .header('cache-control', 'no-store')
        .header('content-length', file.size)
        // Fertig heruntergeladen oder abgebrochen: die Datei wird nicht mehr gebraucht.
        .send(createReadStream(file.path).on('close', () => void removeFile(file.path)));
    } catch (error) {
      return routeError(app, reply, error);
    }
  });

  // Einspielen, Schritt 1: Datei hochladen (liegt hoechstens 15 Minuten bereit, nichts geaendert).
  // Die Antwort nennt Version und Herkunft aus dem Kopf, damit die Oberflaeche vor dem Einspielen warnt.
  app.register(async scoped => {
    // Direkt auf die Platte; die Berechtigung prueft onRequest, bevor das erste Byte gelesen wird.
    // Der Pfad steht nie im Inhalt der Anfrage (req.body), sondern nur hier: Ein anders uebermittelter Inhalt
    // kann deshalb keinen Pfad vorgeben.
    const received = new WeakMap<FastifyRequest, string>();
    scoped.addContentTypeParser('application/octet-stream', async (req: FastifyRequest, body: Readable) => {
      const path = await newFile();
      let size = 0;
      const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        done(size > BACKUP_MAX_BYTES ? Object.assign(new Error('backup_too_large'), { statusCode: 413 }) : null, chunk);
      } });
      try {
        await pipeline(body, limit, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
      } catch (error) {
        await removeFile(path);
        throw (error as NodeJS.ErrnoException).code === 'ENOSPC' ? Object.assign(new Error('backup_storage_full'), { statusCode: 507 }) : error;
      }
      received.set(req, path);
      return null;
    });
    scoped.put('/api/v2/system/backup/upload', {
      bodyLimit: BACKUP_MAX_BYTES,
      onRequest: async (req, reply) => {
        try { requireSuperadmin(req); } catch (error) { return routeError(app, reply, error); }
      },
      config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: req => req.ticketSession?.uid ?? req.ip } }
    }, async (req, reply) => {
      const path = received.get(req);
      if (!path) return reply.code(400).send({ error: 'backup_invalid_file' });
      try {
        const session = requireSuperadmin(req);
        const { header, size } = await readBackupHeader(path);
        if (restoring || (staged && staged.uid !== session.uid && staged.expiresAt > Date.now())) throw { statusCode: 409, message: 'backup_busy' };
        await stage(session.uid, path);
        // Bewusst KEIN Hash in der Antwort: er muss aus der Erstellung bekannt sein.
        return reply.send({ size, ...backupPreview(header, deps.env.INSTALLATION_ID) });
      } catch (error) {
        await removeFile(path);
        if (error instanceof BackupError) return reply.code(400).send({ error: error.code });
        return routeError(app, reply, error);
      }
    });
  });

  app.delete('/api/v2/system/backup/upload', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const entry = stagedFor(session.uid);
      if (entry) await unstage(entry);
      return reply.send({ success: true });
    } catch (error) {
      return routeError(app, reply, error);
    }
  });

  // Einspielen, Schritt 2: alle Pruefungen, dann vollstaendiger Austausch in einer Transaktion.
  app.post('/api/v2/system/backup/restore', { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: req => req.ticketSession?.uid ?? req.ip } } }, async (req, reply) => {
    let session: { uid: string; username: string } | null = null;
    let active: StagedFile | null = null;
    let finished = false;
    const reject = async (code: string, status = 400) => {
      if (session) await audit(app, session, 'system.backup_restore_rejected', { reason: code });
      return reply.code(status).send({ error: code });
    };
    try {
      session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid, { requireTotp: true });
      const parsed = restoreSchema.safeParse(req.body);
      if (!parsed.success) {
        const fields = parsed.error.flatten().fieldErrors;
        return reject(fields.confirm ? 'confirmation_required' : fields.sha256 ? 'backup_hash_mismatch'
          : fields.accept_differences ? 'backup_differences_unconfirmed' : 'passphrase_too_short');
      }
      const upload = stagedFor(session.uid);
      if (!upload) return reject('backup_upload_missing', 409);
      if (restoring) return reject('backup_busy', 409);
      restoring = active = upload;
      const sha256 = await fileSha256(upload.path);
      if (!hashMatches(sha256, parsed.data.sha256)) return reject('backup_hash_mismatch');
      const { header } = await readBackupHeader(upload.path);
      const preview = backupPreview(header, deps.env.INSTALLATION_ID);
      if (preview.blocker) return reject(preview.blocker);
      if (preview.differences && parsed.data.accept_differences !== true) return reject('backup_differences_unconfirmed');
      const targetId = deps.env.INSTALLATION_ID;

      const stats = await exclusive(async () => {
        const backup = await openBackup(upload.path, parsed.data.passphrase);
        const current = new Map((await loadTableSchemas(app.db)).map(table => [table.name, table]));
        // Durchlauf 1: nur pruefen. Schluessel, Tabellen/Spalten (planRestore) und jede Zeile muessen
        // vollstaendig und dekodierbar sein.
        let meta: BackupMetaLine | null = null;
        let legacyKeyColumns: string[] | null = null;
        const legacyKeys: BackupKey[] = [];
        let plan: ReturnType<typeof planRestore> | null = null;
        let rows = 0;
        for await (const line of backup.lines()) {
          if (!meta) {
            if (!('kind' in line) || line.kind !== 'meta' || !Array.isArray(line.tables)) throw new BackupError('backup_invalid_content');
            meta = line;
            const keyTable = line.tables.find(table => table?.name === KEY_TABLE);
            if (header.format === 1) {
              if (!keyTable || !Array.isArray(keyTable.columns)) throw new BackupError('backup_invalid_content');
              legacyKeyColumns = keyTable.columns;
            } else if (keyTable || !Array.isArray(line.keys)) {
              throw new BackupError('backup_invalid_content');
            }
            plan = planRestore(line.tables.filter(table => table?.name !== KEY_TABLE), current, preview.relation);
            continue;
          }
          if (!('t' in line) || !Array.isArray(line.r)) throw new BackupError('backup_invalid_content');
          if (legacyKeyColumns && line.t === KEY_TABLE) {
            if (line.r.length !== legacyKeyColumns.length) throw new BackupError('backup_invalid_content');
            const record = Object.fromEntries(legacyKeyColumns.map((column, index) => [column, decodeValue(line.r[index])])) as unknown as DekRowLike;
            if (!Buffer.isBuffer(record.wrapped_dek) || typeof record.purpose !== 'string') throw new BackupError('backup_invalid_content');
            legacyKeys.push(await unwrapLegacyKey(record));
            continue;
          }
          const table = plan!.tables.get(line.t);
          if (!table) {
            if (plan!.skippedTables.includes(line.t)) { line.r.forEach(decodeValue); continue; }
            throw new BackupError('backup_invalid_content');
          }
          if (line.r.length !== table.columns.length) throw new BackupError('backup_invalid_content');
          line.r.forEach(decodeValue);
          rows++;
        }
        if (!meta || !plan) throw new BackupError('backup_invalid_content');
        const keyring = keyringFromBackup(header.format === 1 ? legacyKeys : meta.keys);
        const rekey = createRowRekeyer(header.installationId, targetId, keyring);
        const restorePlan = plan;

        // Durchlauf 2: Austausch in einer Transaktion. Fremdschluessel-Pruefungen nur fuer diese
        // Verbindung und nur waehrend des Austauschs aus (Reihenfolge der Tabellen beliebig).
        await app.db.transaction().execute(async trx => {
          await sql`SET FOREIGN_KEY_CHECKS = 0`.execute(trx);
          try {
            // Auch Tabellen, die es beim Erstellen der Sicherung noch nicht gab, werden geleert --
            // sonst blieben Zeilen stehen, die auf nicht mehr vorhandene Datensaetze verweisen.
            for (const table of current.keys()) await (trx as Kysely<any>).deleteFrom(table).execute();
            await trx.deleteFrom(KEY_TABLE).execute();
            const kekVersion = await deps.keyProvider.currentKekVersion();
            for (const [purpose, dek] of keyring) {
              for (const [version, raw] of dek.keys) {
                await trx.insertInto(KEY_TABLE).values({
                  purpose, key_version: version, active: version === dek.keyVersion,
                  wrapped_dek: await deps.keyProvider.wrapDek(raw, dekWrapAad(purpose, version)),
                  kek_version: kekVersion, wrap_format: DEK_WRAP_FORMAT
                }).execute();
              }
            }
            let batch: Record<string, unknown>[] = [];
            let batchTable = '';
            let batchBytes = 0;
            const flush = async () => {
              if (batch.length) await (trx as Kysely<any>).insertInto(batchTable).values(batch).execute();
              batch = []; batchBytes = 0;
            };
            let first = true;
            for await (const line of backup.lines()) {
              if (first) { first = false; continue; }
              if (!('t' in line)) throw new BackupError('backup_invalid_content');
              const table = restorePlan.tables.get(line.t);
              if (!table) continue; // DEK-Zeilen (Format 1) und entfallene Tabellen
              if (line.t !== batchTable) { await flush(); batchTable = line.t; }
              const record: Record<string, unknown> = { ...table.fill };
              table.columns.forEach((column, index) => { if (table.keep[index]) record[column] = decodeValue(line.r[index]); });
              rekey.apply(line.t, record);
              for (const value of Object.values(record)) batchBytes += Buffer.isBuffer(value) ? value.length : typeof value === 'string' ? value.length : 8;
              batch.push(record);
              if (batch.length >= INSERT_BATCH_ROWS || batchBytes >= INSERT_BATCH_BYTES) await flush();
            }
            await flush();
            for (const table of CLEARED_AFTER_RESTORE) await (trx as Kysely<any>).deleteFrom(table).execute();
            await delayRetention(trx);
            if (rekey.changesInstallation) {
              // Diese Installation muss es geben (Fremdschluessel der Benutzer und Tickets).
              await trx.insertInto('installations').values({ id: targetId }).onDuplicateKeyUpdate({ id: targetId }).execute();
              // Einrichtungscodes sind mit einem Geheimnis der Quelle geprueft und gelten hier nicht.
              await trx.updateTable('users').set({ mfa_enroll_code_hash: null, mfa_enroll_code_expires_at: null }).execute();
            }
          } finally {
            await sql`SET FOREIGN_KEY_CHECKS = 1`.execute(trx);
          }
        });
        const passkeys = Number((await app.db.selectFrom('user_passkeys').select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
        const sourceOrigin = typeof meta.webauthnOrigin === 'string' ? meta.webauthnOrigin : null;
        return {
          rows, tables: restorePlan.tables.size,
          warnings: {
            relation: preview.relation, backupRelease: preview.backupRelease, currentRelease: APP_RELEASE,
            otherInstallation: rekey.changesInstallation,
            skippedTables: restorePlan.skippedTables, skippedColumns: restorePlan.skippedColumns, filledColumns: restorePlan.filledColumns,
            reencrypted: rekey.stats().reencrypted, reencryptFailed: rekey.stats().failed,
            // Passkeys gelten nur fuer die Adresse, unter der sie angelegt wurden.
            passkeysOtherAddress: passkeys > 0 && rekey.changesInstallation && sourceOrigin !== (deps.env.WEBAUTHN_ORIGIN ?? null)
          }
        };
      });
      finished = true;
      void alignDerivedData(app.db);
      await audit(app, session, 'system.backup_restored', {
        sha256, backupCreatedAt: header.createdAt, backupRelease: preview.backupRelease,
        sourceInstallation: preview.sameInstallation ? null : header.installationId, rows: stats.rows, tables: stats.tables,
        reencrypted: stats.warnings.reencrypted, reencryptFailed: stats.warnings.reencryptFailed,
        skippedColumns: stats.warnings.skippedColumns.length, skippedTables: stats.warnings.skippedTables.length
      });
      return reply.send({ success: true, ...stats });
    } catch (error) {
      if (error instanceof BackupError) return reject(error.code);
      const message = (error as { message?: unknown })?.message;
      if (session && typeof message === 'string' && (error as { statusCode?: number })?.statusCode) {
        await audit(app, session, 'system.backup_restore_rejected', { reason: message });
      }
      return routeError(app, reply, error);
    } finally {
      // Auch nach einem Fehler freigeben; die Datei bleibt fuer einen weiteren Versuch, bis ihre Frist ablaeuft.
      if (active) {
        restoring = null;
        if (finished || active.expiresAt < Date.now()) await unstage(active);
      }
    }
  });
}
