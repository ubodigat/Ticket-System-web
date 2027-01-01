/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Adresse und HTTPS der Installation (Systemeinstellungen > Adresse & HTTPS): Eingaben pruefen und
// daraus die Konfiguration des eingebauten Webservers (Caddy) erzeugen. Reine Funktionen ohne
// Seiteneffekte -- angewendet wird in domain/serverRuntime.ts.
//
// Bewusst nur das, was man in der Praxis braucht:
//   Adresse      eigener Name (DNS) oder leer = IP-Adresse des Servers
//   Zertifikat   selbst signiert | Let's Encrypt (Pruefung ueber Port 443 oder per DNS) | eigenes Zertifikat
//   Proxy        optional die Adresse eines vorgeschalteten Reverse Proxys oder Tunnels
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';

const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = new RegExp(`^${LABEL}(\\.${LABEL})+$`);
const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_RE = new RegExp(`^${OCTET}(\\.${OCTET}){3}$`);
const PROXY_RE = new RegExp(`^${OCTET}(\\.${OCTET}){3}(/(1[6-9]|2\\d|3[0-2]))?$`);
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/;

export const isIpv4 = (value: string): boolean => IPV4_RE.test(value);
export const isHostName = (value: string): boolean => value.length <= 253 && HOST_RE.test(value) && !/^[0-9.]+$/.test(value);

export const CERTIFICATE_KINDS = ['internal', 'letsencrypt', 'letsencrypt_dns', 'custom'] as const;
export type CertificateKind = typeof CERTIFICATE_KINDS[number];
// Zertifikate, die der eingebaute Webserver selbst holt und erneuert.
export const isAcme = (kind: CertificateKind): boolean => kind === 'letsencrypt' || kind === 'letsencrypt_dns';
// Oeffentliche Nameserver fuer die DNS-Bestaetigung: Das interne DNS kennt fuer die Adresse oft nur den
// internen Eintrag und wuerde die Suche nach der oeffentlichen Zone in die Irre fuehren.
export const DNS_RESOLVERS = ['1.1.1.1', '1.0.0.1'] as const;

const emptyToUndefined = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);

export const webConfigSchema = z.object({
  address: z.preprocess(emptyToUndefined, z.string().trim().toLowerCase().max(253)
    .refine(value => isIpv4(value) || isHostName(value), 'invalid_address').optional()),
  certificate: z.enum(CERTIFICATE_KINDS),
  email: z.preprocess(emptyToUndefined, z.string().trim().max(254).regex(EMAIL_RE, 'invalid_email').optional()),
  // Genau eine Adresse oder ein Netz von /16 bis /32: breitere Netze wuerden zu vielen Geraeten erlauben,
  // Client-Adressen vorzutaeuschen. 127.0.0.1 = Proxy auf demselben Server.
  proxy: z.preprocess(emptyToUndefined, z.string().trim().regex(PROXY_RE, 'invalid_proxy')
    .refine(value => value === '127.0.0.1' || !/^(0|127|255)\./.test(value), 'invalid_proxy').optional()),
  // Nur Geraete mit quantensicherem Schluesselaustausch zulassen; ohne Angabe aus.
  pqOnly: z.boolean().optional()
}).strict().superRefine((value, ctx) => {
  const issue = (message: string, path: string) => ctx.addIssue({ code: 'custom', message, path: [path] });
  if (isAcme(value.certificate)) {
    if (!value.address || isIpv4(value.address)) issue('domain_required', 'address');
    else if (/\.(local|lan|home|internal|intranet|localdomain|test|invalid|example|localhost)$/.test(value.address)) issue('domain_not_public', 'address');
    if (!value.email) issue('email_required', 'email');
  }
  if (value.certificate === 'custom' && !value.address) issue('address_required', 'address');
});
export type WebConfig = z.infer<typeof webConfigSchema>;

export const DEFAULT_WEB_CONFIG: WebConfig = { certificate: 'internal' };

// Feste Pfade im Container; per Umgebung ueberschreibbar nur fuer Tests.
export interface WebServerPaths {
  adminListen: string;
  appUpstream: string;
  storage: string;
  // Eigenes, hochgeladenes Zertifikat
  certFile: string;
  keyFile: string;
  // Selbst signiertes Zertifikat der Installation (domain/localCertificates.ts)
  localCertFile: string;
  localKeyFile: string;
  // Cloudflare-Token im fluechtigen Verzeichnis (domain/dnsToken.ts); in der Konfiguration steht nur der Pfad.
  dnsTokenFile: string;
  port: number;
}

export interface ServerFacts {
  // IPv4-Adressen des Servers (vom Installer ermittelt), fuer den Zugriff ohne eigenen Namen.
  addresses: string[];
  // Nach aussen veroeffentlichter HTTPS-Port.
  httpsPort: number;
  // Adresse, unter der ein Proxy auf demselben Server bei uns ankommt (Gateway des Docker-Netzes).
  localGateway: string;
}

export function publicUrl(config: WebConfig, facts: ServerFacts): string {
  const host = config.address ?? facts.addresses[0] ?? 'localhost';
  // Hinter einem Proxy sieht der Browser immer dessen Port 443.
  return `https://${host}${config.proxy || facts.httpsPort === 443 ? '' : `:${facts.httpsPort}`}`;
}

// Adressen, fuer die das selbst signierte Zertifikat gebraucht wird (localhost kommt immer dazu).
export function localAddresses(config: WebConfig, facts: ServerFacts): string[] {
  return [...new Set([...facts.addresses, ...(config.address && (config.certificate === 'internal' || isIpv4(config.address)) ? [config.address] : [])])];
}

// Erste Adresse eines IPv4-Netzes plus eins (Gateway des Docker-Netzes), z. B. 172.30.250.0/24 -> 172.30.250.1.
export function gatewayOf(subnet: string): string {
  const [address = '', prefix = '24'] = subnet.split('/');
  if (!isIpv4(address) || !/^\d{1,2}$/.test(prefix)) return '127.0.0.1';
  const value = address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
  const size = 2 ** (32 - Number(prefix));
  const gateway = Math.floor(value / size) * size + 1;
  return [24, 16, 8, 0].map(shift => Math.floor(gateway / 2 ** shift) % 256).join('.');
}

// Eigenes Zertifikat: Kette als PEM, Schluessel unverschluesselt, Name bzw. IP muss passen, gueltig.
// Weitergegeben werden nur die erkannten PEM-Bloecke (keine Kommentare oder sonstiger Text).
export function normalizeCustomCertificate(certificatePem: string, keyPem: string, hostName: string, now = new Date()):
  { error: string } | { certificate: string; privateKey: string } {
  const blocks = certificatePem.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length === 0 || blocks.length > 10) return { error: 'certificate_invalid' };
  let leaf: X509Certificate;
  try {
    leaf = blocks.map(block => new X509Certificate(block))[0]!;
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
    if (!leaf.checkPrivateKey(createPrivateKey({ key: keyBlock, format: 'pem' }))) return { error: 'key_mismatch' };
  } catch {
    return { error: 'key_invalid' };
  }
  return { certificate: `${blocks.map(block => block.trim()).join('\n')}\n`, privateKey: `${keyBlock.trim()}\n` };
}

// Konfiguration des eingebauten Webservers (Caddyfile). Alle eingesetzten Werte sind vorher streng
// geprueft (nur Namen, IPv4-Adressen, Zahlen, E-Mail-Adresse) -- es gelangt kein freier Text hinein.
//
// Nur HTTPS: Port 80 wird nicht geoeffnet. Let's Encrypt prueft ueber Port 443 (TLS-ALPN-01) oder, ohne dass der
// Server aus dem Internet erreichbar ist, ueber einen DNS-Eintrag (DNS-01).
// Ueber die IP-Adresse des Servers bleibt die Oberflaeche immer erreichbar (selbst signiert) -- ein
// Tippfehler bei Name, Zertifikat oder Proxy sperrt deshalb niemanden aus.
export function buildCaddyfile(config: WebConfig, facts: ServerFacts, paths: WebServerPaths): string {
  const proxy = config.proxy === '127.0.0.1' ? facts.localGateway : config.proxy;
  for (const value of [...facts.addresses, ...(proxy ? [proxy.split('/')[0]!] : [])]) if (!isIpv4(value)) throw new Error('invalid_server_address');
  if (config.address && !isIpv4(config.address) && !isHostName(config.address)) throw new Error('invalid_address');
  if (config.email && !EMAIL_RE.test(config.email)) throw new Error('invalid_email');
  const ownSite = config.address !== undefined && (config.certificate === 'custom' || !isIpv4(config.address));
  const addresses = [...new Set([...facts.addresses, ...(config.address && isIpv4(config.address) ? [config.address] : []), '127.0.0.1', 'localhost'])]
    .filter(address => !ownSite || address !== config.address);
  const dns = config.certificate === 'letsencrypt_dns';
  if (dns && !/^\/[^"`\\{}\r\n]+$/.test(paths.dnsTokenFile)) throw new Error('invalid_dns_token_file');
  // Nur TLS 1.3: Den quantensicheren Schluesselaustausch (X25519MLKEM768, in Caddy voreingestellt und bevorzugt) gibt
  // es nur dort. Aeltere Geraete ohne ihn bekommen X25519, aber nie TLS 1.2 oder aelter -- mit pqOnly gar keine Verbindung.
  const limits = ['\t\tprotocols tls1.3', ...(config.pqOnly ? ['\t\tcurves x25519mlkem768'] : [])];
  const files = (cert: string, key: string, rules = limits) => [`\ttls "${cert}" "${key}" {`, ...rules, '\t}'];
  const local = files(paths.localCertFile, paths.localKeyFile);
  const tls = isAcme(config.certificate) ? ['\ttls {', '\t\tissuer acme {', `\t\t\temail ${config.email}`, '\t\t\tdisable_http_challenge',
      ...(dns ? ['\t\t\tdisable_tlsalpn_challenge', `\t\t\tdns cloudflare "{file.${paths.dnsTokenFile}}"`, `\t\t\tresolvers ${DNS_RESOLVERS.join(' ')}`] : []), '\t\t}', ...limits, '\t}']
    : config.certificate === 'custom' ? files(paths.certFile, paths.keyFile) : local;

  const lines = [
    '{',
    `\tadmin ${paths.adminListen}`,
    '\tpersist_config off',
    `\tstorage file_system "${paths.storage}"`,
    `\thttps_port ${paths.port}`,
    '\tauto_https disable_redirects',
    // Aufruf ueber die IP-Adresse schickt keinen Servernamen mit.
    `\tdefault_sni ${addresses[0]}`,
    '\tservers {',
    '\t\tprotocols h1 h2',
    // Langsame oder uebergrosse Anfragen belegen keine Verbindungen (Slowloris). Anhaenge duerfen laenger dauern,
    // deshalb gilt die Frist nur fuer die Kopfzeilen und fuer ungenutzte Verbindungen.
    '\t\tmax_header_size 32KB', '\t\ttimeouts {', '\t\t\tread_header 10s', '\t\t\tidle 2m', '\t\t}',
    // Nur dem eingetragenen Proxy wird die Client-Adresse geglaubt. "strict" liest die Kette von rechts:
    // eine vom Client selbst vorangestellte Adresse kann die echte nicht ueberdecken.
    ...(proxy ? [`\t\ttrusted_proxies static ${proxy}`, '\t\ttrusted_proxies_strict', '\t\tclient_ip_headers X-Forwarded-For'] : []),
    '\t}',
    '}',
    '',
    '(app) {',
    '\tencode gzip',
    // Zustandsabfrage nur fuer den Container selbst (Security-Audit N13).
    '\t@health {',
    '\t\tpath /health',
    '\t\tnot remote_ip 127.0.0.1/32',
    '\t}',
    '\trespond @health 404',
    // Hinter einem Proxy darf ihn niemand aus dem Internet umgehen; aus dem lokalen Netz bleibt der
    // direkte Zugriff moeglich (z. B. um eine falsche Proxy-Adresse zu korrigieren).
    ...(proxy ? [`\t@outside not remote_ip ${proxy} private_ranges`, '\tabort @outside'] : []),
    '\theader {',
    '\t\tAlt-Svc "clear"',
    '\t\tStrict-Transport-Security "max-age=31536000; includeSubDomains"',
    '\t\tX-Content-Type-Options "nosniff"',
    '\t\tReferrer-Policy "no-referrer"',
    '\t\t-Server',
    '\t}',
    `\treverse_proxy ${paths.appUpstream} {`,
    // Die App vertraut nur diesem Webserver: hier steht ausschliesslich die gepruefte Client-Adresse.
    '\t\theader_up X-Forwarded-For {client_ip}',
    '\t\theader_up X-Forwarded-Proto https',
    '\t}',
    '}',
    ''
  ];
  // Reihenfolge wichtig: Caddy nummeriert Zertifikate in der Reihenfolge, in der sie hier stehen, und merkt sich
  // die Nummer ueber ein Neuladen hinweg. Das selbst signierte steht in jeder Variante und deshalb immer zuerst.
  // Sonst bekaeme ein neu hochgeladenes Zertifikat dessen bisherige Nummer, und fuer den eigenen Namen wuerde
  // bis zum naechsten Neustart weiter das selbst signierte ausgeliefert.
  // "localhost" bleibt auch bei pqOnly ohne diese Einschraenkung: Dort prueft der Installer mit dem curl des Servers, ob alles
  // laeuft, und das kann den neuen Schluesselaustausch je nach Betriebssystem noch nicht. Aufrufe ueber eine IP-Adresse nennen
  // keinen Namen und zaehlen deshalb zur ersten Adresse des Servers (default_sni oben).
  const loopback = ['127.0.0.1', 'localhost'];
  const remote = addresses.filter(address => !loopback.includes(address));
  if (config.pqOnly) {
    lines.push(`${loopback.join(', ')} {`, ...files(paths.localCertFile, paths.localKeyFile, ['\t\tprotocols tls1.3']), '\timport app', '}', '');
    if (remote.length) lines.push(`${remote.join(', ')} {`, ...local, '\timport app', '}', '');
  } else lines.push(`${addresses.join(', ')} {`, ...local, '\timport app', '}', '');
  if (ownSite) lines.push(`${config.address} {`, ...tls, '\timport app', '}', '');
  // Alles andere: der Server kennt diesen Namen nicht. Nur reine IP-Adressen (z. B. nach einem
  // Adresswechsel des Servers) kommen noch durch, fremde Namen nie (Schutz vor DNS-Rebinding).
  lines.push(':' + paths.port + ' {', ...local, '\t@ip header_regexp Host ^[0-9.]+(:[0-9]+)?$', '\thandle @ip {', '\t\timport app', '\t}',
    '\thandle {', '\t\trespond "Diese Adresse ist hier nicht eingerichtet." 421', '\t}', '}', '');
  return lines.join('\n');
}
