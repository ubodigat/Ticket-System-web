/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Servereinstellungen: Adresse & HTTPS und Virenscanner. Nur Superadmins, jede Aenderung mit erneuter
// Bestaetigung von Passwort und 2FA-Code. Angewendet wird sofort und ohne Neustart
// Externe Kopie der Datensicherungen: auf ein NAS bzw. eine Windows-Freigabe (SMB) oder ueber ein eigenes
// Backup-Programm. Die App kommt selbst nicht an die Sicherungen: Sie reicht die Angaben an den Host-Dienst
// weiter, der sie erneut vollstaendig prueft und kopiert (app/scripts/backup-target.sh). Nur Superadmins,
// jede Aenderung mit erneuter Bestaetigung von Passwort und 2FA-Code.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireSuperadmin } from './session.js';
import { requireStepUp } from './stepUp.js';
import { routeError } from './routeError.js';
import { backupStateFrom, createUpdateBridge, logUpdateAction, type UpdateRouteDeps } from './update.js';

const limits = { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } };
export const MIN_KEEP = 7;

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
// Zeichen, die in SMB-Namen nicht vorkommen oder in Befehlen des SMB-Programms eine Bedeutung haetten.
const UNSAFE = /["'`;|<>*?:%\\=]/;
const safe = (value: string) => !CONTROL.test(value) && !UNSAFE.test(value);

const smbTarget = z.object({
  type: z.literal('smb'),
  host: z.string().trim().max(253).regex(/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/, 'invalid_host').refine(value => !value.includes('..'), 'invalid_host'),
  share: z.string().trim().min(1, 'invalid_share').max(80, 'invalid_share').refine(value => safe(value) && !value.includes('/') && !value.startsWith('.'), 'invalid_share'),
  folder: z.string().trim().max(200, 'invalid_folder').transform(value => value.replaceAll('\\', '/').replace(/^\/+|\/+$/g, ''))
    .refine(value => safe(value) && (value === '' || value.split('/').every(part => part !== '' && part !== '.' && part !== '..')), 'invalid_folder').default(''),
  // Auch DOMAENE\Name.
  username: z.string().trim().regex(/^([^\\/"]{1,64}\\)?[^\\/"]{1,128}$/, 'invalid_username').refine(value => !CONTROL.test(value), 'invalid_username'),
  // Leer: das gespeicherte gilt weiter. Der Host-Dienst laesst das nur fuer denselben Server und Benutzer zu.
  password: z.string().max(256, 'invalid_password').refine(value => !CONTROL.test(value) && value === value.trim(), 'invalid_password').optional(),
  keep: z.number().int().refine(value => value === 0 || (value >= MIN_KEEP && value <= 9999), 'invalid_keep')
});
const targetBody = z.object({ target: z.discriminatedUnion('type', [smbTarget, z.object({ type: z.literal('external') }), z.object({ type: z.literal('none') })]) }).passthrough();

export function registerBackupTargetRoutes(app: FastifyInstance, deps: UpdateRouteDeps): void {
  const bridge = createUpdateBridge(deps.env.UPDATE_BRIDGE_DIR);
  // Der Host-Dienst muss laufen und diese Funktion schon kennen (er wird nicht mit jedem Update ersetzt).
  const available = async () => (await bridge.read('agent.env'))?.enabled === '1' && (await bridge.read('status.env'))?.backupTargets === '1';

  async function start(lines: string[]): Promise<string> {
    if (!await available()) throw { statusCode: 503, message: 'backup_target_unavailable' };
    const nonce = await bridge.request('backup-target', undefined, lines);
    const accepted = await bridge.waitFor('accepted.env', nonce, 15_000);
    if (!accepted) throw { statusCode: 503, message: 'update_service_unreachable' };
    if (accepted.result !== 'started') throw { statusCode: 409, message: 'busy' };
    return nonce;
  }

  app.get('/api/v2/system/backup-target', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const [target, job, state] = await Promise.all([bridge.read('backup-target.env'), bridge.read('backup-job.env'), bridge.read('backup.env')]);
      return reply.header('cache-control', 'no-store').send({
        available: await available(), installDir: deps.env.HOST_INSTALL_DIR ?? null, minKeep: MIN_KEEP,
        target: target?.type === 'smb'
          ? { type: 'smb', host: target.host || '', share: target.share || '', folder: target.folder || '', username: target.username || '', keep: Number(target.keep) || 0 }
          : { type: target?.type === 'external' ? 'external' : 'none' },
        job: job && { nonce: job.nonce || null, running: job.running === '1', step: job.step || null, error: job.error || null },
        backup: backupStateFrom(state)
      });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.put('/api/v2/system/backup-target', limits, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = targetBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_backup_target', fields: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.message })) });
      const { target } = parsed.data;
      const nonce = await start(target.type === 'smb'
        ? ['type=smb', `host=${target.host}`, `share=${target.share}`, `folder=${target.folder}`, `username=${target.username}`, `password=${target.password ?? ''}`, `keep=${target.keep}`]
        : [`type=${target.type}`]);
      // Ohne Passwort und ohne Hinweis, ob eines eingegeben wurde.
      await logUpdateAction(app, session, 'backup.target_changed', target.type === 'smb'
        ? { type: 'smb', host: target.host, share: target.share, folder: target.folder, username: target.username, keep: target.keep } : { type: target.type });
      return reply.code(202).send({ nonce });
    } catch (error) { return routeError(app, reply, error); }
  });

  // Neueste vorhandene Sicherung erneut kopieren, z. B. nachdem das NAS ausgeschaltet war. Es entsteht bewusst keine
  // neue Sicherung: sonst liessen sich die aelteren durch wiederholtes Ausloesen verdraengen.
  app.post('/api/v2/system/backup-target/copy', limits, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const nonce = await start(['type=copy']);
      await logUpdateAction(app, session, 'backup.copy_triggered', {});
      return reply.code(202).send({ nonce });
    } catch (error) { return routeError(app, reply, error); }
  });
}
