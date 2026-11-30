/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Erreichbarkeit (Setup bzw. Systemeinstellungen > Domain & HTTPS). Die App prueft hier die Eingaben
// und legt eine Anfrage fuer den Host-Dienst ops/host-web ab, der dieselben Werte erneut prueft und
// install.sh --web-only ausfuehrt. Es gibt keine Pfade, Befehle oder freien Text in der Anfrage.
import { X509Certificate, createHash, createPrivateKey, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const WEB_VARIANTS = ['ip', 'dns', 'dns-custom', 'mdns', 'company-nat', 'company-proxy', 'company-tunnel', 'internet'] as const;
export type WebVariant = typeof WEB_VARIANTS[number];
const DIRECT_VARIANTS: readonly WebVariant[] = ['ip', 'dns', 'dns-custom', 'mdns', 'company-nat', 'internet'];

const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = new RegExp(`^${LABEL}(\\.${LABEL})+$`);
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const host = z.string().trim().toLowerCase().max(253).regex(HOST_RE, 'invalid_host').refine(value => !/^[0-9.]+$/.test(value), 'invalid_host');
const port = z.coerce.number().int().min(1).max(65535);

export const webAccessSchema = z.object({
  variant: z.enum(WEB_VARIANTS),
  address: z.string().trim().regex(IPV4_RE, 'invalid_address').optional(),
  domain: host.optional(),
  email: z.string().trim().max(254).regex(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/, 'invalid_email').optional(),
  httpsPort: port.optional(),
  // Reverse Proxy: genau eine IPv4-Adresse bzw. ein Netz von /16 bis /32, oder "local" (Proxy auf diesem Server).
  trustedProxy: z.string().trim().regex(/^(local|(\d{1,3}\.){3}\d{1,3}(\/(1[6-9]|2\d|3[0-2]))?)$/, 'invalid_proxy').optional(),
  tunnelToken: z.string().trim().max(4096).regex(/^[A-Za-z0-9+/_=-]{60,4096}$/, 'invalid_tunnel_token').optional(),
  certificate: z.string().max(65536).optional(),
  privateKey: z.string().max(16384).optional(),
  office: z.object({
    enabled: z.boolean(),
    mode: z.enum(['port', 'subdomain']).default('port'),
    port: port.optional(),
    domain: host.optional()
  }).optional(),
  antivirus: z.boolean().optional()
}).superRefine((value, ctx) => {
  const issue = (message: string, path: string) => ctx.addIssue({ code: 'custom', message, path: [path] });
  const needDomain = value.variant !== 'ip';
  if (value.variant === 'ip' && !value.address) issue('address_required', 'address');
  if (needDomain && !value.domain) issue('domain_required', 'domain');
  if (value.domain) {
    const local = value.domain.endsWith('.local');
    if (value.variant === 'mdns' && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(value.domain)) issue('mdns_name', 'domain');
    if (value.variant !== 'mdns' && local) issue('local_only_mdns', 'domain');
  }
  if ((value.variant === 'company-nat' || value.variant === 'internet') && !value.email) issue('email_required', 'email');
  if (value.variant === 'company-proxy' && !value.trustedProxy) issue('proxy_required', 'trustedProxy');
  if (value.variant === 'dns-custom' && (!value.certificate || !value.privateKey)) issue('certificate_required', 'certificate');
  if (value.variant !== 'dns-custom' && (value.certificate || value.privateKey)) issue('certificate_unexpected', 'certificate');
  if (value.variant !== 'company-tunnel' && value.tunnelToken) issue('token_unexpected', 'tunnelToken');
  const direct = DIRECT_VARIANTS.includes(value.variant);
  // Nur HTTPS: einen HTTP-Port gibt es nicht. Der Tunnel spricht Caddy intern an (kein Port nach aussen);
  // Let's Encrypt prueft ausschliesslich ueber Port 443 (TLS-ALPN-01, ohne HTTP-Challenge).
  if (value.variant === 'company-tunnel' && value.httpsPort) issue('https_port_unexpected', 'httpsPort');
  if ((value.variant === 'company-nat' || value.variant === 'internet') && value.httpsPort && value.httpsPort !== 443) issue('acme_needs_443', 'httpsPort');
  const https = value.httpsPort ?? 443;
  if (value.office?.enabled) {
    if (value.office.mode === 'port') {
      if (!direct) issue('office_needs_subdomain', 'office');
      const office = value.office.port ?? 8443;
      if (office === https) issue('office_port_conflict', 'office');
    } else {
      if (['ip', 'mdns', 'dns-custom'].includes(value.variant)) issue('office_needs_port', 'office');
      if (value.office.domain && value.office.domain === value.domain) issue('office_domain_same', 'office');
    }
  }
});
export type WebAccessInput = z.infer<typeof webAccessSchema>;

// Eigenes Zertifikat: Kette als PEM, Schluessel unverschluesselt, Name bzw. IP muss passen, gueltig.
// Weitergegeben werden nur die erkannten PEM-Bloecke (keine Kommentare oder sonstiger Text).
export function normalizeCustomCertificate(certificatePem: string, keyPem: string, hostName: string, now = new Date()):
  { error: string } | { certificate: string; privateKey: string } {
  const blocks = certificatePem.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length === 0 || blocks.length > 10) return { error: 'certificate_invalid' };
  let leaf: X509Certificate;
  try {
    const parsed = blocks.map(block => new X509Certificate(block));
    leaf = parsed[0]!;
  } catch {
    return { error: 'certificate_invalid' };
  }
  if (now < new Date(leaf.validFrom) || now > new Date(leaf.validTo)) return { error: 'certificate_expired' };
  const matches = isIP(hostName) ? leaf.checkIP(hostName) : leaf.checkHost(hostName);
  if (!matches) return { error: 'certificate_host_mismatch' };
  if (/ENCRYPTED/.test(keyPem)) return { error: 'key_encrypted' };
  const keyBlock = keyPem.match(/-----BEGIN (RSA |EC )?PRIVATE KEY-----[A-Za-z0-9+/=\s]+?-----END (RSA |EC )?PRIVATE KEY-----/)?.[0];
  if (!keyBlock) return { error: 'key_invalid' };
  try {
    const key = createPrivateKey({ key: keyBlock, format: 'pem' });
    if (!leaf.checkPrivateKey(key)) return { error: 'key_mismatch' };
  } catch {
    return { error: 'key_invalid' };
  }
  return { certificate: blocks.map(block => block.trim()).join('\n'), privateKey: keyBlock.trim() };
}

// Adresse, unter der das Ticketsystem nach der Umstellung erreichbar ist.
export function predictedUrl(input: WebAccessInput): string {
  if (input.variant === 'ip') return withPort(`https://${input.address}`, input.httpsPort);
  if (input.variant === 'company-proxy' || input.variant === 'company-tunnel') return `https://${input.domain}`;
  return withPort(`https://${input.domain}`, input.httpsPort);
}
const withPort = (url: string, httpsPort?: number) => (httpsPort && httpsPort !== 443 ? `${url}:${httpsPort}` : url);

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
export const hashConfirmCode = (code: string) => createHash('sha256').update(code, 'utf8').digest('hex');

// Anfragedatei fuer ops/host-web (Format siehe dort): erste Zeile Aktion und Nonce, dann Schluessel=Wert.
export function buildApplyRequest(nonce: string, input: WebAccessInput, confirmHash: string): string {
  const lines = [`apply ${nonce}`, `variant=${input.variant}`];
  const add = (key: string, value: string | number | undefined) => { if (value !== undefined && value !== '') lines.push(`${key}=${value}`); };
  add('address', input.address);
  add('domain', input.domain);
  add('email', input.email);
  add('https_port', input.httpsPort);
  add('trusted_proxy', input.trustedProxy);
  if (input.tunnelToken) add('token_b64', b64(input.tunnelToken));
  if (input.certificate) add('cert_b64', b64(input.certificate.trim() + '\n'));
  if (input.privateKey) add('key_b64', b64(input.privateKey.trim() + '\n'));
  if (input.office) {
    add('office', input.office.enabled ? 'on' : 'off');
    if (input.office.enabled) {
      add('office_mode', input.office.mode);
      if (input.office.mode === 'port') add('office_port', input.office.port ?? 8443);
      else add('office_domain', input.office.domain);
    }
  }
  if (input.antivirus !== undefined) add('antivirus', input.antivirus ? 'on' : 'off');
  add('confirm_hash', confirmHash);
  lines.push('end=ok');
  return `${lines.join('\n')}\n`;
}

export function parseEnvText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const index = line.indexOf('=');
    if (index > 0) result[line.slice(0, index)] = line.slice(index + 1).trim();
  }
  return result;
}

// Austausch mit dem Host-Dienst: Anfrage ablegen, auf die Annahme warten, Zustand lesen.
export function createWebBridge(dir: string | undefined, pollMs = 250) {
  const read = async (file: string) => {
    if (!dir) return null;
    try { return parseEnvText(await readFile(join(dir, 'state', file), 'utf8')); } catch { return null; }
  };
  const readText = async (file: string) => {
    if (!dir) return null;
    try { return await readFile(join(dir, 'state', file), 'utf8'); } catch { return null; }
  };
  // Eine Datei, in einem Schreibvorgang; der Host verarbeitet nur Anfragen mit Abschlusszeile "end=ok".
  const send = async (content: string, nonce: string, timeoutMs = 15_000) => {
    if (!dir) throw { statusCode: 503, message: 'web_service_not_configured' };
    try {
      await writeFile(join(dir, 'requests', `${Date.now()}-${nonce}.req`), content, { mode: 0o600, flag: 'wx' });
    } catch {
      throw { statusCode: 503, message: 'web_service_unreachable' };
    }
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const accepted = await read('accepted.env');
      if (accepted?.nonce === nonce) return accepted.result ?? 'unknown';
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    throw { statusCode: 503, message: 'web_service_unreachable' };
  };
  return { read, readText, send };
}

export type WebBridge = ReturnType<typeof createWebBridge>;

// Pruefen (inkl. eigenem Zertifikat), Anfrage an den Host senden. Liefert die neue Adresse und den
// Bestaetigungslink; der Code steht nur im Fragment (#...), wird also nie an einen Server gesendet.
export async function submitWebAccessChange(bridge: WebBridge, raw: WebAccessInput) {
  let input = raw;
  if (input.variant === 'dns-custom') {
    const normalized = normalizeCustomCertificate(input.certificate ?? '', input.privateKey ?? '', input.domain ?? '');
    if ('error' in normalized) throw { statusCode: 400, message: normalized.error };
    input = { ...input, ...normalized };
  }
  const nonce = newNonce();
  const code = newConfirmCode();
  const result = await bridge.send(buildApplyRequest(nonce, input, hashConfirmCode(code)), nonce);
  if (result !== 'started') throw { statusCode: 409, message: /^[a-z_]{1,40}$/.test(result) ? result : 'web_change_rejected' };
  const url = predictedUrl(input);
  return { url, confirmUrl: `${url}/web-access/confirm#${code}` };
}

export async function webAccessStatus(bridge: WebBridge, configured: boolean) {
  const current = publicCurrentState(await bridge.read('current.env'));
  const apply = publicApplyState(await bridge.read('apply.env'));
  const log = ((await bridge.readText('apply.log')) ?? '').split('\n').map(line => line.slice(0, 300)).filter(Boolean).slice(-40);
  return { available: configured && !!current, current, apply, log };
}

export const newNonce = () => randomBytes(16).toString('hex');
export const newConfirmCode = () => randomBytes(24).toString('base64url');
export function confirmCodeMatches(code: string, expectedHash: string | undefined): boolean {
  if (!expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash)) return false;
  const actual = Buffer.from(hashConfirmCode(code), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Nur unkritische Werte des Host-Zustands an die Oberflaeche geben.
const CURRENT_KEYS = ['WEB_VARIANT', 'WEB_MODE', 'TLS_MODE', 'PUBLIC_DOMAIN', 'PUBLIC_URL', 'HTTPS_PORT', 'UPSTREAM_PROXY_CIDR',
  'ACME_EMAIL', 'ONLYOFFICE_ENABLED', 'OFFICE_MODE', 'OFFICE_PORT', 'OFFICE_DOMAIN', 'OFFICE_PUBLIC_URL', 'ANTIVIRUS', 'ADDRESSES',
  'MDNS_AVAILABLE', 'CA_SHA256'] as const;
export function publicCurrentState(state: Record<string, string> | null) {
  if (!state) return null;
  const value = (key: typeof CURRENT_KEYS[number]) => (state[key] ?? '').slice(0, 300);
  const num = (key: typeof CURRENT_KEYS[number]) => (/^\d{1,5}$/.test(value(key)) ? Number(value(key)) : null);
  return {
    variant: (WEB_VARIANTS as readonly string[]).includes(value('WEB_VARIANT')) ? value('WEB_VARIANT') : null,
    webMode: value('WEB_MODE') || 'direct', tlsMode: value('TLS_MODE') || null,
    domain: value('PUBLIC_DOMAIN') || null, url: value('PUBLIC_URL') || null,
    httpsPort: num('HTTPS_PORT'),
    trustedProxy: value('UPSTREAM_PROXY_CIDR') || null,
    email: value('ACME_EMAIL') && value('ACME_EMAIL') !== 'admin@example.invalid' ? value('ACME_EMAIL') : null,
    office: { enabled: value('ONLYOFFICE_ENABLED') === 'true', mode: value('OFFICE_MODE') || null, port: num('OFFICE_PORT'),
      domain: value('OFFICE_DOMAIN') || null, url: value('OFFICE_PUBLIC_URL') || null },
    antivirus: value('ANTIVIRUS') === 'true',
    addresses: value('ADDRESSES').split(',').filter(address => IPV4_RE.test(address)),
    mdnsAvailable: value('MDNS_AVAILABLE') === 'true',
    caFingerprint: /^[0-9A-F:]{95}$/.test(value('CA_SHA256')) ? value('CA_SHA256') : null
  };
}

export function publicApplyState(state: Record<string, string> | null) {
  if (!state) return null;
  const status = ['running', 'pending', 'ok', 'failed', 'reverted'].includes(state.status ?? '') ? state.status : null;
  const iso = (value: string | undefined) => (value && /^\d{4}-\d{2}-\d{2}T[\d:]+Z$/.test(value) ? value : null);
  let url: string | null = null;
  try { url = state.url ? new URL(state.url).origin : null; } catch { url = null; }
  return {
    status, step: /^[a-z]{1,20}$/.test(state.step ?? '') ? state.step : null, message: /^[a-z_]{1,40}$/.test(state.message ?? '') ? state.message : null,
    url, deadline: iso(state.deadline), startedAt: iso(state.startedAt), updatedAt: iso(state.updatedAt)
  };
}
