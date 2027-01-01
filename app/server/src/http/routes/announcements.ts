/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Modul Ankuendigungen: Hinweise an alle, nur an Benutzer oder nur an das Support-Team, optional auf einen
// Standort begrenzt und mit Zeitraum (z. B. geplante Wartung). Erscheinen als Banner im Dashboard und im Board.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { optionalIdField, singleLine } from '../../domain/inputFields.js';
import { hasPermission } from '../../domain/adminPermissions.js';
import { requireModule } from '../../domain/modules.js';
import { mysqlTimestamp } from '../../db/date.js';
import { requireSession, requireAdmin } from './session.js';
import { routeError } from './routeError.js';

export const ANNOUNCEMENT_LEVELS = ['info', 'success', 'warning', 'maintenance'] as const;
const moment = z.string().datetime({ offset: true }).nullable().optional();
const announcementSchema = z.object({
  title: singleLine(200).min(1),
  body: z.string().trim().min(1).max(5000),
  level: z.enum(ANNOUNCEMENT_LEVELS).default('info'),
  audience: z.enum(['all', 'users', 'admins']).default('all'),
  location_id: optionalIdField.nullable().optional(),
  starts_at: moment,
  ends_at: moment
}).strict();
const updateSchema = announcementSchema.partial().strict();

const period = (startsAt: string | null | undefined, endsAt: string | null | undefined) =>
  !startsAt || !endsAt || new Date(endsAt).getTime() > new Date(startsAt).getTime();
const toDb = (value: string | null | undefined) => (value ? mysqlTimestamp(new Date(value)) : null);

// Sichtbar fuer eine Person: Zeitraum laeuft, Zielgruppe passt, Standort passt (Admins sehen alle Standorte).
export function announcementVisible(row: { audience: string; location_id: string | null; starts_at: Date | null; ends_at: Date | null },
  viewer: { role: string; locationIds: readonly string[] }, now = Date.now()): boolean {
  const isAdmin = viewer.role === 'admin' || viewer.role === 'superadmin';
  if (row.starts_at && new Date(row.starts_at).getTime() > now) return false;
  if (row.ends_at && new Date(row.ends_at).getTime() <= now) return false;
  if (row.audience === 'users' && isAdmin) return false;
  if (row.audience === 'admins' && !isAdmin) return false;
  return !row.location_id || isAdmin || viewer.locationIds.includes(row.location_id);
}

export function registerAnnouncementRoutes(app: FastifyInstance): void {
  const requireEditor = async (req: Parameters<typeof requireAdmin>[0]) => {
    const session = requireAdmin(req);
    await requireModule(app.db, 'announcements');
    if (!(await hasPermission(app.db, session, 'announcements'))) throw { statusCode: 403, message: 'forbidden' };
    return session;
  };
  const checkLocation = async (id: string | null | undefined) =>
    !id || !!(await app.db.selectFrom('locations').select('id').where('id', '=', id).executeTakeFirst());
  const audit = (session: { uid: string; username: string }, action: string, id: string, detail: Record<string, unknown> | null) =>
    app.db.insertInto('global_audit_log').values({
      id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
      action, target_type: 'announcement', target_id: id, detail_json: detail ? JSON.stringify(detail) : null
    }).execute();

  // GET /api/v2/announcements/active - was die angemeldete Person gerade sehen soll.
  app.get('/api/v2/announcements/active', async (req, reply) => {
    try {
      const session = requireSession(req);
      await requireModule(app.db, 'announcements');
      const now = new Date();
      const [rows, own] = await Promise.all([
        app.db.selectFrom('announcements').select(['id', 'title', 'body', 'level', 'audience', 'location_id', 'starts_at', 'ends_at', 'updated_at'])
          .where(eb => eb.or([eb('ends_at', 'is', null), eb('ends_at', '>', now)]))
          .orderBy('created_at', 'desc').limit(50).execute(),
        app.db.selectFrom('user_locations').select('location_id').where('user_id', '=', session.uid).execute()
      ]);
      const viewer = { role: session.role, locationIds: own.map(row => row.location_id) };
      return reply.send({ announcements: rows.filter(row => announcementVisible(row, viewer, now.getTime())) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // GET /api/v2/announcements - Verwaltung: alle, auch geplante und abgelaufene.
  app.get('/api/v2/announcements', async (req, reply) => {
    try {
      await requireEditor(req);
      const announcements = await app.db.selectFrom('announcements').selectAll().orderBy('created_at', 'desc').limit(500).execute();
      return reply.send({ announcements });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/announcements', async (req, reply) => {
    try {
      const session = await requireEditor(req);
      const parsed = announcementSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!period(parsed.data.starts_at, parsed.data.ends_at)) return reply.code(400).send({ error: 'invalid_period' });
      if (!(await checkLocation(parsed.data.location_id))) return reply.code(400).send({ error: 'invalid_location' });
      const id = randomUUID();
      await app.db.insertInto('announcements').values({
        id, title: parsed.data.title, body: parsed.data.body, level: parsed.data.level, audience: parsed.data.audience,
        location_id: parsed.data.location_id || null, starts_at: toDb(parsed.data.starts_at), ends_at: toDb(parsed.data.ends_at),
        created_by_user_id: session.uid, created_by_username: session.username
      }).execute();
      await audit(session, 'announcement.created', id, { title: parsed.data.title });
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/announcements/:id', async (req, reply) => {
    try {
      const session = await requireEditor(req);
      const { id } = req.params as { id: string };
      const parsed = updateSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const current = await app.db.selectFrom('announcements').select(['starts_at', 'ends_at']).where('id', '=', id).executeTakeFirst();
      if (!current) return reply.code(404).send({ error: 'not_found' });
      const iso = (value: Date | null) => (value ? new Date(value).toISOString() : null);
      const startsAt = parsed.data.starts_at !== undefined ? parsed.data.starts_at : iso(current.starts_at);
      const endsAt = parsed.data.ends_at !== undefined ? parsed.data.ends_at : iso(current.ends_at);
      if (!period(startsAt, endsAt)) return reply.code(400).send({ error: 'invalid_period' });
      if (!(await checkLocation(parsed.data.location_id))) return reply.code(400).send({ error: 'invalid_location' });
      const updates: Record<string, unknown> = { updated_at: mysqlTimestamp() };
      for (const key of ['title', 'body', 'level', 'audience'] as const) if (parsed.data[key] !== undefined) updates[key] = parsed.data[key];
      if (parsed.data.location_id !== undefined) updates.location_id = parsed.data.location_id || null;
      if (parsed.data.starts_at !== undefined) updates.starts_at = toDb(parsed.data.starts_at);
      if (parsed.data.ends_at !== undefined) updates.ends_at = toDb(parsed.data.ends_at);
      await app.db.updateTable('announcements').set(updates).where('id', '=', id).execute();
      await audit(session, 'announcement.updated', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/announcements/:id', async (req, reply) => {
    try {
      const session = await requireEditor(req);
      const { id } = req.params as { id: string };
      const deleted = await app.db.deleteFrom('announcements').where('id', '=', id).executeTakeFirst();
      if (!Number(deleted.numDeletedRows)) return reply.code(404).send({ error: 'not_found' });
      await audit(session, 'announcement.deleted', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
