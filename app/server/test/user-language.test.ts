/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { describe, expect, it, vi } from 'vitest';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { notifyUser } from '../src/domain/notifications.js';
import { describeBrowser } from '../src/domain/signInNotice.js';
import { bilingual, bothLanguages, localize, priorityInEnglish, statusInEnglish } from '../src/domain/userLanguage.js';
import { en } from '../../web/js/lang/en.js';

const DEK = { purpose: 'test', keyVersion: 1, rawDek: Buffer.alloc(32, 7), keys: new Map([[1, Buffer.alloc(32, 7)]]) };
vi.mock('../src/crypto/dekService.js', () => ({ ensureDek: async () => ({ purpose: 'test', keyVersion: 1, rawDek: Buffer.alloc(32, 7), keys: new Map([[1, Buffer.alloc(32, 7)]]) }) }));
vi.mock('../src/mail/mailer.js', () => ({ isSmtpConfigured: async () => false, sendMail: async () => undefined }));

const context = (tableName: string, recordId: string, fieldName: string) => ({ installationId: 'test', tableName, recordId, fieldName });

function fakeDb(preferences: Record<string, unknown> | null) {
  const inserted: any[] = [];
  const user = { id: 'u1', username: 'anna', role: 'user', account_archived: false, locked_permanent: false, account_valid_until: null, notif_prefs_json: null };
  const stored = preferences ? { value_enc: fieldCipher.encryptField(JSON.stringify(preferences), DEK as any, context('user_preferences', 'u1', 'value')) } : undefined;
  const db: any = {
    selectFrom: (table: string) => {
      const chain: any = { select: () => chain, where: () => chain,
        executeTakeFirst: async () => table === 'users' ? user : table === 'user_preferences' ? stored : { config_json: '{}' } };
      return chain;
    },
    insertInto: (table: string) => ({ values: (values: any) => ({ execute: async () => { inserted.push({ table, ...values }); } }) })
  };
  return { db, inserted };
}

async function deliveredText(preferences: Record<string, unknown> | null): Promise<string> {
  const { db, inserted } = fakeDb(preferences);
  await notifyUser({ db, env: { INSTALLATION_ID: 'test' } as any, keyProvider: {} as any },
    { recipientUserId: 'u1', type: 'statusChange', message: bilingual('Ticket wurde geschlossen', 'Ticket was closed') });
  const row = inserted.find(entry => entry.table === 'notifications');
  return fieldCipher.decryptField(row.message, DEK as any, context('notifications', row.id, 'message'));
}

describe('Sprache von Benachrichtigungen', () => {
  it('folgt der persoenlichen Spracheinstellung', async () => {
    expect(await deliveredText({ lang: 'en' })).toBe('Ticket was closed');
    expect(await deliveredText({ lang: 'de' })).toBe('Ticket wurde geschlossen');
  });
  it('bleibt ohne oder bei unlesbarer Einstellung deutsch', async () => {
    expect(await deliveredText(null)).toBe('Ticket wurde geschlossen');
    expect(await deliveredText({ lang: 'fr' })).toBe('Ticket wurde geschlossen');
  });
  it('liefert feste Texte unveraendert und kennt beide Sprachen fuer Empfaenger ohne Konto', () => {
    expect(localize('frei formuliert', 'en')).toBe('frei formuliert');
    expect(bothLanguages(bilingual('Hallo', 'Hello'))).toBe('Hallo\n\n---\n\nHello');
  });
});

describe('Englische Anzeigenamen gespeicherter Werte', () => {
  it('entsprechen der Oberflaeche', () => {
    expect([statusInEnglish('Neu'), statusInEnglish('In Bearbeitung'), statusInEnglish('Warten auf Benutzer'),
      statusInEnglish('Warten auf externen Dienstleister'), statusInEnglish('Warten auf interne Rückmeldung'), statusInEnglish('Geschlossen')])
      .toEqual([en.statusNew, en.statusDoing, en.waitingForUser, en.waitingForExternalProvider, en.waitingForInternalFeedback, en.statusClosed]);
    expect(['Niedrig', 'Normal', 'Hoch', 'Kritisch'].map(priorityInEnglish)).toEqual([en.low, en.normal, en.high, en.critical]);
    expect(statusInEnglish('Unbekannt')).toBe('Unbekannt');
  });
  it('beschreibt den Browser auch auf Englisch', () => {
    expect(describeBrowser('Mozilla/5.0 (Windows NT 10.0) Chrome/143.0 Safari/537.36 Edg/143.0', 'en')).toBe('Edge on Windows');
    expect(describeBrowser(undefined, 'en')).toBe('unknown browser');
  });
});
