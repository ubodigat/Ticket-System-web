/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Profilbilder
import type { FastifyInstance } from 'fastify';
import { AVATAR_MAX_BYTES, AVATAR_PRESET_COUNT, avatarDescriptor, inspectAvatarImage, loadAvatarsEnabled } from '../../../domain/avatar.js';
import { z } from 'zod';
import { requireSession } from '../session.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher } from '../../../crypto/fieldCrypto.js';
import { routeError } from '../routeError.js';
import { mysqlTimestamp } from '../../../db/date.js';
import type { UsersRouteDeps } from './shared.js';

export function registerAvatarRoutes(app: FastifyInstance, deps: UsersRouteDeps): void {
  // --- Profilbild: Vorlage waehlen oder eigenes Bild hochladen (nur fuer das eigene Konto) ---
  const avatarCtx = (userId: string) => ({
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'users', recordId: userId, fieldName: 'avatar_image'
  });

  // Eigenes Bild einer Person -- fuer alle angemeldeten Konten (wie Name im Personenverzeichnis).
  // Ausgeliefert wird nur, was die Pruefung beim Hochladen bestanden hat, mit festem Bildtyp und
  // ohne Ausfuehrungskontext (CSP sandbox, nosniff).
  app.get('/api/v2/users/:id/avatar', async (req, reply) => {
    try {
      requireSession(req);
      const { id } = req.params as { id: string };
      if (!(await loadAvatarsEnabled(app.db))) return reply.code(404).send({ error: 'not_found' });
      const row = await app.db.selectFrom('users').select(['avatar_image_enc', 'avatar_mime']).where('id', '=', id).executeTakeFirst();
      if (!row?.avatar_image_enc || !row.avatar_mime) return reply.code(404).send({ error: 'not_found' });
      const dek = await ensureDek(app.db, deps.keyProvider, 'users.avatar_image');
      const image = Buffer.from(fieldCipher.decryptField(row.avatar_image_enc, dek, avatarCtx(id)), 'base64');
      const info = inspectAvatarImage(image);
      if (!info) return reply.code(404).send({ error: 'not_found' });
      return reply
        .header('content-type', info.mime)
        .header('cache-control', 'private, max-age=86400')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('content-disposition', 'inline; filename="avatar"')
        .send(image);
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.put('/api/v2/users/me/avatar', async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await loadAvatarsEnabled(app.db))) return reply.code(403).send({ error: 'avatars_disabled' });
      const parsed = z.object({ preset: z.number().int().min(1).max(AVATAR_PRESET_COUNT).nullable() }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      await app.db.updateTable('users').set({
        avatar_preset: parsed.data.preset, avatar_image_enc: null, avatar_mime: null, avatar_updated_at: mysqlTimestamp()
      }).where('id', '=', session.uid).execute();
      return reply.send({ avatar: avatarDescriptor({ avatar_preset: parsed.data.preset }) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/users/me/avatar/image', {
    bodyLimit: 512 * 1024,
    config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: req => req.ticketSession?.uid ?? req.ip } }
  }, async (req, reply) => {
    try {
      const session = requireSession(req);
      if (!(await loadAvatarsEnabled(app.db))) return reply.code(403).send({ error: 'avatars_disabled' });
      const parsed = z.object({ data_b64: z.string().min(1).max(Math.ceil(AVATAR_MAX_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_image' });
      const image = Buffer.from(parsed.data.data_b64, 'base64');
      const info = inspectAvatarImage(image);
      if (!info) return reply.code(400).send({ error: 'invalid_image' });
      const dek = await ensureDek(app.db, deps.keyProvider, 'users.avatar_image');
      const updatedAt = mysqlTimestamp();
      await app.db.updateTable('users').set({
        avatar_preset: null, avatar_mime: info.mime, avatar_updated_at: updatedAt,
        avatar_image_enc: fieldCipher.encryptField(image.toString('base64'), dek, avatarCtx(session.uid))
      }).where('id', '=', session.uid).execute();
      return reply.send({ avatar: avatarDescriptor({ avatar_mime: info.mime, avatar_updated_at: updatedAt }) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/users/me/avatar', async (req, reply) => {
    try {
      const session = requireSession(req);
      await app.db.updateTable('users').set({ avatar_preset: null, avatar_image_enc: null, avatar_mime: null, avatar_updated_at: mysqlTimestamp() })
        .where('id', '=', session.uid).execute();
      return reply.send({ avatar: avatarDescriptor({}) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
