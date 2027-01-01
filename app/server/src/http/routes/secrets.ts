/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Modul "PassLink": vertrauliche Texte per Link weitergeben (auch an Personen ohne Konto).
// Verschluesselt wird ausschliesslich im Browser (web/js/secret-crypto.js, AES-256-GCM). Der Schluessel steht nur im
// Teil des Links nach "#" und erreicht den Server nie; gespeichert wird nur Chiffretext. Ist ein Zusatzpasswort
// gesetzt, gibt der Server den Chiffretext erst nach einem Passwortnachweis heraus und loescht die Nachricht nach
// MAX_FAILED_ATTEMPTS Fehlversuchen -- das Passwort laesst sich so nicht offline durchprobieren. Jeder Abruf braucht
// zusaetzlich einen aus dem Link-Schluessel abgeleiteten Zugangsnachweis: Wer nur die Kennung kennt, bekommt nichts,
// verbraucht keine Passwortversuche und kann eine Nachricht, die nach dem Oeffnen geloescht wird, nicht verbrauchen.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { hasPermission } from '../../domain/adminPermissions.js';
import { requireModule } from '../../domain/modules.js';
import { mysqlTimestamp } from '../../db/date.js';
import { requireAdmin } from './session.js';
import { routeError } from './routeError.js';
import { sendWebPage } from './staticAssets.js';

export const SECRET_EXPIRIES = { '10m': 10 * 60_000, '1h': 60 * 60_000, '1d': 24 * 60 * 60_000, '7d': 7 * 24 * 60 * 60_000 } as const;
export const MAX_FAILED_ATTEMPTS = 5;
export const MAX_ACTIVE_PER_USER = 50;
// 16 000 Zeichen Text ergeben hoechstens 64 KiB UTF-8; als base64url mit GCM-Tag unter 90 000 Zeichen.
export const MAX_CIPHERTEXT = 90_000;
const ID = /^[A-Za-z0-9_-]{22}$/;

const b64u = (length: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${length}}$`));
const createSchema = z.object({
  id: b64u(22),
  ciphertext: z.string().min(24).max(MAX_CIPHERTEXT).regex(/^[A-Za-z0-9_-]+$/),
  iv: b64u(16),
  salt: b64u(22),
  expiry: z.enum(Object.keys(SECRET_EXPIRIES) as [keyof typeof SECRET_EXPIRIES]),
  auth_hash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  access_hash: z.string().regex(/^[0-9a-f]{64}$/),
  once: z.boolean()
}).strict();
const openSchema = z.object({ access: b64u(43), auth: b64u(43).optional() }).strict();
const hashMatches = (proof: string, storedHex: string | null) => {
  if (!storedHex) return false;
  const actual = sha256(Buffer.from(proof, 'base64url'));
  const expected = Buffer.from(storedHex, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

// Eine Antwort fuer alles, was es nicht (mehr) gibt: unbekannt, abgelaufen, geloescht, falsches Format.
const gone = (reply: FastifyReply) => reply.code(404).header('cache-control', 'no-store').send({ error: 'not_found' });
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest();
// MariaDB liefert Date, Text ohne Zone ist UTC (mysqlTimestamp).
const millis = (value: Date | string) => (value instanceof Date ? value.getTime() : Date.parse(`${String(value).replace(' ', 'T')}Z`));
const iso = (value: Date | string) => new Date(millis(value)).toISOString();

export function registerSecretRoutes(app: FastifyInstance): void {
  const requireCreator = async (req: Parameters<typeof requireAdmin>[0]) => {
    const session = requireAdmin(req);
    await requireModule(app.db, 'secrets');
    if (!(await hasPermission(app.db, session, 'secrets'))) throw { statusCode: 403, message: 'forbidden' };
    return session;
  };
  const audit = (session: { uid: string; username: string }, action: string, id: string) =>
    app.db.insertInto('global_audit_log').values({
      id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
      action, target_type: 'secret', target_id: id, detail_json: null
    }).execute();

  app.post('/api/v2/secrets', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    try {
      const session = await requireCreator(req);
      const parsed = createSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_input' });
      const body = parsed.data;
      const now = new Date();
      const active = await app.db.selectFrom('secrets').select('id')
        .where('created_by_user_id', '=', session.uid).where('expires_at', '>', mysqlTimestamp(now) as any).execute();
      if (active.length >= MAX_ACTIVE_PER_USER) return reply.code(429).send({ error: 'too_many_secrets' });
      const expiresAt = new Date(now.getTime() + SECRET_EXPIRIES[body.expiry]);
      try {
        await app.db.insertInto('secrets').values({
          id: body.id, ciphertext: body.ciphertext, iv: body.iv, salt: body.salt, auth_hash: body.auth_hash, failed_attempts: 0,
          access_hash: body.access_hash, burn_after_reading: body.once,
          expiry: body.expiry, expires_at: mysqlTimestamp(expiresAt) as any, created_by_user_id: session.uid
        }).execute();
      } catch (e: any) {
        // Kennung schon vergeben (praktisch ausgeschlossen bei 128 Bit Zufall): der Browser erzeugt eine neue.
        if (e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062) return reply.code(409).send({ error: 'id_taken' });
        throw e;
      }
      await audit(session, 'secret.created', body.id);
      return reply.code(201).header('cache-control', 'no-store').send({ id: body.id, expires_at: expiresAt.toISOString() });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.get('/api/v2/secrets', async (req, reply) => {
    try {
      const session = await requireCreator(req);
      const rows = await app.db.selectFrom('secrets').select(['id', 'expiry', 'expires_at', 'created_at', 'auth_hash', 'burn_after_reading'])
        .where('created_by_user_id', '=', session.uid).where('expires_at', '>', mysqlTimestamp(new Date()) as any)
        .orderBy('created_at', 'desc').execute();
      return reply.header('cache-control', 'no-store').send({
        secrets: rows.slice(0, MAX_ACTIVE_PER_USER).map(row => ({ id: row.id, expiry: row.expiry, expires_at: iso(row.expires_at),
          created_at: iso(row.created_at), has_password: !!row.auth_hash, once: !!row.burn_after_reading }))
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/secrets/:id', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const session = await requireCreator(req);
      const { id } = req.params as { id: string };
      if (!ID.test(id)) return gone(reply);
      let query = app.db.deleteFrom('secrets').where('id', '=', id);
      if (session.role !== 'superadmin') query = query.where('created_by_user_id', '=', session.uid);
      const result = await query.executeTakeFirst();
      if (!Number(result.numDeletedRows ?? 0)) return gone(reply);
      await audit(session, 'secret.deleted', id);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Belegt einen Passwortversuch per Vergleichen-und-Setzen (n -> n+1 nur, wenn noch n). Liefert die Nummer des
  // Versuchs oder null, wenn die Nachricht weg oder alle Versuche verbraucht sind. Kommt der Wert unter starker
  // Konkurrenz nicht zustande, wird nicht geprueft (null) -- es gibt nie einen ungezaehlten Versuch.
  const reserveAttempt = async (id: string): Promise<number | null> => {
    for (let round = 0; round < 25; round++) {
      const current = await app.db.selectFrom('secrets').select('failed_attempts').where('id', '=', id).executeTakeFirst();
      const used = Number(current?.failed_attempts ?? MAX_FAILED_ATTEMPTS);
      if (!current || used >= MAX_FAILED_ATTEMPTS) return null;
      const result = await app.db.updateTable('secrets').set({ failed_attempts: used + 1 })
        .where('id', '=', id).where('failed_attempts', '=', used).executeTakeFirst();
      if (Number(result.numUpdatedRows ?? 0) === 1) return used + 1;
    }
    return null;
  };
  // Richtiges Passwort: den belegten Versuch wieder freigeben (gelingt das unter Konkurrenz nicht, bleibt er belegt).
  const releaseAttempt = async (id: string): Promise<void> => {
    for (let round = 0; round < 25; round++) {
      const current = await app.db.selectFrom('secrets').select('failed_attempts').where('id', '=', id).executeTakeFirst();
      const used = Number(current?.failed_attempts ?? 0);
      if (!current || used <= 0) return;
      const result = await app.db.updateTable('secrets').set({ failed_attempts: used - 1 })
        .where('id', '=', id).where('failed_attempts', '=', used).executeTakeFirst();
      if (Number(result.numUpdatedRows ?? 0) === 1) return;
    }
  };

  // Leseseite fuer den Link. Kein Verweis an andere Seiten (der Link samt Kennung bleibt hier), nichts
  // zwischenspeichern, nicht in Suchmaschinen. Die Seite selbst enthaelt keine Daten -- Vorschauen in Chats sehen
  // nur die leere Huelle.
  app.get('/s/:id', async (req, reply) => {
    reply.header('referrer-policy', 'no-referrer').header('x-robots-tag', 'noindex, nofollow').header('cache-control', 'no-store');
    if (!ID.test((req.params as { id: string }).id)) return gone(reply);
    return sendWebPage(req, reply, '/secret.html', false);
  });

  // Oeffentlich (ohne Anmeldung, ohne Cookies): Chiffretext fuer Personen mit dem Link.
  app.post('/api/v2/secrets/:id/open', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      reply.header('cache-control', 'no-store');
      const { id } = req.params as { id: string };
      const parsed = openSchema.safeParse(req.body ?? {});
      if (!ID.test(id) || !parsed.success) return gone(reply);
      // Ausgeschaltetes Modul: dieselbe Antwort wie "nicht vorhanden".
      try { await requireModule(app.db, 'secrets'); } catch { return gone(reply); }
      const row = await app.db.selectFrom('secrets').select(['ciphertext', 'iv', 'salt', 'auth_hash', 'access_hash', 'burn_after_reading', 'failed_attempts', 'expiry', 'expires_at'])
        .where('id', '=', id).executeTakeFirst();
      // Ohne passenden Zugangsnachweis (vollstaendiger Link) dieselbe Antwort wie "nicht vorhanden".
      if (!row || millis(row.expires_at) <= Date.now() || !hashMatches(parsed.data.access, row.access_hash)) return gone(reply);
      if (row.auth_hash) {
        if (!parsed.data.auth) return reply.code(401).send({ error: 'password_required', salt: row.salt, remaining: Math.max(0, MAX_FAILED_ATTEMPTS - Number(row.failed_attempts)) });
        // Erst einen der MAX_FAILED_ATTEMPTS Versuche atomar belegen, dann pruefen. So bekommen auch beliebig viele
        // parallele Anfragen zusammen nie mehr als MAX_FAILED_ATTEMPTS Versuche.
        const slot = await reserveAttempt(id);
        if (slot === null) return gone(reply);
        if (!hashMatches(parsed.data.auth, row.auth_hash)) {
          if (slot >= MAX_FAILED_ATTEMPTS) await app.db.deleteFrom('secrets').where('id', '=', id).execute();
          return reply.code(401).send({ error: 'wrong_password', salt: row.salt, remaining: Math.max(0, MAX_FAILED_ATTEMPTS - slot) });
        }
        if (!row.burn_after_reading) await releaseAttempt(id);
      }
      // Einmal-Nachricht: erst loeschen, dann herausgeben. Bei gleichzeitigen Abrufen gewinnt genau einer.
      if (row.burn_after_reading) {
        const removed = await app.db.deleteFrom('secrets').where('id', '=', id).executeTakeFirst();
        if (Number(removed.numDeletedRows ?? 0) !== 1) return gone(reply);
      }
      return reply.send({
        ciphertext: row.ciphertext, iv: row.iv, salt: row.salt, expiry: row.expiry,
        expires_at: iso(row.expires_at), has_password: !!row.auth_hash, once: !!row.burn_after_reading
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
