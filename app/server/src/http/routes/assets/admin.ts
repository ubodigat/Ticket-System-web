/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung > Administration: Kategorien mit eigenen Feldern und die Organisationsstruktur
// (Unternehmen > Abteilung > Team). Physische Standorte sind davon getrennt (routes/locations.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { fieldListSchema, fieldsFromJson, ORG_UNIT_KINDS, treeParentProblem } from '../../../domain/devices.js';
import { singleLine } from '../../../domain/inputFields.js';
import { routeError } from '../routeError.js';
import { assetAccess, auditAsset, isDuplicate, optionalText } from './shared.js';

const categorySchema = z.object({
  name: singleLine(128).min(1),
  icon: z.string().trim().regex(/^[a-z0-9-]{1,40}$/, 'invalid_icon').optional(),
  inventory_prefix: z.string().trim().max(16).regex(/^[A-Za-z0-9_./-]*$/, 'invalid_prefix').nullable().optional(),
  fields: fieldListSchema.optional(),
  label_template_id: z.string().trim().min(1).max(36).nullable().optional(),
  sort_order: z.number().int().min(0).max(10_000).optional()
}).strict();
const categoryUpdateSchema = categorySchema.partial().extend({ archived: z.boolean().optional() }).strict();

const orgUnitSchema = z.object({
  name: singleLine(128).min(1),
  parent_id: z.string().trim().min(1).max(36).nullable().optional(),
  kind: z.enum(ORG_UNIT_KINDS).optional(),
  cost_center: optionalText(64)
}).strict();
const orgUnitUpdateSchema = orgUnitSchema.partial().extend({ archived: z.boolean().optional() }).strict();

export function registerAssetAdminRoutes(app: FastifyInstance): void {
  const templateExists = async (id: string) => !!(await app.db.selectFrom('label_templates').select('id').where('id', '=', id).executeTakeFirst());

  // Kategorien sehen alle mit Zugriff auf das Inventar (Formular, Filter); aendern nur "Geraeteverwaltung einrichten".
  app.get('/api/v2/asset-categories', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const [rows, counts] = await Promise.all([
        app.db.selectFrom('asset_categories').selectAll().orderBy('sort_order', 'asc').orderBy('name', 'asc').execute(),
        app.db.selectFrom('devices').select(eb => ['category_id', eb.fn.countAll<number>().as('n')]).where('archived_at', 'is', null).groupBy('category_id').execute()
      ]);
      const count = new Map(counts.map(row => [row.category_id, Number(row.n)]));
      return reply.send({ categories: rows.map(row => ({
        id: row.id, name: row.name, icon: row.icon, inventory_prefix: row.inventory_prefix, fields: fieldsFromJson(row.fields_json),
        label_template_id: row.label_template_id, sort_order: row.sort_order, archived: !!row.archived, device_count: count.get(row.id) ?? 0
      })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/asset-categories', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const parsed = categorySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', fields: parsed.error.flatten().fieldErrors });
      if (parsed.data.label_template_id && !(await templateExists(parsed.data.label_template_id))) return reply.code(400).send({ error: 'invalid_template' });
      const id = randomUUID();
      try {
        await app.db.insertInto('asset_categories').values({
          id, name: parsed.data.name, icon: parsed.data.icon ?? 'box', inventory_prefix: parsed.data.inventory_prefix || null,
          fields_json: JSON.stringify(parsed.data.fields ?? []), label_template_id: parsed.data.label_template_id || null, sort_order: parsed.data.sort_order ?? 0
        }).execute();
      } catch (e) {
        if (isDuplicate(e)) return reply.code(409).send({ error: 'category_exists' });
        throw e;
      }
      await auditAsset(app.db, access.session, 'asset_category.created', 'asset_category', id, { name: parsed.data.name, fields: (parsed.data.fields ?? []).length });
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Ein entferntes Feld loescht keine gespeicherten Werte: kommt es wieder, sind die Werte wieder sichtbar.
  app.patch('/api/v2/asset-categories/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const parsed = categoryUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', fields: parsed.error.flatten().fieldErrors });
      const before = await app.db.selectFrom('asset_categories').select(['id', 'fields_json']).where('id', '=', id).executeTakeFirst();
      if (!before) return reply.code(404).send({ error: 'not_found' });
      if (parsed.data.label_template_id && !(await templateExists(parsed.data.label_template_id))) return reply.code(400).send({ error: 'invalid_template' });
      const updates: Record<string, unknown> = {};
      for (const key of ['name', 'icon', 'sort_order', 'archived'] as const) if (parsed.data[key] !== undefined) updates[key] = parsed.data[key];
      if (parsed.data.inventory_prefix !== undefined) updates.inventory_prefix = parsed.data.inventory_prefix || null;
      if (parsed.data.label_template_id !== undefined) updates.label_template_id = parsed.data.label_template_id || null;
      if (parsed.data.fields !== undefined) updates.fields_json = JSON.stringify(parsed.data.fields);
      if (!Object.keys(updates).length) return reply.send({ success: true });
      try {
        await app.db.updateTable('asset_categories').set(updates).where('id', '=', id).execute();
      } catch (e) {
        if (isDuplicate(e)) return reply.code(409).send({ error: 'category_exists' });
        throw e;
      }
      const detail: Record<string, unknown> = { ...updates };
      if (parsed.data.fields !== undefined) {
        const oldKeys = fieldsFromJson(before.fields_json).map(field => field.key);
        const newKeys = parsed.data.fields.map(field => field.key);
        delete detail.fields_json;
        detail.fields_added = newKeys.filter(key => !oldKeys.includes(key));
        detail.fields_removed = oldKeys.filter(key => !newKeys.includes(key));
      }
      await auditAsset(app.db, access.session, 'asset_category.updated', 'asset_category', id, detail);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/asset-categories/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      if (await app.db.selectFrom('devices').select('id').where('category_id', '=', id).limit(1).executeTakeFirst()) {
        return reply.code(409).send({ error: 'category_in_use' });
      }
      const deleted = await app.db.deleteFrom('asset_categories').where('id', '=', id).executeTakeFirst();
      if (!Number(deleted.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, access.session, 'asset_category.deleted', 'asset_category', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Organisationseinheiten (Mandant/Unternehmen, Abteilung, Team) mit Kostenstelle.
  app.get('/api/v2/org-units', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const [rows, counts] = await Promise.all([
        app.db.selectFrom('org_units').selectAll().orderBy('name', 'asc').execute(),
        app.db.selectFrom('devices').select(eb => ['org_unit_id', eb.fn.countAll<number>().as('n')]).where('archived_at', 'is', null).groupBy('org_unit_id').execute()
      ]);
      const count = new Map(counts.map(row => [row.org_unit_id, Number(row.n)]));
      return reply.send({ org_units: rows.map(row => ({
        id: row.id, parent_id: row.parent_id, name: row.name, kind: row.kind, cost_center: row.cost_center, archived: !!row.archived,
        device_count: count.get(row.id) ?? 0
      })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  const orgTree = () => app.db.selectFrom('org_units').select(['id', 'parent_id']).execute();
  const orgNameTaken = async (name: string, parentId: string | null, exceptId: string | null) =>
    !!(await app.db.selectFrom('org_units').select('id').where('name', '=', name)
      .$if(parentId === null, qb => qb.where('parent_id', 'is', null)).$if(parentId !== null, qb => qb.where('parent_id', '=', parentId as string))
      .$if(exceptId !== null, qb => qb.where('id', '!=', exceptId as string)).executeTakeFirst());

  app.post('/api/v2/org-units', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const parsed = orgUnitSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const parentId = parsed.data.parent_id || null;
      const problem = treeParentProblem(await orgTree(), null, parentId);
      if (problem) return reply.code(400).send({ error: problem });
      if (await orgNameTaken(parsed.data.name, parentId, null)) return reply.code(409).send({ error: 'org_unit_exists' });
      const id = randomUUID();
      try {
        await app.db.insertInto('org_units').values({
          id, name: parsed.data.name, parent_id: parentId, kind: parsed.data.kind ?? (parentId ? 'department' : 'company'), cost_center: parsed.data.cost_center || null
        }).execute();
      } catch (e) {
        if (isDuplicate(e)) return reply.code(409).send({ error: 'org_unit_exists' });
        throw e;
      }
      await auditAsset(app.db, access.session, 'org_unit.created', 'org_unit', id, { name: parsed.data.name });
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/org-units/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const parsed = orgUnitUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const current = await app.db.selectFrom('org_units').select(['id', 'name', 'parent_id']).where('id', '=', id).executeTakeFirst();
      if (!current) return reply.code(404).send({ error: 'not_found' });
      const updates: Record<string, unknown> = {};
      if (parsed.data.name !== undefined) updates.name = parsed.data.name;
      if (parsed.data.kind !== undefined) updates.kind = parsed.data.kind;
      if (parsed.data.archived !== undefined) updates.archived = parsed.data.archived;
      if (parsed.data.cost_center !== undefined) updates.cost_center = parsed.data.cost_center || null;
      if (parsed.data.parent_id !== undefined) {
        const problem = treeParentProblem(await orgTree(), id, parsed.data.parent_id || null);
        if (problem) return reply.code(400).send({ error: problem });
        updates.parent_id = parsed.data.parent_id || null;
      }
      if (updates.name !== undefined || updates.parent_id !== undefined) {
        const parentId = updates.parent_id !== undefined ? updates.parent_id as string | null : current.parent_id;
        if (await orgNameTaken(String(updates.name ?? current.name), parentId, id)) return reply.code(409).send({ error: 'org_unit_exists' });
      }
      if (!Object.keys(updates).length) return reply.send({ success: true });
      await app.db.updateTable('org_units').set(updates).where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'org_unit.updated', 'org_unit', id, updates);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/org-units/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const [device, child] = await Promise.all([
        app.db.selectFrom('devices').select('id').where('org_unit_id', '=', id).limit(1).executeTakeFirst(),
        app.db.selectFrom('org_units').select('id').where('parent_id', '=', id).limit(1).executeTakeFirst()
      ]);
      if (child) return reply.code(409).send({ error: 'org_unit_has_children' });
      if (device) return reply.code(409).send({ error: 'org_unit_in_use' });
      const deleted = await app.db.deleteFrom('org_units').where('id', '=', id).executeTakeFirst();
      if (!Number(deleted.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, access.session, 'org_unit.deleted', 'org_unit', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Aktivitaetsprotokoll der Asset-Verwaltung (alle Eintraege zu Geraeten, Kategorien, Inventuren, Wartung, Vertraegen, Etiketten).
  app.get('/api/v2/assets/activity', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const query = req.query as { offset?: string; type?: string };
      const offset = Math.max(0, Math.min(100_000, Number(query.offset) || 0));
      const types = ['device', 'devices', 'asset_category', 'org_unit', 'location', 'inventory_audit', 'maintenance_plan', 'maintenance_record', 'contract', 'label_template', 'label_print'];
      const wanted = query.type && types.includes(query.type) ? [query.type] : types;
      const rows = await app.db.selectFrom('global_audit_log').select(['id', 'actor_username', 'action', 'target_type', 'target_id', 'detail_json', 'created_at'])
        .where('target_type', 'in', wanted).orderBy('created_at', 'desc').limit(101).offset(offset).execute();
      const deviceIds = [...new Set(rows.filter(row => row.target_type === 'device' && row.target_id).map(row => row.target_id as string))];
      const names = deviceIds.length ? await app.db.selectFrom('devices').select(['id', 'inventory_number', 'name']).where('id', 'in', deviceIds).execute() : [];
      const byId = new Map(names.map(row => [row.id, `${row.inventory_number} · ${row.name}`]));
      return reply.send({
        entries: rows.slice(0, 100).map(row => {
          let detail: unknown = null;
          try { detail = row.detail_json ? JSON.parse(row.detail_json) : null; } catch { detail = null; }
          return { id: row.id, actor: row.actor_username, action: row.action, target_type: row.target_type, target_id: row.target_id,
            target_label: row.target_id ? byId.get(row.target_id) ?? null : null, detail, created_at: row.created_at };
        }),
        more: rows.length > 100
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
