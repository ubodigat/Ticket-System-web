import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireSession } from './session.js';
import { routeError } from './routeError.js';
import type { ExtrasRouteDeps } from './extras.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { HEAD_BYTES, validateUploadedStream } from '../../domain/fileValidation.js';
import { scanIfConfigured } from '../../domain/antivirus.js';
import { MAX_UPLOAD_BYTES, dailyUploadQuota, installationDailyUploadQuota, loadUploadLimitBytes } from '../../domain/uploadLimits.js';
import { canAccessTicket, canReadAttachment } from '../../domain/ticketAccess.js';
import { hasPermission } from '../../domain/adminPermissions.js';
import { COMPANY_LOGO_MAX_BYTES, COMPANY_LOGO_MIME_TYPES, COMPANY_LOGO_PURPOSE, logoMimeFromHead, logoUploadIdFromConfig } from '../../domain/companyLogo.js';

export { MAX_UPLOAD_BYTES };
const MAX_PARALLEL_COMPLETIONS = 2;
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
// Ziel ist genau eines: ein Ticket (optional eine Chat-Nachricht oder interne Notiz darin), ein
// Wissensdatenbank-Artikel oder das Firmenlogo. Die tatsaechlich erlaubte Groesse stellt der
// Superadmin ein (uploadLimits.ts); fuer das Logo gilt zusaetzlich COMPANY_LOGO_MAX_BYTES.
export const uploadRequestSchema = z.object({ ticket_id: z.string().uuid().optional(), article_id: z.string().uuid().optional(),
  purpose: z.literal(COMPANY_LOGO_PURPOSE).optional(),
  message_id: z.string().uuid().optional(), note_id: z.string().uuid().optional(),
  filename: z.string().min(1).max(255), mime_type: z.string().max(255), size_bytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES)
}).strict().refine(value => [value.ticket_id, value.article_id, value.purpose].filter(Boolean).length === 1)
  .refine(value => !(value.message_id && value.note_id) && (!value.message_id && !value.note_id || !!value.ticket_id));

type UploadTarget = { ticket_id: string | null; article_id: string | null; purpose: string | null };

export function registerUploadRoutes(app: FastifyInstance, deps: ExtrasRouteDeps) {
  const ctx = (recordId: string, fieldName: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'file_uploads', recordId, fieldName });
  async function parentAccess(actor: { uid: string; role: string }, target: UploadTarget, write = true) {
    const { ticket_id: ticketId, article_id: articleId } = target;
    if (target.purpose === COMPANY_LOGO_PURPOSE) {
      // Logo hochladen darf, wer die Unternehmenseinstellungen aendern darf; gelesen wird es nur ueber /api/v2/branding/logo.
      if (!write || !(await hasPermission(app.db, actor, 'settingsCompany'))) throw { statusCode: 403, message: 'forbidden' };
      return;
    }
    if (target.purpose) throw { statusCode: 404, message: 'not_found' };
    if (ticketId) {
      const access = await canAccessTicket(app.db, actor, ticketId);
      if (access === null) throw { statusCode: 404, message: 'ticket_not_found' };
      if (!access) throw { statusCode: 403, message: 'forbidden' };
    } else if (articleId) {
      const article = await app.db.selectFrom('kb_articles').select('id').where('id', '=', articleId).executeTakeFirst();
      if (!article) throw { statusCode: 404, message: 'article_not_found' };
      if (actor.role === 'superadmin') return;
      const user = await app.db.selectFrom('users').select('permissions_json').where('id', '=', actor.uid).executeTakeFirst();
      let permission; try { permission = JSON.parse(user?.permissions_json || '{}').kb; } catch { /* Deny malformed permission data. */ }
      if (actor.role !== 'admin' || !(write ? permission === 'edit' : ['read', 'edit'].includes(permission))) throw { statusCode: 403, message: 'forbidden' };
    } else throw { statusCode: 404, message: 'not_found' };
  }
  // Nachricht/Notiz muessen zum selben Ticket gehoeren; interne Notizen sind Admins vorbehalten.
  async function targetAccess(actor: { role: string }, ticketId: string | null, messageId: string | null, noteId: string | null) {
    if (noteId && !['admin', 'superadmin'].includes(actor.role)) throw { statusCode: 403, message: 'forbidden' };
    if (messageId && !(await app.db.selectFrom('ticket_messages').select('id').where('id', '=', messageId).where('ticket_id', '=', ticketId ?? '').executeTakeFirst())) {
      throw { statusCode: 400, message: 'invalid_message_id' };
    }
    if (noteId && !(await app.db.selectFrom('ticket_notes').select('id').where('id', '=', noteId).where('ticket_id', '=', ticketId ?? '').executeTakeFirst())) {
      throw { statusCode: 400, message: 'invalid_note_id' };
    }
  }
  async function currentLogoId(): Promise<string | null> {
    const row = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
    try { return logoUploadIdFromConfig(row?.config_json ? JSON.parse(row.config_json) : {}); } catch { return null; }
  }
  async function deleteStaleLogos() {
    const current = await currentLogoId();
    const stale = await app.db.selectFrom('file_uploads').select('id').where('purpose', '=', COMPANY_LOGO_PURPOSE)
      .where('created_at', '<', new Date(Date.now() - 86400000)).execute();
    for (const row of stale) if (row.id !== current) await app.db.deleteFrom('file_uploads').where('id', '=', row.id).execute();
  }
  app.post('/api/v2/uploads', { config: { rateLimit: { max: 12, timeWindow: '1 hour', keyGenerator: req => req.ticketSession?.uid ?? req.ip } } }, async (req, reply) => {
    try {
      const actor = requireSession(req); const parsed = uploadRequestSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_upload', details: parsed.error.flatten() });
      const data = parsed.data;
      const target: UploadTarget = { ticket_id: data.ticket_id || null, article_id: data.article_id || null, purpose: data.purpose || null };
      await parentAccess(actor, target);
      await targetAccess(actor, data.ticket_id || null, data.message_id || null, data.note_id || null);
      const limit = Math.min(await loadUploadLimitBytes(app.db), data.purpose ? COMPANY_LOGO_MAX_BYTES : MAX_UPLOAD_BYTES);
      if (data.size_bytes > limit) return reply.code(413).send({ error: 'file_too_large', max_bytes: limit });
      // Reclaim unfinished uploads. Completed data is part of the attachment and its backup.
      await app.db.deleteFrom('file_uploads').where('completed', '=', false).where('created_at', '<', new Date(Date.now() - 86400000)).execute();
      // Hochgeladene, aber nie gespeicherte Logos nach einem Tag verwerfen (das aktuelle bleibt).
      if (data.purpose) await deleteStaleLogos();
      const id = randomUUID(); const dek = await ensureDek(app.db, deps.keyProvider, 'file_uploads.filename');
      await app.db.transaction().execute(async trx => {
        await trx.selectFrom('users').select('id').where('id', '=', actor.uid).forUpdate().executeTakeFirstOrThrow();
        const used = await trx.selectFrom('file_uploads').select(eb => eb.fn.sum<number>('size_bytes').as('total'))
          .where('owner_user_id', '=', actor.uid).where('created_at', '>=', new Date(Date.now() - 86400000)).executeTakeFirst();
        if (Number(used?.total || 0) + data.size_bytes > dailyUploadQuota(actor.role, limit)) throw { statusCode: 429, message: 'upload_quota_exceeded' };
        const total = await trx.selectFrom('file_uploads').select(eb => eb.fn.sum<number>('size_bytes').as('total'))
          .where('created_at', '>=', new Date(Date.now() - 86400000)).executeTakeFirst();
        if (Number(total?.total || 0) + data.size_bytes > installationDailyUploadQuota(limit)) throw { statusCode: 429, message: 'upload_capacity_exceeded' };
        await trx.insertInto('file_uploads').values({ id, owner_user_id: actor.uid, ticket_id: data.ticket_id || null,
          article_id: data.article_id || null, purpose: data.purpose || null, message_id: data.message_id || null, note_id: data.note_id || null, filename: fieldCipher.encryptField(data.filename, dek, ctx(id, 'filename')),
          mime_type: data.mime_type, size_bytes: data.size_bytes }).execute();
      });
      return reply.code(201).send({ id, chunk_bytes: UPLOAD_CHUNK_BYTES });
    } catch (error) { return routeError(app, reply, error); }
  });
  app.register(async scoped => {
    scoped.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scoped.put('/api/v2/uploads/:id/chunks/:part', { bodyLimit: UPLOAD_CHUNK_BYTES,
      onRequest: async (req, reply) => {
        try {
          const actor = requireSession(req); const { id } = req.params as { id: string };
          const upload = await app.db.selectFrom('file_uploads').select(['ticket_id', 'article_id', 'purpose'])
            .where('id', '=', id).where('owner_user_id', '=', actor.uid).where('completed', '=', false).executeTakeFirst();
          if (!upload) return reply.code(404).send({ error: 'upload_not_found' });
          await parentAccess(actor, upload);
        } catch (error) { return routeError(app, reply, error); }
      },
      config: { rateLimit: { max: 300, timeWindow: '1 minute', keyGenerator: req => req.ticketSession?.uid ?? req.ip } } }, async (req, reply) => {
      try {
        const actor = requireSession(req); const { id, part } = req.params as { id: string; part: string };
        const index = Number(part); const buffer = req.body as Buffer;
        if (!Number.isSafeInteger(index) || index < 0 || !Buffer.isBuffer(buffer) || !buffer.length) return reply.code(400).send({ error: 'invalid_chunk' });
        const dek = await ensureDek(app.db, deps.keyProvider, 'file_uploads.data');
        await app.db.transaction().execute(async trx => {
          const upload = await trx.selectFrom('file_uploads').selectAll().where('id', '=', id).where('owner_user_id', '=', actor.uid).forUpdate().executeTakeFirst();
          if (!upload || upload.completed) throw { statusCode: 404, message: 'upload_not_found' };
          await parentAccess(actor, upload);
          const expected = Math.min(UPLOAD_CHUNK_BYTES, upload.size_bytes - upload.received_bytes);
          if (index * UPLOAD_CHUNK_BYTES !== upload.received_bytes || buffer.length !== expected) throw { statusCode: 400, message: 'invalid_chunk_order_or_size' };
          await trx.insertInto('file_upload_chunks').values({ upload_id: id, part: index,
            data_enc: fieldCipher.encryptField(buffer.toString('base64'), dek, ctx(`${id}:${index}`, 'data')) }).execute();
          await trx.updateTable('file_uploads').set({ received_bytes: upload.received_bytes + buffer.length }).where('id', '=', id).execute();
        });
        return reply.send({ success: true });
      } catch (error) { return routeError(app, reply, error); }
    });
  });
  // Pruefung und Virenscan laufen je Konto einzeln und insgesamt hoechstens zweimal gleichzeitig --
  // vorher blockierte ein einziger Abschluss alle anderen Konten. Security-Audit R-29: die Datei wird
  // dabei nie als Ganzes gehalten, sondern Teilstueck fuer Teilstueck (je hoechstens 8 MB) geprueft.
  const completing = new Set<string>();
  app.post('/api/v2/uploads/:id/complete', { config: { rateLimit: { max: 12, timeWindow: '10 minutes', keyGenerator: req => req.ticketSession?.uid ?? req.ip } } }, async (req, reply) => {
    let acquiredBy: string | null = null;
    try {
      const actor = requireSession(req); const { id } = req.params as { id: string };
      if (completing.has(actor.uid) || completing.size >= MAX_PARALLEL_COMPLETIONS) return reply.header('retry-after', '3').code(429).send({ error: 'upload_validation_busy' });
      completing.add(actor.uid); acquiredBy = actor.uid;
      const result = await app.db.transaction().execute(async trx => {
        const upload = await trx.selectFrom('file_uploads').selectAll().where('id', '=', id).where('owner_user_id', '=', actor.uid).forUpdate().executeTakeFirst();
        if (!upload || upload.completed) throw { statusCode: 404, message: 'upload_not_found' };
        await parentAccess(actor, upload);
        if (upload.received_bytes !== upload.size_bytes) throw { statusCode: 400, message: 'upload_incomplete' };
        if (!Number.isSafeInteger(upload.size_bytes) || upload.size_bytes < 1 || upload.size_bytes > MAX_UPLOAD_BYTES) throw new Error('invalid_stored_upload_size');
        // Wurde das Limit seit Beginn des Uploads gesenkt, gilt der neue Wert.
        if (upload.size_bytes > await loadUploadLimitBytes(trx)) throw { statusCode: 413, message: 'file_too_large' };
        if (upload.purpose && upload.size_bytes > COMPANY_LOGO_MAX_BYTES) throw { statusCode: 413, message: 'file_too_large' };
        await targetAccess(actor, upload.ticket_id, upload.message_id, upload.note_id);
        const fileDek = await ensureDek(trx, deps.keyProvider, 'file_uploads.filename');
        const chunkDek = await ensureDek(trx, deps.keyProvider, 'file_uploads.data');
        const filename = fieldCipher.decryptField(upload.filename, fileDek, ctx(id, 'filename'));
        const size = upload.size_bytes;
        async function* chunks(): AsyncGenerator<Buffer> {
          for (let part = 0, offset = 0; offset < size; part++) {
            const chunk = await trx.selectFrom('file_upload_chunks').select('data_enc').where('upload_id', '=', id).where('part', '=', part).executeTakeFirstOrThrow();
            const decoded = Buffer.from(fieldCipher.decryptField(chunk.data_enc, chunkDek, ctx(`${id}:${part}`, 'data')), 'base64');
            if (decoded.length !== Math.min(UPLOAD_CHUNK_BYTES, size - offset)) throw new Error('invalid_stored_chunk');
            offset += decoded.length;
            yield decoded;
          }
        }
        let head = Buffer.alloc(0);
        for await (const chunk of chunks()) { head = Buffer.from(chunk.subarray(0, HEAD_BYTES)); break; }
        const validated = await validateUploadedStream({ filename, totalSize: size, head, open: chunks, maxSizeBytes: MAX_UPLOAD_BYTES });
        // Vollstaendiger Durchlauf: Virenscan und zugleich Pruefung aller gespeicherten Teilstuecke.
        if (deps.env.CLAMAV_SOCKET) await scanIfConfigured(deps.env, chunks());
        else for await (const chunk of chunks()) void chunk;
        if (upload.purpose === COMPANY_LOGO_PURPOSE) {
          // Nur echte PNG-/JPEG-Bilder; uebernommen wird das Logo erst beim Speichern der Einstellungen.
          if (!COMPANY_LOGO_MIME_TYPES.includes(validated.mimeType) || logoMimeFromHead(head) !== validated.mimeType) throw { statusCode: 400, message: 'extension_not_allowed' };
          await trx.updateTable('file_uploads').set({ completed: true, mime_type: validated.mimeType }).where('id', '=', id).execute();
          return { id, filename, mime_type: validated.mimeType, size_bytes: size };
        }
        const table = upload.ticket_id ? 'attachments' : 'kb_article_attachments';
        const nameDek = await ensureDek(trx, deps.keyProvider, `${table}.filename`);
        const dataDek = await ensureDek(trx, deps.keyProvider, `${table}.data`);
        const context = (fieldName: string) => ({ ...ctx(id, fieldName), tableName: table });
        const common = { id, uploaded_by_user_id: actor.uid, uploaded_by_username: actor.username, mime_type: validated.mimeType,
          size_bytes: size, filename: fieldCipher.encryptField(filename, nameDek, context('filename')),
          data_b64: fieldCipher.encryptField(JSON.stringify({ storage: 'chunks-v1', size,
            chunks: Math.ceil(size / UPLOAD_CHUNK_BYTES) }), dataDek, context('data')) };
        if (upload.ticket_id) await trx.insertInto('attachments').values({ ...common, ticket_id: upload.ticket_id, message_id: upload.message_id, note_id: upload.note_id }).execute();
        else await trx.insertInto('kb_article_attachments').values({ ...common, kb_article_id: upload.article_id! }).execute();
        await trx.updateTable('file_uploads').set({ completed: true, mime_type: validated.mimeType }).where('id', '=', id).execute();
        return { id, filename, mime_type: validated.mimeType, size_bytes: size };
      });
      return reply.code(201).send(result);
    } catch (error) { return routeError(app, reply, error); }
    finally { if (acquiredBy) completing.delete(acquiredBy); }
  });
  app.delete('/api/v2/uploads/:id', async (req, reply) => {
    try {
      const actor = requireSession(req); const { id } = req.params as { id: string };
      const pending = await app.db.selectFrom('file_uploads').select('ticket_id').where('id', '=', id).where('owner_user_id', '=', actor.uid).executeTakeFirst();
      if (pending?.ticket_id) req.auditDetail = { ticketId: pending.ticket_id };
      await app.db.deleteFrom('file_uploads').where('id', '=', id).where('owner_user_id', '=', actor.uid).where('completed', '=', false).execute();
      return reply.send({ success: true });
    } catch (error) { return routeError(app, reply, error); }
  });
  app.get('/api/v2/uploads/:id/content', async (req, reply) => {
    try {
      const actor = requireSession(req); const { id } = req.params as { id: string };
      const upload = await app.db.selectFrom('file_uploads').selectAll().where('id', '=', id).where('completed', '=', true).executeTakeFirst();
      // Das Firmenlogo gibt es nur ueber /api/v2/branding/logo (als Bild, nicht als Download).
      if (!upload || upload.purpose) return reply.code(404).send({ error: 'not_found' });
      // Ticket-Dateien wie jeder andere Anhang (interne Notizen nur Admins, offene Genehmigung).
      if (upload.ticket_id) {
        if (!(await canReadAttachment(app.db, actor, { ticket_id: upload.ticket_id, message_id: upload.message_id, note_id: upload.note_id, uploaded_by_user_id: upload.owner_user_id }))) {
          return reply.code(403).send({ error: 'forbidden' });
        }
      } else await parentAccess(actor, upload, false);
      const table = upload.ticket_id ? 'attachments' : 'kb_article_attachments';
      const attachment = await app.db.selectFrom(table).select(['id', 'data_b64']).where('id', '=', id).executeTakeFirst();
      if (!attachment) return reply.code(404).send({ error: 'not_found' });
      const dataDek = await ensureDek(app.db, deps.keyProvider, `${table}.data`);
      const manifest = JSON.parse(fieldCipher.decryptField(attachment.data_b64, dataDek,
        { ...ctx(id, 'data'), tableName: table }));
      if (manifest.storage !== 'chunks-v1' || manifest.size !== upload.size_bytes || manifest.chunks !== Math.ceil(upload.size_bytes / UPLOAD_CHUNK_BYTES)) throw new Error('invalid_upload_manifest');
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'file_uploads.filename');
      const dek = await ensureDek(app.db, deps.keyProvider, 'file_uploads.data');
      const filename = fieldCipher.decryptField(upload.filename, nameDek, ctx(id, 'filename'));
      async function* content() {
        for (let part = 0; part * UPLOAD_CHUNK_BYTES < upload!.size_bytes; part++) {
          const chunk = await app.db.selectFrom('file_upload_chunks').select('data_enc').where('upload_id', '=', id).where('part', '=', part).executeTakeFirstOrThrow();
          yield Buffer.from(fieldCipher.decryptField(chunk.data_enc, dek, ctx(`${id}:${part}`, 'data')), 'base64');
        }
      }
      return reply.header('cache-control', 'no-store').header('content-length', upload.size_bytes)
        .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`).type(upload.mime_type).send(Readable.from(content()));
    } catch (error) { return routeError(app, reply, error); }
  });
  // Firmenlogo fuer angemeldete Personen (Ausdrucke). Gestreamt in Teilstuecken wie jeder grosse Anhang;
  // ?v=<id> macht die Adresse je Logo eindeutig, damit der Browser es zwischenspeichern darf.
  app.get('/api/v2/branding/logo', async (req, reply) => {
    try {
      requireSession(req);
      const id = await currentLogoId();
      if (!id) return reply.code(404).send({ error: 'not_found' });
      const upload = await app.db.selectFrom('file_uploads').select(['id', 'mime_type', 'size_bytes']).where('id', '=', id)
        .where('purpose', '=', COMPANY_LOGO_PURPOSE).where('completed', '=', true).executeTakeFirst();
      if (!upload || !COMPANY_LOGO_MIME_TYPES.includes(upload.mime_type)) return reply.code(404).send({ error: 'not_found' });
      const size = upload.size_bytes;
      if (!Number.isSafeInteger(size) || size < 1 || size > COMPANY_LOGO_MAX_BYTES) throw new Error('invalid_stored_logo_size');
      const etag = `"${id}"`;
      const cacheControl = (req.query as { v?: unknown })?.v === id ? 'private, max-age=86400' : 'private, no-cache';
      if (req.headers['if-none-match'] === etag) return reply.code(304).header('etag', etag).header('cache-control', cacheControl).send();
      const dek = await ensureDek(app.db, deps.keyProvider, 'file_uploads.data');
      async function* content() {
        for (let part = 0, offset = 0; offset < size; part++) {
          const chunk = await app.db.selectFrom('file_upload_chunks').select('data_enc').where('upload_id', '=', id!).where('part', '=', part).executeTakeFirstOrThrow();
          const decoded = Buffer.from(fieldCipher.decryptField(chunk.data_enc, dek, ctx(`${id}:${part}`, 'data')), 'base64');
          if (decoded.length !== Math.min(UPLOAD_CHUNK_BYTES, size - offset)) throw new Error('invalid_stored_chunk');
          offset += decoded.length;
          yield decoded;
        }
      }
      return reply.header('cache-control', cacheControl).header('etag', etag).header('content-length', size)
        .header('content-disposition', 'inline; filename="logo"').header('content-security-policy', "default-src 'none'; sandbox")
        .type(upload.mime_type).send(Readable.from(content()));
    } catch (error) { return routeError(app, reply, error); }
  });
}
