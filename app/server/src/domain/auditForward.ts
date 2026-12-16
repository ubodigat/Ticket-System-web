// Systemprotokoll laufend an ein zentrales Protokollsystem (SIEM) uebertragen: Syslog nach RFC 5424 ueber TLS (RFC 5425),
// ein Eintrag je Nachricht, Inhalt als JSON. Wer spaeter die Anwendung oder den Server uebernimmt, kann die dort liegenden
// Eintraege nicht mehr aendern. Nur mit gueltigem Zertifikat der Gegenstelle, nie unverschluesselt. Ohne Einrichtung aus.
//
// Uebertragen wird in der Reihenfolge der Entstehung ab dem Zeitpunkt des Einschaltens. Ist die Gegenstelle nicht erreichbar,
// geht nichts verloren: Der Stand rueckt erst nach einer vollstaendigen Uebertragung vor. Einzelne Eintraege koennen dadurch
// doppelt ankommen, das Feld "id" ist eindeutig.
import { X509Certificate, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { connect } from 'node:tls';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db/types.js';
import { mysqlTimestamp } from '../db/date.js';

const INTERVAL_MS = 30_000;
const TIMEOUT_MS = 15_000;
const BATCH = 500;
// Eintraege mit gleichem Zeitstempel duerfen nicht nachtraeglich dazukommen: erst ab diesem Alter uebertragen.
const SETTLE_SECONDS = 10;

const isCertificate = (pem: string): boolean => {
  try { return new X509Certificate(pem).raw.length > 0; } catch { return false; }
};
export const auditForwardSchema = z.object({
  enabled: z.boolean(),
  host: z.string().trim().max(253).refine(value => isIP(value) > 0 || /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value), 'invalid_host').or(z.literal('')),
  port: z.number().int().min(1).max(65535).default(6514),
  // Stammzertifikat der eigenen Zertifizierungsstelle; ohne Angabe gelten die oeffentlichen.
  caPem: z.string().trim().max(20_000).refine(value => value === '' || isCertificate(value), 'invalid_certificate').default('')
}).strict().refine(value => !value.enabled || value.host !== '', { path: ['host'], message: 'invalid_host' });
export type AuditForwardConfig = z.infer<typeof auditForwardSchema>;

export function parseAuditForward(value: string | null | undefined): AuditForwardConfig {
  try {
    const parsed = auditForwardSchema.safeParse(JSON.parse(value || 'null'));
    if (parsed.success) return parsed.data;
  } catch { /* unlesbar: aus */ }
  return { enabled: false, host: '', port: 6514, caPem: '' };
}

export interface AuditEntry {
  id: string; created_at: Date | string; actor_user_id: string | null; actor_username: string; action: string;
  target_type: string | null; target_id: string | null; detail_json: string | null;
}

// Reines ASCII: So braucht die Nachricht keine Kennzeichnung der Zeichenkodierung, und niemand kann ueber einen Benutzernamen
// oder eine Adresse zusaetzliche Zeilen oder Nachrichten einschleusen (JSON maskiert Zeilenumbrueche).
const ascii = (value: string): string => value.replace(/[\u007f-￿]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
const token = (value: string, max: number): string => value.replace(/[^\x21-\x7e]/g, '_').slice(0, max) || '-';

export function syslogMessage(entry: AuditEntry, hostname: string): string {
  let detail: unknown = entry.detail_json;
  try { detail = JSON.parse(entry.detail_json ?? 'null'); } catch { /* als Text uebernehmen */ }
  const time = new Date(entry.created_at).toISOString();
  // 13 = log audit, 5 = notice (RFC 5424, 6.2.1)
  return `<${13 * 8 + 5}>1 ${time} ${token(hostname, 255)} ticket-system - ${token(entry.action, 32)} - ${ascii(JSON.stringify({
    id: entry.id, time, action: entry.action, actor: entry.actor_username, actorId: entry.actor_user_id,
    targetType: entry.target_type, targetId: entry.target_id, detail
  }))}`;
}

// Nach aussen immer derselbe Code: Ob ein Port offen ist und wer dort antwortet, soll sich ueber das Ticketsystem nicht
// ausforschen lassen (Security-Audit I-21). Die genaue Ursache steht nur im Protokoll des Servers (docker compose logs app).
export class AuditForwardError extends Error {
  readonly code = 'unreachable';
  constructor(public readonly reason: string) { super('unreachable'); }
}

// Jede Nachricht mit vorangestellter Laenge (RFC 5425, 4.3). Geschrieben wird erst nach der Pruefung des Zertifikats.
export function sendSyslog(config: AuditForwardConfig, messages: string[], timeoutMs = TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: config.host, port: config.port, servername: isIP(config.host) ? undefined : config.host,
      ca: config.caPem || undefined, minVersion: 'TLSv1.2', rejectUnauthorized: true
    });
    let failure: Error | null = null;
    let sent = false;
    socket.setTimeout(timeoutMs, () => socket.destroy(new AuditForwardError('timeout')));
    socket.once('secureConnect', () => {
      socket.end(messages.map(message => `${Buffer.byteLength(message)} ${message}`).join(''), () => { sent = true; });
      socket.resume();
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      failure = error instanceof AuditForwardError ? error : new AuditForwardError(error.code ?? error.message);
    });
    socket.once('close', () => (failure || !sent ? reject(failure ?? new AuditForwardError('closed')) : resolve()));
  });
}

// Ein Durchlauf. Liefert die Zahl der uebertragenen Eintraege.
export async function forwardAuditLog(db: Kysely<Database>, hostname: string, send = sendSyslog): Promise<number> {
  const row = await db.selectFrom('app_settings').select(['audit_forward_json', 'audit_forward_cursor']).where('id', '=', 1).executeTakeFirst();
  const config = parseAuditForward(row?.audit_forward_json);
  if (!config.enabled) return 0;
  let [time, id = ''] = (row?.audit_forward_cursor ?? '').split('|');
  if (!time) {
    time = mysqlTimestamp();
    await db.updateTable('app_settings').set({ audit_forward_cursor: `${time}|` }).where('id', '=', 1).execute();
  }
  let total = 0;
  for (let round = 0; round < 20; round++) {
    const entries = await db.selectFrom('global_audit_log')
      .select(['id', 'created_at', 'actor_user_id', 'actor_username', 'action', 'target_type', 'target_id', 'detail_json'])
      .where(sql<boolean>`(created_at, id) > (${time}, ${id})`)
      .where('created_at', '<=', mysqlTimestamp(new Date(Date.now() - SETTLE_SECONDS * 1000)) as any)
      .orderBy('created_at', 'asc').orderBy('id', 'asc').limit(BATCH).execute();
    const last = entries.at(-1);
    if (!last) break;
    await send(config, entries.map(entry => syslogMessage(entry as AuditEntry, hostname)));
    time = mysqlTimestamp(new Date(last.created_at as unknown as Date)); id = last.id;
    await db.updateTable('app_settings').set({ audit_forward_cursor: `${time}|${id}` }).where('id', '=', 1).execute();
    total += entries.length;
    if (entries.length < BATCH) break;
  }
  return total;
}

// Letztes Ergebnis fuer die Oberflaeche; nur im Arbeitsspeicher, gilt seit dem letzten Start der App.
export const auditForwardState: { lastSuccessAt: string | null; error: string | null } = { lastSuccessAt: null, error: null };

export function startAuditForwarding(db: Kysely<Database>, hostname: () => string, warn: (reason: string) => void = () => undefined): () => Promise<void> {
  let current: Promise<void> | undefined;
  const log = (action: string, detail: object) => db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: null, actor_username: 'System', action, target_type: 'system', target_id: null, detail_json: JSON.stringify(detail)
  }).execute().catch(() => undefined);
  const tick = async () => {
    try {
      const count = await forwardAuditLog(db, hostname());
      if (count) auditForwardState.lastSuccessAt = new Date().toISOString();
      if (count && auditForwardState.error) { auditForwardState.error = null; await log('audit.forward_restored', {}); }
    } catch (error) {
      const code = error instanceof AuditForwardError ? error.code : 'failed';
      // Ein Ausfall steht einmal im Protokoll, nicht alle 30 Sekunden.
      if (!auditForwardState.error) {
        warn(error instanceof AuditForwardError ? error.reason : code);
        await log('audit.forward_failed', { reason: code });
      }
      auditForwardState.error = code;
    }
  };
  const timer = setInterval(() => { current ??= tick().finally(() => { current = undefined; }); }, INTERVAL_MS);
  return async () => { clearInterval(timer); await current; };
}
