/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung: Geraete anlegen, aendern, suchen, archivieren und gesammelt bearbeiten. createDevice/updateDevice
// sind die einzigen Wege, ein Geraet zu schreiben (auch fuer Import und Sammelbearbeitung): Status-Lebenszyklus,
// Zuweisbarkeit, Verweise und frei definierbare Felder werden dadurch immer gleich geprueft.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { optionalIdField, singleLine } from '../../../domain/inputFields.js';
import { iconMissing, iconRefSchema } from '../../../domain/assetIcons.js';
import {
  ASSET_CONDITIONS, autoFieldValue, customFromJson, dateOnly, descendantIds, fieldsFromJson, nextInventoryNumber,
  statusChangeProblem, statusOf, validateCustomValues, type DeviceConfig
} from '../../../domain/devices.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { mysqlTimestamp } from '../../../db/date.js';
import { routeError } from '../routeError.js';
import { loadTicketDeks, decryptTicketField, type TicketsRouteDeps } from '../tickets/shared.js';
import {
  assetAccess, auditAsset, currencyCode, escapeLike, isDuplicate, isoDate, loadDeviceConfig, money, moneyOut, optionalText,
  todayIso, type AssetAccess
} from './shared.js';

const fieldValue = z.union([z.string().max(5000), z.number(), z.boolean(), z.array(z.string().max(200)).max(100), z.null()]);
const idRef = optionalIdField.nullable().optional();
export const deviceInputSchema = z.object({
  // Leer: das System vergibt die naechste Nummer (Vorsilbe der Kategorie oder aus den Grundeinstellungen).
  inventory_number: z.string().trim().max(64).regex(/^[A-Za-z0-9_./-]*$/, 'invalid_inventory_number').optional(),
  name: singleLine(255).min(1),
  category_id: z.string().trim().min(1).max(36),
  manufacturer: optionalText(128),
  model: optionalText(128),
  serial_number: optionalText(128),
  status: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/).optional(),
  asset_condition: z.enum(ASSET_CONDITIONS).nullable().optional(),
  location_id: idRef,
  location_detail: optionalText(128),
  assigned_user_id: idRef,
  org_unit_id: idRef,
  cost_center: optionalText(64),
  supplier: optionalText(128),
  purchase_date: isoDate.nullable().optional(),
  purchase_price: money.nullable().optional(),
  currency: currencyCode.nullable().optional(),
  warranty_until: isoDate.nullable().optional(),
  parent_device_id: idRef,
  custom: z.record(z.string().max(40), fieldValue).optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  // Eigenes Symbol (domain/assetIcons.ts); leer = Symbol der Kategorie.
  icon: z.union([iconRefSchema, z.literal('')]).nullable().optional(),
  archived: z.boolean().optional()
}).strict();
export type DeviceInput = z.infer<typeof deviceInputSchema>;
export const deviceUpdateSchema = deviceInputSchema.partial().strict();
export type DeviceUpdate = z.infer<typeof deviceUpdateSchema>;

// Felder mit eigener Spalte; ihre Aenderungen stehen einzeln im Verlauf.
const PLAIN = ['inventory_number', 'name', 'category_id', 'manufacturer', 'model', 'serial_number', 'status', 'asset_condition', 'location_id',
  'location_detail', 'assigned_user_id', 'org_unit_id', 'cost_center', 'supplier', 'purchase_date', 'purchase_price', 'currency',
  'warranty_until', 'parent_device_id', 'icon'] as const;
const SORTS: Record<string, string> = {
  inventory_number: 'devices.inventory_number', name: 'devices.name', status: 'devices.status', warranty_until: 'devices.warranty_until',
  purchase_date: 'devices.purchase_date', purchase_price: 'devices.purchase_price', updated_at: 'devices.updated_at', serial_number: 'devices.serial_number'
};

export function presentDevice(row: Record<string, any>) {
  return {
    id: row.id as string, inventory_number: row.inventory_number as string, name: row.name as string, category_id: row.category_id ?? null,
    manufacturer: row.manufacturer ?? null, model: row.model ?? null, serial_number: row.serial_number ?? null, status: row.status as string,
    asset_condition: row.asset_condition ?? null, location_id: row.location_id ?? null, location_detail: row.location_detail ?? null,
    assigned_user_id: row.assigned_user_id ?? null, org_unit_id: row.org_unit_id ?? null, cost_center: row.cost_center ?? null,
    supplier: row.supplier ?? null, purchase_date: dateOnly(row.purchase_date), purchase_price: moneyOut(row.purchase_price),
    currency: row.currency ?? null, warranty_until: dateOnly(row.warranty_until), parent_device_id: row.parent_device_id ?? null, icon: row.icon ?? null,
    custom: customFromJson(row.custom_json), archived_at: row.archived_at ?? null, created_at: row.created_at, updated_at: row.updated_at
  };
}
export type PresentedDevice = ReturnType<typeof presentDevice>;

export type SaveResult = { ok: true; id: string; inventory_number: string } | { ok: false; status: number; error: string; fields?: unknown };
const fail = (status: number, error: string, fields?: unknown): SaveResult => ({ ok: false, status, error, ...(fields ? { fields } : {}) });

export interface DeviceWriter {
  createDevice(access: AssetAccess, config: DeviceConfig, input: DeviceInput): Promise<SaveResult>;
  updateDevice(access: AssetAccess, config: DeviceConfig, id: string, input: DeviceUpdate): Promise<SaveResult>;
}

export function deviceWriter(app: FastifyInstance, deps: TicketsRouteDeps): DeviceWriter {
  const db = app.db;
  const context = (recordId: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'devices', recordId, fieldName: 'notes' });
  const notesDek = () => ensureDek(db, deps.keyProvider, 'devices.notes');

  // Verweise muessen existieren; ein Geraet darf nicht (auch nicht ueber Umwege) sein eigenes Zubehoer werden.
  async function referenceProblem(data: DeviceUpdate, selfId: string | null): Promise<string | null> {
    if (data.location_id && !await db.selectFrom('locations').select('id').where('id', '=', data.location_id).executeTakeFirst()) return 'invalid_location';
    if (data.assigned_user_id && !await db.selectFrom('users').select('id').where('id', '=', data.assigned_user_id).executeTakeFirst()) return 'invalid_user';
    if (data.org_unit_id && !await db.selectFrom('org_units').select('id').where('id', '=', data.org_unit_id).executeTakeFirst()) return 'invalid_org_unit';
    if (data.parent_device_id) {
      if (data.parent_device_id === selfId) return 'invalid_parent_device';
      let current: string | null = data.parent_device_id;
      for (let depth = 0; current && depth < 25; depth++) {
        const row: { parent_device_id: string | null } | undefined = await db.selectFrom('devices').select('parent_device_id').where('id', '=', current).executeTakeFirst();
        if (!row) return 'invalid_parent_device';
        if (selfId && row.parent_device_id === selfId) return 'invalid_parent_device';
        current = row.parent_device_id;
      }
    }
    return null;
  }
  async function customReferenceProblem(refs: { users: string[]; locations: string[]; devices: string[] }): Promise<string | null> {
    const exists = async (table: 'users' | 'locations' | 'devices', ids: string[]) => !ids.length
      || (await db.selectFrom(table).select('id').where('id', 'in', [...new Set(ids)]).execute()).length === new Set(ids).size;
    if (!await exists('users', refs.users)) return 'invalid_user';
    if (!await exists('locations', refs.locations)) return 'invalid_location';
    if (!await exists('devices', refs.devices)) return 'invalid_parent_device';
    return null;
  }
  async function nextNumber(prefix: string, padding: number): Promise<string> {
    const highest = await db.selectFrom('devices').select('inventory_number')
      .where('inventory_number', 'like', `${escapeLike(prefix)}%`)
      .where(sql<boolean>`SUBSTRING(inventory_number, ${prefix.length + 1}) REGEXP '^[0-9]+$'`)
      .orderBy(sql`CHAR_LENGTH(inventory_number)`, 'desc').orderBy('inventory_number', 'desc').limit(1).executeTakeFirst();
    return nextInventoryNumber(highest ? [highest.inventory_number] : [], prefix, padding);
  }

  async function createDevice(access: AssetAccess, config: DeviceConfig, input: DeviceInput): Promise<SaveResult> {
    const category = await db.selectFrom('asset_categories').select(['id', 'name', 'inventory_prefix', 'fields_json', 'archived'])
      .where('id', '=', input.category_id).executeTakeFirst();
    if (!category || category.archived) return fail(400, 'invalid_category');
    const status = input.status ?? (input.assigned_user_id ? 'in_use' : 'in_stock');
    const statusProblem = statusChangeProblem(config, null, status, access.can.lifecycle)
      ?? (input.assigned_user_id && !statusOf(config, status)?.assignable ? 'status_not_assignable' : null);
    if (statusProblem) return fail(400, statusProblem);
    const refProblem = await referenceProblem(input, null);
    if (refProblem) return fail(400, refProblem);
    if (await iconMissing(db, input.icon)) return fail(400, 'invalid_icon');
    const fields = fieldsFromJson(category.fields_json);
    const custom = validateCustomValues(fields, input.custom, {}, { creating: true, canEditRestricted: access.can.settings });
    if (custom.problems.length) return fail(400, 'invalid_custom_field', custom.problems);
    const customRefProblem = await customReferenceProblem(custom.references);
    if (customRefProblem) return fail(400, customRefProblem);
    const id = randomUUID();
    const notes = input.notes ? fieldCipher.encryptField(input.notes, await notesDek(), context(id)) : null;
    const prefix = category.inventory_prefix ?? config.inventoryPrefix;
    // Bei gleichzeitigem Anlegen kann die vergebene Nummer schon weg sein: dann neu vergeben.
    for (let attempt = 0; attempt < 4; attempt++) {
      const inventoryNumber = input.inventory_number || await nextNumber(prefix, config.numberPadding);
      const autoFields = fields.filter(field => field.type === 'auto');
      if (autoFields.length) {
        const count = await db.selectFrom('devices').select(eb => eb.fn.countAll<number>().as('n')).where('category_id', '=', category.id).executeTakeFirst();
        for (const field of autoFields) custom.values[field.key] = autoFieldValue(field.autoTemplate!, {
          seq: Number(count?.n ?? 0) + 1, year: new Date().getFullYear(), inventory: inventoryNumber, category: category.inventory_prefix?.replace(/[-_.\s]+$/, '') || category.name
        });
      }
      try {
        await db.insertInto('devices').values({
          id, inventory_number: inventoryNumber, name: input.name, category_id: category.id, manufacturer: input.manufacturer || null,
          model: input.model || null, serial_number: input.serial_number || null, status, asset_condition: input.asset_condition ?? null,
          location_id: input.location_id || null, location_detail: input.location_detail || null, assigned_user_id: input.assigned_user_id || null,
          org_unit_id: input.org_unit_id || null, cost_center: input.cost_center || null, supplier: input.supplier || null,
          purchase_date: input.purchase_date || null, purchase_price: input.purchase_price ?? null, currency: input.purchase_price != null ? (input.currency || config.currency) : (input.currency || null),
          warranty_until: input.warranty_until || null, parent_device_id: input.parent_device_id || null, icon: input.icon || null,
          custom_json: Object.keys(custom.values).length ? JSON.stringify(custom.values) : null, notes_enc: notes,
          archived_at: input.archived ? mysqlTimestamp() : null
        }).execute();
        await auditAsset(db, access.session, 'device.created', 'device', id, { inventory_number: inventoryNumber, name: input.name, status });
        return { ok: true, id, inventory_number: inventoryNumber };
      } catch (e) {
        if (!isDuplicate(e)) throw e;
        if (input.inventory_number) return fail(409, 'inventory_number_taken');
      }
    }
    return fail(409, 'inventory_number_taken');
  }

  async function updateDevice(access: AssetAccess, config: DeviceConfig, id: string, input: DeviceUpdate): Promise<SaveResult> {
    const row = await db.selectFrom('devices').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) return fail(404, 'not_found');
    const before = presentDevice(row);
    const updates: Record<string, unknown> = {};
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of PLAIN) {
      const value = input[key];
      if (value === undefined) continue;
      const next = value === '' ? null : value;
      if ((key === 'inventory_number' || key === 'category_id' || key === 'status') && !next) continue;
      const previous = before[key] ?? null;
      if (previous !== next) { updates[key] = next; changes[key] = { from: previous, to: next }; }
    }
    // Gesperrter Status (z. B. ausgesondert): Status, Person und Ort aendert nur, wer das Recht dazu hat.
    if (statusOf(config, before.status)?.locked && !access.can.lifecycle && ['status', 'assigned_user_id', 'location_id'].some(key => key in updates)) {
      return fail(409, 'status_locked');
    }
    if ('status' in updates) {
      const problem = statusChangeProblem(config, before.status, String(updates.status), access.can.lifecycle);
      if (problem) return fail(problem === 'invalid_status' ? 400 : 409, problem);
    }
    if ('status' in updates || 'assigned_user_id' in updates) {
      const finalStatus = String(updates.status ?? before.status);
      const finalUser = 'assigned_user_id' in updates ? updates.assigned_user_id : before.assigned_user_id;
      if (finalUser && !statusOf(config, finalStatus)?.assignable) return fail(409, 'status_not_assignable');
    }
    const refProblem = await referenceProblem(Object.fromEntries(Object.entries(updates).filter(([key]) => ['location_id', 'assigned_user_id', 'org_unit_id', 'parent_device_id'].includes(key))) as DeviceUpdate, id);
    if (refProblem) return fail(400, refProblem);
    if ('icon' in updates && await iconMissing(db, updates.icon as string | null)) return fail(400, 'invalid_icon');
    const categoryId = String(updates.category_id ?? before.category_id ?? '');
    if ('category_id' in updates || input.custom !== undefined) {
      const category = categoryId ? await db.selectFrom('asset_categories').select(['fields_json', 'archived']).where('id', '=', categoryId).executeTakeFirst() : undefined;
      if (!category || ('category_id' in updates && category.archived)) return fail(400, 'invalid_category');
      const custom = validateCustomValues(fieldsFromJson(category.fields_json), input.custom, before.custom, { creating: false, canEditRestricted: access.can.settings });
      if (custom.problems.length) return fail(400, 'invalid_custom_field', custom.problems);
      const customRefProblem = await customReferenceProblem(custom.references);
      if (customRefProblem) return fail(400, customRefProblem);
      if (JSON.stringify(custom.values) !== JSON.stringify(before.custom)) {
        updates.custom_json = Object.keys(custom.values).length ? JSON.stringify(custom.values) : null;
        for (const key of new Set([...Object.keys(custom.values), ...Object.keys(before.custom)])) {
          if (JSON.stringify(custom.values[key] ?? null) !== JSON.stringify(before.custom[key] ?? null)) changes[`custom.${key}`] = { from: before.custom[key] ?? null, to: custom.values[key] ?? null };
        }
      }
    }
    if (input.notes !== undefined) {
      const dek = await notesDek();
      const previous = row.notes_enc ? fieldCipher.decryptField(row.notes_enc, dek, context(id)) : '';
      if ((input.notes || '') !== previous) {
        updates.notes_enc = input.notes ? fieldCipher.encryptField(input.notes, dek, context(id)) : null;
        changes.notes = { from: '(geändert)', to: '(geändert)' };
      }
    }
    if (input.archived !== undefined && input.archived !== !!before.archived_at) {
      updates.archived_at = input.archived ? mysqlTimestamp() : null;
      changes.archived = { from: !!before.archived_at, to: input.archived };
    }
    if ('purchase_price' in updates && updates.purchase_price !== null && !before.currency && input.currency === undefined) updates.currency = config.currency;
    if (!Object.keys(updates).length) return { ok: true, id, inventory_number: before.inventory_number };
    updates.updated_at = mysqlTimestamp();
    // Anderer Standort: Die Lage im Raumplan gilt nicht mehr (sie wird dort automatisch neu angeordnet).
    if ('location_id' in updates) { updates.plan_x = null; updates.plan_y = null; }
    try {
      await db.updateTable('devices').set(updates).where('id', '=', id).execute();
    } catch (e) {
      if (isDuplicate(e)) return fail(409, 'inventory_number_taken');
      throw e;
    }
    await auditAsset(db, access.session, 'device.updated', 'device', id, changes);
    return { ok: true, id, inventory_number: String(updates.inventory_number ?? before.inventory_number) };
  }

  return { createDevice, updateDevice };
}

const listQuery = z.object({
  q: z.string().trim().max(200).optional(),
  category: z.string().max(36).optional(),
  status: z.string().max(32).optional(),
  location: z.string().max(36).optional(),
  org: z.string().max(36).optional(),
  user: z.string().max(36).optional(),
  condition: z.string().max(16).optional(),
  warranty: z.enum(['expiring', 'expired']).optional(),
  archived: z.enum(['0', '1', 'all']).optional(),
  parent: z.string().max(36).optional(),
  // Kommagetrennte Geraete-IDs (Etiketten, Export der Auswahl), hoechstens 1000.
  ids: z.string().max(40_000).regex(/^[0-9a-f,-]*$/i).optional(),
  sort: z.string().max(32).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  offset: z.coerce.number().int().min(0).max(10_000_000).optional(),
  limit: z.coerce.number().int().min(1).max(100_000).optional()
}).strict();
const bulkSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(36)).min(1).max(1000),
  changes: deviceUpdateSchema.pick({ status: true, asset_condition: true, location_id: true, location_detail: true, assigned_user_id: true, org_unit_id: true, cost_center: true, archived: true })
}).strict();

const publicOrigin = (value: string | undefined) => {
  try { return value ? new URL(value).origin : null; } catch { return null; }
};

export function registerDeviceRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  const writer = deviceWriter(app, deps);
  const notesContext = (recordId: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'devices', recordId, fieldName: 'notes' });
  const send = (reply: any, result: SaveResult, created = false) => result.ok
    ? reply.code(created ? 201 : 200).send({ id: result.id, inventory_number: result.inventory_number })
    : reply.code(result.status).send({ error: result.error, ...(result.fields ? { fields: result.fields } : {}) });

  // GET /api/v2/devices - gefilterte, sortierte Seite des Inventars (Filter auf dem Server, auch bei 100.000 Geraeten).
  app.get('/api/v2/devices', async (req, reply) => {
    try {
      const access = await assetAccess(app, req);
      const parsed = listQuery.safeParse(req.query ?? {});
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
      const filter = parsed.data;
      let query = app.db.selectFrom('devices').selectAll('devices').select(eb => [
        eb.selectFrom('ticket_devices').innerJoin('tickets', 'tickets.id', 'ticket_devices.ticket_id')
          .select(eb2 => eb2.fn.countAll<number>().as('n')).whereRef('ticket_devices.device_id', '=', 'devices.id')
          .where('tickets.status', '!=', 'Geschlossen').where('tickets.archived_at', 'is', null).as('open_ticket_count'),
        sql<number>`COUNT(*) OVER ()`.as('total_count')
      ]);
      if (filter.archived !== 'all') query = query.where('devices.archived_at', filter.archived === '1' ? 'is not' : 'is', null);
      if (filter.category) query = query.where('devices.category_id', '=', filter.category);
      if (filter.status) query = query.where('devices.status', '=', filter.status);
      if (filter.condition) query = query.where('devices.asset_condition', '=', filter.condition);
      if (filter.user) query = filter.user === 'none' ? query.where('devices.assigned_user_id', 'is', null) : query.where('devices.assigned_user_id', '=', filter.user);
      if (filter.parent) query = query.where('devices.parent_device_id', '=', filter.parent);
      if (filter.ids !== undefined) {
        const ids = [...new Set(filter.ids.split(',').filter(Boolean))].slice(0, 1000);
        query = ids.length ? query.where('devices.id', 'in', ids) : query.where(sql<boolean>`1 = 0`);
      }
      if (filter.location) {
        const ids = descendantIds(await app.db.selectFrom('locations').select(['id', 'parent_id']).execute(), filter.location);
        query = query.where('devices.location_id', 'in', ids);
      }
      if (filter.org) {
        const ids = descendantIds(await app.db.selectFrom('org_units').select(['id', 'parent_id']).execute(), filter.org);
        query = query.where('devices.org_unit_id', 'in', ids);
      }
      if (filter.warranty) {
        const config = await loadDeviceConfig(app.db);
        const today = todayIso();
        const until = new Date(Date.now() + config.warrantyWarningDays * 86_400_000).toISOString().slice(0, 10);
        query = filter.warranty === 'expired' ? query.where('devices.warranty_until', '<', new Date(today))
          : query.where('devices.warranty_until', '>=', new Date(today)).where('devices.warranty_until', '<=', new Date(until));
      }
      if (filter.q) {
        const like = `%${escapeLike(filter.q)}%`;
        query = query.where(eb => eb.or([
          eb('devices.inventory_number', 'like', like), eb('devices.name', 'like', like), eb('devices.serial_number', 'like', like),
          eb('devices.manufacturer', 'like', like), eb('devices.model', 'like', like), eb('devices.location_detail', 'like', like),
          eb('devices.cost_center', 'like', like), eb('devices.supplier', 'like', like), eb('devices.custom_json', 'like', like),
          eb('devices.assigned_user_id', 'in', eb.selectFrom('users').select('id').where('username', 'like', like))
        ]));
      }
      // Object.hasOwn: Schluessel wie "constructor" kommen sonst aus dem Objekt-Prototyp.
      const sortColumn = filter.sort && Object.hasOwn(SORTS, filter.sort) ? SORTS[filter.sort]! : 'devices.inventory_number';
      const rows = await query.orderBy(sql.ref(sortColumn), filter.dir ?? 'asc').orderBy('devices.inventory_number', 'asc')
        .offset(filter.offset ?? 0).limit(filter.limit ?? 100).execute();
      reply.header('Cache-Control', 'no-store');
      return reply.send({
        devices: rows.map(row => ({ ...presentDevice(row), open_ticket_count: Number(row.open_ticket_count) || 0 })),
        total: rows.length ? Number(rows[0]!.total_count) : 0,
        can: access.can,
        // Wirksame Einstellungen (Status, Uebergaenge, Waehrung) mit Standardwerten fuer die Oberflaeche.
        config: await loadDeviceConfig(app.db),
        // Oeffentliche Adresse fuer QR-Codes auf Etiketten: unabhaengig davon, ueber welche Adresse gerade gedruckt wird.
        public_origin: publicOrigin(deps.env.PUBLIC_BASE_URL ?? deps.env.WEBAUTHN_ORIGIN)
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/devices/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const row = await app.db.selectFrom('devices').selectAll().where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const notes = row.notes_enc ? fieldCipher.decryptField(row.notes_enc, await ensureDek(app.db, deps.keyProvider, 'devices.notes'), notesContext(id)) : '';
      const children = await app.db.selectFrom('devices').select(['id', 'inventory_number', 'name', 'status', 'category_id'])
        .where('parent_device_id', '=', id).orderBy('inventory_number', 'asc').limit(200).execute();
      const parent = row.parent_device_id ? await app.db.selectFrom('devices').select(['id', 'inventory_number', 'name'])
        .where('id', '=', row.parent_device_id).executeTakeFirst() : undefined;
      reply.header('Cache-Control', 'no-store');
      return reply.send({ device: { ...presentDevice(row), notes }, children, parent: parent ?? null, can: access.can });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/devices', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const parsed = deviceInputSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });
      return send(reply, await writer.createDevice(access, await loadDeviceConfig(app.db), parsed.data), true);
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/devices/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const { id } = req.params as { id: string };
      const parsed = deviceUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });
      return send(reply, await writer.updateDevice(access, await loadDeviceConfig(app.db), id, parsed.data));
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Sammelbearbeitung: dieselben Pruefungen je Geraet; nicht moegliche Aenderungen werden einzeln gemeldet.
  app.post('/api/v2/devices/bulk', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const parsed = bulkSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const config = await loadDeviceConfig(app.db);
      let updated = 0;
      const skipped: Array<{ id: string; error: string }> = [];
      for (const id of [...new Set(parsed.data.ids)]) {
        const result = await writer.updateDevice(access, config, id, parsed.data.changes);
        if (result.ok) updated++;
        else skipped.push({ id, error: result.error });
      }
      return reply.send({ updated, skipped });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Endgueltig loeschen nur mit dem Recht fuer gesperrte Status; im Alltag wird archiviert.
  app.delete('/api/v2/devices/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'lifecycle');
      const { id } = req.params as { id: string };
      const device = await app.db.selectFrom('devices').select(['inventory_number', 'name']).where('id', '=', id).executeTakeFirst();
      if (!device) return reply.code(404).send({ error: 'not_found' });
      await app.db.deleteFrom('devices').where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'device.deleted', 'device', id, { inventory_number: device.inventory_number, name: device.name });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Verlauf: Anlage, Aenderungen, Zuweisungen, Dateien, Wartungen, Inventuren und Etikettendrucke.
  app.get('/api/v2/devices/:id/history', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const entries = await app.db.selectFrom('global_audit_log').select(['action', 'actor_username', 'detail_json', 'created_at'])
        .where('target_type', '=', 'device').where('target_id', '=', id).orderBy('created_at', 'desc').limit(500).execute();
      return reply.send({ entries: entries.map(entry => ({ action: entry.action, actor_username: entry.actor_username, created_at: entry.created_at,
        detail: entry.detail_json ? JSON.parse(entry.detail_json) : null })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/devices/:id/tickets', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const rows = await app.db.selectFrom('ticket_devices').innerJoin('tickets', 'tickets.id', 'ticket_devices.ticket_id')
        .select(['tickets.id', 'tickets.ticket_number', 'tickets.title', 'tickets.status', 'tickets.created_at', 'tickets.archived_at'])
        .where('ticket_devices.device_id', '=', id).orderBy('tickets.created_at', 'desc').limit(200).execute();
      const deks = rows.length ? await loadTicketDeks(app, deps.keyProvider) : null;
      return reply.send({ tickets: rows.map(row => ({ ...row, title: decryptTicketField(row.title, deks!.title, deps, row.id, 'title') })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
