/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Idempotency-Key fuer anlegende Anfragen (Ticket, Nachricht, Notiz, Zeitbuchung, Aufgabe, Geraet).
// Bricht die Verbindung ab, nachdem der Server gebucht hat, schickt die Mobil-App dieselbe Anfrage mit demselben
// Schluessel erneut und bekommt die erste Antwort zurueck -- statt eines zweiten Tickets oder einer doppelten Zeit.
// Ohne Header aendert sich nichts (Weboberflaeche, aeltere Apps). Gespeichert wird je Person und Schluessel ein
// Fingerabdruck der Anfrage und die verschluesselte Antwort; nach 24 Stunden verfallen die Eintraege.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_FORMAT = /^[A-Za-z0-9_-]{8,64}$/;
const PURPOSE = 'idempotency_keys.response';

export const IDEMPOTENT_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/v2/tickets',
  'POST /api/v2/tickets/:id/messages',
  'POST /api/v2/tickets/:id/notes',
  'POST /api/v2/tickets/:id/time-entries',
  'POST /api/v2/tickets/:id/todos',
  // Timer: ein wiederholter Start/Stopp nach Verbindungsabbruch liefert die erste Antwort erneut, statt mit
  // If-Match an der eigenen, bereits erhoehten Revision zu scheitern (412) oder einen Konflikt (409) zu melden.
  'POST /api/v2/work-timer',
  'POST /api/v2/work-timer/:id/stop',
  'POST /api/v2/work-timer/:id/pause',
  'POST /api/v2/work-timer/:id/resume',
  'POST /api/v2/work-timer/:id/complete',
  'POST /api/v2/todos',
  'POST /api/v2/devices'
]);

declare module 'fastify' {
  interface FastifyRequest {
    idempotencyKey?: string | undefined;
  }
}

export interface IdempotencyDeps { env: Env; keyProvider: KeyProvider }

/** Gleicher Schluessel mit anderer Anfrage (andere Route, anderes Ticket, anderer Inhalt) ist ein Fehler, kein Treffer. */
export function requestFingerprint(req: Pick<FastifyRequest, 'method' | 'url' | 'body'>): string {
  return createHash('sha256').update(`${req.method} ${req.url}\n${JSON.stringify(req.body ?? null)}`).digest('hex');
}

const aad = (env: Env, uid: string, key: string) =>
  ({ installationId: env.INSTALLATION_ID, tableName: 'idempotency_keys', recordId: `${uid}:${key}`, fieldName: 'response' });

const expired = (createdAt: Date | string) => Date.now() - new Date(createdAt).getTime() > IDEMPOTENCY_TTL_MS;

export function registerIdempotency(app: FastifyInstance, deps: IdempotencyDeps): void {
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    const raw = req.headers[IDEMPOTENCY_HEADER];
    const session = req.ticketSession;
    if (raw === undefined || !session || !IDEMPOTENT_ROUTES.has(`${req.method} ${req.routeOptions.url}`)) return;
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (!key || !KEY_FORMAT.test(key)) return reply.code(400).send({ error: 'invalid_idempotency_key' });
    const fingerprint = requestFingerprint(req);
    const existing = await app.db.selectFrom('idempotency_keys').selectAll()
      .where('user_id', '=', session.uid).where('idem_key', '=', key).executeTakeFirst();
    if (existing && !expired(existing.created_at)) {
      if (existing.fingerprint !== fingerprint) return reply.code(422).send({ error: 'idempotency_key_reused' });
      // Erste Anfrage laeuft noch: nicht parallel ein zweites Mal ausfuehren.
      if (existing.status === null || !existing.response_enc) {
        return reply.code(409).header('retry-after', '2').send({ error: 'idempotency_in_progress' });
      }
      const dek = await ensureDek(app.db, deps.keyProvider, PURPOSE);
      const body = fieldCipher.decryptField(Buffer.from(existing.response_enc), dek, aad(deps.env, session.uid, key));
      return reply.code(existing.status).header('idempotent-replayed', 'true').type('application/json; charset=utf-8').send(body);
    }
    // Abgelaufene Eintraege dieser Person aufraeumen (klein halten, ohne eigenen Hintergrundjob).
    await app.db.deleteFrom('idempotency_keys').where('user_id', '=', session.uid)
      .where('created_at', '<', new Date(Date.now() - IDEMPOTENCY_TTL_MS)).execute();
    if (existing) await app.db.deleteFrom('idempotency_keys').where('user_id', '=', session.uid).where('idem_key', '=', key).execute();
    try {
      await app.db.insertInto('idempotency_keys').values({ user_id: session.uid, idem_key: key, fingerprint, status: null, response_enc: null }).execute();
    } catch {
      // Gleichzeitige zweite Anfrage mit demselben Schluessel (Primaerschluessel verletzt).
      return reply.code(409).header('retry-after', '2').send({ error: 'idempotency_in_progress' });
    }
    req.idempotencyKey = key;
  });

  app.addHook('onSend', async (req, reply, payload) => {
    const key = req.idempotencyKey;
    const session = req.ticketSession;
    if (!key || !session) return payload;
    req.idempotencyKey = undefined;
    try {
      // Nur Erfolge werden wiederholt; nach einem Fehler darf derselbe Schluessel erneut versucht werden.
      if (reply.statusCode >= 300 || typeof payload !== 'string') {
        await app.db.deleteFrom('idempotency_keys')
          .where('user_id', '=', session.uid).where('idem_key', '=', key).execute();
        return payload;
      }
      const dek = await ensureDek(app.db, deps.keyProvider, PURPOSE);
      const response_enc = fieldCipher.encryptField(payload, dek, aad(deps.env, session.uid, key));
      await app.db.updateTable('idempotency_keys').set({ status: reply.statusCode, response_enc })
        .where('user_id', '=', session.uid).where('idem_key', '=', key).execute();
    } catch (err) {
      req.log.error({ err }, 'Idempotency-Antwort konnte nicht gespeichert werden');
    }
    return payload;
  });
}
