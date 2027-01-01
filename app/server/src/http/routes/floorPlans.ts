/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Raumplan der Geraeteverwaltung (domain/floorPlans.ts). Lesen: alle Admin-Konten bei eingeschaltetem Modul.
// Plan, Grundriss und Raeume einzeichnen: Recht "Geraete-Grundeinstellungen". Geraete platzieren und dabei einem
// anderen Raum zuordnen: Recht "Geraete bearbeiten" -- der Standortwechsel laeuft ueber updateDevice (Pruefungen,
// Verlauf), die Lage im Plan selbst erscheint nicht im Verlauf.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { iconMissing } from '../../domain/assetIcons.js';
import { descendantIds } from '../../domain/devices.js';
import {
  areaOf, areaSchema, clampArea, DEFAULT_PLAN, MAX_PLAN_ITEMS, PLAN_IMAGE_MAX_BYTES, placementSchema, planImageMime, planItemSchema, planItemUpdateSchema,
  planSizeSchema
} from '../../domain/floorPlans.js';
import { mysqlTimestamp } from '../../db/date.js';
import { routeError } from './routeError.js';
import { assetAccess, auditAsset, loadDeviceConfig } from './assets/shared.js';
import { deviceWriter } from './assets/devices.js';
import type { TicketsRouteDeps } from './tickets/shared.js';

const imageSchema = z.object({
  data: z.string().max(Math.ceil(PLAN_IMAGE_MAX_BYTES * 4 / 3) + 8),
  width: z.number().int().min(1).max(20_000),
  height: z.number().int().min(1).max(20_000)
}).strict();
const num = (value: unknown) => value === null || value === undefined ? null : Number(value);
const ITEM_MIN = 4;
const presentItem = (item: { id: string; kind: string; label: string | null; icon: string | null; x: unknown; y: unknown; w: unknown; h: unknown; rotation: number }) => ({
  id: item.id, kind: item.kind, label: item.label, icon: item.icon, rotation: Number(item.rotation) || 0,
  rect: { x: Number(item.x), y: Number(item.y), w: Number(item.w), h: Number(item.h) }
});

export function registerFloorPlanRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  const writer = deviceWriter(app, deps);
  const loadLocation = (id: string) => app.db.selectFrom('locations')
    .select(['id', 'name', 'kind', 'parent_id', 'archived', 'plan_width', 'plan_height']).where('id', '=', id).executeTakeFirst();

  app.get('/api/v2/floor-plans/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const location = await loadLocation(id);
      if (!location) return reply.code(404).send({ error: 'not_found' });
      const tree = await app.db.selectFrom('locations').select(['id', 'parent_id']).execute();
      const subtree = descendantIds(tree, id);
      const parents = new Map(tree.map(node => [node.id, node.parent_id]));
      const [areas, devices, members, image, items] = await Promise.all([
        app.db.selectFrom('locations').select(['id', 'name', 'kind', 'code', 'archived', 'plan_x', 'plan_y', 'plan_w', 'plan_h', 'plan_width'])
          .where('parent_id', '=', id).orderBy('name', 'asc').execute(),
        app.db.selectFrom('devices').leftJoin('asset_categories', 'asset_categories.id', 'devices.category_id')
          .select(['devices.id', 'devices.inventory_number', 'devices.name', 'devices.category_id', 'devices.status', 'devices.asset_condition',
            'devices.assigned_user_id', 'devices.location_id', 'devices.location_detail', 'devices.plan_x', 'devices.plan_y', 'devices.icon as device_icon', 'asset_categories.icon'])
          .where('devices.archived_at', 'is', null).where('devices.location_id', 'in', subtree).orderBy('devices.inventory_number', 'asc').limit(3000).execute(),
        app.db.selectFrom('user_locations').select(['user_id', 'location_id']).where('location_id', 'in', subtree).execute(),
        app.db.selectFrom('location_plan_images').select(['updated_at']).where('location_id', '=', id).executeTakeFirst(),
        app.db.selectFrom('location_plan_items').select(['id', 'kind', 'label', 'icon', 'x', 'y', 'w', 'h', 'rotation']).where('location_id', '=', id)
          .orderBy('created_at', 'asc').limit(MAX_PLAN_ITEMS).execute()
      ]);
      return reply.send({
        location: { id: location.id, name: location.name, kind: location.kind, parent_id: location.parent_id },
        plan: location.plan_width === null ? null : { width: location.plan_width, height: location.plan_height ?? DEFAULT_PLAN.height,
          image: image ? new Date(image.updated_at).getTime() : null },
        areas: areas.filter(area => !area.archived).map(area => ({
          id: area.id, name: area.name, kind: area.kind, code: area.code, has_plan: area.plan_width !== null,
          rect: area.plan_x === null || area.plan_w === null ? null : { x: num(area.plan_x), y: num(area.plan_y), w: num(area.plan_w), h: num(area.plan_h) }
        })),
        devices: devices.map(device => ({
          id: device.id, inventory_number: device.inventory_number, name: device.name, category_id: device.category_id, icon: device.device_icon ?? device.icon ?? 'box',
          status: device.status, asset_condition: device.asset_condition, assigned_user_id: device.assigned_user_id, location_id: device.location_id,
          location_detail: device.location_detail, area_id: device.location_id ? areaOf(device.location_id, id, parents) : null,
          plan_x: num(device.plan_x), plan_y: num(device.plan_y)
        })),
        items: items.map(presentItem),
        members: members.map(member => ({ user_id: member.user_id, location_id: member.location_id, area_id: areaOf(member.location_id, id, parents) })),
        can: { edit: access.can.edit, settings: access.can.settings }
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Plan anlegen bzw. Groesse aendern (Plan-Einheiten; beim Hochladen eines Grundrisses kommt das Seitenverhaeltnis mit).
  app.put('/api/v2/floor-plans/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const parsed = planSizeSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const location = await loadLocation(id);
      if (!location) return reply.code(404).send({ error: 'not_found' });
      await app.db.updateTable('locations').set({ plan_width: parsed.data.width, plan_height: parsed.data.height }).where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'location.plan_updated', 'location', id, { name: location.name, width: parsed.data.width, height: parsed.data.height });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/floor-plans/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const location = await loadLocation(id);
      if (!location) return reply.code(404).send({ error: 'not_found' });
      await app.db.updateTable('locations').set({ plan_width: null, plan_height: null }).where('id', '=', id).execute();
      await app.db.updateTable('locations').set({ plan_x: null, plan_y: null, plan_w: null, plan_h: null }).where('parent_id', '=', id).execute();
      await app.db.deleteFrom('location_plan_images').where('location_id', '=', id).execute();
      await app.db.deleteFrom('location_plan_items').where('location_id', '=', id).execute();
      await auditAsset(app.db, access.session, 'location.plan_removed', 'location', id, { name: location.name });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Raum (direkter Unterstandort) einzeichnen, verschieben, Groesse aendern oder aus dem Plan nehmen.
  app.put('/api/v2/floor-plans/:id/areas/:areaId', async (req, reply) => {
    try {
      await assetAccess(app, req, 'settings');
      const { id, areaId } = req.params as { id: string; areaId: string };
      const parsed = areaSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const [plan, area] = await Promise.all([loadLocation(id), loadLocation(areaId)]);
      if (!plan || !area || area.parent_id !== id) return reply.code(404).send({ error: 'not_found' });
      if (plan.plan_width === null) return reply.code(409).send({ error: 'plan_missing' });
      const rect = 'remove' in parsed.data ? null
        : clampArea(parsed.data, { width: plan.plan_width, height: plan.plan_height ?? DEFAULT_PLAN.height });
      await app.db.updateTable('locations').set(rect ? { plan_x: rect.x, plan_y: rect.y, plan_w: rect.w, plan_h: rect.h }
        : { plan_x: null, plan_y: null, plan_w: null, plan_h: null }).where('id', '=', areaId).execute();
      return reply.send({ rect });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Moebel und Ausstattung: anlegen, verschieben, drehen, beschriften, entfernen (Recht "Geraete-Grundeinstellungen").
  app.post('/api/v2/floor-plans/:id/items', async (req, reply) => {
    try {
      await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const parsed = planItemSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const plan = await loadLocation(id);
      if (!plan) return reply.code(404).send({ error: 'not_found' });
      if (plan.plan_width === null) return reply.code(409).send({ error: 'plan_missing' });
      if (await iconMissing(app.db, parsed.data.icon)) return reply.code(400).send({ error: 'invalid_icon' });
      const count = await app.db.selectFrom('location_plan_items').select(eb => eb.fn.countAll<number>().as('n')).where('location_id', '=', id).executeTakeFirst();
      if (Number(count?.n ?? 0) >= MAX_PLAN_ITEMS) return reply.code(409).send({ error: 'too_many_items' });
      const rect = clampArea(parsed.data, { width: plan.plan_width, height: plan.plan_height ?? DEFAULT_PLAN.height }, ITEM_MIN);
      const item = { id: randomUUID(), location_id: id, kind: parsed.data.kind, label: parsed.data.label || null, icon: parsed.data.icon || null,
        ...rect, rotation: parsed.data.rotation ?? 0 };
      await app.db.insertInto('location_plan_items').values(item).execute();
      return reply.send(presentItem(item));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.put('/api/v2/floor-plans/:id/items/:itemId', async (req, reply) => {
    try {
      await assetAccess(app, req, 'settings');
      const { id, itemId } = req.params as { id: string; itemId: string };
      const parsed = planItemUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const [plan, item] = await Promise.all([loadLocation(id),
        app.db.selectFrom('location_plan_items').select(['id', 'kind', 'label', 'icon', 'x', 'y', 'w', 'h', 'rotation']).where('id', '=', itemId).where('location_id', '=', id).executeTakeFirst()]);
      if (!plan || !item || plan.plan_width === null) return reply.code(404).send({ error: 'not_found' });
      if (await iconMissing(app.db, parsed.data.icon)) return reply.code(400).send({ error: 'invalid_icon' });
      const current = presentItem(item);
      const rect = clampArea({ x: parsed.data.x ?? current.rect.x, y: parsed.data.y ?? current.rect.y, w: parsed.data.w ?? current.rect.w, h: parsed.data.h ?? current.rect.h },
        { width: plan.plan_width, height: plan.plan_height ?? DEFAULT_PLAN.height }, ITEM_MIN);
      const next = {
        kind: parsed.data.kind ?? current.kind,
        label: parsed.data.label !== undefined ? parsed.data.label || null : current.label,
        icon: parsed.data.icon !== undefined ? parsed.data.icon || null : current.icon,
        rotation: parsed.data.rotation ?? current.rotation,
        ...rect
      };
      await app.db.updateTable('location_plan_items').set(next).where('id', '=', itemId).execute();
      return reply.send(presentItem({ id: itemId, ...next }));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/floor-plans/:id/items/:itemId', async (req, reply) => {
    try {
      await assetAccess(app, req, 'settings');
      const { id, itemId } = req.params as { id: string; itemId: string };
      const removed = await app.db.deleteFrom('location_plan_items').where('id', '=', itemId).where('location_id', '=', id).executeTakeFirst();
      if (!Number(removed.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Grundriss hochladen (Base64 im JSON). Die Signatur entscheidet ueber den Typ, nicht der Dateiname.
  app.put('/api/v2/floor-plans/:id/image', { bodyLimit: Math.ceil(PLAN_IMAGE_MAX_BYTES * 4 / 3) + 4096 }, async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const parsed = imageSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const location = await loadLocation(id);
      if (!location) return reply.code(404).send({ error: 'not_found' });
      const data = Buffer.from(parsed.data.data, 'base64');
      if (!data.length || data.length > PLAN_IMAGE_MAX_BYTES) return reply.code(413).send({ error: 'file_too_large' });
      const mime = planImageMime(data.subarray(0, 16));
      if (!mime) return reply.code(415).send({ error: 'invalid_image' });
      // Plan im Seitenverhaeltnis des Grundrisses (laengere Seite 1200 Einheiten), sofern noch keiner besteht.
      const ratio = parsed.data.height / parsed.data.width;
      const size = location.plan_width !== null ? null : ratio >= 1
        ? { plan_width: Math.max(100, Math.round(1200 / ratio)), plan_height: 1200 } : { plan_width: 1200, plan_height: Math.max(100, Math.round(1200 * ratio)) };
      await app.db.transaction().execute(async trx => {
        await trx.deleteFrom('location_plan_images').where('location_id', '=', id).execute();
        await trx.insertInto('location_plan_images').values({ location_id: id, mime_type: mime, data, updated_at: mysqlTimestamp() }).execute();
        if (size) await trx.updateTable('locations').set(size).where('id', '=', id).execute();
      });
      await auditAsset(app.db, access.session, 'location.plan_image_uploaded', 'location', id, { name: location.name, size: data.length });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/floor-plans/:id/image', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      const removed = await app.db.deleteFrom('location_plan_images').where('location_id', '=', id).executeTakeFirst();
      if (Number(removed.numDeletedRows)) await auditAsset(app.db, access.session, 'location.plan_image_removed', 'location', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/floor-plans/:id/image', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const row = await app.db.selectFrom('location_plan_images').select(['mime_type', 'data']).where('location_id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      return reply.header('content-type', row.mime_type).header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=3600')
        .header('content-security-policy', "default-src 'none'").send(row.data);
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Geraet im Plan absetzen: neuer Standort (falls anderer Raum) und Lage innerhalb dessen Flaeche.
  app.put('/api/v2/devices/:id/placement', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const { id } = req.params as { id: string };
      const parsed = placementSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const device = await app.db.selectFrom('devices').select(['id', 'location_id', 'archived_at']).where('id', '=', id).executeTakeFirst();
      if (!device || device.archived_at) return reply.code(404).send({ error: 'not_found' });
      if (device.location_id !== parsed.data.location_id) {
        const result = await writer.updateDevice(access, await loadDeviceConfig(app.db), id, { location_id: parsed.data.location_id });
        if (!result.ok) return reply.code(result.status).send({ error: result.error });
      }
      await app.db.updateTable('devices').set({ plan_x: parsed.data.plan_x, plan_y: parsed.data.plan_y }).where('id', '=', id).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
