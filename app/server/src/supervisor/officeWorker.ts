/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Office-Vorschau: wandelt genau eine hochgeladene Office-Datei in ein PDF um. Laeuft als eigener
// Benutzer ohne Zugriff auf Schluessel, Datenbank und App, ohne Netzwerk und nur mit den noetigsten Dateien
// (sandbox.ts); angesprochen nur ueber einen Unix-Socket, den ausser diesem Dienst nur die App oeffnen darf.
//
// Jede Umwandlung bekommt ein frisches, leeres Profil in einem eigenen Verzeichnis, das danach geloescht
// wird. Makros, aktive Inhalte und Verweise auf andere Dateien oder Adressen sind abgeschaltet.
import { spawn } from 'node:child_process';
import { chmodSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const OFFICE_EXTENSIONS = ['docx', 'doc', 'odt', 'xlsx', 'xls', 'ods', 'pptx', 'ppt', 'odp'] as const;
const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 40_000;
// Grenzen je Umwandlung: 2 GB Adressraum, 60 s Rechenzeit, 128 MB je Datei, kein Speicherabbild.
export const OFFICE_LIMITS = ['--as=2147483648', '--cpu=60', '--fsize=134217728', '--nofile=1024', '--core=0'] as const;

const item = (path: string, name: string, value: string) =>
  `<item oor:path="${path}"><prop oor:name="${name}" oor:op="fuse"><value>${value}</value></prop></item>`;
// Profil: keine Makros, keine aktiven Inhalte, Verknuepfungen nie aktualisieren, keine Nachfragen.
export const OFFICE_PROFILE = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
${item('/org.openoffice.Office.Common/Security/Scripting', 'DisableMacrosExecution', 'true')}
${item('/org.openoffice.Office.Common/Security/Scripting', 'MacroSecurityLevel', '3')}
${item('/org.openoffice.Office.Common/Security/Scripting', 'DisableActiveContent', 'true')}
${item('/org.openoffice.Office.Common/Security/Scripting', 'BlockUntrustedRefererLinks', 'true')}
${item('/org.openoffice.Office.Common/Misc', 'FirstRun', 'false')}
${item('/org.openoffice.Inet/Settings', 'ooInetProxyType', '2')}
${item('/org.openoffice.Inet/Settings', 'ooInetHTTPProxyName', '127.0.0.1')}
${item('/org.openoffice.Inet/Settings', 'ooInetHTTPProxyPort', '9')}
${item('/org.openoffice.Inet/Settings', 'ooInetHTTPSProxyName', '127.0.0.1')}
${item('/org.openoffice.Inet/Settings', 'ooInetHTTPSProxyPort', '9')}
${item('/org.openoffice.Office.Writer/Content/Update', 'Link', '0')}
${item('/org.openoffice.Office.Calc/Content/Update', 'Link', '1')}
</oor:items>
`;

export function officeArguments(profileUrl: string, outDir: string, input: string, extension: string): string[] {
  // Tabellenblaetter als ganze Seite statt in schmale Druckstreifen zerlegt.
  const target = ['xlsx', 'xls', 'ods'].includes(extension)
    ? 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}' : 'pdf';
  return [`-env:UserInstallation=${profileUrl}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--nofirststartwizard',
    '--convert-to', target, '--outdir', outDir, input];
}

// Auch zu grosse Dateien bis zum Ende abnehmen (aber nicht behalten): so kommt die Antwort sicher an.
function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_INPUT_BYTES) chunks.push(chunk); else chunks.length = 0;
    });
    req.on('end', () => { if (size > MAX_INPUT_BYTES) reject(new Error('too_large')); else resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

export async function convert(input: Buffer, extension: string, command = 'soffice'): Promise<Buffer> {
  const work = await mkdtemp(join(tmpdir(), 'office-'));
  try {
    const profile = join(work, 'profile');
    await mkdir(join(profile, 'user'), { recursive: true });
    await writeFile(join(profile, 'user', 'registrymodifications.xcu'), OFFICE_PROFILE);
    const file = join(work, `document.${extension}`);
    await writeFile(file, input, { mode: 0o600 });
    const child = spawn('prlimit', [...OFFICE_LIMITS, '--', command, ...officeArguments(pathToFileURL(profile).href, work, file, extension)], {
      cwd: work, detached: true, stdio: 'ignore',
      // Das Netz sperrt der Kernel; der nicht erreichbare Proxy laesst Versuche sofort scheitern.
      env: { PATH: process.env.PATH, HOME: work, TMPDIR: work, LANG: 'C.UTF-8', SAL_USE_VCLPLUGIN: 'svp',
        http_proxy: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', no_proxy: '' }
    });
    const code = await new Promise<number | null>(resolve => {
      // soffice startet weitere Prozesse: bei Zeitueberschreitung die ganze Gruppe beenden.
      const timer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, TIMEOUT_MS);
      child.on('error', () => { clearTimeout(timer); resolve(-1); });
      child.on('exit', value => { clearTimeout(timer); resolve(value); });
    });
    if (code !== 0) throw new Error('conversion_failed');
    const output = join(work, 'document.pdf');
    if ((await stat(output)).size > MAX_OUTPUT_BYTES) throw new Error('too_large');
    return await readFile(output);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function createOfficeServer(run: typeof convert = convert) {
  // Eine Umwandlung nach der anderen; mehr Arbeitsspeicher als eine braucht die Vorschau nie.
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return createServer((req, res) => {
    const reply = (status: number, body: Buffer | string = '') => { if (!res.headersSent) res.writeHead(status, { 'content-length': Buffer.byteLength(body) }); res.end(body); };
    const extension = /^\/convert\/([a-z]{3,4})$/.exec(req.url ?? '')?.[1] ?? '';
    if (req.method !== 'POST' || !(OFFICE_EXTENSIONS as readonly string[]).includes(extension)) { reply(404); return; }
    if (waiting >= 4) { reply(429); return; }
    waiting++;
    const job = readBody(req).then(body => {
      const result = queue.then(() => run(body, extension));
      queue = result.catch(() => undefined);
      return result;
    });
    job.then(pdf => reply(200, pdf), error => reply((error as Error).message === 'too_large' ? 413 : 422)).finally(() => { waiting--; });
  });
}

const socket = process.env.OFFICE_SOCKET;
if (socket && process.argv[1]?.endsWith('officeWorker.js')) {
  rmSync(socket, { force: true });
  const server = createOfficeServer();
  server.listen(socket, () => chmodSync(socket, 0o660));
  process.on('SIGTERM', () => process.exit(0));
}
