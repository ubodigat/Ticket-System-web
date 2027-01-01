/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Befehle fuer Installer und Notfall, im laufenden Container als App-Benutzer:
//   node dist/cli/server.js health   Webserver, App und Datenbank antworten (Healthcheck des Containers)
//   node dist/cli/server.js ca       oeffentliches Stammzertifikat des selbst signierten Zertifikats
//   node dist/cli/server.js url      eingestellte Adresse der Oberflaeche
//   node dist/cli/server.js certificate [name]   Zertifikatskette und Schluessel (PEM, Standardeingabe) uebernehmen;
//                                    ohne Name nur das bereits benutzte erneuern (app/scripts/import-certificate.sh)
//   node dist/cli/server.js reset    Adresse, Zertifikat und Proxy auf den Auslieferungszustand setzen
//                                    (wirksam nach einem Neustart des Containers)
import { readFile, writeFile } from 'node:fs/promises';
import { DEFAULT_WEB_CONFIG, isIpv4, publicUrl, webConfigSchema } from '../domain/serverConfig.js';
import { parseLocalCa } from '../domain/localCertificates.js';
import { LOCAL_CA_FILE } from '../domain/serverRuntime.js';
import { healthStatus } from '../domain/webProbe.js';
import { requestImport, splitPem } from '../domain/serverControl.js';
import { CONTROL_SOCKET, DATA } from '../supervisor/services.js';

async function localCa() {
  const ca = parseLocalCa(await readFile(`${DATA}/server/${LOCAL_CA_FILE}`, 'utf8').catch(() => ''));
  if (!ca) throw new Error('Kein Stammzertifikat vorhanden');
  return ca;
}

const IMPORT_ERRORS: Record<string, string> = {
  app_unreachable: 'Das Ticketsystem antwortet nicht. Laufen die Container?',
  invalid_address: 'Ungueltiger Name. Erlaubt ist ein vollstaendiger Name wie helpdesk.example.com.',
  certificate_invalid: 'Kein gueltiges Zertifikat gefunden (PEM erwartet, zum Beispiel fullchain.pem).',
  certificate_expired: 'Das Zertifikat ist abgelaufen oder noch nicht gueltig.',
  certificate_host_mismatch: 'Das Zertifikat gilt nicht fuer diesen Namen.',
  key_invalid: 'Kein gueltiger privater Schluessel gefunden (PEM erwartet, zum Beispiel privkey.pem).',
  key_encrypted: 'Der private Schluessel ist mit einem Passwort geschuetzt. Bitte ohne Passwort speichern.',
  key_mismatch: 'Zertifikat und privater Schluessel gehoeren nicht zusammen.',
  certificate_not_served: 'Der Webserver liefert das Zertifikat nicht aus. Es gelten wieder die bisherigen Einstellungen.',
  web_config_rejected: 'Der Webserver hat die Einstellungen abgelehnt. Es gelten wieder die bisherigen.',
  web_change_in_progress: 'Die Einstellungen werden gerade geaendert. Bitte gleich noch einmal versuchen.'
};

async function importCertificate(address: string | undefined): Promise<void> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) { text += chunk as string; if (text.length > 100_000) throw new Error('Die Eingabe ist zu gross.'); }
  const result = await requestImport(CONTROL_SOCKET, { address, ...splitPem(text) })
    .catch((error: Error) => { throw new Error(IMPORT_ERRORS[error.message] ?? `Uebernahme fehlgeschlagen (${error.message})`); });
  if ('skipped' in result) {
    process.stdout.write(result.skipped === 'not_in_use' ? 'Uebersprungen: Im Ticketsystem ist kein eigenes Zertifikat eingestellt.\n'
      : 'Uebersprungen: Dieses Zertifikat gehoert nicht zur Adresse des Ticketsystems.\n');
    return;
  }
  process.stdout.write(`Zertifikat uebernommen und geprueft: ${result.url}\n`);
  if (result.newCa) process.stdout.write('Hinweis: Das Stammzertifikat des selbst signierten Zertifikats ist neu und muss auf den Arbeitsplaetzen ausgetauscht werden.\n');
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const file = `${DATA}/server/server.json`;
  if (command === 'health') {
    const status = await healthStatus((await localCa()).root, 8443);
    if (status !== 200) throw new Error(`health ${status}`);
  } else if (command === 'ca') {
    process.stdout.write((await localCa()).root);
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
  } else if (command === 'certificate') {
    await importCertificate(process.argv[3]);
  } else throw new Error('Verwendung: server.js health|ca|url|certificate|reset');
}
main().catch((error: unknown) => { console.error((error as Error).message); process.exit(1); });
