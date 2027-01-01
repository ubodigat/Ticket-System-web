/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// V2 Notifications, Account-Requests, Attachments, Audit-Log API
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { idField, optionalIdField, singleLine } from '../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin, type SessionContext } from './session.js';
import { routeError } from './routeError.js';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { queueMailIfConfigured as sendMailSafe } from '../../mail/queue.js';
import { bilingual, bothLanguages, type LocalizedText } from '../../domain/userLanguage.js';
import { notifyUser } from '../../domain/notifications.js';
import { canAccessTicket, canReadAttachment, recipientsWithAccess } from '../../domain/ticketAccess.js';
import { mysqlTimestamp } from '../../db/date.js';
import { convertOfficePreview, convertUnsavedOffice, discardOfficePreview } from '../../documents/officePreview.js';
import { uploadContent } from '../../domain/uploadContent.js';
import { validateUploadedFile } from '../../domain/fileValidation.js';
import { scanIfConfigured } from '../../domain/antivirus.js';

export interface ExtrasRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

const MAX_PENDING_ACCOUNT_REQUESTS = 500;

const accountRequestSchema = z.object({
  name: singleLine(255).min(1),
  email: z.string().email().max(255),
  company: singleLine(255).optional(),
  reason: z.string().trim().max(5000).optional()
});

const createNotificationSchema = z.object({
  recipient_user_ids: z.array(idField).min(1).max(200),
  type: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  ticket_id: idField.optional(),
  message: z.string().trim().min(1).max(2000)
});


// Nur Formate, die sich auch hochladen lassen (domain/fileValidation.ts).
const unsavedPreviewType = z.enum(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']);
const sendPreview = (reply: FastifyReply, pdf: Buffer) => reply.header('cache-control', 'no-store').header('content-disposition', 'inline; filename=preview.pdf')
  .header('content-security-policy', "default-src 'none'; frame-ancestors 'self'").type('application/pdf').send(pdf);

const attachmentSchema = z.object({
  ticket_id: idField,
  message_id: optionalIdField.optional(),
  note_id: optionalIdField.optional(),
  filename: z.string().trim().min(1).max(255).refine(
    name => !/[<>:"/\\|?*\x00-\x1F]/.test(name),
    'Ungültiger Dateiname'
  ),
  mime_type: z.string().trim().min(1).max(255),
  size_bytes: z.number().int().nonnegative().max(15 * 1024 * 1024),
  data_b64: z.string().min(1)
});

// Von anderen Routen (z.B. tickets.ts) genutzt, um Benachrichtigungen anzulegen -- Inhalt wird
// genauso verschlüsselt wie jedes andere Pflichtfeld (docs §6.8 "Benachrichtigungstexte").
export async function createNotification(
  app: FastifyInstance,
  deps: ExtrasRouteDeps,
  params: { recipientUserId: string | null; recipientUsername?: string | undefined; type: string; ticketId?: string | null; ticketNumber?: string | null;
    message: LocalizedText; actorUserId?: string | null }
): Promise<void> {
  await notifyUser({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, params, app.log);
}

export function registerExtrasV2Routes(app: FastifyInstance, deps: ExtrasRouteDeps): void {
  async function hasAdminPermission(session: { uid: string; role: string }, key: 'canManageRequests' | 'canViewLogs'): Promise<boolean> {
    if (session.role === 'superadmin') return true;
    if (session.role !== 'admin') return false;
    const row = await app.db.selectFrom('users').select('permissions_json').where('id', '=', session.uid).executeTakeFirst();
    let permissions: Record<string, unknown> = {};
    try { permissions = row?.permissions_json ? JSON.parse(row.permissions_json) : {}; } catch { permissions = {}; }
    return permissions[key] === true;
  }

  // --- Benachrichtigungen ---

  // GET /api/v2/notifications - Eigene Benachrichtigungen
  app.get('/api/v2/notifications', async (req, reply) => {
    try {
      const session = requireSession(req);
      const rows = await app.db.selectFrom('notifications')
        .selectAll()
        .where('recipient_user_id', '=', session.uid)
        .where(session.client === 'mobile' ? 'mobile_enabled' : 'web_enabled', '=', true)
        .orderBy('created_at', 'desc')
        .limit(100)
        .execute();
      const dek = await ensureDek(app.db, deps.keyProvider, 'notifications.message');
      const notifications = rows.map(row => ({
        ...row,
        message: row.message
          ? fieldCipher.decryptField(row.message, dek, {
              installationId: deps.env.INSTALLATION_ID,
              tableName: 'notifications',
              recordId: row.id,
              fieldName: 'message'
            })
          : null
      }));
      return reply.send({ notifications });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/notifications - nur Admin: gezielt Benachrichtigungen an bestimmte Konten
  // anlegen (z.B. Statusänderung, Vertretungswechsel). Kein offener Endpunkt für beliebige
  // Benutzer, sonst könnte sich jede Person beliebige Benachrichtigungen unterschieben.
  app.post('/api/v2/notifications', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const parsed = createNotificationSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const ticket = parsed.data.ticket_id
        ? await app.db.selectFrom('tickets').select('ticket_number').where('id', '=', parsed.data.ticket_id).executeTakeFirst()
        : null;
      // Security-Audit R-30: Hinweise zu einem Ticket nur, wenn die absendende Person es sehen darf --
      // und nur an Konten, die es ebenfalls sehen duerfen.
      let recipientIds = parsed.data.recipient_user_ids;
      if (parsed.data.ticket_id) {
        if (!ticket || !(await canAccessTicket(app.db, session, parsed.data.ticket_id))) return reply.code(404).send({ error: 'not_found' });
        recipientIds = await recipientsWithAccess(app.db, parsed.data.ticket_id, recipientIds);
        if (!recipientIds.length) return reply.code(201).send({ success: true });
      }
      const recipients = await app.db.selectFrom('users').select(['id', 'username'])
        .where('id', 'in', recipientIds).execute();

      for (const r of recipients) {
        if (r.id === session.uid) continue;
        await createNotification(app, deps, {
          recipientUserId: r.id,
          recipientUsername: r.username,
          type: parsed.data.type,
          ticketId: parsed.data.ticket_id ?? null,
          ticketNumber: ticket?.ticket_number ?? null,
          message: parsed.data.message,
          actorUserId: session.uid
        });
      }
      return reply.code(201).send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/notifications/:id/read - Als gelesen markieren
  app.post('/api/v2/notifications/:id/read', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      // Nur eigene Benachrichtigungen markieren (IDOR-Schutz)
      await app.db.updateTable('notifications')
        .set({ is_read: true })
        .where('id', '=', id)
        .where('recipient_user_id', '=', session.uid)
        .execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/notifications/read-all
  app.post('/api/v2/notifications/read-all', async (req, reply) => {
    try {
      const session = requireSession(req);
      await app.db.updateTable('notifications')
        .set({ is_read: true })
        .where('recipient_user_id', '=', session.uid)
        .execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // DELETE /api/v2/notifications/:id - nur eigene (IDOR-Schutz über recipient_user_id)
  app.delete('/api/v2/notifications/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      await app.db.deleteFrom('notifications')
        .where('id', '=', id)
        .where('recipient_user_id', '=', session.uid)
        .execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // DELETE /api/v2/notifications - alle eigenen löschen
  app.delete('/api/v2/notifications', async (req, reply) => {
    try {
      const session = requireSession(req);
      await app.db.deleteFrom('notifications')
        .where('recipient_user_id', '=', session.uid)
        .execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Konto-Anfragen ---

  // POST /api/v2/account-requests - Neue Anfrage (ohne Login). Eigenes, engeres Limit, da
  // öffentlich und unauthentifiziert erreichbar (Spam/Enumeration-Eindämmung).
  app.post('/api/v2/account-requests', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
    const parsed = accountRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    // Unauthentifiziert erreichbar: das Rate-Limit allein begrenzt nur pro Quelle, nicht die
    // Gesamtmenge -- ohne Obergrenze liesse sich die Tabelle aus vielen Netzen beliebig fuellen.
    const pending = await app.db.selectFrom('account_requests')
      .select(eb => eb.fn.countAll<number>().as('n')).where('status', '=', 'pending').executeTakeFirst();
    if (Number(pending?.n) >= MAX_PENDING_ACCOUNT_REQUESTS) return reply.code(429).send({ error: 'too_many_pending_requests' });
    const id = randomUUID();
    const nameDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.name');
    const emailDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.email');
    const ctx = (fieldName: string) => ({
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'account_requests',
      recordId: id,
      fieldName
    });
    // Security-Audit N10-Rest: company/reason sind Freitextfelder (koennen personenbezogene
    // Angaben enthalten) und werden jetzt genauso verschluesselt wie name/email.
    const companyDek = parsed.data.company ? await ensureDek(app.db, deps.keyProvider, 'account_requests.company') : null;
    const reasonDek = parsed.data.reason ? await ensureDek(app.db, deps.keyProvider, 'account_requests.reason') : null;
    await app.db.insertInto('account_requests').values({
      id,
      name: fieldCipher.encryptField(parsed.data.name, nameDek, ctx('name')),
      email: fieldCipher.encryptField(parsed.data.email, emailDek, ctx('email')),
      company: companyDek ? fieldCipher.encryptField(parsed.data.company!, companyDek, ctx('company')) : null,
      reason: reasonDek ? fieldCipher.encryptField(parsed.data.reason!, reasonDek, ctx('reason')) : null,
      status: 'pending',
      installation_id: deps.env.INSTALLATION_ID
    }).execute();
    return reply.code(201).send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/account-requests - Alle Anfragen (nur Admin)
  app.get('/api/v2/account-requests', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageRequests'))) return reply.code(403).send({ error: 'forbidden' });
      const rows = await app.db.selectFrom('account_requests')
        .selectAll().orderBy('created_at', 'desc').execute();
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.name');
      const emailDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.email');
      const companyDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.company');
      const reasonDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.reason');
      const requests = rows.map(row => {
        const ctx = (fieldName: string) => ({
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'account_requests',
          recordId: row.id,
          fieldName
        });
        return {
          ...row,
          name: fieldCipher.decryptField(row.name, nameDek, ctx('name')),
          email: fieldCipher.decryptField(row.email, emailDek, ctx('email')),
          // Security-Audit N10-Rest: tolerant, weil bestehende Anfragen aus der Zeit vor Migration
          // 0039 erst durch db/reencryptLegacy.ts nachverschluesselt werden (siehe R-2-Timing).
          company: row.company ? fieldCipher.decryptField(row.company, companyDek, ctx('company')) : null,
          reason: row.reason ? fieldCipher.decryptField(row.reason, reasonDek, ctx('reason')) : null
        };
      });
      return reply.send({ requests });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/account-requests/:id - Anfrage annehmen/ablehnen (nur Admin)
  app.patch('/api/v2/account-requests/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageRequests'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = z.object({ status: z.enum(['approved', 'rejected']) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      await app.db.updateTable('account_requests')
        .set({ status: parsed.data.status, reviewed_by_user_id: session.uid, updated_at: mysqlTimestamp() })
        .where('id', '=', id).execute();

      // "Konto genehmigt"-Automail (Systemeinstellungen > Benachrichtigungen) -- gab es bisher
      // serverseitig gar nicht, nur die lokale Version vom 07.10.2026 hatte dafuer einen
      // (dort client-seitig wirkungslosen) Schalter. Best-effort wie alle anderen Mails hier.
      if (parsed.data.status === 'approved') {
        const settingsRow = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
        const config = settingsRow?.config_json ? JSON.parse(settingsRow.config_json) : {};
        if (config.notifConfig?.accountApproved) {
          const request = await app.db.selectFrom('account_requests').selectAll().where('id', '=', id).executeTakeFirst();
          if (request) {
            const nameDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.name');
            const emailDek = await ensureDek(app.db, deps.keyProvider, 'account_requests.email');
            const ctx = (fieldName: string) => ({
              installationId: deps.env.INSTALLATION_ID,
              tableName: 'account_requests',
              recordId: request.id,
              fieldName
            });
            const email = fieldCipher.decryptField(request.email, emailDek, ctx('email'));
            const name = fieldCipher.decryptField(request.name, nameDek, ctx('name'));
            await sendMailSafe(
              { db: app.db, env: deps.env, keyProvider: deps.keyProvider },
              email,
              // Die Person hat noch keine Spracheinstellung: Betreff und Text in beiden Sprachen.
              'Dein Konto wurde freigeschaltet / Your account has been activated',
              bothLanguages(bilingual(`Hallo ${name},\n\ndein Konto wurde freigeschaltet. Du kannst dich jetzt anmelden.`,
                `Hello ${name},\n\nyour account has been activated. You can sign in now.`))
            );
          }
        }
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Datei-Anhänge ---

  const attachmentCtx = (fieldName: string, recordId: string) => ({
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'attachments',
    recordId,
    fieldName
  });

  // GET /api/v2/attachments/:id - Anhang abrufen (Auth erforderlich + Ticket-Prüfung)
  app.get('/api/v2/attachments/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const attachment = await app.db.selectFrom('attachments').selectAll().where('id', '=', id).executeTakeFirst();
      if (!attachment) return reply.code(404).send({ error: 'not_found' });

      // IDOR, fail-closed: Ticketzugriff wie bei den Ticketrouten (domain/ticketAccess.ts); ohne
      // zugehoeriges Ticket nur die hochladende Person; interne Notizen nur Admins.
      if (!(await canReadAttachment(app.db, session, attachment))) return reply.code(403).send({ error: 'forbidden' });

      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'attachments.filename');
      const dataDek = await ensureDek(app.db, deps.keyProvider, 'attachments.data');
      const filename = fieldCipher.decryptField(attachment.filename, filenameDek, attachmentCtx('filename', attachment.id));
      const chunked = !!await app.db.selectFrom('file_uploads').select('id').where('id', '=', id).where('completed', '=', true).executeTakeFirst();
      const data_b64 = chunked ? null : fieldCipher.decryptField(attachment.data_b64, dataDek, attachmentCtx('data', attachment.id));

      return reply.send({ attachment: { ...attachment, filename, data_b64, chunked } });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/attachments - Anhang hochladen
  app.delete('/api/v2/attachments/:id', async (req, reply) => {
    try {
      const actor = requireAdmin(req);
      const { id } = req.params as { id: string };
      const attachment = await app.db.selectFrom('attachments').select(['id', 'ticket_id', 'uploaded_by_user_id']).where('id', '=', id).executeTakeFirst();
      if (!attachment) return reply.code(404).send({ error: 'not_found' });
      if (attachment.uploaded_by_user_id !== actor.uid) return reply.code(403).send({ error: 'forbidden' });
      req.auditDetail = { ticketId: attachment.ticket_id };
      await app.db.deleteFrom('attachments').where('id', '=', id).where('uploaded_by_user_id', '=', actor.uid).execute();
      await app.db.deleteFrom('file_uploads').where('id', '=', id).execute();
      discardOfficePreview(id);
      return reply.send({ success: true });
    } catch (error) { return routeError(app, reply, error); }
  });

  app.get('/api/v2/attachments/:id/preview', async (req, reply) => {
    try {
      const actor = requireSession(req);
      const { id } = req.params as { id: string };
      const attachment = await app.db.selectFrom('attachments').selectAll().where('id', '=', id).executeTakeFirst();
      if (!attachment || !attachment.ticket_id) return reply.code(404).send({ error: 'not_found' });
      if (!(await canReadAttachment(app.db, actor, attachment))) return reply.code(403).send({ error: 'forbidden' });
      if (attachment.size_bytes > 15 * 1024 * 1024) return reply.code(413).send({ error: 'preview_too_large' });
      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'attachments.filename');
      const dataDek = await ensureDek(app.db, deps.keyProvider, 'attachments.data');
      const filename = fieldCipher.decryptField(attachment.filename, filenameDek, attachmentCtx('filename', id));
      const supported = /\.(pdf|xlsx|xls|ods|docx|doc|odt|pptx|ppt|odp)$/i.test(filename);
      if (!supported) return reply.code(415).send({ error: 'unsupported_preview' });
      if (!/\.pdf$/i.test(filename) && !deps.env.OFFICE_SOCKET) return reply.code(503).send({ error: 'preview_not_configured' });
      // Grosse Uploads liegen in Teilstuecken; data_b64 enthaelt dann nur das Verzeichnis (Security-Audit I-7).
      const upload = await app.db.selectFrom('file_uploads').select('size_bytes').where('id', '=', id).where('completed', '=', true).executeTakeFirst();
      let original: Buffer;
      if (upload) {
        if (!Number.isSafeInteger(upload.size_bytes) || upload.size_bytes > 15 * 1024 * 1024) return reply.code(413).send({ error: 'preview_too_large' });
        const parts: Buffer[] = [];
        for await (const part of uploadContent(app.db, deps, id, upload.size_bytes)) parts.push(part);
        original = Buffer.concat(parts);
      } else original = Buffer.from(fieldCipher.decryptField(attachment.data_b64, dataDek, attachmentCtx('data', id)), 'base64');
      let pdf: Buffer;
      try { pdf = /\.pdf$/i.test(filename) ? original : await convertOfficePreview(id, filename, original, deps.env.OFFICE_SOCKET!); }
      catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        return reply.code(status || 503).send({ error: status ? (error as { message: string }).message : 'preview_unavailable' });
      }
      return sendPreview(reply, pdf);
    } catch (error) { return routeError(app, reply, error); }
  });

  // POST /api/v2/previews/office?type=docx - Office-Datei ansehen, bevor sie gespeichert ist (Ticketformular, Chat)
  // oder wenn sie an keinem Ticket haengt (Wissensdatenbank). Dieselben Pruefungen wie beim Hochladen; gespeichert wird nichts.
  app.register(async scoped => {
    scoped.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scoped.post('/api/v2/previews/office', {
      bodyLimit: 15 * 1024 * 1024,
      onRequest: async (req, reply) => { try { requireSession(req); } catch (error) { return routeError(app, reply, error); } },
      config: { rateLimit: { max: 20, timeWindow: '10 minutes' } }
    }, async (req, reply) => {
      try {
        requireSession(req);
        const type = unsavedPreviewType.safeParse((req.query as { type?: unknown }).type);
        if (!type.success || !Buffer.isBuffer(req.body)) return reply.code(415).send({ error: 'unsupported_preview' });
        if (!deps.env.OFFICE_SOCKET) return reply.code(503).send({ error: 'preview_not_configured' });
        const file = await validateUploadedFile({ filename: `document.${type.data}`, declaredMimeType: 'application/octet-stream', data: req.body });
        await scanIfConfigured(deps.env, file.buffer);
        let pdf: Buffer;
        try { pdf = await convertUnsavedOffice(type.data, file.buffer, deps.env.OFFICE_SOCKET); }
        catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          return reply.code(status || 503).send({ error: status ? (error as { message: string }).message : 'preview_unavailable' });
        }
        return sendPreview(reply, pdf);
      } catch (error) { return routeError(app, reply, error); }
    });
  });

  // bodyLimit höher als der globale 2MB-Standard (N2 im Security-Audit): Anhänge bis 15MB
  // kommen base64-kodiert im JSON-Body (~33% Overhead) plus Metadaten.
  // Security-Audit R-52: Hoechstens so viele dieser grossen Anfragen gleichzeitig -- 60 parallele Uploads a 21 MB
  // haetten sonst mehrere Gigabyte belegt. Wie beim Teilstueck-Upload: je Konto einer, insgesamt wenige.
  const ATTACHMENT_PARALLEL = 3;
  const uploading = new Set<string>();
  app.post('/api/v2/attachments', {
    bodyLimit: 21 * 1024 * 1024,
    // Security-Audit R-52: Anmeldung pruefen, BEVOR Fastify bis zu 21 MB Inhalt liest und auswertet.
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      let session: SessionContext;
      try { session = requireSession(req); } catch (error) { return routeError(app, reply, error); }
      if (uploading.has(session.uid) || uploading.size >= ATTACHMENT_PARALLEL) {
        return reply.header('retry-after', '3').code(429).send({ error: 'upload_busy' });
      }
      uploading.add(session.uid);
      // onResponse laeuft auch bei Abbruch und Fehler -- der Platz wird in jedem Fall wieder frei.
      reply.raw.once('close', () => uploading.delete(session.uid));
    }
  }, async (req, reply) => {
    try {
      const session = requireSession(req);
      const parsed = attachmentSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });

      // IDOR-Schutz: nur anhängen, wer das Ticket sehen darf (fehlte bisher komplett --
      // jede angemeldete Person hätte Dateien an ein beliebiges fremdes Ticket hängen können).
      const ticket = await app.db.selectFrom('tickets').select(['id', 'created_by_user_id']).where('id', '=', parsed.data.ticket_id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'ticket_not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!(await canAccessTicket(app.db, session, ticket.id))) return reply.code(403).send({ error: 'forbidden' });
      // message_id/note_id muessen zum selben Ticket gehoeren; interne Notizen sind Admins vorbehalten.
      if (parsed.data.note_id && !isAdmin) return reply.code(403).send({ error: 'forbidden' });
      if (parsed.data.message_id) {
        const message = await app.db.selectFrom('ticket_messages').select('id')
          .where('id', '=', parsed.data.message_id).where('ticket_id', '=', ticket.id).executeTakeFirst();
        if (!message) return reply.code(400).send({ error: 'invalid_message_id' });
      }
      if (parsed.data.note_id) {
        const note = await app.db.selectFrom('ticket_notes').select('id')
          .where('id', '=', parsed.data.note_id).where('ticket_id', '=', ticket.id).executeTakeFirst();
        if (!note) return reply.code(400).send({ error: 'invalid_note_id' });
      }

      // Zero-Trust-Validierung: Dateiname, Erweiterung, Magic Bytes, Skript-Inhalte und echter MIME-Typ
      const validated = await validateUploadedFile({
        filename: parsed.data.filename,
        declaredMimeType: parsed.data.mime_type,
        dataB64: parsed.data.data_b64,
        maxSizeBytes: 15 * 1024 * 1024
      });

      // Virenscan (B7, optional -- siehe domain/antivirus.ts), erst NACH der günstigeren
      // Magic-Byte-/Inhaltsprüfung oben.
      await scanIfConfigured(deps.env, validated.buffer);

      const id = randomUUID();
      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'attachments.filename');
      const dataDek = await ensureDek(app.db, deps.keyProvider, 'attachments.data');
      // Security-Audit R-52: Tagesquote (200 MB in 24 Stunden, B7) und Einfuegen in einer Transaktion mit gesperrter
      // Benutzerzeile. Vorher sahen gleichzeitige Anfragen alle denselben alten Stand und kamen gemeinsam durch.
      const quotaExceeded = await app.db.transaction().execute(async trx => {
        await trx.selectFrom('users').select('id').where('id', '=', session.uid).forUpdate().executeTakeFirstOrThrow();
        const used = await trx.selectFrom('attachments')
          .select(eb => eb.fn.sum<number>('size_bytes').as('total'))
          .where('uploaded_by_user_id', '=', session.uid)
          .where('created_at', '>=', new Date(Date.now() - 86400000)).executeTakeFirst();
        if (Number(used?.total ?? 0) + validated.sizeBytes > 200 * 1024 * 1024) return true;
        await trx.insertInto('attachments').values({
          id,
          ticket_id: parsed.data.ticket_id,
          message_id: parsed.data.message_id ?? null,
          note_id: parsed.data.note_id ?? null,
          uploaded_by_user_id: session.uid,
          uploaded_by_username: session.username,
          filename: fieldCipher.encryptField(validated.safeFilename, filenameDek, attachmentCtx('filename', id)),
          mime_type: validated.mimeType,
          size_bytes: validated.sizeBytes,
          // Gespeichert wird genau das Gepruefte, nicht der Text aus der Anfrage.
          data_b64: fieldCipher.encryptField(validated.buffer.toString('base64'), dataDek, attachmentCtx('data', id))
        }).execute();
        return false;
      });
      if (quotaExceeded) return reply.code(429).send({ error: 'upload_quota_exceeded' });

      return reply.code(201).send({ id, filename: validated.safeFilename, size_bytes: validated.sizeBytes, mime_type: validated.mimeType });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Globales Audit-Log ---
  // GET /api/v2/audit-log (nur Admin)
  app.get('/api/v2/audit-log', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canViewLogs'))) return reply.code(403).send({ error: 'forbidden' });
      // Seitenweise statt fest 500 Eintraege: der Cursor (before + beforeId) ist eindeutig, auch wenn
      // mehrere Eintraege in derselben Sekunde entstanden sind.
      const timestamp = z.string().max(40).refine(value => Number.isFinite(Date.parse(value)), 'invalid_timestamp');
      const parsed = z.object({
        limit: z.coerce.number().int().min(1).max(2000).default(500),
        before: timestamp.optional(), beforeId: z.string().max(36).optional(),
        from: timestamp.optional(), to: timestamp.optional()
      }).safeParse(req.query);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
      const { limit, before, beforeId, from, to } = parsed.data;
      let query = app.db.selectFrom('global_audit_log').selectAll();
      if (from) query = query.where('created_at', '>=', new Date(from));
      if (to) query = query.where('created_at', '<=', new Date(to));
      if (before) {
        const cursor = new Date(before);
        query = beforeId
          ? query.where(eb => eb.or([eb('created_at', '<', cursor), eb.and([eb('created_at', '=', cursor), eb('id', '<', beforeId)])]))
          : query.where('created_at', '<', cursor);
      }
      const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(limit + 1).execute();
      return reply.send({ log: rows.slice(0, limit), hasMore: rows.length > limit });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Gespeicherte Listenansichten ---
  // Eigene Ansichten + von anderen geteilte (is_shared) -- keine Verschlüsselung nötig, enthält
  // nur Filterwerte (Status/Priorität/Kategorie/...), keine personenbezogenen Freitexte.

  app.get('/api/v2/list-views', async (req, reply) => {
    try {
      const session = requireSession(req);
      const rows = await app.db.selectFrom('list_views')
        .selectAll()
        .where((eb) => eb.or([eb('owner_user_id', '=', session.uid), eb('is_shared', '=', true)]))
        .orderBy('created_at', 'asc').execute();
      const views = rows.map(row => ({ ...row, filters: JSON.parse(row.filters_json) }));
      return reply.send({ views });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  const createListViewSchema = z.object({
    name: z.string().trim().min(1).max(128),
    // Nur Filterwerte; Aufbau und Groesse begrenzt, weil geteilte Ansichten an alle gehen.
    filters: z.record(z.string().max(64), z.unknown()).refine(value => JSON.stringify(value).length <= 10_000, 'filters_too_large'),
    is_shared: z.boolean().default(false)
  });

  app.post('/api/v2/list-views', async (req, reply) => {
    try {
      const session = requireSession(req);
      const parsed = createListViewSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const id = randomUUID();
      await app.db.insertInto('list_views').values({
        id, name: parsed.data.name, owner_user_id: session.uid,
        filters_json: JSON.stringify(parsed.data.filters), is_shared: parsed.data.is_shared
      }).execute();
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // DELETE /api/v2/list-views/:id - nur die eigene Person (Besitzer) oder Admin
  app.delete('/api/v2/list-views/:id', async (req, reply) => {
    try {
      const session = requireSession(req);
      const { id } = req.params as { id: string };
      const view = await app.db.selectFrom('list_views').select('owner_user_id').where('id', '=', id).executeTakeFirst();
      if (!view) return reply.code(404).send({ error: 'not_found' });
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      if (!isAdmin && view.owner_user_id !== session.uid) return reply.code(403).send({ error: 'forbidden' });
      await app.db.deleteFrom('list_views').where('id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

}
