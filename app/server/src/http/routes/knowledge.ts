/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// V2 Wissensdatenbank & Textbausteine - Inhalte serverseitig AES-256-GCM-verschlüsselt,
// genau wie Ticket-Titel/-Beschreibung (siehe tickets.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { optionalIdField } from '../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { parsePermissions } from '../../domain/adminPermissions.js';
import { requireSession, requireAdmin } from './session.js';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { routeError } from './routeError.js';
import { mysqlTimestamp } from '../../db/date.js';
import { validateUploadedFile } from '../../domain/fileValidation.js';
import { scanIfConfigured } from '../../domain/antivirus.js';
import { sanitizeServerHtml } from '../../domain/sanitizer.js';
import { canAccessTicket, loadTicketScope, scopeAllowsTicket } from '../../domain/ticketAccess.js';
import type { ResolvedDek } from '../../crypto/fieldCrypto.js';

const createKbAttachmentSchema = z.object({
  filename: z.string().trim().min(1).max(255).refine(
    name => !/[<>:"/\\|?*\x00-\x1F]/.test(name),
    'Ungültiger Dateiname'
  ),
  mime_type: z.string().trim().min(1).max(255),
  size_bytes: z.number().int().nonnegative().max(15 * 1024 * 1024),
  data_b64: z.string().min(1)
});

export interface KnowledgeRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

export const KB_MAX_CATEGORIES = 20;
const articleFields = z.object({
  title: z.string().trim().min(1).max(500),
  content: z.string().trim().min(1).max(200000),
  source_ticket_id: optionalIdField.nullable().optional(),
  // Mehrere Kategorien je Artikel; "category" (eine) bleibt fuer aeltere Aufrufer erlaubt.
  categories: z.array(z.string().trim().min(1).max(128)).max(KB_MAX_CATEGORIES).optional(),
  category: z.string().trim().min(1).max(128).nullable().optional()
});
const oneCategoryField = (value: { categories?: unknown; category?: unknown }) => value.categories === undefined || value.category === undefined;
const createArticleSchema = articleFields.refine(oneCategoryField, 'categories_or_category');
const updateArticleSchema = articleFields.partial().refine(oneCategoryField, 'categories_or_category');

// Gewuenschte Kategorien aus dem Body: undefined = unveraendert, sonst ohne Doppelte (Gross-/Kleinschreibung).
export function requestedKbCategories(data: { categories?: string[] | undefined; category?: string | null | undefined }): string[] | undefined {
  const list = data.categories ?? (data.category === undefined ? undefined : data.category ? [data.category] : []);
  if (!list) return undefined;
  const seen = new Set<string>();
  return list.filter(name => { const key = name.toLocaleLowerCase('de-DE'); if (seen.has(key)) return false; seen.add(key); return true; });
}
const kbCategorySchema = z.object({ name: z.string().trim().min(1).max(128) });

const createTextBlockSchema = z.object({
  title: z.string().trim().min(1).max(255),
  content: z.string().trim().min(1).max(50000)
});

function ctx(deps: KnowledgeRouteDeps, tableName: string, recordId: string, fieldName: string) {
  return { installationId: deps.env.INSTALLATION_ID, tableName, recordId, fieldName };
}

export function registerKnowledgeRoutes(app: FastifyInstance, deps: KnowledgeRouteDeps): void {
  async function hasPermission(session: { uid: string; role: string }, key: 'textBlocks' | 'kb', value?: string): Promise<boolean> {
    if (session.role === 'superadmin') return true;
    if (session.role !== 'admin') return false;
    const row = await app.db.selectFrom('users').select('permissions_json').where('id', '=', session.uid).executeTakeFirst();
    const permissions = parsePermissions(row?.permissions_json);
    if (key === 'kb') return value ? permissions.kb === value : permissions.kb === 'read' || permissions.kb === 'edit';
    return permissions[key] === true;
  }

  // Voller Name der erstellenden Person (verschluesselt gespeichert); null, falls nicht lesbar.
  function displayName(nameEnc: Buffer | null | undefined, userId: string | null, dek: ResolvedDek): string | null {
    if (!nameEnc || !userId) return null;
    try {
      return fieldCipher.decryptField(nameEnc, dek, ctx(deps, 'users', userId, 'name'));
    } catch {
      return null;
    }
  }

  // Erlaubte Kategorien: aktive Ticket-Kategorien plus eigene Wissensdatenbank-Kategorien.
  async function categoryExists(name: string): Promise<boolean> {
    const ticketCategory = await app.db.selectFrom('categories').select('id').where('name', '=', name).where('archived', '=', false).executeTakeFirst();
    if (ticketCategory) return true;
    return !!await app.db.selectFrom('kb_categories').select('id').where('name', '=', name).executeTakeFirst();
  }
  async function allCategoriesExist(names: string[]): Promise<boolean> {
    for (const name of names) if (!(await categoryExists(name))) return false;
    return true;
  }
  // Kategorien eines Artikels ersetzen; die erste steht zusaetzlich in kb_articles.category.
  async function saveArticleCategories(articleId: string, names: string[]) {
    await app.db.deleteFrom('kb_article_categories').where('article_id', '=', articleId).execute();
    for (const [position, category] of names.entries()) {
      await app.db.insertInto('kb_article_categories').values({ article_id: articleId, category, position }).execute();
    }
    await app.db.updateTable('kb_articles').set({ category: names[0] ?? null }).where('id', '=', articleId).execute();
  }

  // --- Wissensdatenbank ---

  // Wissensdatenbank ist rein intern: anfragende Personen (Rolle "user") haben keinen Zugriff.
  app.get('/api/v2/kb/articles', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const rows = await app.db.selectFrom('kb_articles').leftJoin('users', 'users.id', 'kb_articles.created_by_user_id')
        .selectAll('kb_articles').select(['users.username as created_by_username', 'users.name_enc as created_by_name_enc'])
        .orderBy('kb_articles.updated_at', 'desc').execute();
      const titleDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.title');
      const contentDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.content');
      const nameDek = await ensureDek(app.db, deps.keyProvider, 'users.name');
      // Security-Audit R-30: Anzahl verknuepfter Tickets und Quellticket nur aus sichtbaren Tickets.
      const scope = await loadTicketScope(app.db, session);
      const ticketColumns = ['tickets.id', 'tickets.created_by_user_id', 'tickets.assigned_to_user_id', 'tickets.assigned_group_id', 'tickets.category'] as const;
      const links = await app.db.selectFrom('ticket_kb_links').innerJoin('tickets', 'tickets.id', 'ticket_kb_links.ticket_id')
        .select(['ticket_kb_links.article_id', ...ticketColumns]).execute();
      const linkCounts = new Map<string, number>();
      for (const link of links) if (scopeAllowsTicket(scope, link)) linkCounts.set(link.article_id, (linkCounts.get(link.article_id) ?? 0) + 1);
      const sourceIds = [...new Set(rows.map(row => row.source_ticket_id).filter((value): value is string => !!value))];
      const visibleSources = new Set(sourceIds.length
        ? (await app.db.selectFrom('tickets').select([...ticketColumns]).where('tickets.id', 'in', sourceIds).execute()).filter(ticket => scopeAllowsTicket(scope, ticket)).map(ticket => ticket.id)
        : []);
      const categoryRows = await app.db.selectFrom('kb_article_categories').select(['article_id', 'category', 'position'])
        .orderBy('position', 'asc').execute();
      const categoriesByArticle = new Map<string, string[]>();
      for (const entry of categoryRows) categoriesByArticle.set(entry.article_id, [...(categoriesByArticle.get(entry.article_id) ?? []), entry.category]);
      const articles = rows.map(({ created_by_name_enc, ...row }) => ({
        ...row,
        // Aeltere Artikel ohne Zuordnungszeilen: die bisherige Einzelkategorie.
        categories: categoriesByArticle.get(row.id) ?? (row.category ? [row.category] : []),
        source_ticket_id: row.source_ticket_id && visibleSources.has(row.source_ticket_id) ? row.source_ticket_id : null,
        title: fieldCipher.decryptField(row.title, titleDek, ctx(deps, 'kb_articles', row.id, 'title')),
        content: fieldCipher.decryptField(row.content, contentDek, ctx(deps, 'kb_articles', row.id, 'content')),
        created_by_name: displayName(created_by_name_enc, row.created_by_user_id, nameDek) ?? row.created_by_username,
        linked_ticket_count: linkCounts.get(row.id) ?? 0
      }));
      return reply.send({ articles });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/kb/articles', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = createArticleSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const categories = requestedKbCategories(parsed.data) ?? [];
      if (!(await allCategoriesExist(categories))) return reply.code(400).send({ error: 'invalid_category' });
      // Quellticket nur, wenn die Person es sehen darf (Security-Audit R-30).
      if (parsed.data.source_ticket_id && !(await canAccessTicket(app.db, session, parsed.data.source_ticket_id))) return reply.code(400).send({ error: 'invalid_source_ticket' });

      // Security-Audit B9: Wissensdatenbank-Inhalte werden roh im Browser gerendert (innerHTML) --
      // ohne serverseitige Bereinigung könnte jedes Konto mit KB-Schreibrecht HTML platzieren,
      // das bei allen Leserinnen und Lesern ausgeführt wird (gefälschte Login-Formulare etc.).
      const cleanContent = sanitizeServerHtml(parsed.data.content);
      if (!cleanContent) return reply.code(400).send({ error: 'empty_content' });

      const id = randomUUID();
      const titleDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.title');
      const contentDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.content');
      await app.db.insertInto('kb_articles').values({
        id,
        title: fieldCipher.encryptField(parsed.data.title, titleDek, ctx(deps, 'kb_articles', id, 'title')),
        content: fieldCipher.encryptField(cleanContent, contentDek, ctx(deps, 'kb_articles', id, 'content')),
        source_ticket_id: parsed.data.source_ticket_id ?? null,
        category: categories[0] ?? null,
        created_by_user_id: session.uid
      }).execute();
      if (categories.length) await saveArticleCategories(id, categories);
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/kb/articles/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = updateArticleSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await app.db.selectFrom('kb_articles').select('id').where('id', '=', id).executeTakeFirst())) return reply.code(404).send({ error: 'not_found' });

      const updates: Record<string, unknown> = { updated_at: mysqlTimestamp() };
      const categories = requestedKbCategories(parsed.data);
      if (categories && !(await allCategoriesExist(categories))) return reply.code(400).send({ error: 'invalid_category' });
      if (parsed.data.title !== undefined) {
        const titleDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.title');
        updates.title = fieldCipher.encryptField(parsed.data.title, titleDek, ctx(deps, 'kb_articles', id, 'title'));
      }
      if (parsed.data.content !== undefined) {
        const cleanContent = sanitizeServerHtml(parsed.data.content);
        if (!cleanContent) return reply.code(400).send({ error: 'empty_content' });
        const contentDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.content');
        updates.content = fieldCipher.encryptField(cleanContent, contentDek, ctx(deps, 'kb_articles', id, 'content'));
      }
      await app.db.updateTable('kb_articles').set(updates).where('id', '=', id).execute();
      if (categories) await saveArticleCategories(id, categories);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/kb/articles/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      await app.db.deleteFrom('kb_articles').where('id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Wissensdatenbank-Loesungen einem Ticket zuordnen ---
  // Nur Admins mit Lesezugriff auf die Wissensdatenbank; archivierte Tickets bleiben unveraendert.

  async function linkableTicket(ticketId: string) {
    const ticket = await app.db.selectFrom('tickets').select(['id', 'archived_at']).where('id', '=', ticketId).executeTakeFirst();
    if (!ticket) throw { statusCode: 404, message: 'not_found' };
    return ticket;
  }

  app.get('/api/v2/tickets/:id/kb-links', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      await linkableTicket(id);
      const rows = await app.db.selectFrom('ticket_kb_links').innerJoin('kb_articles', 'kb_articles.id', 'ticket_kb_links.article_id')
        .select(['kb_articles.id', 'kb_articles.title', 'kb_articles.category', 'ticket_kb_links.created_at as linked_at'])
        .where('ticket_kb_links.ticket_id', '=', id).orderBy('ticket_kb_links.created_at', 'asc').execute();
      const titleDek = await ensureDek(app.db, deps.keyProvider, 'kb_articles.title');
      return reply.send({ links: rows.map(row => ({
        article_id: row.id, category: row.category, linked_at: row.linked_at,
        title: fieldCipher.decryptField(row.title, titleDek, ctx(deps, 'kb_articles', row.id, 'title'))
      })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/tickets/:id/kb-links', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = z.object({ article_id: z.string().trim().min(1).max(36) }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const ticket = await linkableTicket(id);
      if (ticket.archived_at) return reply.code(409).send({ error: 'ticket_archived' });
      const article = await app.db.selectFrom('kb_articles').select('id').where('id', '=', parsed.data.article_id).executeTakeFirst();
      if (!article) return reply.code(404).send({ error: 'article_not_found' });
      const existing = await app.db.selectFrom('ticket_kb_links').select('article_id')
        .where('ticket_id', '=', id).where('article_id', '=', article.id).executeTakeFirst();
      if (existing) return reply.send({ success: true, already: true });
      await app.db.insertInto('ticket_kb_links').values({ ticket_id: id, article_id: article.id, linked_by_user_id: session.uid }).execute();
      await app.db.insertInto('ticket_audit_log').values({
        id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
        action: 'kb_linked', field: 'kb_article', old_value: null, new_value: article.id
      }).execute();
      return reply.code(201).send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/tickets/:id/kb-links/:articleId', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const { id, articleId } = req.params as { id: string; articleId: string };
      const ticket = await linkableTicket(id);
      if (ticket.archived_at) return reply.code(409).send({ error: 'ticket_archived' });
      const result = await app.db.deleteFrom('ticket_kb_links').where('ticket_id', '=', id).where('article_id', '=', articleId).executeTakeFirst();
      if (Number(result.numDeletedRows) > 0) {
        await app.db.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
          action: 'kb_unlinked', field: 'kb_article', old_value: articleId, new_value: null
        }).execute();
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Tickets, denen ein Artikel zugeordnet ist (Nummer, Titel, Status) -- nur Tickets im eigenen Sichtbarkeitsbereich.
  app.get('/api/v2/kb/articles/:id/tickets', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const rows = await app.db.selectFrom('ticket_kb_links').innerJoin('tickets', 'tickets.id', 'ticket_kb_links.ticket_id')
        .select(['tickets.id', 'tickets.ticket_number', 'tickets.title', 'tickets.status', 'tickets.archived_at', 'tickets.created_by_user_id',
          'tickets.assigned_to_user_id', 'tickets.assigned_group_id', 'tickets.category', 'ticket_kb_links.created_at as linked_at'])
        .where('ticket_kb_links.article_id', '=', id).orderBy('ticket_kb_links.created_at', 'desc').limit(200).execute();
      const scope = await loadTicketScope(app.db, session);
      const tickets = rows.filter(t => scopeAllowsTicket(scope, t));
      const titleDek = await ensureDek(app.db, deps.keyProvider, 'tickets.title');
      const title = (row: { id: string; title: Buffer }) => {
        try { return fieldCipher.decryptField(row.title, titleDek, ctx(deps, 'tickets', row.id, 'title')); } catch { return ''; }
      };
      return reply.send({ tickets: tickets.map(t => ({ id: t.id, ticket_number: t.ticket_number, title: title(t), status: t.status, archived: !!t.archived_at, linked_at: t.linked_at })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Wissensdatenbank: Kategorien (Ticket-Kategorien + eigene) ---

  app.get('/api/v2/kb/categories', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const ticketCategories = await app.db.selectFrom('categories').select(['id', 'name']).where('archived', '=', false).orderBy('name', 'asc').execute();
      const kbCategories = await app.db.selectFrom('kb_categories').select(['id', 'name']).orderBy('name', 'asc').execute();
      const taken = new Set(ticketCategories.map(c => c.name.toLocaleLowerCase('de-DE')));
      return reply.send({ categories: [
        ...ticketCategories.map(c => ({ id: c.id, name: c.name, source: 'ticket' })),
        ...kbCategories.filter(c => !taken.has(c.name.toLocaleLowerCase('de-DE'))).map(c => ({ id: c.id, name: c.name, source: 'kb' }))
      ] });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/kb/categories', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = kbCategorySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (await categoryExists(parsed.data.name)) return reply.code(409).send({ error: 'category_exists' });
      const id = randomUUID();
      await app.db.insertInto('kb_categories').values({ id, name: parsed.data.name, created_by_user_id: session.uid }).execute();
      return reply.code(201).send({ id, name: parsed.data.name });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/kb/categories/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const category = await app.db.selectFrom('kb_categories').select('name').where('id', '=', id).executeTakeFirst();
      if (!category) return reply.code(404).send({ error: 'not_found' });
      // Artikel bleiben erhalten; sie verlieren nur diese Kategorie (ohne weitere: "ohne Kategorie").
      const affected = new Set([
        ...(await app.db.selectFrom('kb_article_categories').select('article_id').where('category', '=', category.name).execute()).map(row => row.article_id),
        ...(await app.db.selectFrom('kb_articles').select('id').where('category', '=', category.name).execute()).map(row => row.id)
      ]);
      await app.db.deleteFrom('kb_article_categories').where('category', '=', category.name).execute();
      for (const articleId of affected) {
        const remaining = await app.db.selectFrom('kb_article_categories').select('category').where('article_id', '=', articleId)
          .orderBy('position', 'asc').executeTakeFirst();
        await app.db.updateTable('kb_articles').set({ category: remaining?.category ?? null }).where('id', '=', articleId).execute();
      }
      await app.db.deleteFrom('kb_categories').where('id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Wissensdatenbank: Datei-Anhänge (gab es lokal am 07.10.2026 bereits, server-seitig
  // bisher komplett gefehlt) ---

  app.get('/api/v2/kb/articles/:id/attachments', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const rows = await app.db.selectFrom('kb_article_attachments')
        .select(['id', 'filename', 'mime_type', 'size_bytes', 'uploaded_by_username', 'created_at'])
        .where('kb_article_id', '=', id).orderBy('created_at', 'asc').execute();
      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'kb_article_attachments.filename');
      const attachments = rows.map(row => ({
        ...row,
        filename: fieldCipher.decryptField(row.filename, filenameDek, ctx(deps, 'kb_article_attachments', row.id, 'filename'))
      }));
      return reply.send({ attachments });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/kb/attachments/:attachmentId', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await hasPermission(session, 'kb'))) return reply.code(403).send({ error: 'forbidden' });
      const { attachmentId } = req.params as { attachmentId: string };
      const row = await app.db.selectFrom('kb_article_attachments').selectAll().where('id', '=', attachmentId).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'kb_article_attachments.filename');
      const dataDek = await ensureDek(app.db, deps.keyProvider, 'kb_article_attachments.data');
      const filename = fieldCipher.decryptField(row.filename, filenameDek, ctx(deps, 'kb_article_attachments', row.id, 'filename'));
      const chunked = !!await app.db.selectFrom('file_uploads').select('id').where('id', '=', row.id).where('completed', '=', true).executeTakeFirst();
      const data_b64 = chunked ? null : fieldCipher.decryptField(row.data_b64, dataDek, ctx(deps, 'kb_article_attachments', row.id, 'data'));
      return reply.send({ attachment: { ...row, filename, data_b64, chunked } });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // bodyLimit höher als der globale 2MB-Standard (N2 im Security-Audit): Anhänge bis 15MB
  // kommen base64-kodiert im JSON-Body (~33% Overhead) plus Metadaten.
  app.post('/api/v2/kb/articles/:id/attachments', { bodyLimit: 21 * 1024 * 1024 }, async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const article = await app.db.selectFrom('kb_articles').select('id').where('id', '=', id).executeTakeFirst();
      if (!article) return reply.code(404).send({ error: 'article_not_found' });
      const parsed = createKbAttachmentSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });

      const validated = await validateUploadedFile({
        filename: parsed.data.filename,
        declaredMimeType: parsed.data.mime_type,
        dataB64: parsed.data.data_b64,
        maxSizeBytes: 15 * 1024 * 1024
      });

      // Virenscan (B7, optional -- siehe domain/antivirus.ts).
      await scanIfConfigured(deps.env, validated.buffer);

      const attachmentId = randomUUID();
      const filenameDek = await ensureDek(app.db, deps.keyProvider, 'kb_article_attachments.filename');
      const dataDek = await ensureDek(app.db, deps.keyProvider, 'kb_article_attachments.data');
      await app.db.insertInto('kb_article_attachments').values({
        id: attachmentId,
        kb_article_id: id,
        uploaded_by_user_id: session.uid,
        uploaded_by_username: session.username,
        filename: fieldCipher.encryptField(validated.safeFilename, filenameDek, ctx(deps, 'kb_article_attachments', attachmentId, 'filename')),
        mime_type: validated.mimeType,
        size_bytes: validated.sizeBytes,
        data_b64: fieldCipher.encryptField(validated.buffer.toString('base64'), dataDek, ctx(deps, 'kb_article_attachments', attachmentId, 'data'))
      }).execute();
      return reply.code(201).send({ id: attachmentId, filename: validated.safeFilename, mime_type: validated.mimeType, size_bytes: validated.sizeBytes });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/kb/attachments/:attachmentId', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'kb', 'edit'))) return reply.code(403).send({ error: 'forbidden' });
      const { attachmentId } = req.params as { attachmentId: string };
      await app.db.deleteFrom('kb_article_attachments').where('id', '=', attachmentId).execute();
      await app.db.deleteFrom('file_uploads').where('id', '=', attachmentId).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Textbausteine ---

  app.get('/api/v2/text-blocks', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'textBlocks'))) return reply.code(403).send({ error: 'forbidden' });
      const rows = await app.db.selectFrom('text_blocks').selectAll().orderBy('title', 'asc').execute();
      const contentDek = await ensureDek(app.db, deps.keyProvider, 'text_blocks.content');
      const blocks = rows.map(row => ({
        ...row,
        content: fieldCipher.decryptField(row.content, contentDek, ctx(deps, 'text_blocks', row.id, 'content'))
      }));
      return reply.send({ blocks });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/text-blocks', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'textBlocks'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = createTextBlockSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const id = randomUUID();
      const contentDek = await ensureDek(app.db, deps.keyProvider, 'text_blocks.content');
      await app.db.insertInto('text_blocks').values({
        id,
        title: parsed.data.title,
        content: fieldCipher.encryptField(parsed.data.content, contentDek, ctx(deps, 'text_blocks', id, 'content')),
        created_by_user_id: session.uid
      }).execute();
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/text-blocks/:id', async (req, reply) => {
    try {
      const actor = requireAdmin(req);
      if (!(await hasPermission(actor, 'textBlocks'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = createTextBlockSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const existing = await app.db.selectFrom('text_blocks').select('id').where('id', '=', id).executeTakeFirst();
      if (!existing) return reply.code(404).send({ error: 'not_found' });
      const dek = await ensureDek(app.db, deps.keyProvider, 'text_blocks.content');
      await app.db.updateTable('text_blocks').set({ title: parsed.data.title,
        content: fieldCipher.encryptField(parsed.data.content, dek, ctx(deps, 'text_blocks', id, 'content')) }).where('id', '=', id).execute();
      return { success: true };
    } catch (error) { return routeError(app, reply, error); }
  });
  app.delete('/api/v2/text-blocks/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(session, 'textBlocks'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      await app.db.deleteFrom('text_blocks').where('id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
