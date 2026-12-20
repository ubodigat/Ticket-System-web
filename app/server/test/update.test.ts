import Fastify from 'fastify';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerUpdateRoutes } from '../src/http/routes/update.js';
import type { Env } from '../src/config/env.js';

// Step-up (siehe stepUp.ts) prueft das Passwort echt per argon2 -- fuer die Tests reicht ein Mock,
// der "correct-password" als gueltig behandelt.
vi.mock('argon2', () => ({ verify: async (_hash: string, password: string) => password === 'correct-password' }));

const commit = 'a'.repeat(40);
const other = 'b'.repeat(40);
const cleanups: Array<() => Promise<void>> = [];
const armedLines = (armed: string | null) => armed ? `armed=1\narmedCommit=${armed}\narmedUntil=2026-12-01T10:00:00Z\n` : 'armed=0\narmedCommit=\narmedUntil=\n';
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

function buildDb() {
  const auditLogRows: any[] = [];
  const db: any = {
    selectFrom: () => {
      const chain: any = {
        select: () => chain, where: () => chain, forUpdate: () => chain,
        executeTakeFirst: async () => undefined,
        executeTakeFirstOrThrow: async () => ({ password_hash: 'irrelevant', totp_enabled: false, totp_secret_enc: null })
      };
      return chain;
    },
    insertInto: (table: string) => ({ values: (value: unknown) => ({ execute: async () => { if (table === 'global_audit_log') auditLogRows.push(value); } }) }),
    updateTable: () => { const update: any = { set: () => update, where: () => update, execute: async () => [] }; return update; },
    transaction: () => ({ execute: (callback: any) => callback(db) })
  };
  return { db, auditLogRows };
}

// Simuliert den Host-Dienst (app/scripts/updater): beantwortet Anfragen aus requests/ in state/.
// armed: auf dem Server freigegebener Commit (Standard: der neue Stand), null = keine Freigabe.
async function fakeHost(options: { remote?: string; accept?: string; silent?: boolean; signingKeys?: 0 | 1; extra?: string; armed?: string | null; policy?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'update-bridge-'));
  await mkdir(join(dir, 'requests')); await mkdir(join(dir, 'state'));
  await writeFile(join(dir, 'state', 'agent.env'), 'enabled=1\n');
  const handled: string[] = [];
  const answer = async () => {
    if (options.silent) return;
    for (const name of (await readdir(join(dir, 'requests'))).filter(file => file.endsWith('.req'))) {
      const line = (await readFile(join(dir, 'requests', name), 'utf8')).trim();
      await rm(join(dir, 'requests', name));
      handled.push(line);
      const [action, nonce] = line.split(' ');
      if (action === 'status') {
        await writeFile(join(dir, 'state', 'status.env'), `nonce=${nonce}\npolicy=${options.policy ?? 'approve'}\n${armedLines(options.armed === undefined ? (options.remote ?? commit) : options.armed)}signingKeys=${options.signingKeys ?? 0}\nbranch=main\nlocalCommit=${other}\nremoteCommit=${options.remote ?? commit}\ncommitsBehind=1\n${options.extra ?? ''}`);
      } else {
        await writeFile(join(dir, 'state', 'accepted.env'), `nonce=${nonce}\nresult=${options.accept ?? 'started'}\n`);
        await writeFile(join(dir, 'state', 'job.env'), `nonce=${nonce}\naction=${action}\nrunning=0\nok=1\nfailed=0\nstep=done\n`);
      }
    }
  };
  // Durchlaeufe nacheinander: ueberlappende wuerden dieselbe Anfrage zweimal loeschen.
  let stopped = false;
  const loop = (async () => { while (!stopped) { await answer(); await new Promise(resolve => setTimeout(resolve, 20)); } })();
  cleanups.push(async () => { stopped = true; await loop; await rm(dir, { recursive: true, force: true }); });
  return { dir, handled };
}

async function request(dir: string | undefined, role: 'user' | 'superadmin', method: 'GET' | 'POST', path: string, payload?: Record<string, unknown>, env: Partial<Env> = {}) {
  const app = Fastify();
  const { db, auditLogRows } = buildDb();
  app.decorate('db', db);
  app.addHook('onRequest', async req => { req.ticketSession = { uid: 'test-user', username: 'test', role }; });
  registerUpdateRoutes(app, { env: { INSTALLATION_ID: 'test', UPDATE_BRIDGE_DIR: dir, ...env } as Env, keyProvider: {} as any });
  try {
    return { response: await app.inject({ method, url: `/api/v2/update/${path}`, payload }), auditLogRows };
  } finally {
    await app.close();
  }
}

describe('update routes (host updater bridge, Security-Audit N-3)', () => {
  const stepUp = { password: 'correct-password' };

  it('reports a missing host updater without failing', async () => {
    const { response } = await request(undefined, 'superadmin', 'GET', 'status');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ enabled: false, error: 'update_service_not_configured', installDir: null });
    const run = await request(undefined, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: commit });
    expect(run.response.statusCode).toBe(409);
  });

  // Die Oberflaeche zeigt Server-Befehle mit absolutem Pfad (funktioniert aus jedem Verzeichnis, ohne sudo als root).
  it('reports the installation directory for the commands shown to superadmins', async () => {
    const configured = await request(undefined, 'superadmin', 'GET', 'status', undefined, { HOST_INSTALL_DIR: '/srv/helpdesk' });
    expect(configured.response.json()).toMatchObject({ error: 'update_service_not_configured', installDir: '/srv/helpdesk' });
    const host = await fakeHost();
    const running = await request(host.dir, 'superadmin', 'GET', 'status', undefined, { HOST_INSTALL_DIR: '/srv/helpdesk' });
    expect(running.response.json()).toMatchObject({ enabled: true, installDir: '/srv/helpdesk' });
    const denied = await request(undefined, 'user', 'GET', 'status', undefined, { HOST_INSTALL_DIR: '/srv/helpdesk' });
    expect(denied.response.statusCode).toBe(403);
    expect(denied.response.body).not.toContain('/srv/helpdesk');
  });

  it('rejects ordinary users before writing any request', async () => {
    const host = await fakeHost();
    expect((await request(host.dir, 'user', 'GET', 'status')).response.statusCode).toBe(403);
    expect((await request(host.dir, 'user', 'POST', 'run', { ...stepUp, expected_commit: commit })).response.statusCode).toBe(403);
    expect(host.handled).toEqual([]);
  });

  it('reads the status the host wrote for exactly this request', async () => {
    const host = await fakeHost();
    const { response } = await request(host.dir, 'superadmin', 'GET', 'status');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ enabled: true, remoteCommit: commit, localCommit: other, updateAvailable: true, commitsBehind: 1 });
    expect(host.handled[0]).toMatch(/^status [0-9a-f]{32} -$/);
  });

  it('warns while a recovery kit is still on the server, also before updates are unlocked', async () => {
    const withKit = await fakeHost({ extra: 'recoveryKits=2\n' });
    expect((await request(withKit.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ enabled: true, recoveryKits: 2 });
    const unsigned = await fakeHost({ signingKeys: 0, extra: 'recoveryKits=1\n' });
    expect((await request(unsigned.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ signatureRequired: false, recoveryKits: 1 });
    const clean = await fakeHost({ extra: 'recoveryKits=garbage\n' });
    expect((await request(clean.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ recoveryKits: 0 });
  });

  it('requires the step-up password before anything reaches the host', async () => {
    const host = await fakeHost();
    const { response } = await request(host.dir, 'superadmin', 'POST', 'run', { password: 'wrong', expected_commit: commit });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('wrong_password');
    expect(host.handled).toEqual([]);
  });

  it('reports the approval given on the server and refuses to update without it', async () => {
    const approved = await fakeHost({ signingKeys: 1 });
    expect((await request(approved.dir, 'superadmin', 'GET', 'status')).response.json())
      .toMatchObject({ armed: true, armedCommit: commit, armedUntil: '2026-12-01T10:00:00Z', signatureRequired: true, updateAvailable: true });
    // Security-Audit R-32: ob die neueste Version signiert ist, steht schon vor dem Versuch fest.
    for (const [line, remoteSigned] of [['remoteSigned=1\n', true], ['remoteSigned=0\n', false], ['', false]] as const) {
      const host = await fakeHost({ signingKeys: 1, extra: line });
      expect((await request(host.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ signatureRequired: true, remoteSigned });
    }
    const locked = await fakeHost({ armed: null });
    expect((await request(locked.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ armed: false, armedCommit: null, updateAvailable: true });
    const run = await request(locked.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: commit });
    expect(run.response.statusCode).toBe(409);
    expect(run.response.json().error).toBe('update_not_armed');
    expect(locked.handled.some(line => line.startsWith('run '))).toBe(false);
    // Eine Freigabe ohne gueltigen Commit zaehlt nicht.
    const broken = await fakeHost({ armed: 'not-a-commit' });
    expect((await request(broken.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ armed: false, armedCommit: null });
  });

  it('updates to the newest version without a server command once updates are allowed permanently', async () => {
    const host = await fakeHost({ policy: 'always', armed: null });
    expect((await request(host.dir, 'superadmin', 'GET', 'status')).response.json())
      .toMatchObject({ policy: 'always', armed: true, armedCommit: commit, armedUntil: null, updateAvailable: true });
    const outdated = await request(host.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: 'c'.repeat(40) });
    expect(outdated.response.json().error).toBe('commit_mismatch');
    expect((await request(host.dir, 'superadmin', 'POST', 'run', { password: 'wrong', expected_commit: commit })).response.statusCode).toBe(401);
    expect(host.handled.some(line => line.startsWith('run '))).toBe(false);
    expect((await request(host.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: commit })).response.statusCode).toBe(202);
    // Unbekannte Werte gelten als strengere Einstellung.
    const unknown = await fakeHost({ policy: 'garbage', armed: null });
    expect((await request(unknown.dir, 'superadmin', 'GET', 'status')).response.json()).toMatchObject({ policy: 'approve', armed: false });
  });

  it('switches the permission only for superadmins with step-up and reports a refusal of the host', async () => {
    const host = await fakeHost({ accept: 'approve' });
    expect((await request(host.dir, 'user', 'POST', 'policy', { ...stepUp, policy: 'approve' })).response.statusCode).toBe(403);
    expect((await request(host.dir, 'superadmin', 'POST', 'policy', { password: 'wrong', policy: 'approve' })).response.statusCode).toBe(401);
    expect((await request(host.dir, 'superadmin', 'POST', 'policy', { ...stepUp, policy: 'setup' })).response.statusCode).toBe(400);
    expect(host.handled).toEqual([]);
    const off = await request(host.dir, 'superadmin', 'POST', 'policy', { ...stepUp, policy: 'approve' });
    expect(off.response.json()).toEqual({ policy: 'approve' });
    expect(host.handled[0]).toMatch(/^restrict [0-9a-f]{32} -$/);
    expect(off.auditLogRows.map(row => row.action)).toEqual(['update.policy_changed']);
    const locked = await fakeHost({ accept: 'policy_locked' });
    const on = await request(locked.dir, 'superadmin', 'POST', 'policy', { ...stepUp, policy: 'always' });
    expect(on.response.statusCode).toBe(409);
    expect(on.auditLogRows).toEqual([]);
  });

  it('passes on that the host refused a run because the approval is gone', async () => {
    const consumed = await fakeHost({ accept: 'update_not_armed' });
    const repair = await request(consumed.dir, 'superadmin', 'POST', 'repair', stepUp);
    expect(repair.response.statusCode).toBe(409);
    expect(repair.response.json().error).toBe('update_not_armed');
  });

  it('pins the confirmed commit and only then asks the host to update', async () => {
    const moved = await fakeHost({ armed: other, remote: other });
    const mismatch = await request(moved.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: commit });
    expect(mismatch.response.statusCode).toBe(409);
    expect(mismatch.response.json().error).toBe('commit_mismatch');
    expect(moved.handled.some(line => line.startsWith('run '))).toBe(false);
    // Freigegeben ist der installierte Stand (nur fuer Erneut ausrollen/Zuruecksetzen): kein Update.
    const current = await fakeHost({ armed: other });
    const same = await request(current.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: other });
    expect(same.response.json().error).toBe('commit_mismatch');
    expect(current.handled.some(line => line.startsWith('run '))).toBe(false);
    // Auf GitHub gibt es schon einen neueren Stand: eingespielt wird trotzdem nur der freigegebene.
    const newer = await fakeHost({ remote: 'c'.repeat(40), armed: commit });
    const pinned = await request(newer.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: commit });
    expect(pinned.response.statusCode).toBe(202);
    expect(newer.handled.find(line => line.startsWith('run '))).toMatch(new RegExp(`^run [0-9a-f]{32} ${commit}$`));

    const host = await fakeHost();
    const run = await request(host.dir, 'superadmin', 'POST', 'run', { ...stepUp, expected_commit: commit });
    expect(run.response.statusCode).toBe(202);
    expect(host.handled.find(line => line.startsWith('run '))).toMatch(new RegExp(`^run [0-9a-f]{32} ${commit}$`));
    expect(run.auditLogRows.map(row => row.action)).toContain('update.run_triggered');
  });

  it('passes on a refusal of the host', async () => {
    const busy = await fakeHost({ accept: 'update_already_running' });
    expect((await request(busy.dir, 'superadmin', 'POST', 'rollback', { ...stepUp, expected_commit: commit })).response.json().error).toBe('update_already_running');
    expect((await request(busy.dir, 'superadmin', 'POST', 'rollback', stepUp)).response.statusCode).toBe(400);
  }, 20_000);
});
