/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Etikettendrucker im Netzwerk: Der Browser erzeugt die Druckdaten (ZPL, EPL2 oder TSPL, siehe
// web/js/assets/label-output.js), der Server reicht sie per RAW/JetDirect an den Drucker weiter -- Browser koennen
// keine TCP-Verbindungen oeffnen. Ziele legt ausschliesslich ein Superadmin an, und nur die Druckerports 9100-9109
// sind erlaubt: Die Route kann so nie als Sprungbrett zu anderen Diensten im Netz dienen.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { connect, isIP } from 'node:net';
import { z } from 'zod';
import { singleLine } from '../../../domain/inputFields.js';
import { isForbiddenPrinterAddress, printDataProblem, resolvePrinterTarget } from '../../../domain/printData.js';
import { routeError } from '../routeError.js';
import { requireSuperadmin } from '../session.js';
import { assetAccess, auditAsset } from './shared.js';

export const PRINTER_LANGUAGES = ['zpl', 'epl', 'tspl'] as const;
export const PRINTER_DPI = [152, 203, 300, 600] as const;
export const MAX_PRINT_BYTES = 8 * 1024 * 1024;
const HOSTNAME = /^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(?:\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/;
const IPV6 = /^[0-9A-Fa-f:]{2,39}$/;
// Der eigene Rechner ist nie ein Etikettendrucker (auf 127.0.0.1:9100 lauschen z. B. Monitoring-Dienste).
const LOOPBACK = /^(localhost|localhost\.localdomain|127(\.\d{1,3}){3}|0(\.0){3}|::1?|0:0:0:0:0:0:0:[01])$/i;

export const printerSchema = z.object({
  name: singleLine(64).min(1),
  language: z.enum(PRINTER_LANGUAGES),
  dpi: z.union(PRINTER_DPI.map(value => z.literal(value)) as [z.ZodLiteral<152>, z.ZodLiteral<203>, z.ZodLiteral<300>, z.ZodLiteral<600>]),
  host: z.string().trim().max(253).refine(value => (HOSTNAME.test(value) || (value.includes(':') && IPV6.test(value))) && !LOOPBACK.test(value)
    && !(isIP(value) && isForbiddenPrinterAddress(value)), 'invalid_host'),
  port: z.number().int().min(9100).max(9109)
}).strict();
const printSchema = z.object({ data: z.string().min(1).max(Math.ceil(MAX_PRINT_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+=*$/) }).strict();

// Schickt die Daten an den Drucker und wartet, bis die Verbindung sauber geschlossen ist. Das Ziel wird vorher
// aufgeloest und geprueft (domain/printData.ts); verbunden wird genau mit der geprueften Adresse.
export async function sendRaw(host: string, port: number, data: Buffer, timeoutMs = 15_000): Promise<void> {
  const address = await resolvePrinterTarget(host);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address, port });
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      socket.destroy();
      if (error) reject(error); else resolve();
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('printer_timeout')));
    socket.once('error', error => finish(error));
    socket.once('connect', () => socket.end(data));
    socket.once('close', hadError => { if (!hadError) finish(); });
  });
}

export function registerPrinterRoutes(app: FastifyInstance, send: typeof sendRaw = sendRaw): void {
  // Liste fuer den Druckdialog; die Netzadresse sehen nur Superadmins.
  app.get('/api/v2/label-printers', async (req, reply) => {
    try {
      const access = await assetAccess(app, req);
      const rows = await app.db.selectFrom('label_printers').selectAll().orderBy('name', 'asc').execute();
      const superadmin = access.session.role === 'superadmin';
      return reply.send({ printers: rows.map(row => ({ id: row.id, name: row.name, language: row.language, dpi: row.dpi,
        ...(superadmin ? { host: row.host, port: row.port } : {}) })) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/label-printers', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await assetAccess(app, req);
      const parsed = printerSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_printer' });
      const id = randomUUID();
      await app.db.insertInto('label_printers').values({ id, ...parsed.data }).execute();
      await auditAsset(app.db, session, 'label_printer.created', 'label_printer', id, { name: parsed.data.name, language: parsed.data.language });
      return reply.code(201).send({ id });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/label-printers/:id', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const parsed = printerSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_printer' });
      const result = await app.db.updateTable('label_printers').set(parsed.data).where('id', '=', id).executeTakeFirst();
      if (!Number(result.numUpdatedRows ?? 0)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, session, 'label_printer.updated', 'label_printer', id, { name: parsed.data.name, language: parsed.data.language });
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.delete('/api/v2/label-printers/:id', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      await assetAccess(app, req);
      const { id } = req.params as { id: string };
      const result = await app.db.deleteFrom('label_printers').where('id', '=', id).executeTakeFirst();
      if (!Number(result.numDeletedRows ?? 0)) return reply.code(404).send({ error: 'not_found' });
      await auditAsset(app.db, session, 'label_printer.deleted', 'label_printer', id, null);
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Druckdaten an einen hinterlegten Drucker: nur mit dem Recht "Etiketten" und nur Daten, wie sie die Oberflaeche erzeugt.
  app.post('/api/v2/label-printers/:id/print', { bodyLimit: Math.ceil(MAX_PRINT_BYTES / 3) * 4 + 1024,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      await assetAccess(app, req, 'labels');
      const { id } = req.params as { id: string };
      const parsed = printSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_print_data' });
      const printer = await app.db.selectFrom('label_printers').selectAll().where('id', '=', id).executeTakeFirst();
      if (!printer) return reply.code(404).send({ error: 'not_found' });
      const data = Buffer.from(parsed.data.data, 'base64');
      const problem = printDataProblem(printer.language, data);
      if (problem) {
        req.log.warn({ printer: printer.id, problem }, 'Druckdaten abgelehnt');
        return reply.code(400).send({ error: 'invalid_print_data' });
      }
      try {
        await send(printer.host, printer.port, data);
      } catch (error) {
        if ((error as Error)?.message === 'printer_target_forbidden') return reply.code(409).send({ error: 'printer_target_forbidden' });
        req.log.warn({ printer: printer.id, reason: (error as { code?: string })?.code ?? (error as Error)?.message }, 'Etikettendrucker nicht erreichbar');
        return reply.code(503).send({ error: 'printer_unreachable' });
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
