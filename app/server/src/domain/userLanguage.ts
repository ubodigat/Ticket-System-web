/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';

// Texte an eine bestimmte Person (Benachrichtigung, E-Mail) entstehen in beiden Sprachen; welche
// davon ankommt, entscheidet die Zustellung anhand der persoenlichen Einstellung der Person.
export type UserLanguage = 'de' | 'en';
export type LocalizedText = string | { de: string; en: string };

export const bilingual = (de: string, en: string): { de: string; en: string } => ({ de, en });

export function localize(text: LocalizedText, lang: UserLanguage): string {
  return typeof text === 'string' ? text : text[lang];
}

// Fuer Empfaenger ohne Konto (z.B. Kontoanfragen): beide Sprachen in einer Nachricht.
export function bothLanguages(text: { de: string; en: string }): string {
  return `${text.de}\n\n---\n\n${text.en}`;
}

// Sprache aus den persoenlichen Einstellungen (Einstellungen > Sprache). Ohne Wahl oder bei
// unlesbaren Einstellungen Deutsch -- eine Benachrichtigung darf daran nie scheitern.
export async function userLanguage(deps: { db: Kysely<Database>; env: Env; keyProvider: KeyProvider }, userId: string): Promise<UserLanguage> {
  try {
    const row = await deps.db.selectFrom('user_preferences').select('value_enc').where('user_id', '=', userId).executeTakeFirst();
    if (!row) return 'de';
    const dek = await ensureDek(deps.db, deps.keyProvider, 'users.preferences');
    const preferences = JSON.parse(fieldCipher.decryptField(row.value_enc, dek, {
      installationId: deps.env.INSTALLATION_ID, tableName: 'user_preferences', recordId: userId, fieldName: 'value'
    }));
    return preferences?.lang === 'en' ? 'en' : 'de';
  } catch {
    return 'de';
  }
}

// Gespeicherte Status- und Prioritaetswerte sind deutsch; fuer englische Texte die Anzeigenamen
// der Oberflaeche (web/js/lang/en.js).
const STATUS_EN: Record<string, string> = {
  'Neu': 'New',
  'In Bearbeitung': 'In Progress',
  'Warten auf Benutzer': 'Waiting for user',
  'Warten auf externen Dienstleister': 'Waiting for external provider',
  'Warten auf interne Rückmeldung': 'Waiting for internal feedback',
  'Geschlossen': 'Closed'
};
const PRIORITY_EN: Record<string, string> = { Niedrig: 'Low', Normal: 'Normal', Hoch: 'High', Kritisch: 'Critical' };

export const statusInEnglish = (status: string): string => STATUS_EN[status] ?? status;
export const priorityInEnglish = (priority: string): string => PRIORITY_EN[priority] ?? priority;
