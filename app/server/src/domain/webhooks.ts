/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Webhooks: Ereignisse des Ticketsystems als Nachricht an Discord, Slack (auch Mattermost/Rocket.Chat), Microsoft Teams
// oder ein eigenes System (JSON mit HMAC-Signatur). Hier stehen die reinen Bausteine (Pruefung, Zieladresse, Aufbau
// der Nachricht, Signatur); das Senden mit Wiederholungen uebernimmt jobs/webhooks.ts.
//
// Schutz gegen Anfragen ins eigene Netz (SSRF): Die Adresse wird aufgeloest, jede Antwort der Namensaufloesung muss
// oeffentlich sein, und die Verbindung geht genau an die gepruefte Adresse (kein zweites Aufloesen, keine
// Weiterleitungen). Interne Ziele (z. B. ein eigener Mattermost) gibt es nur mit ausdruecklichem Haken.
import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { z } from 'zod';

export const WEBHOOK_KINDS = ['discord', 'slack', 'teams', 'generic'] as const;
export type WebhookKind = typeof WEBHOOK_KINDS[number];
export const WEBHOOK_EVENTS = ['ticket.created', 'ticket.status_changed', 'ticket.closed', 'ticket.assigned', 'ticket.sla_breached',
  'asset.reminder', 'system.alert', 'daily.summary'] as const;
export type WebhookEvent = typeof WEBHOOK_EVENTS[number] | 'webhook.test';
export const TICKET_PRIORITIES = ['Niedrig', 'Normal', 'Hoch', 'Kritisch'] as const;

export class WebhookError extends Error {
  constructor(readonly code: 'invalid_url' | 'internal_target' | 'unresolvable' | 'invalid_discord_url') { super(code); }
}

const urlSchema = z.string().trim().min(10).max(2048).refine(value => {
  try { const url = new URL(value); return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password; } catch { return false; }
}, 'invalid_url');

export const webhookInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(WEBHOOK_KINDS),
  // Beim Aendern leer lassen = Adresse bleibt; die gespeicherte Adresse geht nie an die Oberflaeche zurueck.
  url: urlSchema.optional(),
  secret: z.string().trim().max(200).optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
  min_priority: z.enum(TICKET_PRIORITIES).nullable().default(null),
  include_details: z.boolean().default(false),
  allow_internal: z.boolean().default(false),
  daily_hour: z.number().int().min(0).max(23).nullable().default(null),
  language: z.enum(['de', 'en']).default('de'),
  active: z.boolean().default(true)
}).strict();
export type WebhookInput = z.infer<typeof webhookInputSchema>;

export function parseEvents(json: string | null | undefined): WebhookEvent[] {
  try {
    const list = JSON.parse(json || '[]');
    return Array.isArray(list) ? list.filter((event): event is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(event)) : [];
  } catch { return []; }
}

// Anzeige in der Liste, ohne den geheimen Teil der Adresse (bei Discord/Slack/Teams steckt der Schluessel im Pfad).
export function urlHint(value: string): string {
  try { const url = new URL(value); return `${url.protocol}//${url.host}/…`.slice(0, 120); } catch { return ''; }
}

const priorityRank = (priority: string | null | undefined) => Math.max(0, TICKET_PRIORITIES.indexOf((priority ?? 'Normal') as typeof TICKET_PRIORITIES[number]));
export const meetsPriority = (priority: string | null | undefined, minimum: string | null | undefined) => !minimum || priorityRank(priority) >= priorityRank(minimum);

// --- Zieladresse ---------------------------------------------------------------------------------------------------

const v4 = (address: string) => address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
const V4_BLOCKED: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
];
function expandV6(address: string): number[] | null {
  let text = address.toLowerCase().split('%')[0]!;
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const n = v4(dotted[1]!);
    text = text.slice(0, -dotted[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const parts = [...left, ...Array(Math.max(0, fill)).fill('0'), ...right].map(part => parseInt(part || '0', 16));
  return parts.length === 8 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 0xffff) ? parts : null;
}

// Nicht oeffentlich erreichbar: Loopback, private Netze, Link-Local, CGNAT, Multicast, Dokumentationsnetze.
export function isInternalAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const n = v4(address);
    return V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (v4(base) >>> (32 - bits)));
  }
  const p = expandV6(address);
  if (!p) return true;
  if (p.every(part => part === 0) || (p.slice(0, 7).every(part => part === 0) && p[7] === 1)) return true;
  // IPv4 in IPv6 (::ffff:a.b.c.d, veraltet ::a.b.c.d, NAT64 64:ff9b::a.b.c.d) nach den IPv4-Regeln pruefen.
  const embedded = (p.slice(0, 5).every(part => part === 0) && (p[5] === 0xffff || p[5] === 0)) || (p[0] === 0x64 && p[1] === 0xff9b && p.slice(2, 6).every(part => part === 0));
  if (embedded) return isInternalAddress(`${p[6]! >> 8}.${p[6]! & 255}.${p[7]! >> 8}.${p[7]! & 255}`);
  // 6to4 (2002:aabb:ccdd::/48) traegt die IPv4-Adresse aabb:ccdd.
  if (p[0] === 0x2002) return isInternalAddress(`${p[1]! >> 8}.${p[1]! & 255}.${p[2]! >> 8}.${p[2]! & 255}`);
  // Teredo (2001:0::/32) und lokales NAT64 (64:ff9b:1::/48) fuehren ueber Umwege ins eigene Netz.
  if ((p[0] === 0x2001 && p[1] === 0) || (p[0] === 0x64 && p[1] === 0xff9b && p[2] === 1)) return true;
  return (p[0]! & 0xfe00) === 0xfc00 || (p[0]! & 0xffc0) === 0xfe80 || (p[0]! & 0xff00) === 0xff00 || (p[0] === 0x2001 && p[1] === 0x0db8);
}

export interface ResolvedTarget { url: URL; address: string; family: 4 | 6 }

export async function resolveTarget(raw: string, kind: WebhookKind, allowInternal: boolean,
  resolve: (host: string) => Promise<Array<{ address: string; family: number }>> = host => lookup(host, { all: true, verbatim: true })): Promise<ResolvedTarget> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new WebhookError('invalid_url'); }
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new WebhookError('invalid_url');
  // Unverschluesselt nur ins eigene Netz; ueber das Internet immer HTTPS.
  if (url.protocol === 'http:' && !allowInternal) throw new WebhookError('invalid_url');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (kind === 'discord' && !/(^|\.)(discord|discordapp)\.com$/i.test(host)) throw new WebhookError('invalid_discord_url');
  const answers = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host).catch(() => []);
  if (!answers.length) throw new WebhookError('unresolvable');
  if (!allowInternal && answers.some(answer => isInternalAddress(answer.address))) throw new WebhookError('internal_target');
  const first = answers[0]!;
  return { url, address: first.address, family: first.family === 6 ? 6 : 4 };
}

// --- Nachricht -------------------------------------------------------------------------------------------------------

export interface WebhookMessage {
  event: WebhookEvent;
  title: string;
  text?: string;
  color: number;
  url?: string | null;
  fields: Array<[string, string]>;
  data: Record<string, unknown>;
  occurredAt: string;
  portal: string;
}

export const EVENT_COLORS: Record<WebhookEvent, number> = {
  'ticket.created': 0x2563eb, 'ticket.status_changed': 0x64748b, 'ticket.closed': 0x16a34a, 'ticket.assigned': 0x7c3aed,
  'ticket.sla_breached': 0xdc2626, 'asset.reminder': 0xd97706, 'system.alert': 0xdc2626, 'daily.summary': 0x0d9488, 'webhook.test': 0x64748b
};

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`;
const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;

export function renderWebhook(kind: WebhookKind, message: WebhookMessage, deliveryId: string): string {
  const fields = message.fields.filter(([, value]) => value !== '').slice(0, 12);
  switch (kind) {
    case 'discord':
      return JSON.stringify({
        username: clip(message.portal || 'Ticket-System', 80), allowed_mentions: { parse: [] },
        embeds: [{
          title: clip(message.title, 256), ...(message.text ? { description: clip(message.text, 2000) } : {}), color: message.color,
          ...(message.url ? { url: message.url } : {}), timestamp: message.occurredAt,
          fields: fields.map(([name, value]) => ({ name: clip(name, 256), value: clip(value, 1024), inline: value.length <= 40 }))
        }]
      });
    case 'slack':
      return JSON.stringify({
        text: clip(message.title, 300),
        attachments: [{
          color: hex(message.color), title: clip(message.title, 300), ...(message.url ? { title_link: message.url } : {}),
          ...(message.text ? { text: clip(message.text, 3000) } : {}),
          fields: fields.map(([title, value]) => ({ title, value: clip(value, 1000), short: value.length <= 40 })), footer: message.portal,
          ts: Math.floor(Date.parse(message.occurredAt) / 1000)
        }]
      });
    case 'teams':
      // Teams-Workflows (Power Automate) erwarten eine Adaptive Card.
      return JSON.stringify({
        type: 'message',
        attachments: [{
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
            body: [
              { type: 'TextBlock', text: clip(message.title, 300), weight: 'Bolder', size: 'Medium', wrap: true },
              ...(message.text ? [{ type: 'TextBlock', text: clip(message.text, 2000), wrap: true }] : []),
              ...(fields.length ? [{ type: 'FactSet', facts: fields.map(([title, value]) => ({ title, value: clip(value, 500) })) }] : [])
            ],
            ...(message.url ? { actions: [{ type: 'Action.OpenUrl', title: 'Öffnen / Open', url: message.url }] } : {})
          }
        }]
      });
    default:
      return JSON.stringify({ id: deliveryId, event: message.event, occurred_at: message.occurredAt, portal: message.portal,
        title: message.title, ...(message.url ? { url: message.url } : {}), data: message.data });
  }
}

// Signatur fuer eigene Systeme: HMAC-SHA256 ueber "<Zeitstempel>.<Inhalt>" (wie bei gaengigen Diensten), damit der
// Empfaenger Echtheit und Aktualitaet pruefen kann.
export function webhookSignature(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

// Wartezeit vor dem naechsten Versuch; nach dem letzten gilt die Zustellung als gescheitert.
const RETRY_SECONDS = [30, 120, 600, 3600, 6 * 3600];
export const MAX_ATTEMPTS = RETRY_SECONDS.length + 1;
export function retryDelaySeconds(attempt: number, retryAfter?: number | null): number | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  const planned = RETRY_SECONDS[Math.max(0, attempt - 1)] ?? RETRY_SECONDS[RETRY_SECONDS.length - 1]!;
  return retryAfter && retryAfter > 0 ? Math.min(Math.max(planned, Math.ceil(retryAfter)), 6 * 3600) : planned;
}
// Endgueltige Ablehnung (Adresse geloescht, Inhalt abgelehnt): kein weiterer Versuch.
export const isPermanentFailure = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429;
