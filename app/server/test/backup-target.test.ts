import Fastify from 'fastify';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config/env.js';
import { memoryDb } from './helpers/memoryDb.js';

vi.mock('../src/http/routes/stepUp.js', () => ({
  requireStepUp: async (_app: unknown, _deps: unknown, req: { body?: { password?: string } }) => {
    if (req.body?.password !== 'correct-password') throw { statusCode: 401, message: 'wrong_password' };
  }
}));
const { registerBackupTargetRoutes } = await import('../src/http/routes/backupTarget.js');

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

const smb = { type: 'smb', host: 'nas.example.com', share: 'ticket-backup', folder: '', username: 'ticket', password: 'geheim', keep: 30 };

async function fixture(options: { supported?: boolean; role?: string; result?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'backup-target-'));
  await mkdir(join(dir, 'requests')); await mkdir(join(dir, 'state'));
  const state = (file: string, lines: string[]) => writeFile(join(dir, 'state', file), lines.join('\n') + '\n');
  await state('agent.env', ['enabled=1']);
  if (options.supported !== false) await state('status.env', ['backupTargets=1']);
  // Host-Dienst: nimmt Anfragen an und merkt sich ihren Inhalt.
  const requests: string[] = [];
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      for (const name of (await readdir(join(dir, 'requests'))).filter(entry => entry.endsWith('.req'))) {
        const text = await readFile(join(dir, 'requests', name), 'utf8');
        await rm(join(dir, 'requests', name));
        requests.push(text);
        await state('accepted.env', [`nonce=${text.split(' ')[1]}`, `result=${options.result ?? 'started'}`]);
      }
      await new Promise(resolve => setTimeout(resolve, 15));
    }
  })();
  const tables: Record<string, any[]> = { global_audit_log: [] };
  const app = Fastify();
  app.decorate('db', memoryDb(tables));
  app.addHook('onRequest', async req => { (req as any).ticketSession = { uid: 'u', username: 'root', role: options.role ?? 'superadmin' }; });
  registerBackupTargetRoutes(app, { env: { UPDATE_BRIDGE_DIR: dir, HOST_INSTALL_DIR: '/opt/ticket-system' } as Env, keyProvider: {} as any });
  cleanups.push(async () => { stopped = true; await loop; await app.close(); await rm(dir, { recursive: true, force: true }); });
  const put = (target: unknown, password = 'correct-password') => app.inject({ method: 'PUT', url: '/api/v2/system/backup-target', payload: { target, password } });
  const get = () => app.inject('/api/v2/system/backup-target');
  const copy = (password = 'correct-password') => app.inject({ method: 'POST', url: '/api/v2/system/backup-target/copy', payload: { password } });
  return { app, requests, state, tables, put, get, copy };
}

describe('externe Kopie der Datensicherungen', () => {
  it('reicht gepruefte Angaben an den Host-Dienst weiter und protokolliert ohne Passwort', async () => {
    const f = await fixture();
    const response = await f.put({ ...smb, folder: '\\Archiv\\2026\\', username: 'FIRMA\\ticket' });
    expect(response.statusCode).toBe(202);
    const { nonce } = response.json();
    expect(f.requests).toEqual([`backup-target ${nonce} -\ntype=smb\nhost=nas.example.com\nshare=ticket-backup\nfolder=Archiv/2026\nusername=FIRMA\\ticket\npassword=geheim\nkeep=30\n`]);
    expect(f.tables.global_audit_log).toHaveLength(1);
    expect(f.tables.global_audit_log![0]).toMatchObject({ action: 'backup.target_changed' });
    expect(JSON.stringify(f.tables.global_audit_log)).not.toContain('geheim');
    expect(response.body).not.toContain('geheim');
    expect((await f.put({ type: 'external' })).statusCode).toBe(202);
    expect(f.requests[1]).toMatch(/^backup-target [0-9a-f]{32} -\ntype=external\n$/);
    expect((await f.copy()).statusCode).toBe(202);
    expect(f.requests[2]).toMatch(/^backup-target [0-9a-f]{32} -\ntype=copy\n$/);
  });

  it.each([
    [{ host: '' }, 'host'], [{ host: '-A/etc/passwd' }, 'host'], [{ host: 'a..b' }, 'host'], [{ host: 'nas/share' }, 'host'],
    [{ share: '' }, 'share'], [{ share: 'a/b' }, 'share'], [{ share: '..' }, 'share'], [{ share: 'a"; del *' }, 'share'], [{ share: 'a\ntype=none' }, 'share'],
    [{ folder: '../x' }, 'folder'], [{ folder: 'a//b' }, 'folder'], [{ folder: 'a;b' }, 'folder'], [{ folder: 'a\nkeep=0' }, 'folder'],
    [{ username: '' }, 'username'], [{ username: 'a/b' }, 'username'], [{ username: 'a\nhost=x' }, 'username'],
    [{ password: 'x\nhost=angreifer' }, 'password'], [{ password: ' x' }, 'password'], [{ password: 'x'.repeat(257) }, 'password'],
    [{ keep: 1 }, 'keep'], [{ keep: 6 }, 'keep'], [{ keep: 7.5 }, 'keep'], [{ keep: -1 }, 'keep'], [{ type: 'ftp' }, 'type']
  ])('lehnt %j ab, bevor etwas geschrieben wird', async (change, field) => {
    const f = await fixture();
    const response = await f.put({ ...smb, ...change });
    expect(response.statusCode).toBe(400);
    expect(response.json().fields.map((entry: { path: string }) => entry.path)).toContain(`target.${field}`);
    expect(f.requests).toEqual([]);
  });

  it('verlangt Superadmin und die erneute Bestaetigung', async () => {
    for (const role of ['user', 'admin']) {
      const f = await fixture({ role });
      for (const response of [await f.get(), await f.put(smb), await f.copy()]) expect(response.statusCode).toBe(403);
      expect(f.requests).toEqual([]);
    }
    const f = await fixture();
    expect((await f.put(smb, 'falsch')).statusCode).toBe(401);
    expect((await f.copy('falsch')).statusCode).toBe(401);
    expect(f.requests).toEqual([]);
  });

  it('meldet einen aelteren Host-Dienst und einen laufenden Auftrag', async () => {
    const old = await fixture({ supported: false });
    expect((await old.get()).json()).toMatchObject({ available: false, target: { type: 'none' }, installDir: '/opt/ticket-system' });
    const refused = await old.put(smb);
    expect([refused.statusCode, refused.json().error]).toEqual([503, 'backup_target_unavailable']);
    const busy = await fixture({ result: 'busy' });
    const response = await busy.put(smb);
    expect([response.statusCode, response.json().error]).toEqual([409, 'busy']);
    expect(busy.tables.global_audit_log).toEqual([]);
  });

  it('zeigt Ziel, Auftrag und Stand, aber nie ein Passwort', async () => {
    const f = await fixture();
    await f.state('backup-target.env', ['type=smb', 'host=nas', 'share=backup', 'folder=', 'username=ticket', 'password=geheim', 'keep=30']);
    await f.state('backup-job.env', ['nonce=abc', 'running=0', 'step=failed', 'error=login_failed']);
    await f.state('backup.env', ['lastBackupAt=2026-12-14T02:31:00Z', 'offsite=smb', 'lastOffsiteAt=2026-12-13T02:31:00Z', 'error=login_failed']);
    const response = await f.get();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ available: true, target: { type: 'smb', host: 'nas', share: 'backup', folder: '', username: 'ticket', keep: 30 },
      job: { nonce: 'abc', running: false, error: 'login_failed' }, backup: { offsite: 'smb', lastOffsiteAt: '2026-12-13T02:31:00Z', error: 'login_failed' } });
    expect(response.body).not.toContain('geheim');
  });
});
