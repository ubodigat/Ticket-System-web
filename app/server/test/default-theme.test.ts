/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { createServer } from 'node:https';
import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { defaultThemeFromConfig } from '../src/domain/appearance.js';
import { registerAuthRoutes } from '../src/http/routes/auth.js';
import { registerSettingsRoutes } from '../src/http/routes/settings.js';
import { memoryDb } from './helpers/memoryDb.js';

const keyProvider = { currentKekVersion: async () => 1, wrapDek: async (value: Buffer) => value, unwrapDek: async (value: Buffer) => value } as any;

function fixture(permissions: Record<string, unknown> = {}) {
  const settings = { id: 1, company_name: 'Firma', portal_name: 'Portal', config_json: null as string | null };
  const db = memoryDb({ app_settings: [settings], users: [{ id: 'admin', role: 'admin', permissions_json: JSON.stringify(permissions) }], global_audit_log: [] }) as any;
  const app = Fastify(); app.decorate('db', db);
  const actor = { uid: 'root', username: 'root', role: 'superadmin' as 'superadmin' | 'admin' | 'user' };
  app.addHook('onRequest', async req => { (req as any).ticketSession = actor; });
  const deps = { db, env: { INSTALLATION_ID: 'test', COOKIE_SECRET: 'a'.repeat(32) } as any, keyProvider };
  registerSettingsRoutes(app, deps); registerAuthRoutes(app, deps);
  const save = (defaultTheme: unknown) => app.inject({ method: 'PATCH', url: '/api/v2/settings', payload: { config: { appearanceConfig: { defaultTheme } } } });
  return { app, actor, settings, save };
}

describe('Standarddesign (Server)', () => {
  it('ist ohne Einstellung dunkel und laesst nur hell oder dunkel zu', async () => {
    for (const config of [null, {}, { appearanceConfig: { defaultTheme: 'pink' } }]) expect(defaultThemeFromConfig(config)).toBe('dark');
    const f = fixture();
    try {
      for (const value of ['pink', null, true]) expect((await f.save(value)).statusCode).toBe(400);
      expect((await f.app.inject('/api/v1/public-settings')).json()).toEqual({ companyName: 'Firma', portalName: 'Portal', defaultTheme: 'dark', imprintUrl: null, privacyUrl: null });
      f.settings.config_json = '{kaputt';
      expect((await f.app.inject('/api/v1/public-settings')).json().defaultTheme).toBe('dark');
    } finally { await f.app.close(); }
  });
  it('gilt auf der Anmeldeseite und fuer alle Rollen', async () => {
    const f = fixture();
    try {
      expect((await f.save('light')).statusCode).toBe(200);
      expect((await f.app.inject('/api/v1/public-settings')).json().defaultTheme).toBe('light');
      for (const role of ['user', 'admin', 'superadmin'] as const) {
        f.actor.role = role;
        expect((await f.app.inject('/api/v2/settings')).json().config.appearanceConfig).toEqual({ defaultTheme: 'light' });
      }
    } finally { await f.app.close(); }
  });
  it('aendern darf nur, wer "Allgemein" bearbeiten darf', async () => {
    for (const [permissions, status] of [[{}, 403], [{ settingsCompany: true }, 403], [{ settingsGeneral: true }, 200]] as const) {
      const f = fixture(permissions);
      Object.assign(f.actor, { uid: 'admin', role: 'admin' });
      try { expect((await f.save('light')).statusCode).toBe(status); } finally { await f.app.close(); }
    }
  });
});

// Echter Code der Oberflaeche mit nachgebildeter Umgebung.
function browser(options: { user?: boolean; defaultTheme: string; preferences?: Record<string, unknown>; stored?: Record<string, unknown> }) {
  const state = { preferences: { ...options.preferences } as Record<string, unknown>, stored: { ...options.stored } as Record<string, unknown> };
  const Store: any = {
    personalKeys: ['theme', 'accentColor', 'lang', 'bgType', 'bgValue'], personalSnapshots: new WeakMap(),
    readPersistent: async () => state.stored, writePersistent: async (_key: string, value: any) => { state.stored = value; },
    currentUser: async () => (options.user ? { id: 'me' } : null), getCategories: async () => [], applyAvatarSetting: () => {},
    getPersonalPreferences: async () => state.preferences, patchPersonalPreferences: async (patch: any) => { Object.assign(state.preferences, patch); }
  };
  const server = { defaultTheme: options.defaultTheme };
  const context: any = { Store, Utils: {}, structuredClone, location: { protocol: 'https:' }, document: { documentElement: { classList: { toggle: () => {} } } },
    Settings: { defaults: { theme: 'dark', accentColor: '#6366f1', lang: 'de', bgType: 'default', bgValue: '' } },
    fetch: async (url: string) => ({ ok: true, json: async () => (url === '/api/v1/public-settings' ? { portalName: 'P', defaultTheme: server.defaultTheme }
      : { portalName: 'P', config: { appearanceConfig: { defaultTheme: server.defaultTheme } } }) }) };
  runInNewContext(readFileSync(new URL('../../web/js/store/settings.js', import.meta.url), 'utf8').replace(/^import .*;\r?$/gm, ''), context);
  return { Store, state, server, theme: async () => (await Store.getSettings()).theme };
}

describe('Standarddesign (Oberflaeche)', () => {
  it.each([true, false])('gilt ohne eigene Auswahl und folgt einer Aenderung (angemeldet: %s)', async user => {
    const b = browser({ user, defaultTheme: 'light' });
    expect(await b.theme()).toBe('light');
    // Eine andere persoenliche Einstellung legt das Design nicht mit fest.
    const s = await b.Store.getSettings(); s.lang = 'en'; await b.Store.saveSettings(s);
    expect(user ? b.state.preferences : b.state.stored).toEqual({ lang: 'en' });
    b.server.defaultTheme = 'dark';
    expect(await b.theme()).toBe('dark');
  });
  it.each([true, false])('die eigene Auswahl geht vor, auch wenn sie dem Standard entspricht (angemeldet: %s)', async user => {
    const b = browser({ user, defaultTheme: 'light' });
    const s = await b.Store.getSettings(); s.theme = 'light'; await b.Store.saveSettings(s, 'theme');
    b.server.defaultTheme = 'dark';
    expect(await b.theme()).toBe('light');
  });
  it('uebernimmt fuer ein Konto nicht die Auswahl aus dem Browserspeicher', async () => {
    expect(await browser({ user: true, defaultTheme: 'light', stored: { theme: 'dark' } }).theme()).toBe('light');
    expect(await browser({ user: true, defaultTheme: 'light', preferences: { theme: 'dark' } }).theme()).toBe('dark');
  });
  it('speichert ohne eigene Wahl die Sprache einmal, damit Benachrichtigungen dieselbe Sprache haben', async () => {
    const fresh = browser({ user: true, defaultTheme: 'dark' });
    await fresh.Store.getSettings();
    expect(fresh.state.preferences).toEqual({ lang: 'de' });
    const chosen = browser({ user: true, defaultTheme: 'dark', preferences: { lang: 'en' } });
    expect((await chosen.Store.getSettings()).lang).toBe('en');
    expect(chosen.state.preferences).toEqual({ lang: 'en' });
    const signedOut = browser({ defaultTheme: 'dark' });
    await signedOut.Store.getSettings();
    expect(signedOut.state.preferences).toEqual({});
  });
  it('merkt sich auf der Anmeldeseite auch das Zurueckstellen', async () => {
    const b = browser({ defaultTheme: 'dark' });
    const s = await b.Store.getSettings();
    for (const value of ['bg-aurora', '']) { s.bgValue = value; await b.Store.saveSettings(s); }
    expect(b.state.stored.bgValue).toBe('');
  });
});
