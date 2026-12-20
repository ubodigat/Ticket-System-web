/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung: Kennzahlen, Scannen, Sicht der Benutzer (eigene und gemeinsam genutzte Geraete), Dateien am Geraet,
// Import, Ticket-Verknuepfung und die dauerhafte Etiketten-Adresse /a/<id>.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { pathOf, statusOf } from '../../../domain/devices.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { requireModule } from '../../../domain/modules.js';
import { routeError } from '../routeError.js';
import { getSession, requireAdmin, requireSession } from '../session.js';
import type { TicketsRouteDeps } from '../tickets/shared.js';
import { assetAccess, auditAsset, findDeviceByCode, loadDeviceConfig, todayIso } from './shared.js';
import { deviceInputSchema, deviceUpdateSchema, deviceWriter } from './devices.js';

const ticketDevicesSchema = z.object({ device_ids: z.array(z.string().trim().min(1).max(36)).max(20) }).strict();
// Eine Importzeile: Spaltenwerte wie im Formular; Kategorie, Ort, Person und Status kommen bereits als ID bzw. Schluessel.
const importSchema = z.object({
  mode: z.enum(['create', 'upsert']),
  dry_run: z.boolean(),
  rows: z.array(z.record(z.string().max(40), z.unknown())).min(1).max(1000)
}).strict();
const FILE_KINDS = ['image', 'invoice', 'manual', 'protocol', 'other'] as const;

export function registerDeviceExtraRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  const writer = deviceWriter(app, deps);
  const fileContext = (recordId: string, fieldName: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'device_files', recordId, fieldName });

  // Kennzahlen fuer Uebersicht und Berichte (nur aktive, nicht archivierte Geraete, ausser "archived").
  app.get('/api/v2/devices/summary', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const config = await loadDeviceConfig(app.db);
      const today = todayIso();
      const until = new Date(Date.now() + config.warrantyWarningDays * 86_400_000).toISOString().slice(0, 10);
      const active = app.db.selectFrom('devices').where('archived_at', 'is', null);
      const group = async (column: 'status' | 'category_id' | 'location_id' | 'cost_center' | 'asset_condition' | 'org_unit_id') =>
        (await active.select([`${column} as key`, eb => eb.fn.countAll<number>().as('count'), eb => eb.fn.sum<string>('purchase_price').as('value')])
          .groupBy(column).execute()).map(row => ({ key: row.key ?? null, count: Number(row.count), value: Number(row.value) || 0 }));
      const count = async (build: (q: typeof active) => typeof active) =>
        Number((await build(active).select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
      const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
      const maintenanceCosts = await app.db.selectFrom('asset_maintenance_records')
        .select([sql<string>`DATE_FORMAT(performed_on, '%Y-%m')`.as('month'), eb => eb.fn.sum<string>('cost').as('cost'), eb => eb.fn.countAll<number>().as('count')])
        .where('performed_on', '>=', new Date(yearAgo)).groupBy(sql`DATE_FORMAT(performed_on, '%Y-%m')`).orderBy('month', 'asc').execute();
      const maintenanceByDevice = await app.db.selectFrom('asset_maintenance_records').innerJoin('devices', 'devices.id', 'asset_maintenance_records.device_id')
        .select(['devices.category_id as key', eb => eb.fn.sum<string>('asset_maintenance_records.cost').as('cost')])
        .where('asset_maintenance_records.performed_on', '>=', new Date(yearAgo)).groupBy('devices.category_id').execute();
      return reply.send({
        total: await count(q => q),
        archived: Number((await app.db.selectFrom('devices').select(eb => eb.fn.countAll<number>().as('n')).where('archived_at', 'is not', null).executeTakeFirst())?.n ?? 0),
        unassigned: await count(q => q.where('assigned_user_id', 'is', null)),
        warranty_expiring: await count(q => q.where('warranty_until', '>=', new Date(today)).where('warranty_until', '<=', new Date(until))),
        warranty_expired: await count(q => q.where('warranty_until', '<', new Date(today))),
        maintenance_overdue: Number((await app.db.selectFrom('asset_maintenance_plans').innerJoin('devices', 'devices.id', 'asset_maintenance_plans.device_id')
          .select(eb => eb.fn.countAll<number>().as('n')).where('asset_maintenance_plans.active', '=', true).where('devices.archived_at', 'is', null)
          .where('asset_maintenance_plans.next_due', '<', new Date(today)).executeTakeFirst())?.n ?? 0),
        open_audits: Number((await app.db.selectFrom('inventory_audits').select(eb => eb.fn.countAll<number>().as('n')).where('status', '=', 'open').executeTakeFirst())?.n ?? 0),
        by_status: await group('status'),
        by_category: await group('category_id'),
        by_location: await group('location_id'),
        by_cost_center: await group('cost_center'),
        by_condition: await group('asset_condition'),
        by_org_unit: await group('org_unit_id'),
        maintenance_costs: maintenanceCosts.map(row => ({ month: row.month, cost: Number(row.cost) || 0, count: Number(row.count) })),
        maintenance_by_category: maintenanceByDevice.map(row => ({ key: row.key ?? null, cost: Number(row.cost) || 0 })),
        currency: config.currency
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Scanner und Handscanner: Code -> Geraet (fuer Admins mit allen Angaben).
  app.get('/api/v2/devices/lookup', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const code = String((req.query as { code?: unknown })?.code ?? '');
      const device = await findDeviceByCode(app.db, code);
      if (!device) return reply.code(404).send({ error: 'not_found' });
      return reply.send({ device });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Eigene Geraete fuer das Ticketformular (falls in den Grundeinstellungen freigegeben).
  app.get('/api/v2/devices/mine', async (req, reply) => {
    try {
      const session = requireSession(req);
      await requireModule(app.db, 'devices');
      const config = await loadDeviceConfig(app.db);
      if (!config.showToUsers) return reply.send({ devices: [] });
      const assignable = config.statuses.filter(status => status.assignable).map(status => status.key);
      const devices = assignable.length ? await app.db.selectFrom('devices').leftJoin('asset_categories', 'asset_categories.id', 'devices.category_id')
        .select(['devices.id', 'devices.inventory_number', 'devices.name', 'devices.manufacturer', 'devices.model', 'asset_categories.name as category'])
        .where('devices.assigned_user_id', '=', session.uid).where('devices.archived_at', 'is', null).where('devices.status', 'in', assignable)
        .orderBy('devices.name', 'asc').execute() : [];
      return reply.send({ devices });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Kurzansicht nach dem Scannen fuer jede angemeldete Person: eigene Geraete und gemeinsam genutzte ohne Person
  // (z. B. Drucker im Flur), damit ein Defekt gemeldet werden kann. Interne Angaben bleiben verborgen.
  app.get('/api/v2/devices/:id/summary', async (req, reply) => {
    try {
      const session = requireSession(req);
      await requireModule(app.db, 'devices');
      const { id } = req.params as { id: string };
      const config = await loadDeviceConfig(app.db);
      const device = await app.db.selectFrom('devices').leftJoin('asset_categories', 'asset_categories.id', 'devices.category_id')
        .select(['devices.id', 'devices.inventory_number', 'devices.name', 'devices.manufacturer', 'devices.model', 'devices.status',
          'devices.location_id', 'devices.location_detail', 'devices.assigned_user_id', 'devices.archived_at', 'asset_categories.name as category'])
        .where('devices.id', '=', id).executeTakeFirst();
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const visible = device && !device.archived_at && (isAdmin || device.assigned_user_id === session.uid
        || (!device.assigned_user_id && config.sharedDefectReports));
      if (!device || !visible) return reply.code(404).send({ error: 'not_found' });
      const locations = device.location_id ? await app.db.selectFrom('locations').select(['id', 'parent_id', 'name']).execute() : [];
      return reply.send({ device: {
        id: device.id, inventory_number: device.inventory_number, name: device.name, manufacturer: device.manufacturer, model: device.model,
        category: device.category, status: device.status, status_label: statusOf(config, device.status)?.label ?? null,
        location: device.location_id ? [pathOf(locations, device.location_id), device.location_detail].filter(Boolean).join(' · ') : (device.location_detail ?? ''),
        mine: device.assigned_user_id === session.uid
      }, defect_category: config.defectCategory });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Dateien am Geraet. Hochgeladen wird ueber /api/v2/uploads (Ziel device_id), heruntergeladen ueber /api/v2/uploads/:id/content.
  app.get('/api/v2/devices/:id/files', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const rows = await app.db.selectFrom('device_files').select(['id', 'kind', 'filename', 'mime_type', 'size_bytes', 'uploaded_by_username', 'created_at'])
        .where('device_id', '=', id).orderBy('created_at', 'desc').execute();
      const dek = rows.length ? await ensureDek(app.db, deps.keyProvider, 'device_files.filename') : null;
      return reply.send({ files: rows.map(row => ({ ...row, filename: fieldCipher.decryptField(row.filename, dek!, fileContext(row.id, 'filename')) })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/devices/:id/files/:fileId', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const { id, fileId } = req.params as { id: string; fileId: string };
      const parsed = z.object({ kind: z.enum(FILE_KINDS) }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const result = await app.db.updateTable('device_files').set({ kind: parsed.data.kind }).where('id', '=', fileId).where('device_id', '=', id).executeTakeFirst();
      if (!Number(result.numUpdatedRows)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, access.session, 'device.file_changed', 'device', id, { file: fileId, kind: parsed.data.kind });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/devices/:id/files/:fileId', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const { id, fileId } = req.params as { id: string; fileId: string };
      const file = await app.db.selectFrom('device_files').select(['id', 'filename']).where('id', '=', fileId).where('device_id', '=', id).executeTakeFirst();
      if (!file) return reply.code(404).send({ error: 'not_found' });
      const name = fieldCipher.decryptField(file.filename, await ensureDek(app.db, deps.keyProvider, 'device_files.filename'), fileContext(fileId, 'filename'));
      await app.db.transaction().execute(async trx => {
        await trx.deleteFrom('device_files').where('id', '=', fileId).execute();
        await trx.deleteFrom('file_uploads').where('id', '=', fileId).execute();
      });
      await auditAsset(app.db, access.session, 'device.file_deleted', 'device', id, { filename: name });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Import (CSV/Excel werden im Browser gelesen): je Zeile Anlage oder - bei "upsert" und bekannter Inventarnummer -
  // Aenderung. Mit dry_run werden nur die Pruefergebnisse geliefert, ohne etwas zu speichern.
  app.post('/api/v2/devices/import', { config: { rateLimit: { max: 120, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'edit');
      const parsed = importSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const config = await loadDeviceConfig(app.db);
      const results: Array<{ row: number; action: 'create' | 'update' | 'skip'; error?: string; fields?: unknown; inventory_number?: string }> = [];
      for (const [index, raw] of parsed.data.rows.entries()) {
        const number = typeof raw.inventory_number === 'string' ? raw.inventory_number.trim() : '';
        const existing = number && parsed.data.mode === 'upsert'
          ? await app.db.selectFrom('devices').select('id').where('inventory_number', '=', number).executeTakeFirst() : undefined;
        if (existing) {
          const { inventory_number: _ignored, ...changes } = raw;
          const input = deviceUpdateSchema.safeParse(changes);
          if (!input.success) { results.push({ row: index, action: 'skip', error: 'invalid_row', fields: input.error.flatten().fieldErrors }); continue; }
          if (parsed.data.dry_run) { results.push({ row: index, action: 'update', inventory_number: number }); continue; }
          const result = await writer.updateDevice(access, config, existing.id, input.data);
          results.push(result.ok ? { row: index, action: 'update', inventory_number: result.inventory_number } : { row: index, action: 'skip', error: result.error, fields: result.fields });
        } else {
          const input = deviceInputSchema.safeParse(raw);
          if (!input.success) { results.push({ row: index, action: 'skip', error: 'invalid_row', fields: input.error.flatten().fieldErrors }); continue; }
          if (number && await app.db.selectFrom('devices').select('id').where('inventory_number', '=', number).executeTakeFirst()) {
            results.push({ row: index, action: 'skip', error: 'inventory_number_taken' }); continue;
          }
          if (parsed.data.dry_run) { results.push({ row: index, action: 'create', inventory_number: number }); continue; }
          const result = await writer.createDevice(access, config, input.data);
          results.push(result.ok ? { row: index, action: 'create', inventory_number: result.inventory_number } : { row: index, action: 'skip', error: result.error, fields: result.fields });
        }
      }
      if (!parsed.data.dry_run) {
        await auditAsset(app.db, access.session, 'devices.imported', 'devices', null, {
          created: results.filter(r => r.action === 'create').length, updated: results.filter(r => r.action === 'update').length,
          skipped: results.filter(r => r.action === 'skip').length
        });
      }
      return reply.send({ results });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Betroffene Geraete eines Tickets. Der Zugriff auf das Ticket selbst ist schon geprueft (ticketRouteGuard).
  app.get('/api/v2/tickets/:id/devices', async (req, reply) => {
    try {
      requireSession(req);
      await requireModule(app.db, 'devices');
      const { id } = req.params as { id: string };
      const devices = await app.db.selectFrom('ticket_devices').innerJoin('devices', 'devices.id', 'ticket_devices.device_id')
        .leftJoin('asset_categories', 'asset_categories.id', 'devices.category_id')
        .select(['devices.id', 'devices.inventory_number', 'devices.name', 'devices.model', 'devices.status', 'asset_categories.name as category'])
        .where('ticket_devices.ticket_id', '=', id).orderBy('devices.name', 'asc').execute();
      return reply.send({ devices });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.put('/api/v2/tickets/:id/devices', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      await requireModule(app.db, 'devices');
      const { id } = req.params as { id: string };
      const parsed = ticketDevicesSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const ticket = await app.db.selectFrom('tickets').select(['id', 'ticket_number', 'anonymized_at']).where('id', '=', id).executeTakeFirst();
      if (!ticket) return reply.code(404).send({ error: 'not_found' });
      if (ticket.anonymized_at) return reply.code(409).send({ error: 'ticket_anonymized' });
      const wanted = [...new Set(parsed.data.device_ids)];
      const known = wanted.length ? await app.db.selectFrom('devices').select('id').where('id', 'in', wanted).execute() : [];
      if (known.length !== wanted.length) return reply.code(400).send({ error: 'invalid_device' });
      const before = (await app.db.selectFrom('ticket_devices').select('device_id').where('ticket_id', '=', id).execute()).map(row => row.device_id);
      const added = wanted.filter(deviceId => !before.includes(deviceId));
      const removed = before.filter(deviceId => !wanted.includes(deviceId));
      await app.db.transaction().execute(async trx => {
        if (removed.length) await trx.deleteFrom('ticket_devices').where('ticket_id', '=', id).where('device_id', 'in', removed).execute();
        if (added.length) await trx.insertInto('ticket_devices').values(added.map(device_id => ({ ticket_id: id, device_id, linked_by_user_id: session.uid }))).execute();
      });
      if (added.length || removed.length) {
        const numbers = await app.db.selectFrom('devices').select(['id', 'inventory_number']).where('id', 'in', [...added, ...removed]).execute();
        const label = (ids: string[]) => ids.map(deviceId => numbers.find(device => device.id === deviceId)?.inventory_number ?? deviceId).join(', ');
        await app.db.insertInto('ticket_audit_log').values({
          id: randomUUID(), ticket_id: id, actor_user_id: session.uid, actor_username: session.username,
          action: 'updated', field: 'devices', old_value: removed.length ? `- ${label(removed)}` : null, new_value: added.length ? `+ ${label(added)}` : null
        }).execute();
        for (const deviceId of added) await auditAsset(app.db, session, 'device.ticket_linked', 'device', deviceId, { ticket: ticket.ticket_number });
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Dauerhafte Adresse auf Etiketten (QR-Code). Sie enthaelt nur die Geraete-ID, keine personenbezogenen Daten.
  // Admins kommen ins Inventar, alle anderen zur Defektmeldung; ohne Anmeldung zuerst zur Anmeldung.
  app.get('/a/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!/^[0-9a-f-]{36}$/i.test(id)) return reply.code(404).send({ error: 'not_found' });
    const session = getSession(req);
    if (!session) return reply.redirect(`/index.html?next=${encodeURIComponent(`/a/${id.toLowerCase()}`)}`, 302);
    const isAdmin = session.role === 'admin' || session.role === 'superadmin';
    return reply.redirect(isAdmin ? `/inventar.html#device/${id.toLowerCase()}` : `/dashboard.html?device=${id.toLowerCase()}`, 302);
  });
}
