/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Feste Angaben fuer das Startprogramm (main.ts): Benutzer, Verzeichnisse und was jeder Dienst an
// Umgebung bekommt. Ohne Seiteneffekte, damit es geprueft werden kann (test/supervisor.test.ts).
export const SERVICE_USERS = { app: 10001, web: 10002, office: 10003, scanner: 10004 } as const;

// Sockets (fluechtig) bzw. Daten des Servers (Volume "app-data").
export const RUN = '/run/ticket';
export const DATA = '/data';
// Befehle vom Server an die laufende App (domain/serverControl.ts).
export const CONTROL_SOCKET = `${RUN}/control/control.sock`;
// Arbeitsverzeichnis der Office-Vorschau (eigenes, begrenztes tmpfs) und ihr Netzwerkfilter (sandbox.ts).
export const OFFICE_WORK = '/run/office-work';
export const NETWORK_FILTER = `${RUN}/no-network.bpf`;

const { app, web, office, scanner } = SERVICE_USERS;
// 2750: Eigentuemer schreibt, die Gruppe (genau EIN anderer Dienst) darf hinein, neue Dateien erben die Gruppe.
export const DIRECTORIES: readonly { path: string; uid: number; gid: number; mode: number }[] = [
  { path: `${RUN}/app`, uid: app, gid: web, mode: 0o2750 },
  // Nur fuer die App selbst: kein anderer Dienst darf hinein.
  { path: `${RUN}/control`, uid: app, gid: app, mode: 0o700 },
  { path: `${RUN}/web`, uid: web, gid: app, mode: 0o2750 },
  { path: `${RUN}/office`, uid: office, gid: app, mode: 0o2750 },
  { path: OFFICE_WORK, uid: office, gid: office, mode: 0o700 },
  { path: `${RUN}/scanner`, uid: scanner, gid: app, mode: 0o2750 },
  { path: `${DATA}/server`, uid: app, gid: web, mode: 0o2750 },
  { path: `${DATA}/caddy`, uid: web, gid: web, mode: 0o700 },
  { path: `${DATA}/clamav`, uid: scanner, gid: scanner, mode: 0o700 }
];

// Bis die App ihre Konfiguration uebergibt, lauscht der Webserver nur auf seinem Verwaltungs-Socket.
export const BASE_CADDY_CONFIG = {
  admin: { listen: `unix/${RUN}/web/admin.sock|0660`, config: { persist: false } },
  storage: { module: 'file_system', root: `${DATA}/caddy` }
};

// Dienste ohne Geheimnisse bekommen eine leere Grundumgebung, nie die der App.
export function baseEnvironment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/tmp', LANG: 'C.UTF-8', NODE_ENV: 'production', ...extra };
}

export function appEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...source, HOME: '/tmp',
    LISTEN_SOCKET: `${RUN}/app/app.sock`, CADDY_ADMIN_SOCKET: `${RUN}/web/admin.sock`, CADDY_STORAGE_DIR: `${DATA}/caddy`, CONTROL_SOCKET,
    DATA_DIR: `${DATA}/server`, DNS_TOKEN_FILE: `${RUN}/app/dns-token`, OFFICE_SOCKET: `${RUN}/office/office.sock`, CLAMAV_SOCKET_PATH: `${RUN}/scanner/clamd.sock`
  };
}

// Fehler beim Ausstellen eines Zertifikats aus dem Protokoll von Caddy, fuer die Anzeige in der
// Oberflaeche ("warum bekomme ich kein Zertifikat?"). Alles andere bleibt nur im Protokoll.
export function caddyErrorFromLog(line: string): string | null {
  if (!line.startsWith('{') || line.length > 20_000) return null;
  try {
    const entry = JSON.parse(line) as { level?: unknown; logger?: unknown; error?: unknown; msg?: unknown };
    if (entry.level !== 'error' || typeof entry.logger !== 'string' || !/^tls(\.|$)/.test(entry.logger)) return null;
    const text = typeof entry.error === 'string' ? entry.error : typeof entry.msg === 'string' ? entry.msg : '';
    return text.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 300) || null;
  } catch { return null; }
}
