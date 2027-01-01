/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Optionaler LDAP-Login als ERGÄNZUNG zum lokalen Passwort, kein Ersatz: das Konto muss bereits
// lokal existieren (gleicher Benutzername) -- Rolle/Rechte kommen weiterhin ausschließlich aus
// der eigenen Datenbank, nicht aus LDAP-Gruppen. Das vermeidet automatische Rechte-Vergabe durch
// einen externen, hier nicht weiter geprüften Verzeichnisdienst.
//
// Ablauf: 1) Bind mit Service-Account (ldap_bind_dn/-password), 2) Suche nach der Person per
// ldap_user_filter (Platzhalter {username}, serverseitig escaped), 3) Bind als deren DN mit dem
// vom Login-Formular übergebenen Passwort. Nur wenn alle drei Schritte gelingen, gilt der Login
// als erfolgreich. Jeder Fehler (Netzwerk, falsche Zugangsdaten, kein Treffer, ...) führt zu
// "false" -- nie zu einer Exception, die den Login-Endpunkt zum Absturz bringen könnte.
//
// Verbindung: ldaps:// (TLS von Anfang an, Port 636) oder ldap:// (Port 389) mit verpflichtendem StartTLS.
// Unverschluesselt geht nie ein Passwort hinaus: Schlaegt StartTLS fehl, wird abgebrochen.
import { X509Certificate } from 'node:crypto';
import { connect as netConnect, isIP, type Socket } from 'node:net';
import { connect as tlsConnect, rootCertificates, type ConnectionOptions } from 'node:tls';
import { Client } from 'ldapts';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';

export interface LdapDeps {
  db: Kysely<Database>;
  env: Env;
  keyProvider: KeyProvider;
}

const CONNECT_TIMEOUT_MS = 5000;
const OPERATION_TIMEOUT_MS = 10_000;
export const LDAP_URL_RE = /^ldaps?:\/\/[^\s/]+/i;

// Zertifikate der eigenen Zertifizierungsstelle: nur die erkannten PEM-Bloecke, sonst null.
export function normalizeLdapCa(pem: string): string | null {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g) ?? [];
  if (!blocks.length || blocks.length > 10) return null;
  try { blocks.forEach(block => new X509Certificate(block)); } catch { return null; }
  return `${blocks.map(block => block.trim()).join('\n')}\n`;
}

export interface LdapConfig {
  url: string;
  bindDn: string;
  bindPassword: string;
  baseDn: string;
  userFilter: string;
  caPem: string | null;
}

// Escaped nach RFC 4515, damit der eingegebene Benutzername keine LDAP-Filter-Injection erlaubt
// (z.B. "*)(uid=*" als Benutzername).
function escapeLdapFilterValue(value: string): string {
  return value.replace(/[\\*()\x00]/g, (char) => `\\${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

async function loadLdapConfig(deps: LdapDeps): Promise<LdapConfig | null> {
  const row = await deps.db.selectFrom('app_settings')
    .select(['ldap_enabled', 'ldap_url', 'ldap_bind_dn', 'ldap_bind_password_enc', 'ldap_base_dn', 'ldap_user_filter', 'ldap_ca_pem'])
    .where('id', '=', 1).executeTakeFirst();
  if (!row?.ldap_enabled || !row.ldap_url || !row.ldap_bind_dn || !row.ldap_bind_password_enc || !row.ldap_base_dn) return null;
  if (!LDAP_URL_RE.test(row.ldap_url)) return null;

  const dek = await ensureDek(deps.db, deps.keyProvider, 'app_settings.ldap_bind_password');
  const bindPassword = fieldCipher.decryptField(row.ldap_bind_password_enc, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'app_settings', recordId: '1', fieldName: 'ldap_bind_password'
  });
  return {
    url: row.ldap_url,
    bindDn: row.ldap_bind_dn,
    bindPassword,
    baseDn: row.ldap_base_dn,
    userFilter: row.ldap_user_filter || '(uid={username})',
    caPem: row.ldap_ca_pem ?? null
  };
}

export async function isLdapEnabled(deps: LdapDeps): Promise<boolean> {
  return (await loadLdapConfig(deps)) !== null;
}

// Grund eines fehlgeschlagenen Tests (nur fuer Superadmins, ohne Adressen und Zugangsdaten).
export type LdapResult = 'ok' | 'not_configured' | 'certificate' | 'starttls' | 'connection' | 'service_bind' | 'search' | 'user_not_found' | 'user_bind';

const isCertificateError = (error: unknown): boolean => {
  const { code = '', message = '' } = (error ?? {}) as { code?: unknown; message?: unknown };
  return /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|certificate/i.test(`${String(code)} ${String(message)}`);
};

// Oeffnet eine verschluesselte Verbindung, bevor irgendetwas anderes gesendet wird.
export async function openLdap(config: { url: string; caPem: string | null }, timeout = OPERATION_TIMEOUT_MS): Promise<Client> {
  const parsed = new URL(config.url);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const tls = {
    minVersion: 'TLSv1.2' as const, rejectUnauthorized: true, host, ...(isIP(host) ? {} : { servername: host }),
    // Die oeffentlichen Zertifizierungsstellen gelten weiter, die eigene kommt dazu.
    ...(config.caPem ? { ca: [...rootCertificates, config.caPem] } : {})
  };
  const options = { url: config.url, connectTimeout: CONNECT_TIMEOUT_MS, timeout };
  if (parsed.protocol === 'ldaps:') return new Client({ ...options, tlsOptions: tls });

  // ldapts verbindet sich nach einem Abbruch von selbst neu -- bei ldap:// waere das unverschluesselt, und der naechste
  // Bind schickte das Passwort im Klartext. Deshalb darf dieser Client genau eine Verbindung aufbauen.
  let plain: Socket | null = null;
  const client = new Client({ ...options,
    createConnection: ((port: number, target: string) => {
      if (plain) throw new Error('ldap_reconnect_refused');
      plain = netConnect(port, target);
      return plain;
    }) as typeof netConnect,
    // ldapts beendet offene Anfragen nur, wenn der urspruengliche Socket schliesst: ein Verbindungsende dorthin weiterreichen.
    createSecureConnection: ((upgrade: ConnectionOptions) => tlsConnect(upgrade).once('close', () => { plain?.destroy(); })) as typeof tlsConnect
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([client.startTLS(tls), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('starttls_timeout')), CONNECT_TIMEOUT_MS + timeout);
    })]);
    return client;
  } catch (error) {
    await client.unbind().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function authenticateLdap(deps: LdapDeps, username: string, password: string): Promise<boolean> {
  return (await checkLdapLogin(deps, username, password)) === 'ok';
}

export async function checkLdapLogin(deps: LdapDeps, username: string, password: string): Promise<LdapResult> {
  if (!password) return 'user_bind';
  const config = await loadLdapConfig(deps);
  if (!config) return 'not_configured';
  return checkLdapCredentials(config, username, password);
}

export async function checkLdapCredentials(config: LdapConfig, username: string, password: string): Promise<LdapResult> {
  // Ein leeres Passwort waere ein anonymer Bind, den viele Server als Erfolg melden.
  if (!password) return 'user_bind';
  const connectionProblem = (error: unknown): LdapResult => isCertificateError(error) ? 'certificate'
    : /^ldap:/i.test(config.url) && !/ECONN|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|Connection timeout/i.test(`${(error as { code?: unknown })?.code ?? ''} ${(error as Error)?.message ?? ''}`)
      ? 'starttls' : 'connection';
  let client: Client;
  try { client = await openLdap(config); } catch (error) { return connectionProblem(error); }
  try {
    try { await client.bind(config.bindDn, config.bindPassword); } catch (error) {
      // Bei ldaps:// entsteht die Verbindung erst mit dem ersten Bind. Antworten des Servers tragen einen Zahlencode.
      return typeof (error as { code?: unknown })?.code === 'number' ? 'service_bind' : isCertificateError(error) ? 'certificate' : 'connection';
    }

    const escapedUsername = escapeLdapFilterValue(username);
    const filter = config.userFilter.replaceAll('{username}', () => escapedUsername);
    let userDn: string;
    try {
      const { searchEntries } = await client.search(config.baseDn, { scope: 'sub', filter, sizeLimit: 1 });
      if (!searchEntries[0]) return 'user_not_found';
      userDn = String(searchEntries[0].dn);
    } catch { return 'search'; }

    // Neuer Client für den Bind als die Zielperson -- ein fehlgeschlagener Bind darf die
    // Service-Account-Verbindung nicht in einen unklaren Zustand bringen.
    let userClient: Client;
    try { userClient = await openLdap(config); } catch (error) { return connectionProblem(error); }
    try {
      await userClient.bind(userDn, password);
      return 'ok';
    } catch {
      return 'user_bind';
    } finally {
      await userClient.unbind().catch(() => {});
    }
  } finally {
    await client.unbind().catch(() => {});
  }
}

// Security-Audit R-51: Zustand eines Kontos im Verzeichnis, ohne dessen Passwort -- nur mit dem Dienstkonto.
// Die Geraete-Verlaengerung der Mobil-App braucht das: Ohne diese Abfrage bliebe ein im Verzeichnis gesperrtes
// Konto bis zu MOBILE_DEVICE_MAX_DAYS am Geraet angemeldet.
//   'ok'             Konto gefunden und nicht deaktiviert
//   'user_not_found' Konto ist aus dem Verzeichnis verschwunden
//   'user_bind'      Konto ist dort deaktiviert (Active Directory: userAccountControl-Bit 0x2)
//   alles andere     Verzeichnis nicht erreichbar; der Aufrufer behandelt das als "nicht bestaetigt"
export async function checkLdapAccountActive(deps: LdapDeps, username: string): Promise<LdapResult> {
  const config = await loadLdapConfig(deps);
  if (!config) return 'not_configured';
  let client: Client;
  try { client = await openLdap(config); } catch (error) { return isCertificateError(error) ? 'certificate' : 'connection'; }
  try {
    try { await client.bind(config.bindDn, config.bindPassword); } catch (error) {
      return typeof (error as { code?: unknown })?.code === 'number' ? 'service_bind' : isCertificateError(error) ? 'certificate' : 'connection';
    }
    const escapedUsername = escapeLdapFilterValue(username);
    const filter = config.userFilter.replaceAll('{username}', () => escapedUsername);
    try {
      const { searchEntries } = await client.search(config.baseDn, { scope: 'sub', filter, sizeLimit: 1, attributes: ['userAccountControl'] });
      const entry = searchEntries[0];
      if (!entry) return 'user_not_found';
      // Nur Active Directory liefert userAccountControl. Fehlt das Merkmal, gilt ein gefundenes Konto als aktiv.
      const control = Number(Array.isArray(entry.userAccountControl) ? entry.userAccountControl[0] : entry.userAccountControl);
      return Number.isFinite(control) && (control & 0x2) !== 0 ? 'user_bind' : 'ok';
    } catch { return 'search'; }
  } finally {
    await client.unbind().catch(() => {});
  }
}
