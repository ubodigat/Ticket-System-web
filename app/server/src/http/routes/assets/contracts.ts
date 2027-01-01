/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Vertraege und Lizenzen: Wartungs-, Leasing-, Miet-, Garantie- und Supportvertraege sowie Softwarelizenzen,
// jeweils mit Laufzeit, Kuendigungsfrist, Kosten und den betroffenen Geraeten. Erinnerung vor Ablauf bzw. vor
// der Kuendigungsfrist kommt aus dem Wartungsjob (jobs/assetReminders.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { dateOnly } from '../../../domain/devices.js';
import { singleLine } from '../../../domain/inputFields.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import type { TicketsRouteDeps } from '../tickets/shared.js';
import { assetAccess, auditAsset, currencyCode, isoDate, money, moneyOut, optionalText } from './shared.js';

export const CONTRACT_KINDS = ['service', 'leasing', 'rental', 'warranty', 'support', 'license', 'other'] as const;
export const COST_INTERVALS = ['once', 'monthly', 'quarterly', 'yearly'] as const;

const contractSchema = z.object({
  kind: z.enum(CONTRACT_KINDS),
  title: singleLine(160).min(1),
  contract_number: optionalText(128),
  supplier: optionalText(160),
  starts_on: isoDate.nullable().optional(),
  ends_on: isoDate.nullable().optional(),
  notice_days: z.number().int().min(0).max(3650).nullable().optional(),
  cost: money.nullable().optional(),
  cost_interval: z.enum(COST_INTERVALS).optional(),
  currency: currencyCode.nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  device_ids: z.array(z.string().trim().min(1).max(36)).max(2000).optional()
}).strict().refine(value => !value.starts_on || !value.ends_on || value.starts_on <= value.ends_on, { message: 'invalid_period', path: ['ends_on'] });
const contractUpdateSchema = z.object({
  kind: z.enum(CONTRACT_KINDS).optional(),
  title: singleLine(160).min(1).optional(),
  contract_number: optionalText(128),
  supplier: optionalText(160),
  starts_on: isoDate.nullable().optional(),
  ends_on: isoDate.nullable().optional(),
  notice_days: z.number().int().min(0).max(3650).nullable().optional(),
  cost: money.nullable().optional(),
  cost_interval: z.enum(COST_INTERVALS).optional(),
  currency: currencyCode.nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  device_ids: z.array(z.string().trim().min(1).max(36)).max(2000).optional(),
  archived: z.boolean().optional()
}).strict();

// Jaehrliche Kosten fuer Berichte (einmalige Kosten zaehlen nicht als laufend).
export function yearlyCost(cost: number | null, interval: string): number {
  if (!cost) return 0;
  return interval === 'monthly' ? cost * 12 : interval === 'quarterly' ? cost * 4 : interval === 'yearly' ? cost : 0;
}

export function registerContractRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  const context = (recordId: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'asset_contracts', recordId, fieldName: 'notes' });
  const notesDek = () => ensureDek(app.db, deps.keyProvider, 'asset_contracts.notes');
  const devicesValid = async (ids: readonly string[]) =>
    !ids.length || (await app.db.selectFrom('devices').select('id').where('id', 'in', [...ids]).execute()).length === ids.length;
  const present = (row: Record<string, any>) => {
    const { notes_enc: _notes, reminded_for: _reminded, ...rest } = row;
    return { ...rest, starts_on: dateOnly(row.starts_on), ends_on: dateOnly(row.ends_on), cost: moneyOut(row.cost), archived: !!row.archived,
      yearly_cost: yearlyCost(moneyOut(row.cost), row.cost_interval) };
  };

  app.get('/api/v2/contracts', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const device = String((req.query as { device?: string }).device ?? '');
      const rows = await app.db.selectFrom('asset_contracts').selectAll()
        .$if(!!device, qb => qb.where('id', 'in', eb => eb.selectFrom('asset_contract_devices').select('contract_id').where('device_id', '=', device)))
        .orderBy('archived', 'asc').orderBy('ends_on', 'asc').limit(2000).execute();
      const links = rows.length ? await app.db.selectFrom('asset_contract_devices').select(['contract_id', eb => eb.fn.countAll<number>().as('n')])
        .where('contract_id', 'in', rows.map(row => row.id)).groupBy('contract_id').execute() : [];
      const count = new Map(links.map(row => [row.contract_id, Number(row.n)]));
      return reply.send({ contracts: rows.map(row => ({ ...present(row), device_count: count.get(row.id) ?? 0 })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/contracts/:id', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const row = await app.db.selectFrom('asset_contracts').selectAll().where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const devices = await app.db.selectFrom('asset_contract_devices').innerJoin('devices', 'devices.id', 'asset_contract_devices.device_id')
        .select(['devices.id', 'devices.inventory_number', 'devices.name', 'devices.status']).where('asset_contract_devices.contract_id', '=', id)
        .orderBy('devices.inventory_number', 'asc').execute();
      const notes = row.notes_enc ? fieldCipher.decryptField(row.notes_enc, await notesDek(), context(id)) : '';
      return reply.send({ contract: { ...present(row), notes }, devices });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/contracts', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'contracts');
      const parsed = contractSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', fields: parsed.error.flatten().fieldErrors });
      const deviceIds = [...new Set(parsed.data.device_ids ?? [])];
      if (!(await devicesValid(deviceIds))) return reply.code(400).send({ error: 'invalid_device' });
      const id = randomUUID();
      const notes = parsed.data.notes ? fieldCipher.encryptField(parsed.data.notes, await notesDek(), context(id)) : null;
      await app.db.transaction().execute(async trx => {
        await trx.insertInto('asset_contracts').values({
          id, kind: parsed.data.kind, title: parsed.data.title, contract_number: parsed.data.contract_number || null, supplier: parsed.data.supplier || null,
          starts_on: parsed.data.starts_on || null, ends_on: parsed.data.ends_on || null, notice_days: parsed.data.notice_days ?? null,
          cost: parsed.data.cost ?? null, cost_interval: parsed.data.cost_interval ?? 'once', currency: parsed.data.currency || null, notes_enc: notes
        }).execute();
        if (deviceIds.length) await trx.insertInto('asset_contract_devices').values(deviceIds.map(device_id => ({ contract_id: id, device_id }))).execute();
      });
      await auditAsset(app.db, access.session, 'contract.created', 'contract', id, { title: parsed.data.title, devices: deviceIds.length });
      for (const deviceId of deviceIds.slice(0, 200)) await auditAsset(app.db, access.session, 'device.contract_linked', 'device', deviceId, { contract: parsed.data.title });
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/contracts/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'contracts');
      const { id } = req.params as { id: string };
      const parsed = contractUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', fields: parsed.error.flatten().fieldErrors });
      const current = await app.db.selectFrom('asset_contracts').select(['id', 'title', 'starts_on', 'ends_on']).where('id', '=', id).executeTakeFirst();
      if (!current) return reply.code(404).send({ error: 'not_found' });
      const startsOn = parsed.data.starts_on !== undefined ? parsed.data.starts_on : dateOnly(current.starts_on);
      const endsOn = parsed.data.ends_on !== undefined ? parsed.data.ends_on : dateOnly(current.ends_on);
      if (startsOn && endsOn && startsOn > endsOn) return reply.code(400).send({ error: 'invalid_body', fields: { ends_on: ['invalid_period'] } });
      const updates: Record<string, unknown> = {};
      for (const key of ['kind', 'title', 'cost_interval', 'archived'] as const) if (parsed.data[key] !== undefined) updates[key] = parsed.data[key];
      for (const key of ['contract_number', 'supplier', 'starts_on', 'currency'] as const) if (parsed.data[key] !== undefined) updates[key] = parsed.data[key] || null;
      if (parsed.data.ends_on !== undefined) { updates.ends_on = parsed.data.ends_on || null; updates.reminded_for = null; }
      if (parsed.data.notice_days !== undefined) { updates.notice_days = parsed.data.notice_days; updates.reminded_for = null; }
      if (parsed.data.cost !== undefined) updates.cost = parsed.data.cost;
      if (parsed.data.notes !== undefined) updates.notes_enc = parsed.data.notes ? fieldCipher.encryptField(parsed.data.notes, await notesDek(), context(id)) : null;
      let added: string[] = [], removed: string[] = [];
      if (parsed.data.device_ids !== undefined) {
        const wanted = [...new Set(parsed.data.device_ids)];
        if (!(await devicesValid(wanted))) return reply.code(400).send({ error: 'invalid_device' });
        const before = (await app.db.selectFrom('asset_contract_devices').select('device_id').where('contract_id', '=', id).execute()).map(row => row.device_id);
        added = wanted.filter(deviceId => !before.includes(deviceId));
        removed = before.filter(deviceId => !wanted.includes(deviceId));
      }
      await app.db.transaction().execute(async trx => {
        if (Object.keys(updates).length) await trx.updateTable('asset_contracts').set(updates).where('id', '=', id).execute();
        if (removed.length) await trx.deleteFrom('asset_contract_devices').where('contract_id', '=', id).where('device_id', 'in', removed).execute();
        if (added.length) await trx.insertInto('asset_contract_devices').values(added.map(device_id => ({ contract_id: id, device_id }))).execute();
      });
      const { notes_enc: notesChanged, reminded_for: _reminded, ...detail } = updates;
      await auditAsset(app.db, access.session, 'contract.updated', 'contract', id, {
        ...detail, ...(notesChanged !== undefined ? { notes: 'changed' } : {}), ...(added.length ? { devices_added: added.length } : {}), ...(removed.length ? { devices_removed: removed.length } : {})
      });
      const title = String(updates.title ?? current.title);
      for (const deviceId of added.slice(0, 200)) await auditAsset(app.db, access.session, 'device.contract_linked', 'device', deviceId, { contract: title });
      for (const deviceId of removed.slice(0, 200)) await auditAsset(app.db, access.session, 'device.contract_unlinked', 'device', deviceId, { contract: title });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/contracts/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'contracts');
      const { id } = req.params as { id: string };
      const row = await app.db.selectFrom('asset_contracts').select('title').where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      await app.db.deleteFrom('asset_contracts').where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'contract.deleted', 'contract', id, { title: row.title });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
