import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { convertOfficePreview, discardOfficePreview } from '../src/documents/officePreview.js';
import { registerExtrasV2Routes } from '../src/http/routes/extras.js';
import { OFFICE_PROFILE, convert, createOfficeServer, officeArguments } from '../src/supervisor/officeWorker.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
// Unix-Socket bzw. unter Windows eine Named Pipe -- fuer node:http dasselbe.
async function worker(run: (input: Buffer, extension: string) => Promise<Buffer>) {
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\office-${randomUUID()}` : join(tmpdir(), `office-${randomUUID()}.sock`);
  const server: Server = createOfficeServer(run);
  await new Promise<void>(resolve => server.listen(path, resolve));
  cleanups.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return path;
}

describe('local office conversion', () => {
  it('sends only document bytes and the extension and coalesces duplicate conversions', async () => {
    const run = vi.fn(async (_input: Buffer, _extension: string) => Buffer.from('%PDF-1.7\nlocal preview'));
    const socket = await worker(run);
    const results = await Promise.all([1, 2].map(() => convertOfficePreview('cache-test', 'Geheimes Protokoll.XLSX', Buffer.from('document'), socket)));
    expect(results[0]!.toString()).toContain('%PDF-');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].toString()).toBe('document');
    expect(run.mock.calls[0]![1]).toBe('xlsx');
    discardOfficePreview('cache-test');
    await convertOfficePreview('cache-test', 'Protokoll.xlsx', Buffer.from('document'), socket);
    expect(run).toHaveBeenCalledTimes(2);
    discardOfficePreview('cache-test');
  });

  it('rejects invalid output, failed conversions and unknown file types', async () => {
    const html = await worker(async () => Buffer.from('<html>error</html>'));
    await expect(convertOfficePreview('bad-pdf', 'Doc.docx', Buffer.from('doc'), html)).rejects.toMatchObject({ statusCode: 422 });
    const run = vi.fn(async () => { throw new Error('conversion_failed'); });
    const broken = await worker(run);
    await expect(convertOfficePreview('bad-conversion', 'Doc.docx', Buffer.from('doc'), broken)).rejects.toMatchObject({ statusCode: 422 });
    await expect(convertOfficePreview('bad-type', 'Doc.exe', Buffer.from('doc'), broken)).rejects.toMatchObject({ statusCode: 422 });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('refuses oversized documents and other requests', async () => {
    const run = vi.fn(async () => Buffer.from('%PDF-'));
    const socket = await worker(run);
    await expect(convertOfficePreview('too-large', 'Doc.docx', Buffer.alloc(17 * 1024 * 1024), socket)).rejects.toMatchObject({ statusCode: 413 });
    const status = await new Promise(resolve => request({ socketPath: socket, path: '/convert/docx' }, res => { res.resume(); resolve(res.statusCode); }).end());
    expect(status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it('disables macros, active content and link updates', () => {
    for (const setting of ['DisableMacrosExecution', 'DisableActiveContent', 'BlockUntrustedRefererLinks']) {
      expect(OFFICE_PROFILE).toMatch(new RegExp(`oor:name="${setting}"[^>]*><value>true</value>`));
    }
    expect(OFFICE_PROFILE).toMatch(/oor:name="ooInetProxyType"[^>]*><value>2</);
    expect(officeArguments('file:///p', '/out', '/in.xlsx', 'xlsx').join(' ')).toContain('SinglePageSheets');
    expect(officeArguments('file:///p', '/out', '/in.docx', 'docx').join(' ')).not.toContain('SinglePageSheets');
  });

  // Attrappe statt LibreOffice: prueft Umgebung, Profil und Aufraeumen (nur mit POSIX-Shell moeglich).
  it.skipIf(process.platform === 'win32')('runs each conversion in a fresh directory without secrets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fake-office-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const fake = join(dir, 'soffice');
    await writeFile(fake, `#!/bin/sh\nenv > "${dir}/env"\npwd > "${dir}/work"\ntest -s profile/user/registrymodifications.xcu || exit 3\nprintf '%%PDF-1.7 ok' > document.pdf\n`);
    await chmod(fake, 0o755);
    process.env.TEST_SECRET = 'must-not-leak';
    try { expect((await convert(Buffer.from('x'), 'docx', fake)).toString()).toBe('%PDF-1.7 ok'); } finally { delete process.env.TEST_SECRET; }
    expect(await readFile(join(dir, 'env'), 'utf8')).not.toContain('must-not-leak');
    expect(existsSync((await readFile(join(dir, 'work'), 'utf8')).trim())).toBe(false);
  });
});

describe('office preview before saving', () => {
  // Kleinstes gueltiges DOCX-Geruest: ZIP-Eintrag [Content_Types].xml mit dem Word-Typ.
  const docx = (() => {
    const name = Buffer.from('[Content_Types].xml');
    const body = Buffer.from('<?xml version="1.0"?><Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(body), 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc32(body), 16);
    entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(body.length, 24); entry.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(entry.length + name.length, 12); end.writeUInt32LE(local.length + name.length + body.length, 16);
    return Buffer.concat([local, name, body, entry, name, end]);
  })();
  async function preview(options: { payload?: Buffer; type?: string; session?: boolean; env?: Record<string, unknown>; headers?: Record<string, string> } = {}) {
    const run = vi.fn(async (_input: Buffer, _extension: string) => Buffer.from('%PDF-1.7 preview'));
    const app = Fastify();
    app.decorate('db', {} as any);
    app.addHook('onRequest', async req => { (req as any).ticketSession = options.session === false ? null : { uid: 'u1', username: 'person', role: 'user' }; });
    registerExtrasV2Routes(app, { env: { OFFICE_SOCKET: await worker(run), ...options.env } as any, keyProvider: {} as any });
    cleanups.push(() => app.close());
    const response = await app.inject({ method: 'POST', url: `/api/v2/previews/office?type=${options.type ?? 'docx'}`,
      headers: options.headers ?? { 'content-type': 'application/octet-stream' }, payload: options.payload ?? docx });
    return { response, run };
  }
  it('converts a file that is not stored yet, for every signed-in person', async () => {
    const { response, run } = await preview();
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(run.mock.calls[0]![0].equals(docx)).toBe(true);
    expect(run.mock.calls[0]![1]).toBe('docx');
  });
  it('checks session, type and content before the converter sees anything', async () => {
    const cases: [Parameters<typeof preview>[0], number][] = [
      [{ session: false }, 401], [{ type: 'exe' }, 415], [{ type: 'doc' }, 415], [{ type: '../docx' }, 415],
      [{ payload: Buffer.from('MZ executable') }, 400], [{ payload: Buffer.from('<html><script>') }, 400], [{ payload: Buffer.from('plain text') }, 400],
      [{ payload: Buffer.alloc(0) }, 400], [{ payload: Buffer.from('{}'), headers: { 'content-type': 'application/json' } }, 415],
      [{ env: { OFFICE_SOCKET: undefined } }, 503],
      // Eingeschalteter, aber nicht erreichbarer Virenscanner: keine Umwandlung ohne Pruefung.
      [{ env: { CLAMAV_SOCKET: join(tmpdir(), 'missing-clamd.sock') } }, 503]
    ];
    for (const [options, status] of cases) {
      const { response, run } = await preview(options);
      expect(response.statusCode, JSON.stringify(options)).toBe(status);
      expect(run).not.toHaveBeenCalled();
    }
  });
});
