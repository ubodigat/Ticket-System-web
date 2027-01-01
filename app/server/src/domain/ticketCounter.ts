/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Laufende Ticketnummer aus einem Zaehler in der Datenbank. Die Zeile bleibt bis zum Ende der
// Transaktion gesperrt: gleichzeitige Anfragen bekommen nacheinander verschiedene Nummern, und ein
// fehlgeschlagenes Anlegen verbraucht keine. Wie die Nummer aussieht, bestimmt domain/ticketNumber.ts.
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db/types.js';

const COUNTER = 'ticket';
const ATTEMPTS = 3;

// Letzte Zifferngruppe einer Ticketnummer, unabhaengig von der Vorlage.
export function sequenceOf(ticketNumber: string | null | undefined): number {
  const digits = String(ticketNumber ?? '').match(/(\d+)(?!.*\d)/)?.[1];
  const value = digits ? Number(digits) : 0;
  return Number.isSafeInteger(value) ? value : 0;
}

async function highestExisting(db: Kysely<Database>): Promise<number> {
  const rows = await db.selectFrom('tickets').select('ticket_number').execute();
  return rows.reduce((max, row) => Math.max(max, sequenceOf(row.ticket_number)), 0);
}

// Zaehler anlegen bzw. auf den Bestand anheben (erste Verwendung, eingespielte Sicherung).
async function alignCounter(db: Kysely<Database>): Promise<void> {
  const value = await highestExisting(db);
  await db.insertInto('counters').values({ name: COUNTER, value })
    .onDuplicateKeyUpdate({ value: sql<number>`GREATEST(value, ${value})` }).execute();
}

export async function currentTicketSequence(db: Kysely<Database>): Promise<number> {
  const row = await db.selectFrom('counters').select('value').where('name', '=', COUNTER).executeTakeFirst();
  return row ? Number(row.value) : highestExisting(db);
}

// Legt ein Ticket mit der naechsten Nummer an. "insert" muss das Ticket in derselben Transaktion schreiben.
export async function withTicketSequence<T>(db: Kysely<Database>, insert: (trx: Transaction<Database>, sequence: number) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const exists = await db.selectFrom('counters').select('value').where('name', '=', COUNTER).executeTakeFirst();
      if (!exists) await alignCounter(db);
      return await db.transaction().execute(async trx => {
        const row = await trx.selectFrom('counters').select('value').where('name', '=', COUNTER).forUpdate().executeTakeFirstOrThrow();
        const sequence = Number(row.value) + 1;
        await trx.updateTable('counters').set({ value: sequence }).where('name', '=', COUNTER).execute();
        return insert(trx, sequence);
      });
    } catch (error: any) {
      // Die Nummer gibt es schon (z. B. nach einer aelteren Sicherung ohne Zaehler): anheben, erneut versuchen.
      const duplicate = error?.code === 'ER_DUP_ENTRY' && String(error?.message ?? '').includes('ticket_number');
      if (!duplicate || attempt === ATTEMPTS) throw error;
      await alignCounter(db);
    }
  }
}
