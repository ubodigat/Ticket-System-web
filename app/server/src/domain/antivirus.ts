/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
import { Socket } from 'node:net';

// Security-Audit B7 ("kein Virenscan"): spricht das clamd-INSTREAM-Protokoll direkt über TCP --
// bewusst ohne npm-Zusatzpaket (das Protokoll ist winzig: Laenge-praefixierte Chunks, siehe
// https://docs.clamav.net/manual/Usage/Scanning.html#stream-scanning), um keine weitere
// Abhaengigkeit mit eigenem CVE-Risiko einzufuehren. Nur aktiv, wenn der Virenscanner
// in den Systemeinstellungen eingeschaltet ist (env.CLAMAV_SOCKET, gesetzt von serverRuntime.ts).
const CHUNK_SIZE = 64 * 1024;
const SCAN_TIMEOUT_MS = 300_000;

export interface AntivirusResult {
  clean: boolean;
  signature?: string | undefined;
}

// Quelle: ein Puffer oder ein Datenstrom aus Teilstuecken (Security-Audit R-29: grosse Uploads werden
// gestreamt, nie als Ganzes im Speicher gehalten).
export type ScanSource = Buffer | AsyncIterable<Buffer>;

async function* pieces(source: ScanSource): AsyncGenerator<Buffer> {
  const parts: AsyncIterable<Buffer> | Buffer[] = Buffer.isBuffer(source) ? [source] : source;
  for await (const part of parts) {
    for (let offset = 0; offset < part.length; offset += CHUNK_SIZE) yield part.subarray(offset, Math.min(offset + CHUNK_SIZE, part.length));
  }
}

export async function scanBuffer(target: string | { host: string; port: number }, buffer: ScanSource): Promise<AntivirusResult> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    let response = '';
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error('clamav_timeout')));
    }, SCAN_TIMEOUT_MS);

    socket.on('error', err => finish(() => reject(err)));
    socket.on('data', chunk => { response += chunk.toString('utf8'); });
    socket.on('close', () => {
      finish(() => {
        // clamd antwortet z.B. "stream: OK" oder "stream: Eicar-Test-Signature FOUND", bei Befehlen mit
        // z-Vorsatz mit einem Nullzeichen am Ende (trim() entfernt es nicht).
        const trimmed = response.replaceAll('\0', '').trim();
        if (trimmed.endsWith('OK')) return resolve({ clean: true });
        const match = trimmed.match(/:\s*(.+)\s+FOUND$/);
        if (match) return resolve({ clean: false, signature: match[1] });
        reject(new Error(`clamav_unexpected_response: ${trimmed}`));
      });
    });

    socket.connect(typeof target === 'string' ? { path: target } : target, async () => {
      try {
      socket.write('zINSTREAM\0');
      for await (const chunk of pieces(buffer)) {
        if (settled) return;
        const sizeHeader = Buffer.alloc(4);
        sizeHeader.writeUInt32BE(chunk.length, 0);
        socket.write(sizeHeader);
        await new Promise<void>((resolve, reject) => socket.write(chunk, error => error ? reject(error) : resolve()));
      }
      // Null-Laenge-Chunk signalisiert clamd das Ende des Streams.
      const endHeader = Buffer.alloc(4);
      endHeader.writeUInt32BE(0, 0);
      socket.write(endHeader);
      } catch (error) { finish(() => reject(error)); }
    });
  });
}

// Wird aus extras.ts/knowledge.ts NACH validateUploadedFile() aufgerufen (Magic-Bytes/Inhalts-
// prüfung läuft immer zuerst und ist billiger). Wenn der Scanner nicht eingeschaltet ist, tut
// diese Funktion nichts -- Upload läuft wie vor diesem Feature. Ist es konfiguriert, ist der
// Scan verbindlich: ein nicht erreichbarer ClamAV-Dienst lässt den Upload fehlschlagen (503),
// statt den Scan still zu überspringen -- eine Person, die den Scan aktiviert hat, erwartet,
// dass er auch greift.
export async function scanIfConfigured(env: { CLAMAV_SOCKET?: string | undefined }, buffer: ScanSource): Promise<void> {
  if (!env.CLAMAV_SOCKET) return;
  let result: AntivirusResult;
  try {
    result = await scanBuffer(env.CLAMAV_SOCKET, buffer);
  } catch {
    record('failed');
    throw { statusCode: 503, message: 'antivirus_unavailable' };
  }
  record(result.clean ? 'clean' : 'infected', result.signature);
  if (!result.clean) {
    throw { statusCode: 400, message: 'infected_file', signature: result.signature };
  }
}

// --- Auswertung fuer die Systemeinstellungen ----------------------------------------------------------------
// Zaehler seit dem Start des Servers (nur Anzahl, Zeitpunkt und Signaturname -- nie Dateinamen, Inhalte oder Personen).
export interface AntivirusStats {
  since: string; scanned: number; clean: number; infected: number; failed: number; lastScanAt: string | null;
  recentDetections: Array<{ at: string; signature: string }>;
}
const stats: AntivirusStats = { since: new Date().toISOString(), scanned: 0, clean: 0, infected: 0, failed: 0, lastScanAt: null, recentDetections: [] };

function record(outcome: 'clean' | 'infected' | 'failed', signature?: string): void {
  stats.scanned += 1;
  stats[outcome] += 1;
  stats.lastScanAt = new Date().toISOString();
  if (outcome === 'infected') {
    stats.recentDetections.unshift({ at: stats.lastScanAt, signature: String(signature || 'unknown').replace(/[^\w.:/+-]/g, '').slice(0, 120) });
    stats.recentDetections.length = Math.min(stats.recentDetections.length, 10);
  }
}

export function antivirusStats(): AntivirusStats {
  return { ...stats, recentDetections: stats.recentDetections.map(item => ({ ...item })) };
}

// Ein kurzer Befehl an clamd ("zVERSION", "zPING"); liefert die Antwort ohne Nullzeichen.
function clamdCommand(target: string | { host: string; port: number }, command: string, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    let response = '';
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('clamav_timeout')); }, timeoutMs);
    socket.on('error', error => { clearTimeout(timer); socket.destroy(); reject(error); });
    socket.on('data', chunk => { response += chunk.toString('utf8'); if (response.length > 4096) socket.destroy(); });
    socket.on('close', () => { clearTimeout(timer); resolve(response.replaceAll('\0', '').trim()); });
    socket.connect(typeof target === 'string' ? { path: target } : target, () => socket.write(`z${command}\0`));
  });
}

// "ClamAV 1.4.2/27500/Mon Dec 29 08:25:02 2026" -> Engine, Signaturstand und dessen Datum.
export function parseClamdVersion(text: string): { engine: string | null; signatures: string | null; signaturesDate: string | null } {
  const match = /^ClamAV\s+([\w.-]{1,40})(?:\/(\d{1,10})\/(.{1,40}))?$/.exec(text.trim());
  if (!match) return { engine: null, signatures: null, signaturesDate: null };
  const date = match[3] ? new Date(match[3]) : null;
  return { engine: match[1]!, signatures: match[2] ?? null, signaturesDate: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null };
}

export async function clamdVersion(target: string): Promise<ReturnType<typeof parseClamdVersion> & { reachable: boolean }> {
  try { return { reachable: true, ...parseClamdVersion(await clamdCommand(target, 'VERSION')) }; }
  catch { return { reachable: false, engine: null, signatures: null, signaturesDate: null }; }
}

// Selbsttest mit der EICAR-Testdatei (harmloser Standard-Prueftext, den jeder Scanner erkennen muss). Sie wird erst
// zur Laufzeit zusammengesetzt, damit Virenscanner auf Entwicklungsrechnern diese Quelldatei nicht melden.
const EICAR_PARTS = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'];
export async function antivirusSelfTest(target: string): Promise<{ detected: boolean; signature: string | null; ms: number }> {
  const started = Date.now();
  const result = await scanBuffer(target, Buffer.from(EICAR_PARTS.join(''), 'ascii'));
  return { detected: !result.clean, signature: result.signature ?? null, ms: Date.now() - started };
}
