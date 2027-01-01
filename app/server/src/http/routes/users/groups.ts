/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gruppen und Mitgliedschaften
import type { FastifyInstance } from 'fastify';
import { validateGroupParent } from '../../../domain/groups.js';
import { recalculateOpenTickets } from '../../../domain/slaCalendar.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin } from '../session.js';
import { routeError } from '../routeError.js';
import type { UserHelpers } from './shared.js';

const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(128),
  is_default: z.boolean().default(false),
  parent_id: z.string().trim().min(1).max(36).nullable().optional()
});

const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
  is_default: z.boolean().optional(),
  parent_id: z.string().trim().min(1).max(36).nullable().optional()
});

export function registerGroupRoutes(app: FastifyInstance, helpers: UserHelpers): void {
  const { hasAdminPermission } = helpers;

  // --- Gruppen ---

  // PATCH /api/v2/groups/:id/members - Personen einer Gruppe hinzufuegen/entfernen (weitere
  // Gruppen der Personen bleiben unberuehrt).
  const groupMembersSchema = z.object({
    add: z.array(z.string().trim().min(1).max(36)).max(1000).default([]),
    remove: z.array(z.string().trim().min(1).max(36)).max(1000).default([])
  }).strict();

  app.patch('/api/v2/groups/:id/members', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = groupMembersSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await app.db.selectFrom('groups').select('id').where('id', '=', id).executeTakeFirst())) return reply.code(404).send({ error: 'not_found' });
      const add = [...new Set(parsed.data.add)];
      const remove = [...new Set(parsed.data.remove)].filter(userId => !add.includes(userId));
      // Security-Audit R-53: Gruppen entscheiden, welche Tickets ein Admin sieht. Ohne diese Pruefung konnte jede
      // Person mit "Benutzerverwaltung" sich selbst in jede Gruppe eintragen, etwa "Personal", und den Schutz fremder
      // Admin-Konten umgehen, den der Weg ueber das Konto (accounts.ts) bereits mit 403 ablehnt.
      if (session.role !== 'superadmin') {
        const ids = [...add, ...remove];
        const privileged = ids.length ? await app.db.selectFrom('users').select('id')
          .where('id', 'in', ids).where('role', '!=', 'user').execute() : [];
        if (privileged.length) return reply.code(403).send({ error: 'privileged_account_superadmin_only' });
      }
      if (add.length) {
        const known = await app.db.selectFrom('users').select('id').where('id', 'in', add).execute();
        if (known.length !== add.length) return reply.code(400).send({ error: 'invalid_user' });
        const present = new Set((await app.db.selectFrom('user_groups').select('user_id').where('group_id', '=', id).where('user_id', 'in', add).execute()).map(row => row.user_id));
        const missing = add.filter(userId => !present.has(userId));
        if (missing.length) await app.db.insertInto('user_groups').values(missing.map(user_id => ({ user_id, group_id: id }))).execute();
      }
      if (remove.length) await app.db.deleteFrom('user_groups').where('group_id', '=', id).where('user_id', 'in', remove).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        // Security-Audit R-56: Wer wann in welche Gruppe kam, muss belegbar sein -- nur Zahlen genuegen nicht.
        action: 'group.members_updated', target_type: 'group', target_id: id,
        detail_json: JSON.stringify({ added: add.slice(0, 100), removed: remove.slice(0, 100), added_count: add.length, removed_count: remove.length })
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/groups
  app.get('/api/v2/groups', async (req, reply) => {
    try {
      requireSession(req);
      const groups = await app.db.selectFrom('groups').selectAll().orderBy('name', 'asc').execute();
      return reply.send({ groups });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/groups (nur Admin)
  app.post('/api/v2/groups', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const parsed = createGroupSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const parentId = parsed.data.parent_id ?? null;
      if (parentId) {
        const problem = validateGroupParent(null, parentId, await app.db.selectFrom('groups').select(['id', 'parent_id']).execute());
        if (problem) return reply.code(400).send({ error: problem });
      }
      const id = randomUUID();
      await app.db.insertInto('groups').values({ id, name: parsed.data.name, is_default: parsed.data.is_default, parent_id: parentId }).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'group.created', target_type: 'group', target_id: id, detail_json: JSON.stringify({ name: parsed.data.name })
      }).execute();
      return reply.code(201).send({ id, name: parsed.data.name });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/groups/:id (nur Admin) - bisher nur Umbenennen/Default-Flag
  app.patch('/api/v2/groups/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      const parsed = updateGroupSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const updates: Record<string, unknown> = {};
      if (parsed.data.name !== undefined) updates.name = parsed.data.name;
      if (parsed.data.is_default !== undefined) updates.is_default = parsed.data.is_default;
      if (parsed.data.parent_id !== undefined) {
        // Security-Audit R-53: Eine Gruppe unter die eigene zu haengen verschafft Einblick in ihre Tickets.
        if (session.role !== 'superadmin') return reply.code(403).send({ error: 'group_move_superadmin_only' });
        const groups = await app.db.selectFrom('groups').select(['id', 'parent_id']).execute();
        if (!groups.some(group => group.id === id)) return reply.code(404).send({ error: 'not_found' });
        const problem = validateGroupParent(id, parsed.data.parent_id, groups);
        if (problem) return reply.code(400).send({ error: problem });
        updates.parent_id = parsed.data.parent_id;
      }
      if (Object.keys(updates).length) {
        await app.db.updateTable('groups').set(updates).where('id', '=', id).execute();
        // Untergruppen erben den Geschaeftszeiten-Kalender ihres Standorts.
        if (updates.parent_id !== undefined) await recalculateOpenTickets(app.db);
        await app.db.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
          action: 'group.updated', target_type: 'group', target_id: id, detail_json: JSON.stringify(updates)
        }).execute();
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // DELETE /api/v2/groups/:id (nur Admin)
  app.delete('/api/v2/groups/:id', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasAdminPermission(session, 'canManageUsers'))) return reply.code(403).send({ error: 'forbidden' });
      const { id } = req.params as { id: string };
      // Untergruppen bleiben erhalten und rutschen eine Ebene nach oben.
      const deleted = await app.db.selectFrom('groups').select('parent_id').where('id', '=', id).executeTakeFirst();
      await app.db.updateTable('groups').set({ parent_id: deleted?.parent_id ?? null }).where('parent_id', '=', id).execute();
      await app.db.deleteFrom('groups').where('id', '=', id).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'group.deleted', target_type: 'group', target_id: id, detail_json: null
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
