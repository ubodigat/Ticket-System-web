import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerUploadRoutes, uploadRequestSchema, MAX_UPLOAD_BYTES } from '../src/http/routes/uploads.js';
import { UPLOAD_CHUNK_BYTES } from '../src/domain/uploadContent.js';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { uploadLimitBytesFromConfig } from '../src/domain/uploadLimits.js';
import { createHash } from 'node:crypto';
import { testDek } from './helpers/testDek.js';

vi.mock('../src/crypto/dekService.js', () => ({ ensureDek: async () => ({ purpose: 'test', keyVersion: 1, rawDek: Buffer.alloc(32, 7), keys: new Map([[1, Buffer.alloc(32, 7)]]) }) }));
vi.mock('../src/domain/antivirus.js', () => ({ scanIfConfigured: vi.fn(async () => {}) }));
// Fester Wert fuer den optionalen Volltest (unter dem Standardlimit von 1 GB).
const LARGE_TEST_BYTES = 500 * 1024 * 1024;
const uid = '11111111-1111-4111-8111-111111111111';
const ticketId = '22222222-2222-4222-8222-222222222222';
function fixture() {
  const tables: Record<string, any[]> = { users: [{ id: uid }], tickets: [{ id: ticketId, created_by_user_id: uid }], file_uploads: [], file_upload_chunks: [], attachments: [], kb_article_attachments: [] };
  const query = (table: string, operation: string) => {
    const conditions: any[] = []; let values: any; let aggregate = false;
    const filtered = () => (tables[table] || []).filter(row => conditions.every(([key, op, value]) => op === '=' ? row[key] === value : op === '<' ? row[key] < value : op === '>=' ? row[key] >= value : false));
    const first = () => aggregate ? { total: filtered().reduce((sum, row) => sum + row.size_bytes, 0) } : filtered()[0];
    const q: any = { select: (value: any) => { aggregate = typeof value === 'function'; return q; }, selectAll: () => q,
      where: (...value: any[]) => { conditions.push(value); return q; }, forUpdate: () => q,
      set: (value: any) => { values = value; return q; }, values: (value: any) => { values = value; return q; },
      executeTakeFirst: async () => first(), executeTakeFirstOrThrow: async () => { const row = first(); if (!row) throw new Error('missing'); return row; },
      execute: async () => {
        if (operation === 'insert') tables[table]!.push({ received_bytes: 0, completed: false, created_at: new Date(), ...values });
        if (operation === 'update') filtered().forEach(row => Object.assign(row, values));
        if (operation === 'delete') { const removed = new Set(filtered()); tables[table] = (tables[table] || []).filter(row => !removed.has(row)); }
        return filtered();
      } };
    return q;
  };
  const db: any = { selectFrom: (table: string) => query(table, 'select'), insertInto: (table: string) => query(table, 'insert'),
    updateTable: (table: string) => query(table, 'update'), deleteFrom: (table: string) => query(table, 'delete'), transaction: () => ({ execute: (fn: any) => fn(db) }) };
  const app = Fastify(); app.decorate('db', db);
  const session = { uid, username: 'owner', role: 'user' as 'user' | 'admin' | 'superadmin' };
  let authenticated = true;
  app.addHook('onRequest', async req => { req.ticketSession = authenticated ? session : null; });
  registerUploadRoutes(app, { env: { INSTALLATION_ID: 'test' } as any, keyProvider: {} as any });
  const start = async (size: number, filename = 'document.txt') => app.inject({ method: 'POST', url: '/api/v2/uploads', payload: { ticket_id: ticketId, filename, mime_type: 'text/plain', size_bytes: size } });
  const chunk = (id: string, part: number, data: Buffer) => app.inject({ method: 'PUT', url: `/api/v2/uploads/${id}/chunks/${part}`, headers: { 'content-type': 'application/octet-stream' }, payload: data });
  return { app, start, chunk, tables, session, setAuthenticated: (value: boolean) => { authenticated = value; } };
}
describe('bounded encrypted attachment uploads', () => {
  it.runIf(process.env.RUN_LARGE_UPLOAD_TEST === '1')('handles a 500 MiB end-to-end upload and streamed download with database test doubles', async () => {
    const f = fixture();
    try {
      const id = (await f.start(LARGE_TEST_BYTES)).json().id;
      const source = createHash('sha256');
      const block = Buffer.alloc(UPLOAD_CHUNK_BYTES, 65);
      for (let offset = 0, part = 0; offset < LARGE_TEST_BYTES; offset += UPLOAD_CHUNK_BYTES, part++) {
        block.write(String(part).padStart(8, '0'), 0, 'ascii');
        const bytes = block.subarray(0, Math.min(UPLOAD_CHUNK_BYTES, LARGE_TEST_BYTES - offset));
        source.update(bytes);
        expect((await f.chunk(id, part, bytes)).statusCode).toBe(200);
      }
      const complete = await f.app.inject({ method: 'POST', url: `/api/v2/uploads/${id}/complete` });
      expect(complete.statusCode).toBe(201);
      expect(complete.json().size_bytes).toBe(LARGE_TEST_BYTES);
      const url = await f.app.listen({ host: '127.0.0.1', port: 0 });
      const download = await fetch(`${url}/api/v2/uploads/${id}/content`);
      expect(download.status).toBe(200);
      const hash = createHash('sha256'); let size = 0;
      for await (const part of download.body as any) { hash.update(part); size += part.length; }
      expect(size).toBe(LARGE_TEST_BYTES);
      expect(hash.digest('hex')).toBe(source.digest('hex'));
    } finally { await f.app.close(); }
  }, 180000);
  it('accepts the hard maximum but rejects larger declarations and ambiguous parents', () => {
    const data = { ticket_id: ticketId, filename: 'x.txt', mime_type: 'text/plain', size_bytes: MAX_UPLOAD_BYTES };
    expect(uploadRequestSchema.safeParse(data).success).toBe(true);
    expect(uploadRequestSchema.safeParse({ ...data, size_bytes: MAX_UPLOAD_BYTES + 1 }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ ...data, article_id: ticketId }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ ...data, message_id: ticketId }).success).toBe(true);
    expect(uploadRequestSchema.safeParse({ ...data, message_id: ticketId, note_id: ticketId }).success).toBe(false);
    const { ticket_id: _ticket, ...articleOnly } = data;
    expect(uploadRequestSchema.safeParse({ ...articleOnly, article_id: ticketId, note_id: ticketId }).success).toBe(false);
  });
  it('honours the configured upload limit (default 1 GB, at least 500 MB)', () => {
    expect(uploadLimitBytesFromConfig({})).toBe(1024 * 1024 * 1024);
    expect(uploadLimitBytesFromConfig({ uploadConfig: { maxFileMb: 500 } })).toBe(500 * 1024 * 1024);
    expect(uploadLimitBytesFromConfig({ uploadConfig: { maxFileMb: 499 } })).toBe(1024 * 1024 * 1024);
    expect(uploadLimitBytesFromConfig({ uploadConfig: { maxFileMb: 5000 } })).toBe(1024 * 1024 * 1024);
  });
  it('rejects files above the configured limit before storing anything', async () => {
    const f = fixture();
    f.tables.app_settings = [{ id: 1, config_json: JSON.stringify({ uploadConfig: { maxFileMb: 500 } }) }];
    try {
      const response = await f.start(500 * 1024 * 1024 + 1);
      expect(response.statusCode).toBe(413);
      expect(response.json().max_bytes).toBe(500 * 1024 * 1024);
      expect(f.tables.file_uploads).toHaveLength(0);
    } finally { await f.app.close(); }
  });
  it('rejects anonymous upload bodies before the binary parser allocates them', async () => {
    const f = fixture(); f.setAuthenticated(false);
    try { expect((await f.chunk('missing', 0, Buffer.alloc(UPLOAD_CHUNK_BYTES + 1))).statusCode).toBe(401); }
    finally { await f.app.close(); }
  });
  it('publishes only after complete validation, encrypts each block and streams the original bytes', async () => {
    const f = fixture();
    try {
      const first = Buffer.alloc(UPLOAD_CHUNK_BYTES, 65); const tail = Buffer.from('END');
      const response = await f.start(first.length + tail.length); expect(response.statusCode).toBe(201);
      const id = response.json().id;
      expect(f.tables.attachments).toHaveLength(0);
      expect((await f.chunk(id, 0, first)).statusCode).toBe(200);
      expect((await f.chunk(id, 1, tail)).statusCode).toBe(200);
      const stored = f.tables.file_upload_chunks[0]!;
      const plaintext = fieldCipher.decryptField(stored.data_enc, testDek(), { installationId: 'test', tableName: 'file_uploads', recordId: `${id}:0`, fieldName: 'data' });
      expect(Buffer.from(plaintext, 'base64').equals(first)).toBe(true);
      expect((await f.app.inject({ method: 'POST', url: `/api/v2/uploads/${id}/complete` })).statusCode).toBe(201);
      expect(f.tables.attachments).toHaveLength(1);
      const download = await f.app.inject({ method: 'GET', url: `/api/v2/uploads/${id}/content` });
      expect(download.statusCode).toBe(200); expect(download.rawPayload.equals(Buffer.concat([first, tail]))).toBe(true);
      expect(download.headers['content-disposition']).toContain('attachment;');
      f.tables.file_uploads[0]!.size_bytes--;
      expect((await f.app.inject({ method: 'GET', url: `/api/v2/uploads/${id}/content` })).statusCode).toBe(500);
      f.tables.file_uploads[0]!.size_bytes++;
      f.session.uid = 'foreign';
      expect((await f.app.inject({ method: 'GET', url: `/api/v2/uploads/${id}/content` })).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });
  it('validates a completed upload chunk by chunk without a buffer of the full file size (R-29)', async () => {
    const f = fixture();
    try {
      const size = 2 * UPLOAD_CHUNK_BYTES + 4096;
      const id = (await f.start(size)).json().id;
      const block = Buffer.alloc(UPLOAD_CHUNK_BYTES, 0x61);
      for (let offset = 0, part = 0; offset < size; offset += UPLOAD_CHUNK_BYTES, part++) {
        expect((await f.chunk(id, part, block.subarray(0, Math.min(UPLOAD_CHUNK_BYTES, size - offset)))).statusCode).toBe(200);
      }
      const sizes: number[] = [];
      const allocUnsafe = vi.spyOn(Buffer, 'allocUnsafe');
      const alloc = vi.spyOn(Buffer, 'alloc');
      try {
        const complete = await f.app.inject({ method: 'POST', url: `/api/v2/uploads/${id}/complete` });
        expect(complete.statusCode).toBe(201);
        expect(complete.json().size_bytes).toBe(size);
        sizes.push(...alloc.mock.calls.map(call => Number(call[0])), ...allocUnsafe.mock.calls.map(call => Number(call[0])));
      } finally { allocUnsafe.mockRestore(); alloc.mockRestore(); }
      expect(Math.max(0, ...sizes)).toBeLessThan(size);
    } finally { await f.app.close(); }
  });

  it('rejects missing, repeated, foreign and incorrectly sized blocks', async () => {
    const f = fixture();
    try {
      const id = (await f.start(3)).json().id;
      expect((await f.chunk(id, 1, Buffer.from('abc'))).statusCode).toBe(400);
      expect((await f.chunk(id, 0, Buffer.from('ab'))).statusCode).toBe(400);
      expect((await f.app.inject({ method: 'POST', url: `/api/v2/uploads/${id}/complete` })).statusCode).toBe(400);
      f.session.uid = 'foreign'; expect((await f.chunk(id, 0, Buffer.from('abc'))).statusCode).toBe(404);
      f.session.uid = uid; expect((await f.chunk(id, 0, Buffer.from('abc'))).statusCode).toBe(200);
      expect((await f.chunk(id, 0, Buffer.from('abc'))).statusCode).toBe(400);
      expect(f.tables.attachments).toHaveLength(0);
    } finally { await f.app.close(); }
  });
  it('never publishes an executable or script disguised as a document', async () => {
    const f = fixture();
    try {
      const bytes = Buffer.from('<script>alert(1)</script>'); const id = (await f.start(bytes.length)).json().id;
      await f.chunk(id, 0, bytes);
      expect((await f.app.inject({ method: 'POST', url: `/api/v2/uploads/${id}/complete` })).statusCode).toBe(400);
      expect(f.tables.attachments).toHaveLength(0);
      expect((await f.app.inject({ method: 'GET', url: `/api/v2/uploads/${id}/content` })).statusCode).toBe(404);
    } finally { await f.app.close(); }
  });
  it('does not reserve space on someone else\'s ticket', async () => {
    const f = fixture(); f.session.uid = 'foreign';
    try { expect((await f.start(100)).statusCode).toBe(403); expect(f.tables.file_uploads).toHaveLength(0); }
    finally { await f.app.close(); }
  });
});

describe('company logo upload (up to 200 MB, served as an image)', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const startLogo = (f: ReturnType<typeof fixture>, size: number, filename = 'logo.png') =>
    f.app.inject({ method: 'POST', url: '/api/v2/uploads', payload: { purpose: 'company_logo', filename, mime_type: 'image/png', size_bytes: size } });
  const uploadLogo = async (f: ReturnType<typeof fixture>, bytes: Buffer, filename = 'logo.png') => {
    const id = (await startLogo(f, bytes.length, filename)).json().id;
    expect((await f.chunk(id, 0, bytes)).statusCode).toBe(200);
    return { id, complete: await f.app.inject({ method: 'POST', url: `/api/v2/uploads/${id}/complete` }) };
  };
  it('accepts exactly one target and caps the logo at 200 MB', async () => {
    const base = { filename: 'logo.png', mime_type: 'image/png', size_bytes: 10 };
    expect(uploadRequestSchema.safeParse({ ...base, purpose: 'company_logo' }).success).toBe(true);
    expect(uploadRequestSchema.safeParse({ ...base, purpose: 'company_logo', ticket_id: ticketId }).success).toBe(false);
    expect(uploadRequestSchema.safeParse({ ...base, purpose: 'other' }).success).toBe(false);
    expect(uploadRequestSchema.safeParse(base).success).toBe(false);
    const f = fixture(); f.session.role = 'superadmin';
    try {
      expect((await startLogo(f, 200 * 1024 * 1024)).statusCode).toBe(201);
      const tooLarge = await startLogo(f, 200 * 1024 * 1024 + 1);
      expect(tooLarge.statusCode).toBe(413);
      expect(tooLarge.json()).toMatchObject({ error: 'file_too_large', max_bytes: 200 * 1024 * 1024 });
    } finally { await f.app.close(); }
  });
  it('lets only people with the company settings right upload a logo', async () => {
    const f = fixture();
    try {
      expect((await startLogo(f, png.length)).statusCode).toBe(403);
      f.session.role = 'admin';
      expect((await startLogo(f, png.length)).statusCode).toBe(403);
      f.tables.users![0].permissions_json = JSON.stringify({ settingsCompany: true });
      expect((await startLogo(f, png.length)).statusCode).toBe(201);
    } finally { await f.app.close(); }
  });
  it('stores a real PNG without creating an attachment and serves it only through the branding route', async () => {
    const f = fixture(); f.session.role = 'superadmin';
    try {
      const { id, complete } = await uploadLogo(f, png);
      expect(complete.statusCode).toBe(201);
      expect(complete.json().mime_type).toBe('image/png');
      expect(f.tables.attachments).toHaveLength(0);
      expect(f.tables.kb_article_attachments).toHaveLength(0);
      expect((await f.app.inject({ method: 'GET', url: `/api/v2/uploads/${id}/content` })).statusCode).toBe(404);
      // Erst nach dem Speichern in den Einstellungen ist es das Firmenlogo.
      expect((await f.app.inject({ method: 'GET', url: '/api/v2/branding/logo' })).statusCode).toBe(404);
      f.tables.app_settings = [{ id: 1, config_json: JSON.stringify({ companyBrandingConfig: { logoUploadId: id } }) }];
      f.session.role = 'user';
      const logo = await f.app.inject({ method: 'GET', url: `/api/v2/branding/logo?v=${id}` });
      expect(logo.statusCode).toBe(200);
      expect(logo.rawPayload.equals(png)).toBe(true);
      expect(logo.headers['content-type']).toBe('image/png');
      expect(logo.headers['content-disposition']).toBe('inline; filename="logo"');
      expect(logo.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(logo.headers['cache-control']).toBe('private, max-age=86400');
      expect((await f.app.inject({ method: 'GET', url: '/api/v2/branding/logo' })).headers['cache-control']).toBe('private, no-cache');
      expect((await f.app.inject({ method: 'GET', url: '/api/v2/branding/logo', headers: { 'if-none-match': `"${id}"` } })).statusCode).toBe(304);
      f.setAuthenticated(false);
      expect((await f.app.inject({ method: 'GET', url: '/api/v2/branding/logo' })).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
  it('rejects files that are not really PNG or JPEG images', async () => {
    const f = fixture(); f.session.role = 'superadmin';
    try {
      for (const [bytes, name] of [[Buffer.from('just some text'), 'logo.png'], [Buffer.from('%PDF-1.4\n%fake'), 'logo.pdf'], [Buffer.from('<svg onload=alert(1)>'), 'logo.png']] as const) {
        const { complete } = await uploadLogo(f, bytes, name);
        expect(complete.statusCode).toBe(400);
      }
      expect(f.tables.file_uploads.filter(row => row.completed)).toHaveLength(0);
    } finally { await f.app.close(); }
  });
  it('drops logos that were uploaded but never saved after a day, but keeps the current one', async () => {
    const f = fixture(); f.session.role = 'superadmin';
    try {
      const current = (await uploadLogo(f, png)).id;
      const orphan = (await uploadLogo(f, png)).id;
      f.tables.file_uploads.forEach(row => { row.created_at = new Date(Date.now() - 2 * 86400000); });
      f.tables.app_settings = [{ id: 1, config_json: JSON.stringify({ companyBrandingConfig: { logoUploadId: current } }) }];
      await startLogo(f, png.length);
      const ids = f.tables.file_uploads.map(row => row.id);
      expect(ids).toContain(current);
      expect(ids).not.toContain(orphan);
    } finally { await f.app.close(); }
  });
});
