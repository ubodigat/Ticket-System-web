import { describe, expect, it } from 'vitest';
import { freeMemoryMb } from '../src/domain/serverMemory.js';
import { networkArguments, networkFilter, PATH_LEVELS, pathArguments } from '../src/supervisor/sandbox.js';
import { OFFICE_LIMITS } from '../src/supervisor/officeWorker.js';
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
    expect(DIRECTORIES.find(entry => entry.path === '/run/office-work')).toMatchObject({ uid: SERVICE_USERS.office, gid: SERVICE_USERS.office, mode: 0o700 });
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

// Fuehrt den Filter wie der Kernel aus (nur die verwendeten Anweisungen).
function verdict(filter: Buffer, call: { nr: number; arch: number; arg?: number }): number {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(call.nr >>> 0, 0); data.writeUInt32LE(call.arch >>> 0, 4); data.writeUInt32LE((call.arg ?? 0) >>> 0, 16);
  let value = 0;
  for (let pc = 0, steps = 0; steps < 100; steps++) {
    const at = pc * 8;
    const [code, yes, no, k] = [filter.readUInt16LE(at), filter.readUInt8(at + 2), filter.readUInt8(at + 3), filter.readUInt32LE(at + 4)];
    pc++;
    if (code === 0x20) value = data.readUInt32LE(k);
    else if (code === 0x15) pc += value === k ? yes : no;
    else if (code === 0x35) pc += value >= k ? yes : no;
    else if (code === 0x06) return k;
    else throw new Error('unbekannte Anweisung');
  }
  throw new Error('Filter endet nicht');
}

describe('Office-Vorschau eingesperrt (Security-Audit R-33)', () => {
  const ALLOW = 0x7fff0000, KILL = 0x80000000, DENIED = 0x00050000 | 13;
  it.each([['x64', 0xc000003e, 41], ['arm64', 0xc00000b7, 198]] as const)('laesst auf %s nur lokale Unix-Sockets zu', (name, arch, socket) => {
    const filter = networkFilter(name)!;
    expect(filter.length % 8).toBe(0);
    expect(verdict(filter, { nr: socket, arch, arg: 1 })).toBe(ALLOW);
    // AF_INET, AF_INET6, AF_NETLINK, AF_PACKET, AF_VSOCK
    for (const arg of [2, 10, 16, 17, 40]) expect(verdict(filter, { nr: socket, arch, arg }), String(arg)).toBe(DENIED);
    expect(verdict(filter, { nr: 425, arch })).toBe(0x00050000 | 38);
    for (const nr of [0, 1, 59, 221, 444]) if (nr !== socket) expect(verdict(filter, { nr, arch })).toBe(ALLOW);
    // Umgehung ueber 32-Bit- oder x32-Aufrufe
    expect(verdict(filter, { nr: 359, arch: 0x40000003, arg: 2 })).toBe(KILL);
    expect(verdict(filter, { nr: 0x40000000 + socket, arch, arg: 2 })).toBe(KILL);
  });
  it('kennt fuer unbekannte Architekturen keinen Filter (die Vorschau bleibt dann aus)', () => {
    expect(networkFilter('ppc64')).toBeNull();
  });
  it('gibt nur noetige Pfade frei und nie Schluessel, Daten oder die Oberflaeche', () => {
    const args = pathArguments('/run/ticket/no-network.bpf', '/run/ticket/office', '/run/office-work', [], () => true);
    expect(args.slice(0, 2)).toEqual(['--landlock-access', expect.stringMatching(/^fs:execute,write-file,read-file/)]);
    const rules = args.filter(value => value.startsWith('path-beneath:')).map(value => value.split(':') as [string, string, string]);
    expect(args.length).toBe(2 + rules.length * 2);
    for (const [, access, path] of rules) {
      expect(['/', '/data', '/run', '/run/secrets', '/run/ticket', '/app', '/app/dist', '/app/public']).not.toContain(path);
      if (/write-file|make-reg/.test(access)) {
        expect(['/dev/null', '/run/ticket/office', '/run/office-work']).toContain(path);
        expect(access).not.toContain('execute');
      }
    }
    expect(pathArguments('/f', '/s', '/w', [], path => path === '/usr')).toHaveLength(4);
    expect(networkArguments('/f')).toEqual(['--no-new-privs', '--seccomp-filter', '/f']);
  });
  it('behaelt die Dateisperre auf aelteren Kerneln und laesst nur unbekannte Einzelrechte weg', () => {
    const levels = PATH_LEVELS.map(unsupported => pathArguments('/f', '/s', '/w', unsupported, () => true));
    expect(levels[0]!.join(' ')).toMatch(/refer.*truncate/);
    expect(levels[1]!.join(' ')).not.toContain('truncate');
    expect(levels[2]!.join(' ')).not.toMatch(/truncate|refer/);
    for (const args of levels) {
      expect(args[1]).toMatch(/^fs:execute,write-file,read-file,read-dir,/);
      expect(args.filter(value => value.startsWith('path-beneath:')).map(value => value.split(':')[2]))
        .toEqual(levels[0]!.filter(value => value.startsWith('path-beneath:')).map(value => value.split(':')[2]));
    }
  });
  it('begrenzt Speicher und Rechenzeit jeder Umwandlung', () => {
    expect(OFFICE_LIMITS.join(' ')).toMatch(/--as=\d+ --cpu=\d+ --fsize=\d+/);
  });
});
