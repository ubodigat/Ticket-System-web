/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { Kysely } from 'kysely';
import type { Env } from '../config/env.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import type { Database } from '../db/types.js';

export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

// Inhalt eines in Teilstuecken gespeicherten Uploads (file_uploads/file_upload_chunks), Teil fuer Teil
// entschluesselt: im Arbeitsspeicher liegt nie mehr als ein Teilstueck. Fehlt ein Teil oder passt seine
// Laenge nicht, bricht das Lesen ab, statt eine unvollstaendige Datei zu liefern.
export async function* uploadContent(
  db: Kysely<Database>, deps: { env: Pick<Env, 'INSTALLATION_ID'>; keyProvider: KeyProvider }, id: string, size: number
): AsyncGenerator<Buffer> {
  const dek = await ensureDek(db, deps.keyProvider, 'file_uploads.data');
  for (let part = 0, offset = 0; offset < size; part++) {
    const chunk = await db.selectFrom('file_upload_chunks').select('data_enc').where('upload_id', '=', id).where('part', '=', part).executeTakeFirstOrThrow();
    const decoded = Buffer.from(fieldCipher.decryptField(chunk.data_enc, dek,
      { installationId: deps.env.INSTALLATION_ID, tableName: 'file_uploads', recordId: `${id}:${part}`, fieldName: 'data' }), 'base64');
    if (decoded.length !== Math.min(UPLOAD_CHUNK_BYTES, size - offset)) throw new Error('invalid_stored_chunk');
    offset += decoded.length;
    yield decoded;
  }
}
