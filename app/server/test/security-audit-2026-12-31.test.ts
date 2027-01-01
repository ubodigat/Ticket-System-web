/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Security-Audit vom 31.12.2026 (Web): R-53 abgeschottete Gruppen, R-55 liegengebliebene Datenreste,
// R-56 nachvollziehbare Rechteaenderungen, R-57 Sperre beendet Sitzungen und Geraete.
// Jeder Test stellt den im Bericht beschriebenen Weg nach und prueft, dass er jetzt scheitert.
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerUsersV2Routes } from '../src/http/routes/users.js';
import { registerExtrasV2Routes } from '../src/http/routes/extras.js';
import { runStaleDataCleanup } from '../src/jobs/maintenance.js';
import { IDEMPOTENCY_TTL_MS } from '../src/http/idempotency.js';
import { memoryDb } from './helpers/memoryDb.js';

vi.mock('argon2', () => ({ hash: async () => 'hashed', verify: async () => true, argon2id: 2 }));
vi.mock('../src/crypto/dekService.js', () => ({ ensureDek: async () => ({ purpose: 'test', keyVersion: 1, rawDek: Buffer.alloc(32, 7), keys: new Map([[1, Buffer.alloc(32, 7)]]) }) }));

const env: any = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: 3000, COOKIE_SECRET: 'a'.repeat(32), INSTALLATION_ID: 'test' };
const deps = { env, keyProvider: {} as any };
const manager = { canManageUsers: true };
// Der Test-Treiber legt eine Sammeleinfuegung als ein Feld ab; fuer die Pruefung zaehlt nur, wer in welcher Gruppe steht.
const memberships = (rows: any[]) => rows.flatMap(row =>
  'user_id' in row ? [{ user_id: row.user_id, group_id: row.group_id }]
    : Object.values(row).filter((value: any) => value && typeof value === 'object' && 'group_id' in value)
      .map((value: any) => ({ user_id: value.user_id, group_id: value.group_id })));

function fixture() {
  const tables: Record<string, any[]> = {
    users: [
      { id: 'admin-a', username: 'anna', role: 'admin', password_hash: 'h', permissions_json: JSON.stringify(manager), account_archived: false, locked_permanent: false, locked_until: null, account_valid_until: null, totp_enabled: false, ldap_login_enabled: false, profile_enc: null },
      { id: 'admin-b', username: 'ben', role: 'admin', password_hash: 'h', permissions_json: JSON.stringify(manager), account_archived: false, locked_permanent: false, locked_until: null, account_valid_until: null, totp_enabled: false, ldap_login_enabled: false, profile_enc: null },
      { id: 'user-c', username: 'cem', role: 'user', password_hash: 'h', permissions_json: '{}', account_archived: false, locked_permanent: false, locked_until: null, account_valid_until: null, totp_enabled: false, ldap_login_enabled: false, profile_enc: null }
    ],
    groups: [{ id: 'personal', name: 'Personal', is_default: false, parent_id: null }, { id: 'it', name: 'IT', is_default: true, parent_id: null }],
    user_groups: [], sessions: [], mobile_devices: [], global_audit_log: [], app_settings: [{ id: 1, config_json: '{}' }],
    user_locations: [], idempotency_keys: [], file_uploads: []
  };
  const db = memoryDb(tables);
  const start = async (role: 'admin' | 'superadmin', uid = 'admin-a') => {
    const app = Fastify();
    app.decorate('db', db);
    app.addHook('onRequest', async req => { req.ticketSession = { uid, username: 'anna', role } as any; });
    registerUsersV2Routes(app, deps);
    await app.ready();
    return app;
  };
  return { db, tables, start };
}

describe('R-53: abgeschottete Gruppen', () => {
  it('laesst ein Recht "Benutzerverwaltung" keine Admin-Konten in Gruppen eintragen', async () => {
    const f = fixture();
    const app = await f.start('admin');
    try {
      // Nachgestellt wie im Bericht: der Weg ueber das Konto wird abgelehnt ...
      const viaAccount = await app.inject({ method: 'PATCH', url: '/api/v2/users/admin-b', payload: { group_ids: ['personal'] } });
      expect(viaAccount.statusCode).toBe(403);
      // ... und der Weg ueber die Gruppenmitglieder jetzt ebenso. Vorher kam hier 200 zurueck.
      const viaGroup = await app.inject({ method: 'PATCH', url: '/api/v2/groups/personal/members', payload: { add: ['admin-a', 'admin-b'] } });
      expect(viaGroup.statusCode).toBe(403);
      expect(viaGroup.json()).toEqual({ error: 'privileged_account_superadmin_only' });
      // Auch die eigene Mitgliedschaft bleibt zu -- sonst traegt sich eine Person selbst in "Personal" ein.
      expect((await app.inject({ method: 'PATCH', url: '/api/v2/users/admin-a', payload: { group_ids: ['personal'] } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PATCH', url: '/api/v2/groups/personal/members', payload: { remove: ['admin-b'] } })).statusCode).toBe(403);
      expect(memberships(f.tables.user_groups!)).toEqual([]);
    } finally { await app.close(); }
  });

  it('erlaubt Gruppen fuer normale Konten weiter und Admin-Gruppen nur Superadmins', async () => {
    const f = fixture();
    const admin = await f.start('admin');
    try {
      expect((await admin.inject({ method: 'PATCH', url: '/api/v2/groups/it/members', payload: { add: ['user-c'] } })).statusCode).toBe(200);
      expect(memberships(f.tables.user_groups!)).toEqual([{ user_id: 'user-c', group_id: 'it' }]);
    } finally { await admin.close(); }
    const root = await f.start('superadmin', 'root');
    try {
      expect((await root.inject({ method: 'PATCH', url: '/api/v2/groups/personal/members', payload: { add: ['admin-b'] } })).statusCode).toBe(200);
      expect(memberships(f.tables.user_groups!)).toContainEqual({ user_id: 'admin-b', group_id: 'personal' });
    } finally { await root.close(); }
  });

  it('laesst eine Gruppe nur durch Superadmins verschieben', async () => {
    const f = fixture();
    const admin = await f.start('admin');
    try {
      const moved = await admin.inject({ method: 'PATCH', url: '/api/v2/groups/personal', payload: { parent_id: 'it' } });
      expect(moved.statusCode).toBe(403);
      expect(moved.json()).toEqual({ error: 'group_move_superadmin_only' });
      // Umbenennen bleibt erlaubt.
      expect((await admin.inject({ method: 'PATCH', url: '/api/v2/groups/personal', payload: { name: 'Personalwesen' } })).statusCode).toBe(200);
      expect(f.tables.groups![0]!.parent_id).toBe(null);
    } finally { await admin.close(); }
  });
});

describe('R-56: Rechteaenderungen im Protokoll', () => {
  it('haelt Gruppenwechsel mit Kontokennungen fest, nicht nur deren Anzahl', async () => {
    const f = fixture();
    const root = await f.start('superadmin', 'root');
    try {
      await root.inject({ method: 'PATCH', url: '/api/v2/groups/personal/members', payload: { add: ['user-c'] } });
      const entry = f.tables.global_audit_log!.find(row => row.action === 'group.members_updated');
      expect(JSON.parse(entry!.detail_json)).toEqual({ added: ['user-c'], removed: [], added_count: 1, removed_count: 0 });
    } finally { await root.close(); }
  });

  it('schreibt einen eigenen Eintrag fuer Zusatzrechte, LDAP-Freigabe und Gruppen', async () => {
    const f = fixture();
    const root = await f.start('superadmin', 'root');
    try {
      const response = await root.inject({ method: 'PATCH', url: '/api/v2/users/user-c',
        payload: { permissions: { canViewLogs: true }, ldap_login_enabled: true, group_ids: ['it'] } });
      expect(response.statusCode, response.body).toBe(200);
      const entry = f.tables.global_audit_log!.find(row => row.action === 'user.privileges_changed');
      expect(entry, 'Rechteaenderung muss im Systemprotokoll stehen').toBeTruthy();
      const detail = JSON.parse(entry!.detail_json);
      expect(detail.ldap_login_enabled).toEqual({ from: false, to: true });
      expect(detail.groups).toEqual({ from: [], to: ['it'] });
      expect(JSON.parse(detail.permissions.to)).toEqual({ canViewLogs: true });
    } finally { await root.close(); }
  });
});

describe('R-57: Sperre beendet Sitzungen und Geraete', () => {
  it.each([
    ['locked_permanent', { locked_permanent: true }],
    ['account_archived', { account_archived: true }]
  ])('widerruft beim Setzen von %s auch Sitzung und gebundenes Geraet', async (_name, payload) => {
    const f = fixture();
    f.tables.sessions!.push({ id: 's1', user_id: 'user-c', revoked_at: null, expires_at: new Date(Date.now() + 3600_000) });
    f.tables.mobile_devices!.push({ id: 'd1', user_id: 'user-c', revoked_at: null, challenge_hash: 'x', challenge_expires_at: new Date() });
    const root = await f.start('superadmin', 'root');
    try {
      expect((await root.inject({ method: 'PATCH', url: '/api/v2/users/user-c', payload })).statusCode).toBe(200);
      expect(f.tables.sessions![0]!.revoked_at, 'Sitzung muss enden').toBeTruthy();
      expect(f.tables.mobile_devices![0]!.revoked_at, 'Geraet muss enden').toBeTruthy();
    } finally { await root.close(); }
  });
});

describe('R-55: liegengebliebene Datenreste', () => {
  it('entfernt abgelaufene Antwortkopien, alte Geraete und angefangene Uploads', async () => {
    const now = new Date('2027-03-01T12:00:00Z');
    const old = (ms: number) => new Date(now.getTime() - ms);
    const day = 86_400_000;
    const tables: Record<string, any[]> = {
      idempotency_keys: [
        { idem_key: 'alt', user_id: 'u', created_at: old(IDEMPOTENCY_TTL_MS + 1000) },
        { idem_key: 'frisch', user_id: 'u', created_at: old(60_000) }
      ],
      mobile_devices: [
        { id: 'alt', user_id: 'u', revoked_at: old(91 * day) },
        { id: 'kuerzlich', user_id: 'u', revoked_at: old(10 * day) },
        { id: 'aktiv', user_id: 'u', revoked_at: null }
      ],
      file_uploads: [
        { id: 'abgebrochen', completed: false, created_at: old(2 * day) },
        { id: 'laufend', completed: false, created_at: old(60_000) },
        { id: 'fertig', completed: true, created_at: old(2 * day) }
      ]
    };
    const removed = await runStaleDataCleanup({ db: memoryDb(tables) }, now);
    expect(removed).toEqual({ answers: 1, devices: 1, uploads: 1 });
    expect(tables.idempotency_keys!.map(row => row.idem_key)).toEqual(['frisch']);
    expect(tables.mobile_devices!.map(row => row.id)).toEqual(['kuerzlich', 'aktiv']);
    expect(tables.file_uploads!.map(row => row.id)).toEqual(['laufend', 'fertig']);
  });
});

// Security-Audit R-52: Der aeltere Anhang-Upload (bis 15 MB im JSON-Body) las das Tageskontingent ohne Sperre, nahm
// beliebig viele Anfragen gleichzeitig an und wertete bis zu 21 MB Inhalt aus, bevor er die Anmeldung pruefte.
describe('R-52: Anhang-Upload', () => {
  const uid = 'owner';
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
  const payload = () => ({ ticket_id: 'ticket', filename: 'report.pdf', mime_type: 'application/pdf', size_bytes: pdf.length, data_b64: pdf.toString('base64') });

  function uploadApp(options: { authenticated?: boolean; usedBytes?: number; delayMs?: number } = {}) {
    const trace: string[] = [];
    const inserted: any[] = [];
    const used = options.usedBytes ?? 0;
    const db: any = {
      selectFrom: (table: string) => {
        const row = async () => {
          if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs));
          trace.push(`select:${table}`);
          return table === 'tickets' ? { id: 'ticket', created_by_user_id: uid } : table === 'users' ? { id: uid } : { total: used };
        };
        const chain: any = { select: () => chain, where: () => chain, executeTakeFirst: row, executeTakeFirstOrThrow: row,
          forUpdate: () => { trace.push(`forUpdate:${table}`); return chain; } };
        return chain;
      },
      insertInto: (table: string) => ({ values: (value: any) => ({ execute: async () => { trace.push(`insert:${table}`); inserted.push(value); } }) })
    };
    db.transaction = () => ({ execute: async (fn: any) => { trace.push('transaction'); return fn(db); } });
    const app = Fastify();
    app.decorate('db', db);
    app.addHook('onRequest', async req => {
      // Mit dem Kopf "x-test-account" tritt die Anfrage als anderes Konto auf -- so laesst sich auch die
      // Gesamtgrenze pruefen, nicht nur die Grenze je Konto.
      const account = typeof req.headers['x-test-account'] === 'string' ? req.headers['x-test-account'] as string : uid;
      (req as any).ticketSession = options.authenticated === false ? null : { uid: account, username: account, role: 'admin' };
    });
    registerExtrasV2Routes(app, { env: { INSTALLATION_ID: 'test' } as any, keyProvider: {} as any });
    const post = (body: unknown, account?: string) => app.inject({ method: 'POST', url: '/api/v2/attachments',
      ...(account ? { headers: { 'x-test-account': account } } : {}), payload: body as any });
    return { app, trace, inserted, post };
  }

  it('weist eine Anfrage ohne Anmeldung ab, bevor der Inhalt ausgewertet wird', async () => {
    const f = uploadApp({ authenticated: false });
    try {
      // Nachgestellt wie im Bericht: 5 MB ungueltiges JSON ohne Anmeldung ergaben 400 statt 401 -- der Inhalt wurde
      // also gelesen und geparst. Jetzt endet die Anfrage vor dem Body.
      // Absichtlich kaputtes JSON: Wurde der Body vor der Anmeldung gelesen, antwortet Fastify mit 400.
      const response = await f.app.inject({ method: 'POST', url: '/api/v2/attachments',
        headers: { 'content-type': 'application/json' }, payload: '{"ticket_id": "ticket", "filler": "' + 'x'.repeat(200_000) });
      expect(response.statusCode, response.body).toBe(401);
      expect(f.trace, 'ohne Anmeldung darf nichts abgefragt werden').toEqual([]);
    } finally { await f.app.close(); }
  });

  it('prueft Kontingent und Einfuegen gemeinsam mit gesperrter Benutzerzeile', async () => {
    const f = uploadApp();
    try {
      expect((await f.post(payload())).statusCode).toBe(201);
      // Reihenfolge belegt die Sperre: Transaktion, Zeilensperre, Summe, Einfuegen.
      const relevant = f.trace.filter(step => step === 'transaction' || step === 'forUpdate:users' || step === 'select:attachments' || step === 'insert:attachments');
      expect(relevant).toEqual(['transaction', 'forUpdate:users', 'select:attachments', 'insert:attachments']);
    } finally { await f.app.close(); }
  });

  it('lehnt ab, sobald das Tageskontingent ueberschritten waere', async () => {
    const f = uploadApp({ usedBytes: 200 * 1024 * 1024 });
    try {
      const response = await f.post(payload());
      expect(response.statusCode).toBe(429);
      expect(response.json()).toEqual({ error: 'upload_quota_exceeded' });
      expect(f.inserted).toEqual([]);
    } finally { await f.app.close(); }
  });

  it('nimmt nicht beliebig viele grosse Anfragen gleichzeitig an', async () => {
    const f = uploadApp({ delayMs: 25 });
    try {
      // Je Konto nur eine: Sechs Anfragen desselben Kontos duerfen nicht gemeinsam 21 MB je Stueck belegen.
      const sameAccount = await Promise.all(Array.from({ length: 6 }, () => f.post(payload())));
      expect(sameAccount.filter(response => response.statusCode === 429).length).toBe(5);
      expect(sameAccount.find(response => response.statusCode === 429)!.json()).toEqual({ error: 'upload_busy' });
      expect(sameAccount.filter(response => response.statusCode === 201).length).toBe(1);
      // Insgesamt nur wenige: Sechs verschiedene Konten kommen ebenfalls nicht alle gleichzeitig durch.
      const manyAccounts = await Promise.all(Array.from({ length: 6 }, (_value, index) => f.post(payload(), `konto-${index}`)));
      expect(manyAccounts.filter(response => response.statusCode === 201).length).toBeLessThanOrEqual(3);
      expect(manyAccounts.every(response => [201, 429].includes(response.statusCode))).toBe(true);
    } finally { await f.app.close(); }
  });
});
