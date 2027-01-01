/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Eigene Symbole (domain/assetIcons.ts): Lesen alle mit Zugriff auf die Geraeteverwaltung, Hochladen und Loeschen nur
// mit dem Recht "Geraete-Grundeinstellungen". Ein geloeschtes Symbol verschwindet auch bei Geraeten und Plan-Objekten.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ICON_MAX_BYTES, MAX_CUSTOM_ICONS } from '../../../domain/assetIcons.js';
import { planImageMime } from '../../../domain/floorPlans.js';
import { singleLine } from '../../../domain/inputFields.js';
import { routeError } from '../routeError.js';
import { assetAccess, auditAsset } from './shared.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const iconSchema = z.object({
  name: singleLine(64).min(1),
  data: z.string().min(1).max(Math.ceil(ICON_MAX_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+=*$/)
}).strict();

export function registerAssetIconRoutes(app: FastifyInstance): void {
  app.get('/api/v2/asset-icons', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const icons = await app.db.selectFrom('asset_icons').select(['id', 'name']).orderBy('name', 'asc').limit(MAX_CUSTOM_ICONS).execute();
      return reply.send({ icons });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/asset-icons/:id/image', async (req, reply) => {
    try {
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' });
      const row = await app.db.selectFrom('asset_icons').select(['mime_type', 'data']).where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      return reply.header('content-type', row.mime_type).header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=86400')
        .header('content-security-policy', "default-src 'none'").send(row.data);
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/asset-icons', { bodyLimit: Math.ceil(ICON_MAX_BYTES / 3) * 4 + 1024, config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const parsed = iconSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      const data = Buffer.from(parsed.data.data, 'base64');
      if (!data.length || data.length > ICON_MAX_BYTES) return reply.code(413).send({ error: 'file_too_large' });
      const mime = planImageMime(data.subarray(0, 16));
      if (!mime) return reply.code(415).send({ error: 'invalid_image' });
      const count = await app.db.selectFrom('asset_icons').select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst();
      if (Number(count?.n ?? 0) >= MAX_CUSTOM_ICONS) return reply.code(409).send({ error: 'too_many_icons' });
      const id = randomUUID();
      await app.db.insertInto('asset_icons').values({ id, name: parsed.data.name, mime_type: mime, data }).execute();
      await auditAsset(app.db, access.session, 'asset_icon.created', 'asset_icon', id, { name: parsed.data.name, size: data.length });
      return reply.send({ id, name: parsed.data.name });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/asset-icons/:id', async (req, reply) => {
    try {
      const access = await assetAccess(app, req, 'settings');
      const { id } = req.params as { id: string };
      if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' });
      const row = await app.db.selectFrom('asset_icons').select(['name']).where('id', '=', id).executeTakeFirst();
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const ref = `img:${id}`;
      await app.db.transaction().execute(async trx => {
        await trx.updateTable('devices').set({ icon: null }).where('icon', '=', ref).execute();
        await trx.updateTable('location_plan_items').set({ icon: null }).where('icon', '=', ref).execute();
        await trx.deleteFrom('asset_icons').where('id', '=', id).execute();
      });
      await auditAsset(app.db, access.session, 'asset_icon.deleted', 'asset_icon', id, { name: row.name });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
