import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { legalLinksFromConfig, legalUrl } from '../src/domain/legalLinks.js';
import { isGuessablePassword } from '../src/domain/passwordBlocklist.js';
import { ARGON2_PARAMETERS, hashPassword } from '../src/domain/passwordHash.js';
import { mfaStrength } from '../src/domain/securityPolicy.js';
import { describeBrowser, shortNetwork } from '../src/domain/signInNotice.js';
import { registerAuthRoutes } from '../src/http/routes/auth.js';
import { registerSettingsRoutes } from '../src/http/routes/settings.js';
import { registerSetupRoutes } from '../src/http/routes/setup.js';
import { registerUsersV2Routes } from '../src/http/routes/users.js';
import { memoryDb } from './helpers/memoryDb.js';

const INSTALLATION_ID = '11111111-1111-4111-8111-111111111111';
const SETUP_TOKEN = 's'.repeat(24);
const env = { INSTALLATION_ID, SETUP_TOKEN, COOKIE_SECRET: 'c'.repeat(32), NODE_ENV: 'production' } as any;
const rawDek = randomBytes(32);
const keyProvider = { currentKekVersion: async () => 1, wrapDek: async () => Buffer.alloc(40), unwrapDek: async () => rawDek } as any;

describe('R-42: leicht zu erratende Passwoerter', () => {
  it.each(['passwortpasswort', 'Willkommen2026!!', 'P@ssw0rdP@ssw0rd', 'abc123abc123abc123', 'abcdefghijklmnop', '12345678901234', 'aaaaaaaaaaaaaaaa', 'Sommer2026Sommer', 'iloveyouforever'])(
    'lehnt %s ab', password => expect(isGuessablePassword(password)).toBe(true));
  it.each(['ein sehr langes passwort', 'long plain password', 'Fahrrad Mond Lampe 7', 'kW8#qLz2!mRt9xVb', 'ticket nach Hamburg gebucht'])(
    'laesst %s zu', password => expect(isGuessablePassword(password)).toBe(false));
  it('erkennt Angaben zum Konto und zur Firma', () => {
    const context = ['m.mustermann', 'Maria Mustermann', 'maria@example.org', 'Beispielwerk GmbH'];
    expect(isGuessablePassword('Mustermann2026!', context)).toBe(true);
    expect(isGuessablePassword('beispielwerk1234', context)).toBe(true);
    expect(isGuessablePassword('Mustermann faehrt Boot', context)).toBe(false);
  });
  it('gilt beim Anlegen eines Kontos, bevor etwas gespeichert wird', async () => {
    const tables: any = { app_settings: [{ id: 1, company_name: 'Beispielwerk', portal_name: 'Hilfe', config_json: null }], users: [] };
    const app = Fastify(); app.decorate('db', memoryDb(tables));
    app.addHook('onRequest', async req => { req.ticketSession = { uid: 'root', username: 'root', role: 'superadmin' } as any; });
    registerUsersV2Routes(app, { env, keyProvider });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/v2/users', payload: { username: 'neu', name: 'Neue Person', email: 'neu@example.org', role: 'user', password: 'Beispielwerk2026!' } });
      expect([response.statusCode, response.json()]).toEqual([400, { error: 'password_policy_failed', requirements: ['commonPassword'] }]);
      expect(tables.users).toEqual([]);
    } finally { await app.close(); }
  });
});

describe('I-15: Argon2-Werte', () => {
  it('stehen fest und landen so im Hash', async () => {
    expect(ARGON2_PARAMETERS).toEqual({ memoryCost: 65536, timeCost: 3, parallelism: 4, hashLength: 32 });
    expect(await hashPassword('ein sehr langes passwort')).toMatch(/^\$argon2id\$v=19\$m=65536,p=4,t=3\$|^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  });
});

describe('R-40: Impressum und Datenschutzhinweise', () => {
  it('nimmt nur vollstaendige https-Adressen', () => {
    expect(legalUrl(' https://example.org/datenschutz ')).toBe('https://example.org/datenschutz');
    for (const value of ['http://example.org', 'javascript:alert(1)', 'data:text/html,x', '//example.org', 'example.org', 'https://user:geheim@example.org', '', null, 5]) expect(legalUrl(value)).toBeNull();
    expect(legalLinksFromConfig({ companyBrandingConfig: { imprintUrl: 'javascript:alert(1)', privacyUrl: 'https://example.org/p' } })).toEqual({ imprintUrl: null, privacyUrl: 'https://example.org/p' });
    expect(legalLinksFromConfig(null)).toEqual({ imprintUrl: null, privacyUrl: null });
  });
  it('liefert sie ohne Anmeldung und lehnt andere Adressen beim Speichern ab', async () => {
    const tables: any = { app_settings: [{ id: 1, company_name: 'Firma', portal_name: 'Portal', config_json: null }], global_audit_log: [] };
    const app = Fastify(); app.decorate('db', memoryDb(tables));
    app.addHook('onRequest', async req => { req.ticketSession = { uid: 'root', username: 'root', role: 'superadmin' } as any; });
    registerSettingsRoutes(app, { env, keyProvider }); registerAuthRoutes(app, { env, keyProvider });
    const save = (config: object) => app.inject({ method: 'PATCH', url: '/api/v2/settings', payload: { config } });
    try {
      const refused = await save({ companyBrandingConfig: { privacyUrl: 'javascript:alert(1)' } });
      expect([refused.statusCode, refused.body.includes('https_url_required')]).toEqual([400, true]);
      expect((await save({ companyBrandingConfig: { privacyUrl: 'https://example.org/datenschutz', imprintUrl: '' } })).statusCode).toBe(200);
      expect((await app.inject('/api/v1/public-settings')).json()).toMatchObject({ privacyUrl: 'https://example.org/datenschutz', imprintUrl: null });
    } finally { await app.close(); }
  });
});

describe('R-41: Zwei-Faktor-Pflicht bleibt waehlbar', () => {
  const setup = async (extra: object) => {
    const tables: any = { app_settings: [{ id: 1, company_name: '', portal_name: '', setup_completed_at: null, config_json: null }], users: [], global_audit_log: [], groups: [], user_groups: [], installations: [] };
    const app = Fastify(); app.decorate('db', memoryDb(tables));
    registerSetupRoutes(app, { env, keyProvider, server: { antivirusPossible: async () => 'unavailable', setAntivirus: async () => undefined } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/v1/setup/complete', payload: { companyName: 'Firma', portalName: 'Portal', adminUsername: 'chefin',
        adminEmail: 'chefin@example.org', adminName: 'Erste Person', adminPassword: 'ein sehr langes passwort', setupToken: SETUP_TOKEN, ...extra } });
      return { status: response.statusCode, body: response.json(), tables, config: JSON.parse(tables.app_settings[0].config_json ?? '{}') };
    } finally { await app.close(); }
  };
  it('kennt Pflicht fuer alle (Vorgabe), fuer Admins und keine Pflicht', async () => {
    expect((await setup({})).config.securityConfig).toEqual({ mfaMode: 'either', mfaRoles: 'all' });
    expect((await setup({ mfaPolicy: 'admin' })).config.securityConfig).toEqual({ mfaMode: 'either', mfaRoles: 'admin' });
    const none = await setup({ mfaPolicy: 'none' });
    expect([none.status, none.body.mfaEnrollCode, none.config.securityConfig.mfaMode]).toEqual([201, null, 'disabled']);
    expect(none.tables.users[0].mfa_enroll_code_hash).toBeUndefined();
    expect(none.tables.global_audit_log[0]).toMatchObject({ action: 'setup.completed', actor_username: 'chefin' });
    expect(JSON.parse(none.tables.global_audit_log[0].detail_json).mfaPolicy).toBe('none');
    expect((await setup({ mfaPolicy: 'vielleicht' })).status).toBe(400);
  });
  it('nimmt im Setup weder ein erratbares Passwort noch eine unsichere Adresse an', async () => {
    for (const extra of [{ adminPassword: 'Willkommen2026!!' }, { privacyUrl: 'http://example.org' }]) {
      const result = await setup(extra);
      expect([result.status, result.tables.users.length]).toEqual([400, 0]);
    }
    expect((await setup({ privacyUrl: 'https://example.org/p' })).config.companyBrandingConfig).toEqual({ privacyUrl: 'https://example.org/p', imprintUrl: '' });
  });
  it('erkennt eine Abschwaechung und protokolliert sie einzeln', async () => {
    expect(mfaStrength({ mfaMode: 'either', mfaRoles: 'admin' })).toEqual({ user: 0, admin: 1 });
    expect(mfaStrength({ mfaMode: 'both' })).toEqual({ user: 2, admin: 2 });
    expect(mfaStrength({ mfaMode: 'disabled', force2FA: 'user' })).toEqual({ user: 1, admin: 0 });
    expect(mfaStrength(undefined)).toEqual({ user: 0, admin: 0 });
    const tables: any = { app_settings: [{ id: 1, company_name: 'Firma', portal_name: 'Portal', config_json: JSON.stringify({ securityConfig: { mfaMode: 'either', mfaRoles: 'all' } }) }], global_audit_log: [] };
    const app = Fastify(); app.decorate('db', memoryDb(tables));
    app.addHook('onRequest', async req => { req.ticketSession = { uid: 'root', username: 'root', role: 'superadmin' } as any; });
    registerSettingsRoutes(app, { env, keyProvider });
    const save = (securityConfig: object) => app.inject({ method: 'PATCH', url: '/api/v2/settings', payload: { config: { securityConfig } } });
    const weakened = () => tables.global_audit_log.filter((row: any) => row.action === 'security.mfa_weakened').length;
    try {
      expect((await save({ mfaMode: 'both' })).statusCode).toBe(400); // braucht eine eingerichtete Adresse
      await save({ sessionTimeout: 60 }); expect(weakened()).toBe(0);
      await save({ mfaRoles: 'admin' }); expect(weakened()).toBe(1);
      await save({ mfaMode: 'disabled' }); expect(weakened()).toBe(2);
      await save({ mfaMode: 'either', mfaRoles: 'all' }); expect(weakened()).toBe(2);
    } finally { await app.close(); }
  });
});

describe('R-43: Hinweis bei Anmeldung in einem neuen Browser', () => {
  it('nennt Browser und Netz nur in fester, gekuerzter Form', () => {
    expect(describeBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36 Edg/143.0')).toBe('Edge unter Windows');
    expect(describeBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 Version/19.0 Mobile Safari/604')).toBe('Safari unter iOS');
    expect(describeBrowser('<a href="https://example.org">hier klicken</a>')).toBe('unbekannter Browser');
    expect(describeBrowser(undefined)).toBe('unbekannter Browser');
    expect(shortNetwork('203.0.113.77')).toBe('203.0.113.x');
    expect(shortNetwork('::ffff:203.0.113.77')).toBe('203.0.113.x');
    expect(shortNetwork('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
  });

  it('verschickt ihn einmal je Browser und Konto, auch bei mehreren Personen am selben Rechner', async () => {
    const dek = { purpose: 'x', keyVersion: 1, rawDek, keys: new Map([[1, rawDek]]) };
    const user = async (id: string) => ({ id, username: id, role: 'user', password_hash: await hashPassword(`passwort von ${id}`), account_archived: false, locked_permanent: false, locked_until: null,
      totp_enabled: false, failed_login_count: 0, failed_login_last_at: null, ldap_login_enabled: false, account_valid_until: null, notif_prefs_json: null,
      ...Object.fromEntries(['name', 'email'].map(field => [`${field}_enc`, fieldCipher.encryptField(`${id}@example.org`, { ...dek, purpose: `users.${field}` }, { installationId: INSTALLATION_ID, tableName: 'users', recordId: id, fieldName: field })])) });
    const tables: any = { app_settings: [{ id: 1, company_name: 'Firma', portal_name: 'Portal', setup_completed_at: new Date(), config_json: null, smtp_host: 'mail.example.org', smtp_port: 465, smtp_from: 'a@example.org' }],
      users: [await user('anna'), await user('bert')], jobs: [], sessions: [], global_audit_log: [], user_passkeys: [], login_failure_sources: [] };
    const app = Fastify(); app.decorate('db', memoryDb(tables));
    await app.register(cookie, { secret: env.COOKIE_SECRET });
    registerAuthRoutes(app, { env, keyProvider });
    let device = '';
    const login = async (name: string, jar = device) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: name, password: `passwort von ${name}` }, headers: jar ? { cookie: `ticket_device=${jar}` } : {} });
      expect(response.statusCode, response.body).toBe(200);
      device = response.cookies.find(entry => entry.name === 'ticket_device')!.value;
      return tables.jobs.length;
    };
    try {
      expect(await login('anna')).toBe(1);
      expect(await login('anna')).toBe(1);
      expect(await login('bert')).toBe(2);
      expect(await login('anna')).toBe(2); // beide Konten bleiben im selben Browser bekannt
      expect(await login('anna', 'anna.gefaelscht')).toBe(3); // ungueltig signiert = unbekannt
    } finally { await app.close(); }
  });
});
