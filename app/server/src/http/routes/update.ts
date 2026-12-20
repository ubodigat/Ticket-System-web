/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { requireSuperadmin } from './session.js';
import { routeError } from './routeError.js';
import { requireStepUp } from './stepUp.js';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';

export interface UpdateRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

// Security-Audit N-3: Updates laufen nicht mehr in einem Container mit Docker-Socket (Host-Root),
// sondern im Host-Dienst app/scripts/updater (systemd). Die App legt nur noch eng begrenzte Anfragen
// in einem Austauschverzeichnis ab und liest Statusdateien zurueck:
//   <UPDATE_BRIDGE_DIR>/requests/*.req   eine Zeile "<aktion> <nonce> <commit|->"
//   <UPDATE_BRIDGE_DIR>/state/*.env      key=value-Dateien des Host-Dienstes (nur lesbar)
// Was der Host einspielt, entscheidet seine Richtlinie (nur root kann sie lockern): "always" erlaubt Updates
// dauerhaft (nur vom Herausgeber signierte Versionen), "approve" verlangt je Update eine Freigabe durch root (ein Commit, ein Lauf, hoechstens
// 24 Stunden), "setup" laesst die Ersteinrichtung einmal zwischen beiden waehlen. Weitere
// Schutzschichten: nur Superadmin, Step-up (Passwort + TOTP) vor jeder Aktion, Commit-Pinning (der
// freigegebene und angezeigte Commit muss exakt passen), SHA-256-Pruefung aller Dateien gegen
// install-manifest.sha256 auf dem Host (bei hinterlegtem Schluessel zusaetzlich die Signatur) und
// ein Audit-Eintrag je Aktion.

type Job = 'run' | 'repair' | 'rollback';
type Action = Job | 'status' | 'allow' | 'restrict' | 'backup-target';
export type UpdatePolicy = 'always' | 'approve';
interface UpdateStatus { enabled: boolean; error?: string; remoteCommit?: string | null; [key: string]: unknown }
const POLL_MS = 250;

function parseEnvFile(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const index = line.indexOf('=');
    if (index > 0) result[line.slice(0, index)] = line.slice(index + 1);
  }
  return result;
}

export function createUpdateBridge(dir: string | undefined) {
  const read = async (file: string) => {
    if (!dir) return null;
    try { return parseEnvFile(await readFile(join(dir, 'state', file), 'utf8')); } catch { return null; }
  };
  // lines: nur fuer "backup-target" (routes/backupTarget.ts), vorher auf Zeilenumbrueche geprueft.
  const request = async (action: Action, commit?: string, lines: string[] = []) => {
    if (!dir) throw { statusCode: 503, message: 'update_service_not_configured' };
    const nonce = randomBytes(16).toString('hex');
    const name = `${Date.now()}-${nonce}`;
    const tmp = join(dir, 'requests', `.${name}.tmp`);
    try {
      await writeFile(tmp, `${action} ${nonce} ${commit ?? '-'}\n${lines.map(line => `${line}\n`).join('')}`, { mode: 0o600, flag: 'wx' });
      await rename(tmp, join(dir, 'requests', `${name}.req`));
    } catch {
      throw { statusCode: 503, message: 'update_service_unreachable' };
    }
    return nonce;
  };
  const waitFor = async (file: string, nonce: string, timeoutMs: number, done: (state: Record<string, string>) => boolean = () => true) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const state = await read(file);
      if (state?.nonce === nonce && done(state)) return state;
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
    return null;
  };
  return { read, request, waitFor };
}

// Updates dauerhaft erlauben (nur solange die Ersteinrichtung noch nicht entschieden hat) oder je Update eine
// Freigabe verlangen (jederzeit).
export async function requestUpdatePolicy(dir: string | undefined, policy: UpdatePolicy): Promise<'ok' | 'signing_key_missing' | 'update_policy_locked'> {
  const bridge = createUpdateBridge(dir);
  if ((await bridge.read('agent.env'))?.enabled !== '1') return 'update_policy_locked';
  const nonce = await bridge.request(policy === 'always' ? 'allow' : 'restrict');
  const result = (await bridge.waitFor('accepted.env', nonce, 15_000))?.result;
  return result === policy ? 'ok' : result === 'signing_key_missing' ? result : 'update_policy_locked';
}

// Zustand des Update-Dienstes fuer die Ersteinrichtung. Dauerhafte Updates gibt es nur, wenn ein Schluessel des
// Herausgebers hinterlegt ist (Security-Audit R-32).
export async function updateAgent(dir: string | undefined): Promise<{ available: boolean; signing: boolean }> {
  const state = await createUpdateBridge(dir).read('agent.env');
  return { available: state?.enabled === '1', signing: state?.signing === '1' };
}

async function readStateLines(dir: string | undefined, file: string, limit: number): Promise<string[]> {
  if (!dir) return [];
  try {
    return (await readFile(join(dir, 'state', file), 'utf8')).split('\n').filter(Boolean).slice(-limit);
  } catch {
    return [];
  }
}
const readJobLog = (dir: string | undefined) => readStateLines(dir, 'job.log', 400);

// Neue Commits als "JJJJ-MM-TT hash Betreff" (app/scripts/updater, do_status).
function parseChanges(lines: string[]) {
  return lines.slice(0, 30).map(line => {
    const match = /^(\d{4}-\d{2}-\d{2}) ([0-9a-f]{7,12}) (.*)$/.exec(line);
    return match ? { date: match[1], commit: match[2], subject: match[3]!.slice(0, 200) } : null;
  }).filter(Boolean);
}

// Stand der Datensicherung (app/scripts/backup.sh schreibt backup.env).
export function backupStateFrom(state: Record<string, string> | null) {
  if (!state) return null;
  const date = (value: string | undefined) => (value && /^\d{4}-\d{2}-\d{2}T[\d:]+Z$/.test(value) ? value : null);
  const offsite = ['smb', 'external', 'restic', 's3'].includes(state.offsite ?? '') ? state.offsite! : 'none';
  return { lastBackupAt: date(state.lastBackupAt), offsite, lastOffsiteAt: date(state.lastOffsiteAt), error: state.error || null,
    // Zweite, quantensichere Schicht (app/scripts/post-quantum.sh); null = noch keine Sicherung mit dieser Angabe.
    postQuantum: state.postQuantum === '1' ? true : state.postQuantum === '0' ? false : null,
    // Herkunft nachweisbar (ML-DSA-87).
    signed: state.signed === '1' ? true : state.signed === '0' ? false : null };
}

function jobFrom(state: Record<string, string> | null, log: string[]) {
  if (!state) return null;
  return {
    action: state.action || null, running: state.running === '1', ok: state.ok === '1', failed: state.failed === '1',
    step: state.step || null, needsInstaller: state.needsInstaller === '1', rolledBack: state.rolledBack === '1',
    startedAt: state.startedAt || null, finishedAt: state.finishedAt || null, log
  };
}

export async function logUpdateAction(app: FastifyInstance, session: { uid: string; username: string }, action: string, detail: Record<string, unknown>): Promise<void> {
  await app.db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
    action, target_type: 'update', target_id: null, detail_json: JSON.stringify(detail)
  }).execute().catch(err => app.log.error({ err }, 'Update-Aktion konnte nicht geloggt werden'));
}

export function registerUpdateRoutes(app: FastifyInstance, deps: UpdateRouteDeps): void {
  const dir = deps.env.UPDATE_BRIDGE_DIR;
  const bridge = createUpdateBridge(dir);
  const agentConfigured = async () => (await bridge.read('agent.env'))?.enabled === '1';

  async function freshStatus(): Promise<UpdateStatus> {
    if (!await agentConfigured()) return { enabled: false, error: 'update_service_not_configured' };
    const nonce = await bridge.request('status');
    const state = await bridge.waitFor('status.env', nonce, 25_000);
    const job = jobFrom(await bridge.read('job.env'), await readJobLog(dir));
    if (!state) return { enabled: true, error: 'update_service_unreachable', job };
    // Ein Wiederherstellungs-Kit (KEK, .env, privater Sicherungsschluessel) gehoert nicht auf den Server.
    const recoveryKits = Math.max(0, Number(state.recoveryKits) || 0);
    const commit = (value: string | undefined) => (value && /^[0-9a-f]{40}$/.test(value) ? value : null);
    const localCommit = commit(state.localCommit);
    const remoteCommit = commit(state.remoteCommit);
    const isoDate = (value: string | undefined) => (value && /^\d{4}-\d{2}-\d{2}T/.test(value) ? value : null);
    // Dauerhaft erlaubt: Ziel ist der neueste Stand. Sonst die Einzelfreigabe durch root, nur mit gueltigem
    // Commit und Ablaufzeit.
    const policy = state.policy === 'always' || state.policy === 'setup' ? state.policy : 'approve';
    const approved = policy !== 'always' && state.armed === '1' && isoDate(state.armedUntil) ? commit(state.armedCommit) : null;
    const armedCommit = policy === 'always' ? remoteCommit ?? localCommit : approved;
    return {
      enabled: true, policy, armed: !!armedCommit, armedCommit, armedUntil: approved ? isoDate(state.armedUntil) : null,
      signatureRequired: state.signingKeys === '1', remoteSigned: state.signingKeys === '1' && state.remoteSigned === '1', branch: state.branch || null, localCommit, remoteCommit,
      localSubject: state.localSubject || null, remoteSubject: state.remoteSubject || null,
      localDate: isoDate(state.localDate), remoteDate: isoDate(state.remoteDate),
      backupReady: state.backupReady === '1', freeMb: Number(state.freeMb) || null, recoveryKits,
      changes: parseChanges(await readStateLines(dir, 'changes.log', 30)),
      backup: backupStateFrom(await bridge.read('backup.env')),
      updateAvailable: !!localCommit && !!remoteCommit && localCommit !== remoteCommit,
      commitsBehind: Number(state.commitsBehind) || 0,
      rollbackAvailable: !!commit(state.rollbackCommit), rollbackCommit: commit(state.rollbackCommit),
      job, ...(state.error ? { error: state.error } : {})
    };
  }

  // Startet eine lange Aktion auf dem Host; wartet nur auf die Annahme, nicht auf das Ende.
  async function startJob(action: Job, commit?: string) {
    if (!await agentConfigured()) throw { statusCode: 503, message: 'update_service_not_configured' };
    const nonce = await bridge.request(action, commit);
    const accepted = await bridge.waitFor('accepted.env', nonce, 15_000);
    if (!accepted) throw { statusCode: 503, message: 'update_service_unreachable' };
    if (accepted.result !== 'started') {
      throw { statusCode: 409, message: accepted.result || 'update_failed' };
    }
    return nonce;
  }

  app.get('/api/v2/update/status', async (req, reply) => {
    try {
      requireSuperadmin(req);
      // installDir: fuer die angezeigten Befehle (absoluter Pfad, funktioniert aus jedem Verzeichnis).
      return reply.send({ ...await freshStatus(), installDir: deps.env.HOST_INSTALL_DIR ?? null });
    } catch (error) {
      return routeError(app, reply, error);
    }
  });

  // Verschaerfen geht jederzeit; erlauben nimmt der Host nur an, solange bei der Ersteinrichtung noch nichts
  // entschieden wurde. Danach schaltet es root auf dem Server ein (online-updates.sh enable --always).
  app.post('/api/v2/update/policy', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = z.object({ policy: z.enum(['always', 'approve']) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const result = await requestUpdatePolicy(dir, parsed.data.policy);
      if (result !== 'ok') return reply.code(409).send({ error: result });
      await logUpdateAction(app, session, 'update.policy_changed', { policy: parsed.data.policy });
      return reply.send({ policy: parsed.data.policy });
    } catch (error) {
      return routeError(app, reply, error);
    }
  });

  app.post('/api/v2/update/run', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);

      // Commit-Pinning: nur der freigegebene (bzw. bei dauerhafter Erlaubnis der neueste) Commit, den die Person angezeigt bekommen
      // und bestaetigt hat -- und nur, wenn er neuer ist als der installierte Stand.
      const parsed = z.object({ expected_commit: z.string().regex(/^[0-9a-f]{40}$/) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'expected_commit_required' });

      const status = await freshStatus();
      if (status.error || !status.enabled) return reply.code(status.error === 'update_service_unreachable' ? 503 : 409).send(status);
      if (!status.armed) return reply.code(409).send({ error: 'update_not_armed' });
      if (status.armedCommit !== parsed.data.expected_commit || status.armedCommit === status.localCommit) {
        await logUpdateAction(app, session, 'update.run_rejected_commit_mismatch', { expected: parsed.data.expected_commit, actual: status.armedCommit ?? null });
        return reply.code(409).send({ error: 'commit_mismatch', expected: parsed.data.expected_commit, actual: status.armedCommit ?? null });
      }
      await startJob('run', parsed.data.expected_commit);
      await logUpdateAction(app, session, 'update.run_triggered', { target_commit: parsed.data.expected_commit });
      return reply.code(202).send({ ok: true, job: jobFrom(await bridge.read('job.env'), []) });
    } catch (error) {
      return routeError(app, reply, error);
    }
  });

  // Aktuellen Stand erneut ausrollen (Sicherung, Build, Datenbankabgleich, Neustart) -- z.B. nach
  // einem abgebrochenen Lauf. Kein neuer Code, deshalb ohne Commit-Pinning, aber mit Step-up; die
  // Freigabe auf dem Server prueft und verbraucht der Host (sonst update_not_armed).
  app.post('/api/v2/update/repair', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      await startJob('repair');
      await logUpdateAction(app, session, 'update.repair_triggered', {});
      return reply.code(202).send({ ok: true, job: jobFrom(await bridge.read('job.env'), []) });
    } catch (error) {
      return routeError(app, reply, error);
    }
  });

  // Rollback auf den Commit vor dem letzten erfolgreichen Update (Commit-Pinning + Step-up).
  app.post('/api/v2/update/rollback', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await requireStepUp(app, deps, req, session.uid);
      const parsed = z.object({ expected_commit: z.string().regex(/^[0-9a-f]{40}$/) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'expected_commit_required' });
      await startJob('rollback', parsed.data.expected_commit);
      await logUpdateAction(app, session, 'update.rollback_triggered', { target_commit: parsed.data.expected_commit });
      return reply.code(202).send({ ok: true, job: jobFrom(await bridge.read('job.env'), []) });
    } catch (error) {
      return routeError(app, reply, error);
    }
  });
}
