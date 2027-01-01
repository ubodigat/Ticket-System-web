/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { isIP } from 'node:net';
import { z } from 'zod';

// Absoluter Pfad aus einfachen Segmenten (keine Leerzeichen, kein "..", hoechstens 200 Zeichen);
// alles andere -- auch "/" -- ergibt undefined, dann zeigt die Oberflaeche das Standardverzeichnis.
export function hostInstallDir(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 200 || !/^(?:\/[A-Za-z0-9._-]+)+\/?$/.test(value)) return undefined;
  const path = value.replace(/\/$/, '');
  return path.split('/').some(segment => segment === '.' || segment === '..') ? undefined : path;
}

// Alle Secrets kommen ausschließlich aus Umgebungsvariablen (vom install.sh-Skript generiert
// und in die Container-Umgebung injiziert). Es gibt bewusst keine Default-Werte für Secrets --
// ein fehlender Wert muss den Start verhindern, nicht stillschweigend einen unsicheren Default liefern.
const path = () => z.preprocess(value => value === '' ? undefined : value, z.string().min(1).max(300).optional());
const port = () => z.coerce.number().int().min(1).max(65535);
const empty = (value: unknown) => value === '' ? undefined : value;
const DB_IDENTIFIER = /^[A-Za-z0-9_]{1,64}$/;
// Adressen oder Netze, durch Komma getrennt. "Alle Adressen" (/0) waere gleichbedeutend mit "jedem vertrauen".
function trustedNetworks(value: string): boolean {
  return value.split(',').every(entry => {
    const [address = '', prefix, ...rest] = entry.trim().split('/');
    const version = isIP(address);
    if (!version || rest.length) return false;
    return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) >= 8 && Number(prefix) <= (version === 4 ? 32 : 128));
  });
}
// Schutz vor Platzhaltern wie "xxxx..." oder "changeme...": Zufallswerte aus dem Installer haben weit mehr verschiedene Zeichen.
const looksRandom = (value: string) => new Set(value).size >= 8 && !/change.?me|example|password|passwort|geheim|secret/i.test(value);
const isHttpsOrigin = (value: string | undefined) => !value || value.startsWith('https://');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: port().default(3000),
  HOST: z.string().max(253).regex(/^[A-Za-z0-9.:-]+$/).default('127.0.0.1'),

  // In der Installation liegt die Datenbank hinter einem Unix-Socket und ist an kein Netz angeschlossen; DB_HOST/DB_PORT
  // sind nur noch fuer Entwicklung und CI da.
  DB_SOCKET_PATH: path(),
  DB_HOST: z.preprocess(empty, z.string().max(253).regex(/^[A-Za-z0-9.:-]+$/).optional()),
  DB_PORT: port().default(3306),
  DB_NAME: z.string().regex(DB_IDENTIFIER),
  // Security-Audit N9: DB_USER/DB_PASSWORD (volle DDL-Rechte) sind jetzt OPTIONAL -- der lang
  // laufende App-Prozess bekommt sie seit diesem Update gar nicht mehr (nur noch DB_RUNTIME_*,
  // siehe docker-compose.yml); nur der kurzlebige Migrations-Aufruf ("docker compose run ...
  // migrate.js") bekommt sie noch injiziert. createDb() in connection.ts wirft einen klaren
  // Fehler, wenn das für den jeweiligen Zweck (migrate/runtime) nötige Konto fehlt, statt mit
  // einer kryptischen mysql2-Fehlermeldung über eine undefinierte Verbindung zu scheitern.
  DB_USER: z.string().regex(DB_IDENTIFIER).optional(),
  DB_PASSWORD: z.string().min(1).optional(),
  DB_SSL_CA_PATH: z.string().min(1).optional(),
  // Nicht abschaltbar: z.coerce.boolean() machte aus einem leeren Wert "false" (keine
  // Zertifikatspruefung). Jeder andere Wert als "true" verhindert jetzt den Start.
  DB_SSL_REJECT_UNAUTHORIZED: z.preprocess(value => value === undefined || value === '' || value === true ? 'true' : value,
    z.literal('true', { message: 'DB_SSL_REJECT_UNAUTHORIZED darf nur "true" sein' })).transform(() => true),
  // Eingeschränktes DB-Konto für den Laufzeitbetrieb (nur SELECT/INSERT/UPDATE/DELETE, kein
  // ALTER/CREATE/DROP) -- für den normalen App-Betrieb jetzt die einzigen DB-Zugangsdaten, die
  // der App-Container überhaupt zu sehen bekommt.
  DB_RUNTIME_USER: z.preprocess(empty, z.string().regex(DB_IDENTIFIER).optional()),
  DB_RUNTIME_PASSWORD: z.preprocess(value => value === '' ? undefined : value, z.string().min(1).optional()),

  KEK_FILE_PATH: z.string().min(1),
  COOKIE_SECRET: z.string().min(32).max(512),

  INSTALLATION_ID: z.string().uuid(),

  // Security-Audit R-1: Fastify 5.12.5 behandelt eine reine Hop-Zahl absichtlich als "keinem
  // Proxy vertrauen" (fail-closed, siehe node_modules/fastify/lib/request.js
  // getTrustProxyFn) -- eine frühere Annahme, eine Zahl würde wie eine Hop-Anzahl funktionieren,
  // war mit dieser Fastify-Version falsch und führte dazu, dass ALLE Anfragen serverseitig wie
  // von der Caddy-IP kommend behandelt wurden (geteiltes Login-Rate-Limit für alle Benutzer).
  // Eine CIDR-Angabe (das Docker-Netz, in dem Caddy läuft) prüft dagegen korrekt nur die Adresse
  // des direkten Gegenübers. Leer/nicht gesetzt = kein Proxy vertrauen (sicherer Default).
  TRUSTED_PROXY_CIDR: z.preprocess(empty, z.string().max(1000).refine(trustedNetworks, 'nur IP-Adressen oder Netze, zum Beispiel 192.0.2.0/24').optional()),
  // Im Container spricht nur der eingebaute Webserver die App an, ueber diesen Unix-Socket (kein TCP-Port).
  LISTEN_SOCKET: path(),
  // Befehle vom Server an die laufende App (domain/serverControl.ts), nur fuer den App-Benutzer erreichbar.
  CONTROL_SOCKET: path(),
  // Vom Startprogramm (supervisor/services.ts) gesetzt: Verwaltungs-Socket und Zertifikatsablage des
  // Webservers, Verzeichnis der Servereinstellungen, Office-Vorschau und Virenscanner. Fehlen sie (lokale
  // Entwicklung), sind die jeweiligen Funktionen aus.
  CADDY_ADMIN_SOCKET: path(),
  CADDY_STORAGE_DIR: path(),
  DATA_DIR: path(),
  // Cloudflare-Token fuer den Webserver, im fluechtigen Verzeichnis (domain/dnsToken.ts).
  DNS_TOKEN_FILE: path(),
  OFFICE_SOCKET: path(),
  CLAMAV_SOCKET_PATH: path(),
  // Nur gesetzt, solange der Scan verbindlich ist (domain/serverRuntime.ts) -- nicht ueber die Umgebung.
  CLAMAV_SOCKET: path(),
  // Vom Installer: IPv4-Adressen des Servers, veroeffentlichter HTTPS-Port, Docker-Netz des Containers.
  SERVER_ADDRESSES: z.preprocess(value => value === '' ? undefined : value, z.string().max(200).regex(/^[0-9.,\s]+$/).optional()),
  HTTPS_PORT: z.preprocess(value => value === '' ? undefined : value, z.coerce.number().int().min(1).max(65535).default(443)),
  EDGE_SUBNET: z.preprocess(value => value === '' ? undefined : value, z.string().regex(/^[0-9.]+\/\d{1,2}$/).optional()),
  // Nur Anzeige: Installationsverzeichnis auf dem Server (install.sh), damit die Oberflaeche
  // Befehle mit absolutem Pfad zeigt. Nur einfache absolute Pfade, sonst wird der Wert ignoriert.
  HOST_INSTALL_DIR: z.preprocess(hostInstallDir, z.string().optional()),
  WEBAUTHN_ORIGIN: z.preprocess(value => value === '' ? undefined : value, z.string().url().optional()),
  // Passkeys aus der Android-App (Credential Manager): Paketname und SHA-256-Fingerabdruck(e) des dauerhaften
  // Signaturzertifikats (AA:BB:...; mehrere durch Komma, z. B. bei Schluesselrotation). Ohne Angabe nur Browser-Passkeys.
  MOBILE_ANDROID_PACKAGE: z.preprocess(empty, z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/).max(200).optional()),
  MOBILE_ANDROID_CERT_SHA256: z.preprocess(empty, z.string().max(1000)
    .regex(/^([0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){31})(\s*,\s*[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){31})*$/).optional()),
  // Passkeys aus der iOS-App: TEAMID.bundle-id (mehrere durch Komma). Setzt eine Apple-Developer-Mitgliedschaft voraus.
  MOBILE_IOS_APP_IDS: z.preprocess(empty, z.string().max(1000)
    .regex(/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+(\s*,\s*[A-Z0-9]{10}\.[A-Za-z0-9.-]+)*$/).optional()),
  // Security-Audit N-3: Austauschverzeichnis zum Host-Updater (app/scripts/updater) statt eines
  // Updater-Containers mit Docker-Socket. Leer = In-App-Updates nicht eingerichtet.
  UPDATE_BRIDGE_DIR: z.preprocess(value => value === '' ? undefined : value, z.string().startsWith('/').optional()),
  SETUP_TOKEN: z.preprocess(value => value === '' ? undefined : value, z.string().min(16).optional()),
  // Adresse, unter der das Ticketsystem erreichbar ist (Links in E-Mails, Systeminfo); setzt im Container domain/serverRuntime.ts.
  PUBLIC_BASE_URL: z.preprocess(value => value === '' ? undefined : value, z.string().url().optional())
}).refine(
  env => (env.DB_USER && env.DB_PASSWORD) || (env.DB_RUNTIME_USER && env.DB_RUNTIME_PASSWORD),
  { message: 'Weder DB_USER/DB_PASSWORD noch DB_RUNTIME_USER/DB_RUNTIME_PASSWORD gesetzt -- mindestens eines der beiden Kontopaare wird gebraucht.' }
).refine(
  env => !!env.DB_SOCKET_PATH || !!env.DB_HOST,
  { message: 'Weder DB_SOCKET_PATH noch DB_HOST gesetzt -- die Adresse der Datenbank fehlt.' }
).refine(
  env => env.NODE_ENV !== 'production' || looksRandom(env.COOKIE_SECRET),
  { path: ['COOKIE_SECRET'], message: 'In Produktion muss COOKIE_SECRET ein Zufallswert sein, zum Beispiel aus "openssl rand -base64 48".' }
).refine(
  env => env.NODE_ENV !== 'production' || !env.SETUP_TOKEN || (env.SETUP_TOKEN.length >= 32 && looksRandom(env.SETUP_TOKEN)),
  { path: ['SETUP_TOKEN'], message: 'In Produktion muss SETUP_TOKEN ein Zufallswert sein, zum Beispiel aus "openssl rand -hex 32".' }
).refine(
  env => env.NODE_ENV !== 'production' || (isHttpsOrigin(env.PUBLIC_BASE_URL) && isHttpsOrigin(env.WEBAUTHN_ORIGIN)),
  { message: 'In Produktion sind PUBLIC_BASE_URL und WEBAUTHN_ORIGIN nur mit https:// erlaubt.' }
).refine(
  env => env.NODE_ENV !== 'production' || !!env.DB_SOCKET_PATH || !!env.DB_SSL_CA_PATH,
  { message: 'In Produktion ist DB_SOCKET_PATH oder DB_SSL_CA_PATH Pflicht -- ueber ein Netz muss die Datenbankverbindung TLS-verschluesselt sein.' }
);

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

// Wirft beim ersten fehlerhaften/fehlenden Wert -- der Prozess darf mit unvollständiger
// Konfiguration nicht hochfahren (verhindert "Start mit unsicherem Default").
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Ungültige/fehlende Konfiguration: ${details}`);
  }
  cached = parsed.data;
  return cached;
}
