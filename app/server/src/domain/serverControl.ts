/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Steueranschluss der laufenden App fuer Befehle auf dem Server (cli/server.js certificate). Ein eigener
// Unix-Socket in einem Verzeichnis, das nur der App-Benutzer betreten darf: nicht ueber das Netz und auch nicht
// fuer Webserver, Office-Vorschau oder Virenscanner erreichbar. Wer ihn benutzen kann, ist root auf dem Server und
// koennte Einstellungen und Schluessel ohnehin lesen und aendern -- deshalb hier kein Passwort und kein 2FA-Code.
import { createServer, request, type Server } from 'node:http';
import { z } from 'zod';
import type { ServerRuntime } from './serverRuntime.js';

const MAX_BODY = 128 * 1024;
const importBody = z.object({
  // Ohne Adresse: Erneuerung des bereits benutzten Zertifikats (certbot-Hook), nie ein Wechsel der Einstellung.
  address: z.string().max(253).optional(), certificatePem: z.string().max(65536), privateKeyPem: z.string().max(16384)
}).strict();

export type ImportResult = { url: string; newCa: boolean } | { skipped: 'not_in_use' | 'other_certificate' };
export interface ControlDeps {
  server: Pick<ServerRuntime, 'importCertificate'>;
  onImported(detail: { address: string }): Promise<unknown>;
}

export function createServerControl({ server, onImported }: ControlDeps): Server {
  const handle = async (raw: string): Promise<{ status: number; body: unknown }> => {
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return { status: 400, body: { error: 'invalid_body' } }; }
    const parsed = importBody.safeParse(input);
    if (!parsed.success) return { status: 400, body: { error: 'invalid_body' } };
    try {
      const result = await server.importCertificate(parsed.data);
      if ('url' in result) await onImported({ address: new URL(result.url).hostname });
      return { status: 200, body: result };
    } catch (error) {
      const known = error as { statusCode?: number; message: string };
      return known.statusCode ? { status: known.statusCode, body: { error: known.message } } : { status: 500, body: { error: 'internal_error' } };
    }
  };
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.method !== 'POST' || req.url !== '/certificate') { req.resume(); send(404, { error: 'not_found' }); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= MAX_BODY) chunks.push(chunk); });
    req.on('error', () => undefined);
    req.on('end', () => {
      if (size > MAX_BODY) { send(413, { error: 'too_large' }); return; }
      void handle(Buffer.concat(chunks).toString('utf8')).then(result => send(result.status, result.body));
    });
  });
}

// PEM-Text (Zertifikatskette und Schluessel hintereinander, beliebige Reihenfolge) fuer die Uebernahme aufteilen.
export function splitPem(text: string): { certificatePem: string; privateKeyPem: string } {
  const block = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
  return { certificatePem: (text.match(block) ?? []).join('\n'), privateKeyPem: text.replace(block, '').trim() };
}

export function requestImport(socketPath: string, body: z.infer<typeof importBody>): Promise<ImportResult> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, method: 'POST', path: '/certificate', headers: { 'content-type': 'application/json' }, timeout: 120_000 }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const answer = JSON.parse(text) as ImportResult & { error?: string };
          if (res.statusCode === 200) resolve(answer); else reject(new Error(answer.error ?? 'internal_error'));
        } catch { reject(new Error('internal_error')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('app_unreachable')));
    req.on('error', () => reject(new Error('app_unreachable')));
    req.end(JSON.stringify(body));
  });
}
