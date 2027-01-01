/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { loadEnv } from './config/env.js';
import { createDb } from './db/connection.js';
import { SCHEMA_FINGERPRINT, appliedSchemaFingerprint } from './db/schemaSync.js';
import { createFileKeyProvider } from './crypto/keyProvider.js';
import { buildApp } from './http/app.js';
import { startMaintenanceScheduler } from './jobs/maintenance.js';
import { startMailQueue } from './mail/queue.js';
import { startWebhookDispatcher } from './jobs/webhooks.js';
import { startAuditForwarding } from './domain/auditForward.js';
import { createServerRuntime } from './domain/serverRuntime.js';
import { createServerControl } from './domain/serverControl.js';
import { randomUUID } from 'node:crypto';
import { chmodSync, rmSync } from 'node:fs';

async function main(): Promise<void> {
  const env = loadEnv();
  // Security-Audit N9: Laufzeitbetrieb nutzt (falls konfiguriert) das eingeschränkte
  // DB_RUNTIME_USER-Konto -- siehe db/connection.ts.
  const db = createDb(env, 'runtime');
  // Die App aendert das Schema nie selbst (das Laufzeitkonto darf es nicht). Passt die Datenbank
  // nicht zum Code, wird nicht gestartet -- der Updater bemerkt das am Healthcheck und setzt den
  // Code automatisch zurueck, statt mit unpassendem Schema Daten zu schreiben.
  const applied = await appliedSchemaFingerprint(db);
  if (applied !== SCHEMA_FINGERPRINT) {
    await db.destroy();
    throw new Error('Die Datenbank entspricht nicht dem Schema dieser Version. Bitte "node dist/cli/schema.js" ausfuehren (macht der Installer bzw. das Online-Update automatisch).');
  }
  const keyProvider = createFileKeyProvider(env.KEK_FILE_PATH);
  // Verbindung zum Startprogramm des Containers (Virenscanner ein- und ausschalten).
  const link = process.send ? {
    send: (message: { type: 'antivirus'; enabled: boolean }) => { process.send?.(message); },
    onMessage: (listener: (message: unknown) => void) => { process.on('message', listener); }
  } : undefined;
  const server = createServerRuntime({ env, keyProvider, link, log: { warn: (data, message) => app.log.warn(data, message), error: (data, message) => app.log.error(data, message) } });
  const app = await buildApp({ env, db, keyProvider, server });

  // Siehe jobs/maintenance.ts: einfacher In-Prozess-Timer statt echter Job-Queue -- korrekt für
  // genau eine laufende Instanz, nicht für horizontale Skalierung.
  const maintenanceTimer = startMaintenanceScheduler({ db, env, keyProvider });
  const stopMailQueue = startMailQueue({ db, env, keyProvider });
  const stopWebhooks = startWebhookDispatcher({ db, env, keyProvider });
  const stopAuditForwarding = startAuditForwarding(db, () => env.PUBLIC_BASE_URL ? new URL(env.PUBLIC_BASE_URL).hostname : 'localhost',
    reason => app.log.warn({ reason }, 'Protokollserver (SIEM) nicht erreichbar'));

  const control = createServerControl({ server, onImported: detail => db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: null, actor_username: 'cli:server', action: 'server.web', target_type: 'server', target_id: null,
    detail_json: JSON.stringify({ address: detail.address, certificate: 'custom', proxy: server.webProxy(), source: 'import' })
  }).execute().catch(err => app.log.error({ err }, 'Server-Aktion konnte nicht geloggt werden')) });

  const closeGracefully = async (signal: string): Promise<void> => {
    app.log.info(`${signal} empfangen, fahre herunter...`);
    clearInterval(maintenanceTimer);
    server.stop();
    control.close();
    await app.close();
    await stopMailQueue();
    stopWebhooks();
    await stopAuditForwarding();
    await db.destroy();
    process.exit(0);
  };
  process.on('SIGTERM', () => void closeGracefully('SIGTERM'));
  process.on('SIGINT', () => void closeGracefully('SIGINT'));

  if (env.LISTEN_SOCKET) {
    rmSync(env.LISTEN_SOCKET, { force: true });
    await app.listen({ path: env.LISTEN_SOCKET });
    chmodSync(env.LISTEN_SOCKET, 0o660);
  } else await app.listen({ host: env.HOST, port: env.PORT });
  // Erst jetzt nimmt der Webserver Anfragen an: die App ist bereit.
  await server.start();
  if (env.CONTROL_SOCKET) {
    rmSync(env.CONTROL_SOCKET, { force: true });
    control.on('error', err => app.log.error({ err }, 'Steueranschluss fuer Serverbefehle nicht verfuegbar'));
    control.listen(env.CONTROL_SOCKET);
  }
}

main().catch(err => {
  console.error('Start fehlgeschlagen:', err);
  process.exit(1);
});
