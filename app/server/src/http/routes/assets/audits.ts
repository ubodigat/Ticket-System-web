/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Inventuren: Beim Anlegen wird festgehalten, welche Geraete (nach Ort und Kategorie) erwartet werden. Gescannt
// oder abgehakt wird danach Stueck fuer Stueck; am Ende stehen Gefunden, Fehlend und Unerwartet, und gefundene
// Standorte und Zustaende lassen sich auf Wunsch in den Bestand uebernehmen.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { ASSET_CONDITIONS, descendantIds, statusOf } from '../../../domain/devices.js';
import { singleLine } from '../../../domain/inputFields.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { routeError } from '../routeError.js';
import { assetAccess, auditAsset, findDeviceByCode, loadDeviceConfig, optionalText } from './shared.js';

const auditSchema = z.object({
  title: singleLine(160).min(1),
  location_id: z.string().trim().min(1).max(36).nullable().optional(),
  category_id: z.string().trim().min(1).max(36).nullable().optional()
}).strict();
const scanSchema = z.object({
  code: z.string().trim().min(1).max(500),
  location_id: z.string().trim().min(1).max(36).nullable().optional(),
  asset_condition: z.enum(ASSET_CONDITIONS).nullable().optional(),
  note: optionalText(500)
}).strict();
const itemSchema = z.object({
  found: z.boolean().optional(),
  found_location_id: z.string().trim().min(1).max(36).nullable().optional(),
  asset_condition: z.enum(ASSET_CONDITIONS).nullable().optional(),
  note: optionalText(500)
}).strict();
const closeSchema = z.object({
  apply_locations: z.boolean().default(false),
  apply_conditions: z.boolean().default(false),
  missing_status: z.string().trim().max(32).nullable().optional()
}).strict();

export function registerAuditRoutes(app: FastifyInstance): void {
  const loadAudit = (id: string) => app.db.selectFrom('inventory_audits').selectAll().where('id', '=', id).executeTakeFirst();
  const validLocation = async (id: string | null | undefined) => !id || !!(await app.db.selectFrom('locations').select('id').where('id', '=', id).executeTakeFirst());

  app.get('/api/v2/inventory-audits', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const audits = await app.db.selectFrom('inventory_audits').selectAll().orderBy('created_at', 'desc').limit(200).execute();
      const counts = audits.length ? await app.db.selectFrom('inventory_audit_items').select([
        'audit_id',
        eb => eb.fn.countAll<number>().as('total'),
        sql<number>`SUM(CASE WHEN expected = 1 THEN 1 ELSE 0 END)`.as('expected'),
        sql<number>`SUM(CASE WHEN expected = 1 AND found_at IS NOT NULL THEN 1 ELSE 0 END)`.as('found'),
        sql<number>`SUM(CASE WHEN expected = 0 THEN 1 ELSE 0 END)`.as('unexpected')
      ]).where('audit_id', 'in', audits.map(audit => audit.id)).groupBy('audit_id').execute() : [];
      const byId = new Map(counts.map(row => [row.audit_id, row]));
      return reply.send({ audits: audits.map(audit => {
        const count = byId.get(audit.id);
        const expected = Number(count?.expected ?? 0);
        const found = Number(count?.found ?? 0);
        return { ...audit, expected, found, missing: expected - found, unexpected: Number(count?.unexpected ?? 0) };
      }) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/inventory-audits', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'audits');
      const parsed = auditSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const locationId = parsed.data.location_id || null;
      const categoryId = parsed.data.category_id || null;
      if (!(await validLocation(locationId))) return reply.code(400).send({ error: 'invalid_location' });
      if (categoryId && !(await app.db.selectFrom('asset_categories').select('id').where('id', '=', categoryId).executeTakeFirst())) {
        return reply.code(400).send({ error: 'invalid_category' });
      }
      const scope = locationId ? descendantIds(await app.db.selectFrom('locations').select(['id', 'parent_id']).execute(), locationId) : null;
      const devices = await app.db.selectFrom('devices').select(['id', 'location_id']).where('archived_at', 'is', null)
        .$if(!!scope, qb => qb.where('location_id', 'in', scope as string[]))
        .$if(!!categoryId, qb => qb.where('category_id', '=', categoryId as string)).execute();
      const id = randomUUID();
      await app.db.transaction().execute(async trx => {
        await trx.insertInto('inventory_audits').values({
          id, title: parsed.data.title, location_id: locationId, category_id: categoryId,
          created_by_user_id: access.session.uid, created_by_username: access.session.username
        }).execute();
        for (let i = 0; i < devices.length; i += 500) {
          await trx.insertInto('inventory_audit_items').values(devices.slice(i, i + 500).map(device => ({
            id: randomUUID(), audit_id: id, device_id: device.id, expected: true, expected_location_id: device.location_id
          }))).execute();
        }
      });
      await auditAsset(app.db, access.session, 'inventory_audit.created', 'inventory_audit', id, { title: parsed.data.title, expected: devices.length });
      return reply.code(201).send({ id, expected: devices.length });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/inventory-audits/:id', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const audit = await loadAudit(id);
      if (!audit) return reply.code(404).send({ error: 'not_found' });
      const items = await app.db.selectFrom('inventory_audit_items').leftJoin('devices', 'devices.id', 'inventory_audit_items.device_id')
        .select(['inventory_audit_items.id', 'inventory_audit_items.device_id', 'inventory_audit_items.scanned_code', 'inventory_audit_items.expected',
          'inventory_audit_items.expected_location_id', 'inventory_audit_items.found_at', 'inventory_audit_items.found_by_username',
          'inventory_audit_items.found_location_id', 'inventory_audit_items.asset_condition', 'inventory_audit_items.note',
          'devices.inventory_number', 'devices.name', 'devices.serial_number', 'devices.status', 'devices.location_id as current_location_id'])
        .where('inventory_audit_items.audit_id', '=', id).orderBy('devices.inventory_number', 'asc').execute();
      return reply.send({ audit, items: items.map(item => ({ ...item, expected: !!item.expected })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Scan (Kamera, Handscanner oder Eingabe): erwartete Geraete werden als gefunden markiert; alles andere kommt als
  // "unerwartet" in die Liste - auch Codes, die zu keinem Geraet gehoeren.
  app.post('/api/v2/inventory-audits/:id/scan', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'audits');
      const { id } = req.params as { id: string };
      const parsed = scanSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const audit = await loadAudit(id);
      if (!audit) return reply.code(404).send({ error: 'not_found' });
      if (audit.status !== 'open') return reply.code(409).send({ error: 'audit_closed' });
      if (!(await validLocation(parsed.data.location_id))) return reply.code(400).send({ error: 'invalid_location' });
      const device = await findDeviceByCode(app.db, parsed.data.code);
      const found = {
        found_at: mysqlTimestamp(new Date()), found_by_username: access.session.username,
        found_location_id: parsed.data.location_id ?? null,
        ...(parsed.data.asset_condition !== undefined ? { asset_condition: parsed.data.asset_condition } : {}),
        ...(parsed.data.note !== undefined ? { note: parsed.data.note || null } : {})
      };
      if (device) {
        const item = await app.db.selectFrom('inventory_audit_items').select(['id', 'expected', 'found_at']).where('audit_id', '=', id).where('device_id', '=', device.id).executeTakeFirst();
        if (item) {
          await app.db.updateTable('inventory_audit_items').set(found).where('id', '=', item.id).execute();
          return reply.send({ result: item.found_at ? 'again' : (item.expected ? 'found' : 'unexpected'), item_id: item.id, device });
        }
        const itemId = randomUUID();
        await app.db.insertInto('inventory_audit_items').values({ id: itemId, audit_id: id, device_id: device.id, expected: false, expected_location_id: device.location_id, ...found }).execute();
        return reply.send({ result: 'unexpected', item_id: itemId, device });
      }
      const code = parsed.data.code.slice(0, 128);
      const known = await app.db.selectFrom('inventory_audit_items').select('id').where('audit_id', '=', id).where('scanned_code', '=', code).where('device_id', 'is', null).executeTakeFirst();
      if (known) return reply.send({ result: 'unknown', item_id: known.id, device: null });
      const itemId = randomUUID();
      await app.db.insertInto('inventory_audit_items').values({ id: itemId, audit_id: id, device_id: null, scanned_code: code, expected: false, ...found }).execute();
      return reply.send({ result: 'unknown', item_id: itemId, device: null });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/inventory-audits/:id/items/:itemId', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'audits');
      const { id, itemId } = req.params as { id: string; itemId: string };
      const parsed = itemSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const audit = await loadAudit(id);
      if (!audit) return reply.code(404).send({ error: 'not_found' });
      if (audit.status !== 'open') return reply.code(409).send({ error: 'audit_closed' });
      if (!(await validLocation(parsed.data.found_location_id))) return reply.code(400).send({ error: 'invalid_location' });
      const updates: Record<string, unknown> = {};
      if (parsed.data.found === true) { updates.found_at = mysqlTimestamp(new Date()); updates.found_by_username = access.session.username; }
      if (parsed.data.found === false) { updates.found_at = null; updates.found_by_username = null; }
      if (parsed.data.found_location_id !== undefined) updates.found_location_id = parsed.data.found_location_id || null;
      if (parsed.data.asset_condition !== undefined) updates.asset_condition = parsed.data.asset_condition;
      if (parsed.data.note !== undefined) updates.note = parsed.data.note || null;
      if (!Object.keys(updates).length) return reply.send({ success: true });
      const result = await app.db.updateTable('inventory_audit_items').set(updates).where('id', '=', itemId).where('audit_id', '=', id).executeTakeFirst();
      if (!Number(result.numUpdatedRows)) return reply.code(404).send({ error: 'not_found' });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Abschluss: optional gefundene Orte und Zustaende uebernehmen und Fehlendes auf einen Status setzen (z. B. "Verloren").
  app.post('/api/v2/inventory-audits/:id/close', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'audits');
      const { id } = req.params as { id: string };
      const parsed = closeSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const audit = await loadAudit(id);
      if (!audit) return reply.code(404).send({ error: 'not_found' });
      if (audit.status !== 'open') return reply.code(409).send({ error: 'audit_closed' });
      const missingStatus = parsed.data.missing_status || null;
      if (missingStatus) {
        if (!access.can.lifecycle) return reply.code(403).send({ error: 'forbidden' });
        if (!statusOf(await loadDeviceConfig(app.db), missingStatus)) return reply.code(400).send({ error: 'invalid_status' });
      }
      const items = await app.db.selectFrom('inventory_audit_items').innerJoin('devices', 'devices.id', 'inventory_audit_items.device_id')
        .select(['inventory_audit_items.device_id', 'inventory_audit_items.expected', 'inventory_audit_items.found_at', 'inventory_audit_items.found_location_id',
          'inventory_audit_items.asset_condition', 'devices.location_id', 'devices.asset_condition as current_condition', 'devices.status'])
        .where('inventory_audit_items.audit_id', '=', id).execute();
      let moved = 0, conditions = 0, missing = 0;
      for (const item of items) {
        const deviceId = item.device_id as string;
        if (item.found_at) {
          const updates: Record<string, unknown> = {};
          if (parsed.data.apply_locations && item.found_location_id && item.found_location_id !== item.location_id) updates.location_id = item.found_location_id;
          if (parsed.data.apply_conditions && item.asset_condition && item.asset_condition !== item.current_condition) updates.asset_condition = item.asset_condition;
          if (Object.keys(updates).length) {
            await app.db.updateTable('devices').set(updates).where('id', '=', deviceId).execute();
            await auditAsset(app.db, access.session, 'device.updated', 'device', deviceId, { inventory_audit: audit.title, ...updates });
            if (updates.location_id) moved += 1;
            if (updates.asset_condition) conditions += 1;
          }
        } else if (item.expected && missingStatus && item.status !== missingStatus) {
          await app.db.updateTable('devices').set({ status: missingStatus }).where('id', '=', deviceId).execute();
          await auditAsset(app.db, access.session, 'device.updated', 'device', deviceId, { inventory_audit: audit.title, status: missingStatus });
          missing += 1;
        }
      }
      await app.db.updateTable('inventory_audits').set({ status: 'closed', closed_at: mysqlTimestamp(new Date()), closed_by_username: access.session.username })
        .where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'inventory_audit.closed', 'inventory_audit', id, { moved, conditions, missing });
      return reply.send({ success: true, moved, conditions, missing });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/inventory-audits/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'audits');
      const { id } = req.params as { id: string };
      const deleted = await app.db.deleteFrom('inventory_audits').where('id', '=', id).executeTakeFirst();
      if (!Number(deleted.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, access.session, 'inventory_audit.deleted', 'inventory_audit', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
