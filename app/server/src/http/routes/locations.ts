/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Standorte als Baum (Standort > Gebaeude > Etage > Raum > Lager > Lagerplatz) und die Zuordnung von Personen.
// Gepflegt werden sie in den Systemeinstellungen (Personen) oder im Inventar (Recht "Geraeteverwaltung einrichten").
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { singleLine } from '../../domain/inputFields.js';
import { loadPermissions } from '../../domain/adminPermissions.js';
import { LOCATION_KINDS, treeParentProblem } from '../../domain/devices.js';
import { requireSession, requireAdmin } from './session.js';
import { routeError } from './routeError.js';

const locationSchema = z.object({
  name: singleLine(128).min(1),
  address: singleLine(255).nullable().optional(),
  parent_id: z.string().trim().min(1).max(36).nullable().optional(),
  kind: z.enum(LOCATION_KINDS).optional(),
  code: z.string().trim().max(64).regex(/^[A-Za-z0-9_./-]*$/, 'invalid_code').nullable().optional()
}).strict();
const updateLocationSchema = locationSchema.partial().extend({ archived: z.boolean().optional() }).strict();
const membersSchema = z.object({
  add: z.array(z.string().trim().min(1).max(36)).max(1000).default([]),
  remove: z.array(z.string().trim().min(1).max(36)).max(1000).default([])
}).strict();

const isDuplicate = (e: unknown) => (e as { code?: string })?.code === 'ER_DUP_ENTRY';

export function registerLocationRoutes(app: FastifyInstance): void {
  const audit = (session: { uid: string; username: string }, action: string, id: string, detail: Record<string, unknown> | null) =>
    app.db.insertInto('global_audit_log').values({
      id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
      action, target_type: 'location', target_id: id, detail_json: detail ? JSON.stringify(detail) : null
    }).execute();
  const requireManager = async (req: Parameters<typeof requireAdmin>[0]) => {
    const session = requireAdmin(req);
    if (session.role === 'superadmin') return session;
    const permissions = await loadPermissions(app.db, session);
    if (!permissions.canManageUsers && !permissions.settingsDevices) throw { statusCode: 403, message: 'forbidden' };
    return session;
  };
  const tree = () => app.db.selectFrom('locations').select(['id', 'parent_id']).execute();
  // MariaDB wertet NULL in einem eindeutigen Index nie als gleich: auf oberster Ebene wird deshalb selbst geprueft.
  const nameTaken = async (name: string, parentId: string | null, exceptId: string | null) => {
    const row = await app.db.selectFrom('locations').select('id').where('name', '=', name)
      .$if(parentId === null, qb => qb.where('parent_id', 'is', null)).$if(parentId !== null, qb => qb.where('parent_id', '=', parentId as string))
      .$if(exceptId !== null, qb => qb.where('id', '!=', exceptId as string)).executeTakeFirst();
    return !!row;
  };

  // GET /api/v2/locations - alle Rollen. Normale Konten sehen nur aktive Standorte und erfahren, welche ihre
  // eigenen sind (Auswahl im Ticketformular); Admins zusaetzlich archivierte und die Zahl der Personen und Geraete.
  app.get('/api/v2/locations', async (req, reply) => {
    try {
      const session = requireSession(req);
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      const [rows, own, counts, devices] = await Promise.all([
        app.db.selectFrom('locations').select(['id', 'name', 'address', 'archived', 'parent_id', 'kind', 'code', 'plan_width'])
          .$if(!isAdmin, qb => qb.where('archived', '=', false)).orderBy('name', 'asc').execute(),
        app.db.selectFrom('user_locations').select('location_id').where('user_id', '=', session.uid).execute(),
        isAdmin ? app.db.selectFrom('user_locations').select(eb => ['location_id', eb.fn.countAll<number>().as('n')]).groupBy('location_id').execute() : Promise.resolve([]),
        isAdmin ? app.db.selectFrom('devices').select(eb => ['location_id', eb.fn.countAll<number>().as('n')]).where('archived_at', 'is', null)
          .where('location_id', 'is not', null).groupBy('location_id').execute() : Promise.resolve([])
      ]);
      const mine = new Set(own.map(row => row.location_id));
      const members = new Map(counts.map(row => [row.location_id, Number(row.n)]));
      const deviceCounts = new Map(devices.map(row => [row.location_id as string, Number(row.n)]));
      return reply.send({ locations: rows.map(row => ({
        id: row.id, name: row.name, address: row.address, archived: !!row.archived, assigned: mine.has(row.id),
        parent_id: row.parent_id, kind: row.kind, code: row.code,
        ...(isAdmin ? { member_count: members.get(row.id) ?? 0, device_count: deviceCounts.get(row.id) ?? 0, has_plan: row.plan_width !== null } : {})
      })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/locations', async (req, reply) => {
    try {
      const session = await requireManager(req);
      const parsed = locationSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const parentId = parsed.data.parent_id || null;
      const problem = treeParentProblem(await tree(), null, parentId);
      if (problem) return reply.code(400).send({ error: problem });
      if (await nameTaken(parsed.data.name, parentId, null)) return reply.code(409).send({ error: 'location_exists' });
      const id = randomUUID();
      try {
        await app.db.insertInto('locations').values({
          id, name: parsed.data.name, address: parsed.data.address || null, parent_id: parentId,
          kind: parsed.data.kind ?? (parentId ? 'room' : 'site'), code: parsed.data.code || null
        }).execute();
      } catch (e) {
        if (isDuplicate(e)) return reply.code(409).send({ error: 'location_exists' });
        throw e;
      }
      await audit(session, 'location.created', id, { name: parsed.data.name, parent_id: parentId });
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/locations/:id', async (req, reply) => {
    try {
      const session = await requireManager(req);
      const { id } = req.params as { id: string };
      const parsed = updateLocationSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const current = await app.db.selectFrom('locations').select(['id', 'name', 'parent_id']).where('id', '=', id).executeTakeFirst();
      if (!current) return reply.code(404).send({ error: 'not_found' });
      const updates: Record<string, unknown> = {};
      if (parsed.data.name !== undefined) updates.name = parsed.data.name;
      if (parsed.data.address !== undefined) updates.address = parsed.data.address || null;
      if (parsed.data.archived !== undefined) updates.archived = parsed.data.archived;
      if (parsed.data.kind !== undefined) updates.kind = parsed.data.kind;
      if (parsed.data.code !== undefined) updates.code = parsed.data.code || null;
      if (parsed.data.parent_id !== undefined) {
        const problem = treeParentProblem(await tree(), id, parsed.data.parent_id || null);
        if (problem) return reply.code(400).send({ error: problem });
        updates.parent_id = parsed.data.parent_id || null;
      }
      if (updates.name !== undefined || updates.parent_id !== undefined) {
        const name = String(updates.name ?? current.name);
        const parentId = updates.parent_id !== undefined ? updates.parent_id as string | null : current.parent_id;
        if (await nameTaken(name, parentId, id)) return reply.code(409).send({ error: 'location_exists' });
      }
      if (Object.keys(updates).length) {
        try {
          await app.db.updateTable('locations').set(updates).where('id', '=', id).execute();
        } catch (e) {
          if (isDuplicate(e)) return reply.code(409).send({ error: 'location_exists' });
          throw e;
        }
        await audit(session, 'location.updated', id, updates);
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Ein Standort mit Tickets, Geraeten oder untergeordneten Orten wird nicht geloescht, sondern archiviert --
  // sonst verloeren diese ihren Bezug, und die Auswertung je Standort stimmte nicht mehr.
  app.delete('/api/v2/locations/:id', async (req, reply) => {
    try {
      const session = await requireManager(req);
      const { id } = req.params as { id: string };
      const [ticket, device, child] = await Promise.all([
        app.db.selectFrom('tickets').select('id').where('location_id', '=', id).limit(1).executeTakeFirst(),
        app.db.selectFrom('devices').select('id').where('location_id', '=', id).limit(1).executeTakeFirst(),
        app.db.selectFrom('locations').select('id').where('parent_id', '=', id).limit(1).executeTakeFirst()
      ]);
      if (child) return reply.code(409).send({ error: 'location_has_children' });
      if (ticket || device) return reply.code(409).send({ error: 'location_in_use' });
      const deleted = await app.db.deleteFrom('locations').where('id', '=', id).executeTakeFirst();
      if (!Number(deleted.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      await audit(session, 'location.deleted', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/locations/:id/members - Personen zuordnen oder entfernen (weitere Standorte bleiben unberuehrt).
  app.patch('/api/v2/locations/:id/members', async (req, reply) => {
    try {
      const session = await requireManager(req);
      const { id } = req.params as { id: string };
      const parsed = membersSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await app.db.selectFrom('locations').select('id').where('id', '=', id).executeTakeFirst())) return reply.code(404).send({ error: 'not_found' });
      const add = [...new Set(parsed.data.add)];
      const remove = [...new Set(parsed.data.remove)].filter(userId => !add.includes(userId));
      if (add.length) {
        const known = await app.db.selectFrom('users').select('id').where('id', 'in', add).execute();
        if (known.length !== add.length) return reply.code(400).send({ error: 'invalid_user' });
        const present = new Set((await app.db.selectFrom('user_locations').select('user_id').where('location_id', '=', id).where('user_id', 'in', add).execute()).map(row => row.user_id));
        const missing = add.filter(userId => !present.has(userId));
        if (missing.length) await app.db.insertInto('user_locations').values(missing.map(user_id => ({ user_id, location_id: id }))).execute();
      }
      if (remove.length) await app.db.deleteFrom('user_locations').where('location_id', '=', id).where('user_id', 'in', remove).execute();
      await audit(session, 'location.members_updated', id, { added: add.length, removed: remove.length });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
