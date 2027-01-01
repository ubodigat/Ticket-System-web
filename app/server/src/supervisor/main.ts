/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Startprogramm des Ticketsystem-Containers. Ein Container, aber getrennte Rechte: Dieses Programm laeuft
// als root (nur mit den Rechten zum Benutzerwechsel, siehe docker-compose.yml) und tut nichts anderes, als
// Verzeichnisse anzulegen und die Dienste unter jeweils EIGENEM, unprivilegiertem Benutzer zu starten:
//
//   app     10001  Ticketsystem; nur hier liegen Schluessel und Datenbankzugang
//   web     10002  Caddy: HTTPS und Zertifikate
//   office  10003  Office-Vorschau (LibreOffice) -- verarbeitet fremde Dateien, kennt keine Geheimnisse und
//                  laeuft eingesperrt: kein Netz, nur eigene Dateien, begrenzter Speicher (sandbox.ts)
//   scanner 10004  Virenscanner (ClamAV), nur wenn eingeschaltet
//
// Die Dienste sprechen nur ueber Unix-Sockets miteinander, deren Verzeichnisse genau den beteiligten
// Benutzern gehoeren. Faellt App oder Webserver aus, endet der Container und Docker startet ihn neu.
import { spawn, spawnSync, type ChildProcess, type StdioOptions } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { DIRECTORIES, appEnvironment, baseEnvironment, caddyErrorFromLog, BASE_CADDY_CONFIG, NETWORK_FILTER, OFFICE_WORK, SERVICE_USERS, RUN, DATA } from './services.js';
import { networkArguments, networkFilter, PATH_LEVELS, pathArguments } from './sandbox.js';

const children = new Map<string, ChildProcess>();
let stopping = false;
let scannerWanted = false;
let scannerRun = 0;

const log = (message: string) => process.stdout.write(`[supervisor] ${message}\n`);

function prepareDirectories(): void {
  for (const { path, uid, gid, mode } of DIRECTORIES) {
    // Reihenfolge wichtig: solange das Verzeichnis root gehoert, darf root es ohne Sonderrechte aendern.
    if (!existsSync(path)) mkdirSync(path, { recursive: true });
    const stat = statSync(path);
    if (stat.uid === 0) chmodSync(path, mode);
    if (stat.uid !== uid || stat.gid !== gid) chownSync(path, uid, gid);
  }
}

function start(name: string, user: keyof typeof SERVICE_USERS, command: string, args: string[], env: NodeJS.ProcessEnv, stdio: StdioOptions): ChildProcess {
  const uid = SERVICE_USERS[user];
  const child = spawn(command, args, { uid, gid: uid, env, stdio, cwd: '/app' });
  children.set(name, child);
  child.on('error', error => log(`${name}: ${error.message}`));
  return child;
}

function notifyApp(message: Record<string, unknown>): void {
  const app = children.get('app');
  if (app?.connected) app.send(message, () => undefined);
}

// Kerndienste: ohne sie ist das Ticketsystem nicht benutzbar -- der Container wird neu gestartet.
function startCore(): void {
  const web = start('web', 'web', '/usr/local/bin/caddy', ['run', '--config', '-'], baseEnvironment({ XDG_DATA_HOME: `${DATA}/caddy`, XDG_CONFIG_HOME: `${DATA}/caddy` }), ['pipe', 'inherit', 'pipe']);
  web.stdin!.on('error', () => undefined);
  web.stdin!.end(JSON.stringify(BASE_CADDY_CONFIG));
  createInterface({ input: web.stderr! }).on('line', line => {
    process.stderr.write(`${line}\n`);
    const message = caddyErrorFromLog(line);
    if (message) notifyApp({ type: 'web_error', message });
  });
  const app = start('app', 'app', process.execPath, ['dist/index.js'], appEnvironment(process.env), ['ignore', 'inherit', 'inherit', 'ipc']);
  app.on('message', (message: unknown) => {
    const value = message as { type?: unknown; enabled?: unknown } | null;
    if (value?.type === 'antivirus' && typeof value.enabled === 'boolean') setScanner(value.enabled);
  });
  for (const [name, child] of [['web', web], ['app', app]] as const) {
    child.on('exit', (code, signal) => {
      children.delete(name);
      if (stopping) return;
      log(`${name} wurde beendet (${signal ?? code}) -- Container wird neu gestartet`);
      void stop(1);
    });
  }
}

// Frueher stellte Caddy die selbst signierten Zertifikate aus, mit einem Stammzertifikat fuer beliebige Namen.
// Dessen Schluessel bleibt nicht liegen (Security-Audit R-35). Nur der Webserver darf dort loeschen.
function removeUnrestrictedCa(): void {
  const uid = SERVICE_USERS.web;
  spawnSync('rm', ['-rf', `${DATA}/caddy/pki`, `${DATA}/caddy/certificates/local`], { uid, gid: uid, env: baseEnvironment({}), stdio: 'ignore', cwd: '/' });
}

// Funktioniert setpriv mit diesen Einschraenkungen auf diesem Kernel? Geprueft wird unter dem Benutzer des Dienstes.
function works(user: keyof typeof SERVICE_USERS, args: string[]): boolean {
  const uid = SERVICE_USERS[user];
  return spawnSync('setpriv', [...args, '--', 'true'], { uid, gid: uid, env: baseEnvironment({}), stdio: 'ignore', cwd: '/' }).status === 0;
}

// Netzwerkfilter bereitlegen (root-eigen, nur lesbar). Ohne ihn bleibt die Office-Vorschau aus.
let networkFilterReady = false;
function prepareSandbox(): void {
  const filter = networkFilter();
  if (!filter) return;
  writeFileSync(NETWORK_FILTER, filter, { mode: 0o644 });
  networkFilterReady = works('office', networkArguments(NETWORK_FILTER));
}

// Office-Vorschau: faellt sie aus, laeuft alles andere weiter; sie wird neu gestartet.
function startOffice(): void {
  if (!networkFilterReady) { log('Office-Vorschau bleibt aus: Dieser Kernel kann sie nicht vom Netz trennen (Seccomp fehlt).'); return; }
  const network = networkArguments(NETWORK_FILTER);
  const paths = PATH_LEVELS.map(unsupported => pathArguments(NETWORK_FILTER, `${RUN}/office`, OFFICE_WORK, unsupported))
    .find(args => works('office', [...network, ...args]));
  if (!paths) log('Office-Vorschau: ohne Landlock (Kernel vor 5.13); Netz und Speicher sind trotzdem gesperrt bzw. begrenzt.');
  runOffice([...network, ...(paths ?? [])]);
}
function runOffice(sandbox: string[], delay = 1000): void {
  const startedAt = Date.now();
  const office = start('office', 'office', 'choom', ['-n', '1000', '--', 'setpriv', ...sandbox, '--', process.execPath, 'dist/supervisor/officeWorker.js'],
    baseEnvironment({ OFFICE_SOCKET: `${RUN}/office/office.sock`, TMPDIR: OFFICE_WORK }), ['ignore', 'inherit', 'inherit']);
  office.on('exit', () => {
    children.delete('office');
    if (stopping) return;
    const next = Date.now() - startedAt > 60_000 ? 1000 : Math.min(delay * 2, 60_000);
    setTimeout(() => { if (!stopping) runOffice(sandbox, next); }, next);
  });
}

// Virenscanner: zuerst die Signaturen laden, dann clamd starten, danach die Signaturen aktuell halten.
function setScanner(enabled: boolean): void {
  if (enabled === scannerWanted) return;
  scannerWanted = enabled;
  const run = ++scannerRun;
  if (!enabled) {
    for (const name of ['clamd', 'freshclam']) children.get(name)?.kill('SIGTERM');
    return;
  }
  void runScanner(run);
}

const waitForExit = (child: ChildProcess) => new Promise<number | null>(resolve => {
  if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode); else { child.once('exit', code => resolve(code)); child.once('error', () => resolve(-1)); }
});
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function runScanner(run: number): Promise<void> {
  const active = () => !stopping && scannerWanted && run === scannerRun;
  const launch = (name: string, command: string, args: string[]) => start(name, 'scanner', command, args, baseEnvironment({}), ['ignore', 'inherit', 'inherit']);
  let delay = 5000;
  while (active()) {
    // Ein noch laufender Vorgaenger (aus- und sofort wieder eingeschaltet) muss erst enden.
    await Promise.all(['clamd', 'freshclam'].map(name => children.get(name)).filter(child => child !== undefined).map(waitForExit));
    if (!active()) return;
    notifyApp({ type: 'antivirus', state: 'starting' });
    // Ohne Shell: jedes Argument geht unveraendert an das Programm.
    await waitForExit(launch('cleanup', 'rm', ['-rf', `${DATA}/clamav/tmp`]));
    await waitForExit(launch('cleanup', 'mkdir', ['-m', '0700', `${DATA}/clamav/tmp`]));
    const update = await waitForExit(launch('freshclam', 'freshclam', ['--config-file=/app/clamav/freshclam.conf', '--stdout']));
    if (!active()) return;
    // Ohne Internet sind die vorhandenen Signaturen noch brauchbar; ganz ohne Signaturen startet clamd nicht.
    if (update !== 0 && !['main.cvd', 'main.cld'].some(file => existsSync(`${DATA}/clamav/${file}`))) {
      log('Signaturen des Virenscanners konnten nicht geladen werden (Internetzugang pruefen)');
      notifyApp({ type: 'antivirus', state: 'failed' });
      await pause(delay); delay = Math.min(delay * 2, 600_000);
      continue;
    }
    // Auch der Scanner liest fremde Dateien; Netz braucht nur freshclam.
    const clamdArgs = ['--foreground', '--config-file=/app/clamav/clamd.conf'];
    const clamd = networkFilterReady ? launch('clamd', 'setpriv', [...networkArguments(NETWORK_FILTER), '--', 'clamd', ...clamdArgs]) : launch('clamd', 'clamd', clamdArgs);
    const updater = launch('freshclam', 'freshclam', ['--daemon', '--foreground', '--checks=6', '--config-file=/app/clamav/freshclam.conf', '--stdout']);
    const startedAt = Date.now();
    await waitForExit(clamd);
    updater.kill('SIGTERM');
    if (!active()) return;
    if (Date.now() - startedAt > 600_000) delay = 5000;
    log('Virenscanner wurde beendet -- Neustart');
    notifyApp({ type: 'antivirus', state: 'failed' });
    await pause(delay); delay = Math.min(delay * 2, 600_000);
  }
}

async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  const running = [...children.values()];
  for (const child of running) child.kill('SIGTERM');
  const deadline = setTimeout(() => { for (const child of running) child.kill('SIGKILL'); }, 20_000);
  await Promise.all(running.map(waitForExit));
  clearTimeout(deadline);
  process.exit(code);
}

if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
  log('Dieses Programm startet die Dienste des Containers und laeuft nur dort (als root).');
  process.exit(1);
}
process.on('SIGTERM', () => void stop(0));
process.on('SIGINT', () => void stop(0));
try { prepareDirectories(); removeUnrestrictedCa(); prepareSandbox(); } catch (error) {
  log(`Verzeichnisse konnten nicht vorbereitet werden: ${(error as Error).message}`);
  process.exit(1);
}
startCore();
startOffice();
