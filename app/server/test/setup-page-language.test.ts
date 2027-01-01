/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SETUP_HTML, SETUP_JS } from '../src/http/assets/setupPage.js';
import { registerSetupRoutes } from '../src/http/routes/setup.js';
import { memoryDb } from './helpers/memoryDb.js';

// Woerterbuch aus setup.js ohne Browser auslesen: nur die Konstante TEXT auswerten.
const TEXT = runInNewContext(`${SETUP_JS.slice(0, SETUP_JS.indexOf('\n// Sprache des Browsers'))}; TEXT`) as Record<'de' | 'en', Record<string, string>>;

describe('Einrichtungsseite auf Deutsch und Englisch', () => {
  it('hat fuer jeden Text beide Sprachen', () => {
    expect(Object.keys(TEXT.en).sort()).toEqual(Object.keys(TEXT.de).sort());
    for (const key of Object.keys(TEXT.de)) expect([key, TEXT.de[key] !== '' && TEXT.en[key] !== ''], key).toEqual([key, true]);
    const used = [...SETUP_HTML.matchAll(/data-t(?:-title)?="(\w+)"/g)].map(m => m[1]!);
    expect(used.length).toBeGreaterThan(30);
    expect(used.filter(key => !(key in TEXT.de))).toEqual([]);
  });
  it('kennt jeden Fehlercode des Servers', () => {
    for (const code of ['setup_token_not_configured', 'setup_token_invalid', 'password_guessable', 'setup_already_completed', 'setup_failed']) {
      expect([code, code in TEXT.en], code).toEqual([code, true]);
    }
  });
});

describe('Fehlercodes der Einrichtung', () => {
  const SETUP_TOKEN = 's'.repeat(24);
  const env = { INSTALLATION_ID: '11111111-1111-4111-8111-111111111111', SETUP_TOKEN, COOKIE_SECRET: 'c'.repeat(32), NODE_ENV: 'production' } as any;
  const rawDek = randomBytes(32);
  const keyProvider = { currentKekVersion: async () => 1, wrapDek: async () => Buffer.alloc(40), unwrapDek: async () => rawDek } as any;
  const setup = async (payload: object) => {
    const tables: any = { app_settings: [{ id: 1, company_name: '', portal_name: '', setup_completed_at: null, config_json: null }], users: [], global_audit_log: [], groups: [], user_groups: [], installations: [] };
    const app = Fastify(); app.decorate('db', memoryDb(tables));
    registerSetupRoutes(app, { env, keyProvider, server: { antivirusPossible: async () => 'unavailable', setAntivirus: async () => undefined } });
    try { return (await app.inject({ method: 'POST', url: '/api/v1/setup/complete', payload })).json(); } finally { await app.close(); }
  };
  const valid = { companyName: 'Firma', portalName: 'Portal', adminUsername: 'chefin', adminEmail: 'chefin@example.org',
    adminName: 'Erste Person', adminPassword: 'ein sehr langes passwort', setupToken: SETUP_TOKEN };

  it('liefert Codes statt nur deutschem Text', async () => {
    expect((await setup({ ...valid, setupToken: 'x'.repeat(24) })).error).toBe('setup_token_invalid');
    expect((await setup({ ...valid, adminPassword: 'passwortpasswort' })).error).toBe('password_guessable');
    const invalid = await setup({ ...valid, adminUsername: 'a b', adminEmail: 'kein-name' });
    expect([invalid.error, [...invalid.fields].sort()]).toEqual(['invalid_input', ['adminEmail', 'adminUsername']]);
  });
});
