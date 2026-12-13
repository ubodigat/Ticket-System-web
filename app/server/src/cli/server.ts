/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Befehle fuer Installer und Notfall, im laufenden Container als App-Benutzer:
//   node dist/cli/server.js health   Webserver, App und Datenbank antworten (Healthcheck des Containers)
//   node dist/cli/server.js ca       oeffentliches Stammzertifikat des selbst signierten Zertifikats
//   node dist/cli/server.js url      eingestellte Adresse der Oberflaeche
//   node dist/cli/server.js reset    Adresse, Zertifikat und Proxy auf den Auslieferungszustand setzen
//                                    (wirksam nach einem Neustart des Containers)
import { request as httpRequest, type IncomingMessage, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFile, writeFile } from 'node:fs/promises';
import { DEFAULT_WEB_CONFIG, isIpv4, publicUrl, webConfigSchema } from '../domain/serverConfig.js';
import { DATA, RUN } from '../supervisor/services.js';

const get = (open: (done: (res: IncomingMessage) => void) => ClientRequest) => new Promise<{ status: number; text: string }>((resolve, reject) => {
  const req = open(res => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => { text += chunk; });
    res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
  });
  req.setTimeout(8000, () => req.destroy(new Error('timeout')));
  req.on('error', reject);
  req.end();
});

async function main(): Promise<void> {
  const command = process.argv[2];
  const file = `${DATA}/server/server.json`;
  if (command === 'health') {
    // Nur Loopback innerhalb des Containers: hier zaehlt, ob geantwortet wird, nicht das Zertifikat.
    const result = await get(done => httpsRequest({ host: '127.0.0.1', port: 8443, path: '/health', rejectUnauthorized: false, headers: { host: '127.0.0.1' } }, done));
    if (result.status !== 200) throw new Error(`health ${result.status}`);
  } else if (command === 'ca') {
    const result = await get(done => httpRequest({ socketPath: `${RUN}/web/admin.sock`, path: '/pki/ca/local' }, done));
    const pem = String((JSON.parse(result.text) as { root_certificate?: unknown }).root_certificate ?? '');
    if (!pem.startsWith('-----BEGIN CERTIFICATE-----')) throw new Error('Kein Stammzertifikat vorhanden');
    process.stdout.write(pem.endsWith('\n') ? pem : `${pem}\n`);
  } else if (command === 'reset') {
    const state = await readFile(file, 'utf8').then(text => JSON.parse(text) as Record<string, unknown>).catch(() => ({}));
    await writeFile(file, JSON.stringify({ ...state, web: DEFAULT_WEB_CONFIG }, null, 2) + '\n', { mode: 0o600 });
    process.stdout.write('Adresse und Zertifikat zurueckgesetzt. Bitte den Container neu starten.\n');
  } else if (command === 'url') {
    const state = await readFile(file, 'utf8').then(text => JSON.parse(text) as { web?: unknown }).catch(() => ({ web: undefined }));
    const web = webConfigSchema.safeParse(state.web);
    process.stdout.write(`${publicUrl(web.success ? web.data : DEFAULT_WEB_CONFIG, {
      addresses: (process.env.SERVER_ADDRESSES ?? '').split(',').filter(isIpv4), httpsPort: Number(process.env.HTTPS_PORT) || 443, localGateway: ''
    })}\n`);
  } else throw new Error('Verwendung: server.js health|ca|url|reset');
}
main().catch((error: unknown) => { console.error((error as Error).message); process.exit(1); });
