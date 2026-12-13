import { describe, expect, it } from 'vitest';
import { freeMemoryMb } from '../src/domain/serverMemory.js';
import { DIRECTORIES, SERVICE_USERS, appEnvironment, baseEnvironment, caddyErrorFromLog } from '../src/supervisor/services.js';

describe('Dienste im Container', () => {
  it('laufen unter eigenen Benutzern und geben Verzeichnisse hoechstens EINEM anderen Dienst frei', () => {
    expect(new Set(Object.values(SERVICE_USERS)).size).toBe(4);
    for (const { path, uid, gid, mode } of DIRECTORIES) {
      expect(uid, path).toBeGreaterThan(0);
      expect(mode & 0o007, path).toBe(0);
      // Nie schreibbar fuer die Gruppe: ein Dienst kann die Dateien eines anderen nicht austauschen.
      expect(mode & 0o020, path).toBe(0);
      expect(Object.values(SERVICE_USERS)).toContain(gid);
    }
    // Office-Vorschau und Scanner verarbeiten fremde Dateien: kein Zugriff auf Daten von App und Webserver.
    for (const name of ['app', 'server', 'caddy', 'web']) {
      const dir = DIRECTORIES.find(entry => entry.path.endsWith(`/${name}`))!;
      expect([SERVICE_USERS.office, SERVICE_USERS.scanner]).not.toContain(dir.gid);
    }
  });
  it('gibt Geheimnisse nur an die App weiter', () => {
    expect(appEnvironment({ DB_PASSWORD: 'geheim', HOME: '/root' })).toMatchObject({ DB_PASSWORD: 'geheim', HOME: '/tmp', DATA_DIR: '/data/server' });
    process.env.TEST_SECRET = 'geheim';
    try { expect(JSON.stringify(baseEnvironment({ OFFICE_SOCKET: 'x' }))).not.toContain('geheim'); } finally { delete process.env.TEST_SECRET; }
  });
  it('meldet nur Zertifikatsfehler des Webservers an die Oberflaeche', () => {
    expect(caddyErrorFromLog(JSON.stringify({ level: 'error', logger: 'tls.obtain', msg: 'could not get certificate', error: 'DNS problem:\nNXDOMAIN' }))).toBe('DNS problem: NXDOMAIN');
    expect(caddyErrorFromLog(JSON.stringify({ level: 'error', logger: 'http.log.error', msg: 'x' }))).toBeNull();
    expect(caddyErrorFromLog(JSON.stringify({ level: 'info', logger: 'tls.obtain', msg: 'x' }))).toBeNull();
    expect(caddyErrorFromLog('{kaputt')).toBeNull();
  });
  it('nimmt beim Arbeitsspeicher den kleineren Wert aus Server und Containerlimit', () => {
    const meminfo = 'MemTotal: 8000000 kB\nMemAvailable:    4194304 kB\n';
    expect(freeMemoryMb({ meminfo, limit: 'max\n', current: '1', stat: null })).toBe(4096);
    expect(freeMemoryMb({ meminfo, limit: String(3 * 1024 ** 3), current: String(1024 ** 3), stat: `inactive_file ${512 * 1024 ** 2}\n` })).toBe(2560);
    expect(freeMemoryMb({ meminfo: null, limit: null, current: null, stat: null })).toBeNull();
  });
});
