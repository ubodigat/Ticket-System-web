/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Adresse und HTTPS der Installation (Systemeinstellungen > Adresse & HTTPS): Eingaben pruefen und
// Cloudflare-Token fuer die DNS-Bestaetigung von Let's Encrypt: Das Ticketsystem bekommt ein oeffentliches
// Zertifikat, ohne aus dem Internet erreichbar zu sein. Das Token darf DNS-Eintraege aendern, deshalb:
// - dauerhaft nur verschluesselt (mit der KEK, gebunden an diesen Zweck), nie in server.json, Protokoll oder Antworten
// - im Klartext nur im fluechtigen Verzeichnis des Containers (tmpfs), lesbar allein fuer App und Webserver;
//   die Konfiguration des Webservers nennt nur den Dateinamen
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { KeyProvider } from '../crypto/keyProvider.js';

export const DNS_TOKEN_FILE = 'dns-token.json';
const AAD = Buffer.from(['server', 'dns-token'].join('\x1f'), 'utf8');
// Dieselben Formate verlangt das Caddy-Modul (caddy-dns/cloudflare).
const TOKEN_RE = /^([A-Za-z0-9_-]{35,50}|cf(ut|at)_[A-Za-z0-9_-]{32,256})$/;
const API = 'https://api.cloudflare.com/client/v4';

export const isDnsToken = (value: string): boolean => TOKEN_RE.test(value);
const failure = (statusCode: number, message: string) => ({ statusCode, message });

export async function sealDnsToken(provider: KeyProvider, token: string): Promise<string> {
  const wrapped = await provider.wrapDek(Buffer.from(token, 'utf8'), AAD);
  return JSON.stringify({ kekVersion: await provider.currentKekVersion(), token: wrapped.toString('base64') }) + '\n';
}

// null, wenn nichts gespeichert oder der Inhalt nicht lesbar ist (beschaedigt, fremde KEK).
export async function openDnsToken(provider: KeyProvider, sealed: string | null): Promise<string | null> {
  if (!sealed) return null;
  try {
    const stored = JSON.parse(sealed) as { kekVersion?: unknown; token?: unknown };
    if (typeof stored.kekVersion !== 'number' || typeof stored.token !== 'string') return null;
    const token = (await provider.unwrapDek(Buffer.from(stored.token, 'base64'), stored.kekVersion, AAD)).toString('utf8');
    return isDnsToken(token) ? token : null;
  } catch { return null; }
}

// Teil der KEK-Rotation (cli/keys.ts): mit der aktuellen KEK neu verschluesseln. true = jetzt aktuell (oder nicht vorhanden).
export async function rewrapDnsToken(provider: KeyProvider, file: string): Promise<boolean> {
  const sealed = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (sealed === null) return true;
  const token = await openDnsToken(provider, sealed);
  if (!token) return false;
  const temp = `${file}.new`;
  await rm(temp, { force: true });
  await writeFile(temp, await sealDnsToken(provider, token), { mode: 0o600 });
  await rename(temp, file);
  return true;
}

// Vor dem Speichern pruefen: gilt das Token, und darf es die Domain dieser Adresse aendern? Sonst fiele ein
// Fehler erst auf, wenn Let's Encrypt schon mehrfach vergeblich gefragt wurde. Angelegt wird dabei nichts.
export async function checkDnsToken(token: string, address: string, fetcher: typeof fetch = fetch): Promise<void> {
  const get = async (path: string): Promise<{ status: number; result: unknown }> => {
    let response: Response;
    let body: { result?: unknown } | null;
    try {
      response = await fetcher(`${API}${path}`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      body = await response.json() as { result?: unknown } | null;
    } catch { throw failure(503, 'dns_provider_unreachable'); }
    if (response.status === 429 || response.status >= 500) throw failure(503, 'dns_provider_unreachable');
    return { status: response.status, result: body?.result };
  };
  const labels = address.split('.');
  for (let index = 0; index < labels.length - 1; index++) {
    const { status, result } = await get(`/zones?name=${encodeURIComponent(labels.slice(index).join('.'))}`);
    if (status !== 200) throw failure(400, 'dns_token_rejected');
    const id = Array.isArray(result) ? (result[0] as { id?: unknown } | undefined)?.id : undefined;
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) continue;
    if ((await get(`/zones/${id}/dns_records?per_page=1`)).status !== 200) throw failure(400, 'dns_token_no_access');
    return;
  }
  throw failure(400, 'dns_zone_not_found');
}
