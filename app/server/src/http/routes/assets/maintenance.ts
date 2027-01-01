/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Wartung und Pruefungen: Plaene mit Intervall (z. B. Pruefung ortsveraenderlicher Geraete alle 12 Monate) und
// durchgefuehrte Massnahmen mit Ergebnis, Kosten und Checkliste. Wer eine Massnahme zu einem Plan erfasst,
// setzt damit den naechsten Termin. Erinnerungen verschickt der Wartungsjob (jobs/assetReminders.ts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { addMonths, dateOnly } from '../../../domain/devices.js';
import { singleLine } from '../../../domain/inputFields.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import type { TicketsRouteDeps } from '../tickets/shared.js';
import { assetAccess, auditAsset, isoDate, money, moneyOut, optionalText, todayIso } from './shared.js';

export const MAINTENANCE_KINDS = ['maintenance', 'inspection', 'calibration', 'cleaning', 'update', 'other'] as const;
export const MAINTENANCE_RESULTS = ['done', 'passed', 'failed', 'partial'] as const;
const checklistSchema = z.array(z.object({ label: singleLine(200).min(1), ok: z.boolean().nullable().optional() }).strict()).max(50);

const planSchema = z.object({
  kind: z.enum(MAINTENANCE_KINDS),
  title: singleLine(160).min(1),
  interval_months: z.number().int().min(1).max(240),
  next_due: isoDate,
  responsible_user_id: z.string().trim().min(1).max(36).nullable().optional(),
  reminder_days: z.number().int().min(0).max(365).optional(),
  checklist: checklistSchema.optional(),
  active: z.boolean().optional()
}).strict();
const planUpdateSchema = planSchema.partial().strict();
const recordSchema = z.object({
  plan_id: z.string().trim().min(1).max(36).nullable().optional(),
  kind: z.enum(MAINTENANCE_KINDS),
  title: singleLine(160).min(1),
  performed_on: isoDate,
  result: z.enum(MAINTENANCE_RESULTS).default('done'),
  cost: money.nullable().optional(),
  performed_by: optionalText(160),
  checklist: checklistSchema.optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  ticket_id: z.string().trim().min(1).max(36).nullable().optional()
}).strict();

const parseList = (json: string | null) => {
  try { const value = json ? JSON.parse(json) : []; return Array.isArray(value) ? value : []; } catch { return []; }
};

export function registerMaintenanceRoutes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  const context = (recordId: string) => ({ installationId: deps.env.INSTALLATION_ID, tableName: 'asset_maintenance_records', recordId, fieldName: 'notes' });
  const notesDek = () => ensureDek(app.db, deps.keyProvider, 'asset_maintenance_records.notes');
  const deviceExists = async (id: string) => !!(await app.db.selectFrom('devices').select('id').where('id', '=', id).executeTakeFirst());
  const userValid = async (id: string | null | undefined) =>
    !id || !!(await app.db.selectFrom('users').select('id').where('id', '=', id).where('role', 'in', ['admin', 'superadmin']).executeTakeFirst());
  const presentPlan = (plan: { next_due: Date | string; last_done: Date | string | null; checklist_json: string | null; active: boolean | number; reminded_for: unknown } & Record<string, unknown>) => {
    const { checklist_json: _checklist, reminded_for: _reminded, ...rest } = plan;
    return { ...rest, next_due: dateOnly(plan.next_due), last_done: dateOnly(plan.last_done), active: !!plan.active, checklist: parseList(plan.checklist_json) };
  };

  // Faellige und bald faellige Termine aller Geraete (Startseite der Wartung, Uebersicht).
  app.get('/api/v2/maintenance/due', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const days = Math.max(0, Math.min(366, Number((req.query as { days?: string }).days) || 60));
      const until = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      const plans = await app.db.selectFrom('asset_maintenance_plans').innerJoin('devices', 'devices.id', 'asset_maintenance_plans.device_id')
        .select(['asset_maintenance_plans.id', 'asset_maintenance_plans.device_id', 'asset_maintenance_plans.kind', 'asset_maintenance_plans.title',
          'asset_maintenance_plans.interval_months', 'asset_maintenance_plans.next_due', 'asset_maintenance_plans.last_done',
          'asset_maintenance_plans.responsible_user_id', 'asset_maintenance_plans.reminder_days', 'asset_maintenance_plans.checklist_json',
          'asset_maintenance_plans.active', 'asset_maintenance_plans.reminded_for', 'devices.inventory_number', 'devices.name as device_name', 'devices.location_id'])
        .where('asset_maintenance_plans.active', '=', true).where('devices.archived_at', 'is', null)
        .where('asset_maintenance_plans.next_due', '<=', new Date(until)).orderBy('asset_maintenance_plans.next_due', 'asc').limit(1000).execute();
      return reply.send({ plans: plans.map(presentPlan), today: todayIso() });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Letzte Massnahmen ueber alle Geraete (fuer Berichte und die Wartungsseite).
  app.get('/api/v2/maintenance/records', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const query = req.query as { from?: string; to?: string };
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(query.from)) ? String(query.from) : new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to)) ? String(query.to) : todayIso();
      const rows = await app.db.selectFrom('asset_maintenance_records').innerJoin('devices', 'devices.id', 'asset_maintenance_records.device_id')
        .select(['asset_maintenance_records.id', 'asset_maintenance_records.device_id', 'asset_maintenance_records.kind', 'asset_maintenance_records.title',
          'asset_maintenance_records.performed_on', 'asset_maintenance_records.result', 'asset_maintenance_records.cost', 'asset_maintenance_records.performed_by',
          'asset_maintenance_records.created_by_username', 'devices.inventory_number', 'devices.name as device_name'])
        .where('asset_maintenance_records.performed_on', '>=', new Date(from)).where('asset_maintenance_records.performed_on', '<=', new Date(to))
        .orderBy('asset_maintenance_records.performed_on', 'desc').limit(2000).execute();
      return reply.send({ records: rows.map(row => ({ ...row, performed_on: dateOnly(row.performed_on), cost: moneyOut(row.cost) })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/devices/:id/maintenance', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const [plans, records] = await Promise.all([
        app.db.selectFrom('asset_maintenance_plans').selectAll().where('device_id', '=', id).orderBy('next_due', 'asc').execute(),
        app.db.selectFrom('asset_maintenance_records').selectAll().where('device_id', '=', id).orderBy('performed_on', 'desc').limit(500).execute()
      ]);
      const dek = records.some(record => record.notes_enc) ? await notesDek() : null;
      return reply.send({
        plans: plans.map(presentPlan),
        records: records.map(record => {
          const { notes_enc, checklist_json, ...rest } = record;
          return { ...rest, performed_on: dateOnly(record.performed_on), cost: moneyOut(record.cost), checklist: parseList(checklist_json),
            notes: notes_enc && dek ? fieldCipher.decryptField(notes_enc, dek, context(record.id)) : '' };
        })
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/devices/:id/maintenance-plans', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'maintenance');
      const { id } = req.params as { id: string };
      const parsed = planSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await deviceExists(id))) return reply.code(404).send({ error: 'not_found' });
      if (!(await userValid(parsed.data.responsible_user_id))) return reply.code(400).send({ error: 'invalid_user' });
      const planId = randomUUID();
      await app.db.insertInto('asset_maintenance_plans').values({
        id: planId, device_id: id, kind: parsed.data.kind, title: parsed.data.title, interval_months: parsed.data.interval_months,
        next_due: parsed.data.next_due, responsible_user_id: parsed.data.responsible_user_id || null, reminder_days: parsed.data.reminder_days ?? 14,
        checklist_json: JSON.stringify(parsed.data.checklist ?? []), active: parsed.data.active ?? true
      }).execute();
      await auditAsset(app.db, access.session, 'device.maintenance_plan_created', 'device', id, { title: parsed.data.title, next_due: parsed.data.next_due });
      return reply.code(201).send({ id: planId });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/maintenance-plans/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'maintenance');
      const { id } = req.params as { id: string };
      const parsed = planUpdateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const plan = await app.db.selectFrom('asset_maintenance_plans').select(['id', 'device_id', 'title']).where('id', '=', id).executeTakeFirst();
      if (!plan) return reply.code(404).send({ error: 'not_found' });
      if (!(await userValid(parsed.data.responsible_user_id))) return reply.code(400).send({ error: 'invalid_user' });
      const updates: Record<string, unknown> = {};
      for (const key of ['kind', 'title', 'interval_months', 'next_due', 'reminder_days', 'active'] as const) if (parsed.data[key] !== undefined) updates[key] = parsed.data[key];
      if (parsed.data.responsible_user_id !== undefined) updates.responsible_user_id = parsed.data.responsible_user_id || null;
      if (parsed.data.checklist !== undefined) updates.checklist_json = JSON.stringify(parsed.data.checklist);
      if (parsed.data.next_due !== undefined) updates.reminded_for = null;
      if (!Object.keys(updates).length) return reply.send({ success: true });
      await app.db.updateTable('asset_maintenance_plans').set(updates).where('id', '=', id).execute();
      const { checklist_json: _checklist, reminded_for: _reminded, ...detail } = updates;
      await auditAsset(app.db, access.session, 'device.maintenance_plan_updated', 'device', plan.device_id, { plan: plan.title, ...detail });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/maintenance-plans/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'maintenance');
      const { id } = req.params as { id: string };
      const plan = await app.db.selectFrom('asset_maintenance_plans').select(['device_id', 'title']).where('id', '=', id).executeTakeFirst();
      if (!plan) return reply.code(404).send({ error: 'not_found' });
      await app.db.deleteFrom('asset_maintenance_plans').where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'device.maintenance_plan_deleted', 'device', plan.device_id, { plan: plan.title });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/devices/:id/maintenance-records', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'maintenance');
      const { id } = req.params as { id: string };
      const parsed = recordSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await deviceExists(id))) return reply.code(404).send({ error: 'not_found' });
      const plan = parsed.data.plan_id
        ? await app.db.selectFrom('asset_maintenance_plans').select(['id', 'interval_months', 'next_due']).where('id', '=', parsed.data.plan_id).where('device_id', '=', id).executeTakeFirst()
        : undefined;
      if (parsed.data.plan_id && !plan) return reply.code(400).send({ error: 'invalid_plan' });
      if (parsed.data.ticket_id && !(await app.db.selectFrom('tickets').select('id').where('id', '=', parsed.data.ticket_id).executeTakeFirst())) {
        return reply.code(400).send({ error: 'invalid_ticket' });
      }
      const recordId = randomUUID();
      const notes = parsed.data.notes ? fieldCipher.encryptField(parsed.data.notes, await notesDek(), context(recordId)) : null;
      const nextDue = plan ? addMonths(parsed.data.performed_on, plan.interval_months) : null;
      await app.db.transaction().execute(async trx => {
        await trx.insertInto('asset_maintenance_records').values({
          id: recordId, device_id: id, plan_id: plan?.id ?? null, kind: parsed.data.kind, title: parsed.data.title, performed_on: parsed.data.performed_on,
          result: parsed.data.result, cost: parsed.data.cost ?? null, performed_by: parsed.data.performed_by || null,
          checklist_json: JSON.stringify(parsed.data.checklist ?? []), notes_enc: notes, ticket_id: parsed.data.ticket_id || null,
          created_by_user_id: access.session.uid, created_by_username: access.session.username
        }).execute();
        // Nur eine neuere Durchfuehrung verschiebt den Termin (Nacherfassung alter Pruefungen laesst ihn stehen).
        const currentDue = plan ? dateOnly(plan.next_due) : null;
        if (plan && nextDue && (!currentDue || nextDue > currentDue)) {
          await trx.updateTable('asset_maintenance_plans').set({ last_done: parsed.data.performed_on, next_due: nextDue, reminded_for: null }).where('id', '=', plan.id).execute();
        }
      });
      await auditAsset(app.db, access.session, 'device.maintenance_recorded', 'device', id, {
        title: parsed.data.title, kind: parsed.data.kind, result: parsed.data.result, performed_on: parsed.data.performed_on, ...(nextDue ? { next_due: nextDue } : {})
      });
      return reply.code(201).send({ id: recordId, next_due: nextDue });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/maintenance-records/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'maintenance');
      const { id } = req.params as { id: string };
      const record = await app.db.selectFrom('asset_maintenance_records').select(['device_id', 'title', 'performed_on']).where('id', '=', id).executeTakeFirst();
      if (!record) return reply.code(404).send({ error: 'not_found' });
      await app.db.deleteFrom('asset_maintenance_records').where('id', '=', id).execute();
      await auditAsset(app.db, access.session, 'device.maintenance_deleted', 'device', record.device_id, { title: record.title, performed_on: dateOnly(record.performed_on) });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
