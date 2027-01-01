/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Etiketten: Vorlagen (JSON, versioniert), QR-Matrizen fuer Vorschau/Druck und das Druckprotokoll.
// Die Vorlage beschreibt Groesse in Millimetern und Elemente (Text, Platzhalter, QR, Barcode, Bild, Form, Linie);
// gezeichnet und gedruckt wird im Browser, damit Vorschau und Ausdruck dieselbe Darstellung nutzen.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { singleLine } from '../../../domain/inputFields.js';
import { routeError } from '../routeError.js';
import { requireAdmin } from '../session.js';
import { assetAccess, auditAsset } from './shared.js';

export const LABEL_KINDS = ['asset', 'inspection', 'location', 'storage', 'shipping'] as const;
const MAX_DESIGN_BYTES = 600_000;

const elementSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.enum(['text', 'qr', 'barcode', 'image', 'rect', 'ellipse', 'line']),
  x: z.number().min(-500).max(1000), y: z.number().min(-500).max(1000),
  w: z.number().min(0).max(1000), h: z.number().min(0).max(1000),
  rotation: z.number().min(-360).max(360).optional(),
  locked: z.boolean().optional(), hidden: z.boolean().optional(), group: z.string().max(40).nullable().optional(),
  name: z.string().max(80).optional()
}).catchall(z.unknown());
const designSchema = z.object({
  version: z.literal(1),
  width: z.number().min(5).max(300),
  height: z.number().min(5).max(300),
  background: z.string().max(32).optional(),
  grid: z.number().min(0.25).max(20).optional(),
  elements: z.array(elementSchema).max(300)
}).catchall(z.unknown());
const templateSchema = z.object({
  name: singleLine(128).min(1),
  kind: z.enum(LABEL_KINDS),
  design: designSchema,
  is_default: z.boolean().optional()
}).strict();
const templateUpdateSchema = templateSchema.partial().extend({ archived: z.boolean().optional() }).strict();
const qrSchema = z.object({
  texts: z.array(z.string().min(1).max(1000)).min(1).max(500),
  ecc: z.enum(['L', 'M', 'Q', 'H']).default('M')
}).strict();
const printSchema = z.object({
  template_id: z.string().trim().min(1).max(36),
  target_type: z.enum(['device', 'location', 'free']),
  item_ids: z.array(z.string().trim().min(1).max(36)).max(2000),
  copies: z.number().int().min(1).max(50).default(1),
  output: z.enum(['print', 'pdf', 'zpl', 'epl', 'tspl'])
}).strict();

function designJson(design: unknown): string | null {
  const json = JSON.stringify(design);
  return Buffer.byteLength(json, 'utf8') > MAX_DESIGN_BYTES ? null : json;
}

export function registerLabelRoutes(app: FastifyInstance): void {
  const present = (row: { id: string; name: string; kind: string; design_json: string; version: number; is_default: boolean | number; archived: boolean | number;
    updated_by_username: string | null; updated_at: Date | string }) => {
    let design: unknown = null;
    try { design = JSON.parse(row.design_json); } catch { design = null; }
    return { id: row.id, name: row.name, kind: row.kind, design, version: row.version, is_default: !!row.is_default, archived: !!row.archived,
      updated_by: row.updated_by_username, updated_at: row.updated_at };
  };
  const clearDefault = (kind: string, exceptId: string) =>
    app.db.updateTable('label_templates').set({ is_default: false }).where('kind', '=', kind).where('id', '!=', exceptId).execute();

  app.get('/api/v2/label-templates', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const rows = await app.db.selectFrom('label_templates').selectAll().orderBy('kind', 'asc').orderBy('name', 'asc').execute();
      return reply.send({ templates: rows.map(present) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/label-templates/:id/versions', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const versions = await app.db.selectFrom('label_template_versions').select(['version', 'created_by_username', 'created_at'])
        .where('template_id', '=', id).orderBy('version', 'desc').limit(100).execute();
      return reply.send({ versions });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/label-templates', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'labels');
      const parsed = templateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const json = designJson(parsed.data.design);
      if (!json) return reply.code(413).send({ error: 'design_too_large' });
      const id = randomUUID();
      await app.db.transaction().execute(async trx => {
        await trx.insertInto('label_templates').values({
          id, name: parsed.data.name, kind: parsed.data.kind, design_json: json, version: 1, is_default: !!parsed.data.is_default,
          updated_by_username: access.session.username
        }).execute();
        await trx.insertInto('label_template_versions').values({ id: randomUUID(), template_id: id, version: 1, design_json: json, created_by_username: access.session.username }).execute();
      });
      if (parsed.data.is_default) await clearDefault(parsed.data.kind, id);
      await auditAsset(app.db, access.session, 'label_template.created', 'label_template', id, { name: parsed.data.name, kind: parsed.data.kind });
      return reply.code(201).send({ id, version: 1 });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Jede Aenderung am Entwurf ergibt eine neue Version; aeltere Versionen bleiben abrufbar und lassen sich wiederherstellen.
  app.patch('/api/v2/label-templates/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'labels');
      const { id } = req.params as { id: string };
      const parsed = templateUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const current = await app.db.selectFrom('label_templates').select(['id', 'kind', 'version', 'design_json']).where('id', '=', id).executeTakeFirst();
      if (!current) return reply.code(404).send({ error: 'not_found' });
      const updates: Record<string, unknown> = { updated_by_username: access.session.username };
      for (const key of ['name', 'kind', 'is_default', 'archived'] as const) if (parsed.data[key] !== undefined) updates[key] = parsed.data[key];
      let version = current.version;
      let json: string | null = null;
      if (parsed.data.design !== undefined) {
        json = designJson(parsed.data.design);
        if (!json) return reply.code(413).send({ error: 'design_too_large' });
        if (json !== current.design_json) {
          version += 1;
          updates.design_json = json;
          updates.version = version;
        }
      }
      await app.db.transaction().execute(async trx => {
        await trx.updateTable('label_templates').set(updates).where('id', '=', id).execute();
        if (version !== current.version && json) {
          await trx.insertInto('label_template_versions').values({ id: randomUUID(), template_id: id, version, design_json: json, created_by_username: access.session.username }).execute();
        }
      });
      if (parsed.data.is_default) await clearDefault(String(parsed.data.kind ?? current.kind), id);
      const { design_json: _design, updated_by_username: _user, ...detail } = updates;
      await auditAsset(app.db, access.session, 'label_template.updated', 'label_template', id, { ...detail, version });
      return reply.send({ success: true, version });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/label-templates/:id/restore', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'labels');
      const { id } = req.params as { id: string };
      const parsed = z.object({ version: z.number().int().min(1) }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const [current, old] = await Promise.all([
        app.db.selectFrom('label_templates').select(['id', 'version']).where('id', '=', id).executeTakeFirst(),
        app.db.selectFrom('label_template_versions').select('design_json').where('template_id', '=', id).where('version', '=', parsed.data.version).executeTakeFirst()
      ]);
      if (!current || !old) return reply.code(404).send({ error: 'not_found' });
      const version = current.version + 1;
      await app.db.transaction().execute(async trx => {
        await trx.updateTable('label_templates').set({ design_json: old.design_json, version, updated_by_username: access.session.username }).where('id', '=', id).execute();
        await trx.insertInto('label_template_versions').values({ id: randomUUID(), template_id: id, version, design_json: old.design_json, created_by_username: access.session.username }).execute();
      });
      await auditAsset(app.db, access.session, 'label_template.restored', 'label_template', id, { from: parsed.data.version, version });
      return reply.send({ success: true, version });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/label-templates/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'labels');
      const { id } = req.params as { id: string };
      await app.db.updateTable('asset_categories').set({ label_template_id: null }).where('label_template_id', '=', id).execute();
      const deleted = await app.db.deleteFrom('label_templates').where('id', '=', id).executeTakeFirst();
      if (!Number(deleted.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, access.session, 'label_template.deleted', 'label_template', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // QR-Matrizen (je Zeile eine Folge aus 0/1). Der Browser zeichnet daraus Vektorgrafik fuer Vorschau, PDF und ZPL-Vorschau.
  app.post('/api/v2/labels/qr', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const parsed = qrSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const codes = parsed.data.texts.map(text => {
        try {
          const matrix = QRCode.create(text, { errorCorrectionLevel: parsed.data.ecc }).modules;
          let bits = '';
          for (let i = 0; i < matrix.size * matrix.size; i += 1) bits += matrix.data[i] ? '1' : '0';
          return { size: matrix.size, bits };
        } catch {
          return null;
        }
      });
      return reply.send({ codes });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Seitengroesse fuer den Etikettendruck. Die Inhaltsrichtlinie erlaubt nur Stylesheets vom eigenen Server; die
  // Groesse je Etikett (bzw. A4 fuer Boegen) kommt deshalb als kleines Stylesheet von hier.
  app.get('/api/v2/labels/page.css', async (req, reply) => {
    try {
      requireAdmin(req);
      const query = req.query as { w?: string; h?: string };
      const size = (value: unknown, fallback: number) => { const n = Number(value); return Number.isFinite(n) ? Math.min(1000, Math.max(5, Math.round(n * 100) / 100)) : fallback; };
      const w = size(query.w, 210); const h = size(query.h, 297);
      const css = `@page { size: ${w}mm ${h}mm; margin: 0; }\n`
        + 'html, body { margin: 0 !important; padding: 0 !important; background: #fff; }\n'
        + `.label-page { width: ${w}mm; height: ${h}mm; overflow: hidden; line-height: 0; page-break-after: always; break-after: page; }\n`
        + '.label-page:last-child { page-break-after: auto; break-after: auto; }\n.label-page > svg { display: block; }\n';
      return reply.type('text/css; charset=utf-8').header('cache-control', 'private, max-age=3600').send(css);
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Druckprotokoll: welche Vorlage (mit Version) fuer welche Geraete oder Orte ausgegeben wurde.
  app.post('/api/v2/labels/print-jobs', async (req, reply) => {
    try {
      const access = await assetAccess(app, req);
      const parsed = printSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const template = await app.db.selectFrom('label_templates').select(['id', 'name', 'version']).where('id', '=', parsed.data.template_id).executeTakeFirst();
      if (!template) return reply.code(404).send({ error: 'not_found' });
      const id = randomUUID();
      const count = Math.max(1, parsed.data.item_ids.length) * parsed.data.copies;
      await app.db.insertInto('label_print_jobs').values({
        id, template_id: template.id, template_name: template.name, template_version: template.version, target_type: parsed.data.target_type,
        item_count: count, output: parsed.data.output, items_json: JSON.stringify(parsed.data.item_ids),
        printed_by_user_id: access.session.uid, printed_by_username: access.session.username
      }).execute();
      if (parsed.data.target_type === 'device') {
        for (const deviceId of parsed.data.item_ids.slice(0, 200)) {
          await auditAsset(app.db, access.session, 'device.label_printed', 'device', deviceId, { template: template.name, version: template.version, output: parsed.data.output });
        }
      }
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/labels/print-jobs', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const jobs = await app.db.selectFrom('label_print_jobs').select(['id', 'template_id', 'template_name', 'template_version', 'target_type', 'item_count',
        'output', 'items_json', 'printed_by_username', 'created_at']).orderBy('created_at', 'desc').limit(200).execute();
      return reply.send({ jobs: jobs.map(job => {
        let items: string[] = [];
        try { items = job.items_json ? JSON.parse(job.items_json) : []; } catch { items = []; }
        const { items_json: _items, ...rest } = job;
        return { ...rest, item_ids: items };
      }) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
