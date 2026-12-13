import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertOfficePreview, discardOfficePreview } from '../src/documents/officePreview.js';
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
