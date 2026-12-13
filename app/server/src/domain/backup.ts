// Datenbank-Sicherung (Systemeinstellungen > Info & Updates, nur Superadmin): Dateiformat,
// Verschluesselung und Zeilen-Kodierung -- ohne Datenbankzugriff, damit es einzeln testbar ist.
//
// Aufbau einer Sicherungsdatei:
//   MAGIC | uint32 (Laenge des Kopfes) | Kopf (JSON) | Chiffrat | GCM-Tag (16 Byte)
// Der Kopf ist unverschluesselt lesbar (Installation, Release-Stand, Schema-Stand, Zeitpunkt), aber
// als AAD authentifiziert -- eine Veraenderung faellt beim Entschluesseln auf. Das Chiffrat ist der
// gzip-komprimierte Inhalt (NDJSON), verschluesselt mit AES-256-GCM; der Schluessel entsteht per
// scrypt aus der Sicherungs-Passphrase, die nie gespeichert wird. Zusaetzlich verlangt das
// Einspielen den SHA-256-Hash der gesamten Datei, der beim Erstellen angezeigt wurde.
//
// Format 2 (ab 2026.11.30) ist in jede Installation einspielbar: Die Datenschluessel (DEKs) liegen
// -- nur im verschluesselten Inhalt -- ohne die installationseigene KEK-Umhuellung bei und werden beim
// Einspielen mit der KEK der Zielinstallation neu umhuellt; an die Installation gebundene Felder
// werden umgeschluesselt (domain/backupRestore.ts). Wer Datei UND Passphrase hat, kann die Daten
// deshalb lesen -- die Passphrase muss stark sein (backupPassphraseProblem) und getrennt von der
// Datei aufbewahrt werden. Format 1 (bis 2026.11.29) enthielt die DEKs KEK-umhuellt und ist nur in
// derselben Installation einspielbar.
//
// Speicherbedarf (Security-Audit R-29): Komprimieren und Verschluesseln laufen als Datenstrom; im
// Speicher liegt hoechstens die fertige verschluesselte Datei (bis BACKUP_MAX_BYTES), nie zusaetzlich
// der Klartext oder eine zusammengesetzte Kopie. Beim Einspielen wird zuerst der GCM-Tag ueber die
// ganze Datei geprueft (ohne den Klartext zu behalten), danach wird fuer jeden Durchlauf erneut
// stueckweise entschluesselt.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { createGunzip, createGzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { isRelease } from '../version.js';

export const BACKUP_MAGIC = Buffer.from('TICKETSYSTEM-BACKUP-1\n', 'ascii');
export const BACKUP_MAX_BYTES = 512 * 1024 * 1024;
export const BACKUP_PASSPHRASE_MIN = 16;
// Schutz vor Dekompressionsbomben und uebergrossen Einzelzeilen beim Einlesen.
const MAX_INFLATED_BYTES = 6 * 1024 * 1024 * 1024;
const MAX_LINE_BYTES = 96 * 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1 };

export interface BackupHeader {
  format: 1 | 2;
  installationId: string;
  // Release-Stand beim Erstellen (version.ts, nur Format 2) -- Grundlage fuer die Warnung bei
  // abweichender Version und fuer die Anpassung aelterer Sicherungen.
  appRelease?: string;
  // Schema-Fingerabdruck beim Erstellen (db/schemaSync.ts) -- nur zur Information; ob eine Sicherung
  // eingespielt werden kann, entscheidet der Abgleich der Tabellen und Spalten.
  schemaFingerprint: string | null;
  createdAt: string;
  // Nur Format 1; ab Format 2 steht der Ersteller verschluesselt im Inhalt (meta.createdBy).
  createdBy?: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  iv: string;
}

export const BACKUP_FORMAT = 2;

export class BackupError extends Error {
  constructor(public readonly code: string) { super(code); }
}

// Mindestanforderung an die Sicherungs-Passphrase beim ERSTELLEN (eingespielt werden auch aeltere
// Sicherungen mit schwaecherer Passphrase): mindestens 16 Zeichen, nicht ueberwiegend ein Zeichen und
// genug Abwechslung -- entweder drei Zeichenarten oder eine lange Wortfolge (ab 24 Zeichen).
export function backupPassphraseProblem(passphrase: string): 'passphrase_too_short' | 'passphrase_too_weak' | null {
  const value = String(passphrase ?? '');
  if (value.length < BACKUP_PASSPHRASE_MIN) return 'passphrase_too_short';
  const chars = [...value];
  const counts = new Map<string, number>();
  for (const char of chars) counts.set(char, (counts.get(char) ?? 0) + 1);
  const classes = [/[a-zäöüß]/, /[A-ZÄÖÜ]/, /[0-9]/, /[^A-Za-z0-9äöüßÄÖÜ]/].filter(pattern => pattern.test(value)).length;
  const sequential = chars.every((char, i) => i === 0 || Math.abs(char.codePointAt(0)! - chars[i - 1]!.codePointAt(0)!) <= 1);
  if (counts.size < 8 || Math.max(...counts.values()) > chars.length / 3 || sequential) return 'passphrase_too_weak';
  if (classes < 3 && chars.length < 24) return 'passphrase_too_weak';
  return null;
}

// Datenschluessel im (verschluesselten) Inhalt einer Sicherung im Format 2.
export interface BackupKey { purpose: string; version: number; active: boolean; dek: string }

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

// Eingabe aus der Oberflaeche: Leerzeichen/Bindestriche erlaubt, Gross-/Kleinschreibung egal.
export function normalizeHash(input: string): string | null {
  const value = String(input || '').replace(/[\s:-]/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(value) ? value : null;
}

export function hashMatches(file: Buffer, expected: string): boolean {
  const normalized = normalizeHash(expected);
  if (!normalized) return false;
  return timingSafeEqual(Buffer.from(sha256Hex(file), 'hex'), Buffer.from(normalized, 'hex'));
}

function deriveKey(passphrase: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase.normalize('NFC'), salt, 32, { ...params, maxmem: 512 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key));
  });
}

function headerBlock(header: BackupHeader): Buffer {
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  return Buffer.concat([BACKUP_MAGIC, length, json]);
}

export interface SealedBackup { chunks: Buffer[]; size: number; sha256: string }

const SLICE_BYTES = 1024 * 1024;

// Schreibt NDJSON-Zeilen gzip-komprimiert und direkt verschluesselt in eine Liste von Teilstuecken
// (mit Groessenlimit). Der Kopf steht vorab fest (Salz, IV), damit er als AAD dienen kann.
export async function createBackupWriter(passphrase: string,
  meta: { installationId: string; schemaFingerprint: string | null; appRelease: string },
  params: { N: number; r: number; p: number } = SCRYPT, maxBytes = BACKUP_MAX_BYTES) {
  const weak = backupPassphraseProblem(passphrase);
  if (weak) throw new BackupError(weak);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header: BackupHeader = {
    format: BACKUP_FORMAT, installationId: meta.installationId, appRelease: meta.appRelease,
    schemaFingerprint: meta.schemaFingerprint, createdAt: new Date().toISOString(),
    kdf: { name: 'scrypt', ...params, salt: salt.toString('base64') }, iv: iv.toString('base64')
  };
  const prefix = headerBlock(header);
  const cipher = createCipheriv('aes-256-gcm', await deriveKey(passphrase, salt, params), iv);
  cipher.setAAD(prefix);
  const gzip = createGzip({ level: 6 });
  const chunks: Buffer[] = [];
  const hash = createHash('sha256');
  let size = 0;
  let failed: Error | null = null;
  const push = (chunk: Buffer) => {
    if (!chunk.length || failed) return;
    size += chunk.length;
    // 16 Byte bleiben fuer den GCM-Tag frei.
    if (size + 16 > maxBytes && chunk.length !== 16) { failed = new BackupError('backup_too_large'); gzip.destroy(); chunks.length = 0; return; }
    hash.update(chunk);
    chunks.push(chunk);
  };
  push(prefix);
  gzip.on('data', (chunk: Buffer) => push(cipher.update(chunk)));
  return {
    async write(line: BackupLine) {
      if (failed) throw failed;
      // Nach Ueberschreiten der Grenze ist gzip zerstoert und meldet nie mehr "drain" -- auch auf
      // "close" warten, sonst bliebe die Sicherung haengen.
      if (!gzip.write(JSON.stringify(line) + '\n')) {
        await new Promise<void>(resolve => {
          const done = () => { gzip.off('drain', done); gzip.off('close', done); resolve(); };
          gzip.once('drain', done); gzip.once('close', done);
        });
      }
      if (failed) throw failed;
    },
    async finish(): Promise<SealedBackup> {
      if (failed) throw failed;
      await new Promise<void>((resolve, reject) => { gzip.once('end', () => resolve()); gzip.once('error', reject); gzip.end(); });
      push(cipher.final());
      if (failed) throw failed;
      push(cipher.getAuthTag());
      return { chunks, size, sha256: hash.digest('hex') };
    }
  };
}

// Liest nur den (unverschluesselten) Kopf -- fuer Pruefungen vor dem teuren Entschluesseln.
export function readBackupHeader(file: Buffer): { header: BackupHeader; prefixLength: number } {
  if (file.length < BACKUP_MAGIC.length + 4 + 16 || !file.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new BackupError('backup_invalid_file');
  const headerLength = file.readUInt32BE(BACKUP_MAGIC.length);
  const prefixLength = BACKUP_MAGIC.length + 4 + headerLength;
  if (headerLength > MAX_HEADER_BYTES || prefixLength + 16 > file.length) throw new BackupError('backup_invalid_file');
  let header: BackupHeader;
  try { header = JSON.parse(file.subarray(BACKUP_MAGIC.length + 4, prefixLength).toString('utf8')); } catch { throw new BackupError('backup_invalid_file'); }
  const kdf = header?.kdf;
  const formatOk = header?.format === 1 ? typeof header.createdBy === 'string'
    : header?.format === 2 ? isRelease(header.appRelease) && header.createdBy === undefined : false;
  const valid = formatOk && typeof header.installationId === 'string' && /^[0-9a-zA-Z-]{1,64}$/.test(header.installationId)
    && typeof header.createdAt === 'string' && !Number.isNaN(Date.parse(header.createdAt)) && typeof header.iv === 'string'
    && kdf?.name === 'scrypt' && Number.isInteger(kdf.N) && kdf.N >= 2 ** 14 && kdf.N <= 2 ** 20 && (kdf.N & (kdf.N - 1)) === 0
    && Number.isInteger(kdf.r) && kdf.r >= 8 && kdf.r <= 16 && Number.isInteger(kdf.p) && kdf.p >= 1 && kdf.p <= 4 && typeof kdf.salt === 'string';
  if (!valid) throw new BackupError('backup_invalid_file');
  return { header, prefixLength };
}

// Prueft Passphrase und Unversehrtheit der ganzen Datei; lines() liefert danach die Zeilen (jeder
// Aufruf entschluesselt erneut stueckweise -- die Datei im Speicher ist unveraenderlich und bereits
// authentifiziert).
export async function openBackup(file: Buffer, passphrase: string): Promise<{ header: BackupHeader; lines: () => AsyncGenerator<BackupLine> }> {
  const { header, prefixLength } = readBackupHeader(file);
  const iv = Buffer.from(header.iv, 'base64');
  const salt = Buffer.from(header.kdf.salt, 'base64');
  if (iv.length !== 12 || salt.length < 16) throw new BackupError('backup_invalid_file');
  const key = await deriveKey(passphrase, salt, header.kdf);
  const body = file.subarray(prefixLength, file.length - 16);
  async function* decrypted(): AsyncGenerator<Buffer> {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(file.subarray(0, prefixLength));
    decipher.setAuthTag(file.subarray(file.length - 16));
    for (let offset = 0; offset < body.length; offset += SLICE_BYTES) yield decipher.update(body.subarray(offset, offset + SLICE_BYTES));
    yield decipher.final();
  }
  try {
    for await (const slice of decrypted()) void slice;
  } catch {
    // Falsche Passphrase und manipulierte Datei sind bei GCM nicht unterscheidbar.
    throw new BackupError('backup_decrypt_failed');
  }
  return { header, lines: () => readPayloadLines(decrypted()) };
}

// --- Zeilen-Kodierung: Binaerdaten, Zeitpunkte und grosse Zahlen verlustfrei als JSON ---

export function encodeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return { $b: value.toString('base64') };
  if (value instanceof Date) return { $d: value.toISOString() };
  if (typeof value === 'bigint') return { $n: value.toString() };
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new BackupError('backup_unsupported_value');
    return value;
  }
  throw new BackupError('backup_unsupported_value');
}

export function decodeValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    const entry = (value as Record<string, unknown>)[keys[0] ?? ''];
    if (keys.length === 1 && typeof entry === 'string') {
      if (keys[0] === '$b' && /^[A-Za-z0-9+/]*={0,2}$/.test(entry)) return Buffer.from(entry, 'base64');
      if (keys[0] === '$d') { const date = new Date(entry); if (!Number.isNaN(date.getTime())) return date; }
      if (keys[0] === '$n' && /^-?\d{1,40}$/.test(entry)) return entry;
    }
  }
  throw new BackupError('backup_invalid_content');
}

export interface BackupTableMeta { name: string; columns: string[] }
// Erste Zeile des Inhalts. keys/createdBy/webauthnOrigin gibt es ab Format 2.
export interface BackupMetaLine {
  kind: 'meta';
  tables: BackupTableMeta[];
  keys?: BackupKey[];
  createdBy?: string;
  webauthnOrigin?: string | null;
}
export type BackupLine = BackupMetaLine | { t: string; r: unknown[] };

// Liest die NDJSON-Zeilen aus dem entschluesselten, gzip-komprimierten Inhalt -- gestreamt,
// damit weder der Klartext noch der entpackte Inhalt vollstaendig im Speicher liegen muss.
export async function* readPayloadLines(payload: AsyncIterable<Buffer>): AsyncGenerator<BackupLine> {
  const gunzip = Readable.from(payload).pipe(createGunzip());
  let inflated = 0;
  let pending: Buffer[] = [];
  let pendingSize = 0;
  const parse = (raw: Buffer): BackupLine => {
    try { return JSON.parse(raw.toString('utf8')); } catch { throw new BackupError('backup_invalid_content'); }
  };
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      inflated += chunk.length;
      if (inflated > MAX_INFLATED_BYTES) throw new BackupError('backup_invalid_content');
      let start = 0;
      let index: number;
      while ((index = chunk.indexOf(0x0a, start)) !== -1) {
        pending.push(chunk.subarray(start, index));
        const line = Buffer.concat(pending);
        pending = []; pendingSize = 0;
        if (line.length) yield parse(line);
        start = index + 1;
      }
      if (start < chunk.length) {
        pending.push(chunk.subarray(start));
        pendingSize += chunk.length - start;
        if (pendingSize > MAX_LINE_BYTES) throw new BackupError('backup_invalid_content');
      }
    }
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError('backup_invalid_content');
  } finally {
    gunzip.destroy();
  }
  if (pendingSize) yield parse(Buffer.concat(pending));
}
