import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, it, expect, vi } from 'vitest';
import { randomBytes, createHash } from 'node:crypto';
import { registerPreferenceRoutes } from '../src/http/routes/preferences.js';
import { registerWorkTimerRoutes, timerMinutes, historyPage, encodeHistoryCursor, decodeHistoryCursor } from '../src/http/routes/workTimers.js';
import { registerTodoRoutes } from '../src/http/routes/todos.js';
import { beginAdvancedMfa, registerPasskeyRoutes } from '../src/http/routes/passkeys.js';
import { mfaSatisfied } from '../src/domain/mfaPolicy.js';
import { memoryDb } from './helpers/memoryDb.js';
import { TOTP } from 'otpauth';
import { createRequire } from 'node:module';
import { validateUploadedFile } from '../src/domain/fileValidation.js';
import { enrollCodeHash } from '../src/domain/mfaEnrollment.js';
const uid = '11111111-1111-4111-8111-111111111111', tid = '22222222-2222-4222-8222-222222222222';
const secret = 'test-cookie-secret-'.repeat(4);
async function fixture() {
  const tables: Record<string, any[]> = { users: [{ id: uid, role: 'admin', username: 'admin', totp_enabled: false, totp_last_step: null }],
    tickets: [{ id: tid, created_by_user_id: uid, archived_at: null }], app_settings: [{ id: 1, config_json: JSON.stringify({ securityConfig: { mfaMode: 'both' } }) }] };
  const app = Fastify(); await app.register(cookie); const db = memoryDb(tables); app.decorate('db', db);
  const actor = { uid, role: 'admin' as 'admin' | 'user', username: 'admin' }; let authenticated = true; let finished = 0;
  app.addHook('onRequest', async req => { req.ticketSession = authenticated ? actor : null; });
  const deps = { env: { INSTALLATION_ID: 'test', COOKIE_SECRET: secret, WEBAUTHN_ORIGIN: 'http://localhost' } as any,
    keyProvider: { currentKekVersion: async () => 1, wrapDek: async (value: Buffer) => value, unwrapDek: async (value: Buffer) => value } as any };
  registerPreferenceRoutes(app, deps); registerWorkTimerRoutes(app, deps);
  registerTodoRoutes(app, deps);
  registerPasskeyRoutes(app, deps, async () => { finished++; return { success: true }; });
  const post = (url: string, payload: any = {}) => app.inject({ method: 'POST', url, payload });
  return { app, db, tables, actor, deps, post, finished: () => finished, anonymous: () => { authenticated = false; } };
}

describe('personal workspace routes', () => {
  it('tracks personal todos once per user, encrypts activities and isolates time records', async () => {
    const f = await fixture();
    const todoId = '33333333-3333-4333-8333-333333333333';
    try {
      f.tables.admin_todos = [{ id: todoId, done: false }];
      f.tables.admin_todo_members = [{ todo_id: todoId, user_id: uid, hidden: false }];
      expect((await f.post('/api/v2/work-timer', { ticketId: tid, todoId })).statusCode).toBe(400);
      const started = await f.post('/api/v2/work-timer', { todoId });
      expect(started.statusCode).toBe(201);
      const timer = started.json().timer;
      expect(timer.ticket_id).toBeNull();
      expect((await f.post('/api/v2/work-timer', { ticketId: tid })).statusCode).toBe(409);
      await f.post(`/api/v2/work-timer/${timer.id}/stop`);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: '   ' })).statusCode).toBe(400);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Planning', solution: 'private solution' })).statusCode).toBe(400);
      const completed = await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Private planning', minutes: 12 });
      expect(completed.statusCode).toBe(201);
      expect(f.tables.admin_todo_time_entries).toHaveLength(1);
      expect(f.tables.admin_todo_time_entries![0].note_enc.toString()).not.toContain('Private planning');
      const history = await f.app.inject(`/api/v2/todos/${todoId}/time-entries`);
      expect(history.json().entries[0]).toMatchObject({ activity: 'Private planning', minutes: 12 });
      const outsider = '44444444-4444-4444-8444-444444444444';
      f.tables.users!.push({ id: outsider, role: 'admin', username: 'outsider' });
      f.actor.uid = outsider;
      expect((await f.app.inject(`/api/v2/todos/${todoId}/time-entries`)).statusCode).toBe(404);
      expect((await f.post('/api/v2/work-timer', { todoId })).statusCode).toBe(404);
      f.actor.uid = uid; f.tables.admin_todo_members[0].hidden = true;
      expect((await f.post('/api/v2/work-timer', { todoId })).statusCode).toBe(404);
    } finally { await f.app.close(); }
  });
  it('encrypts appearance, merges partial changes and isolates two users', async () => {
    const f = await fixture();
    try {
      const image = 'data:image/png;base64,aW1hZ2U=';
      expect((await f.app.inject({ method: 'PATCH', url: '/api/v2/users/me/preferences', payload: { bgType: 'image', bgValue: image } })).statusCode).toBe(200);
      expect(f.tables.user_preferences![0].value_enc.toString()).not.toContain(image);
      await f.app.inject({ method: 'PATCH', url: '/api/v2/users/me/preferences', payload: { accentColor: '#123456', collapsedSections: { 'sys-security:0': true } } });
      const result = (await f.app.inject('/api/v2/users/me/preferences')).json().preferences;
      expect(result).toMatchObject({ bgValue: image, accentColor: '#123456', collapsedSections: { 'sys-security:0': true } });
      f.actor.uid = 'other'; expect((await f.app.inject('/api/v2/users/me/preferences')).json().preferences).toEqual({});
    } finally { await f.app.close(); }
  });
  it('rejects CSS/script backgrounds and unrecognized profile fields', async () => {
    const f = await fixture();
    try {
      for (const payload of [{ bgValue: 'url(javascript:alert(1))' }, { bgValue: 'data:image/svg+xml;base64,PHN2Zz4=' }, { role: 'superadmin' }]) {
        expect((await f.app.inject({ method: 'PATCH', url: '/api/v2/users/me/preferences', payload })).statusCode).toBe(400);
      }
      f.anonymous(); expect((await f.app.inject('/api/v2/users/me/preferences')).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
  it('uses server timestamps, persists stopped timers and requires activity before writing', async () => {
    const f = await fixture();
    try {
      const timer = (await f.post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      expect((await f.post('/api/v2/work-timer', { ticketId: tid })).statusCode).toBe(409);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: '   ' })).statusCode).toBe(400);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fixed' })).statusCode).toBe(409);
      const stopped = (await f.post(`/api/v2/work-timer/${timer.id}/stop`)).json().timer;
      expect((await f.post(`/api/v2/work-timer/${timer.id}/stop`)).json().timer.stopped_at).toBe(stopped.stopped_at);
      expect((await f.app.inject('/api/v2/work-timer')).json().timer.id).toBe(timer.id);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Diagnosed printer', solution: 'Replaced cable' })).statusCode).toBe(201);
      expect(f.tables.ticket_time_entries).toHaveLength(1); expect(f.tables.ticket_notes).toHaveLength(1);
      expect(f.tables.ticket_time_entries![0].note).toBeNull(); expect(f.tables.ticket_time_entries![0].note_enc.toString()).not.toContain('Diagnosed');
      expect(new Date(f.tables.ticket_time_entries![0].started_at).toISOString()).toBe(new Date(timer.started_at).toISOString());
      expect(new Date(f.tables.ticket_time_entries![0].ended_at).toISOString()).toBe(new Date(stopped.stopped_at).toISOString());
      expect(f.tables.ticket_notes![0].content.toString()).not.toContain('Replaced');
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Duplicate' })).statusCode).toBe(409);
      expect(f.tables.ticket_time_entries).toHaveLength(1);
    } finally { await f.app.close(); }
  });
  it('stores the solution step with its entry type and only marks real solutions as final', async () => {
    const f = await fixture();
    try {
      const timer = (await f.post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      await f.post(`/api/v2/work-timer/${timer.id}/stop`);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fixed', solution: 'X', solution_type: 'Analyse' })).statusCode).toBe(400);
      expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fixed', solution: 'Kabel getauscht', solution_type: 'Lösung', solution_final: true })).statusCode).toBe(201);
      expect(f.tables.ticket_notes![0]).toMatchObject({ stream: 'solution', note_type: 'Lösung', is_resolution: true });
      const second = (await f.post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      await f.post(`/api/v2/work-timer/${second.id}/stop`);
      expect((await f.post(`/api/v2/work-timer/${second.id}/complete`, { activity: 'Checked', solution: 'Treiber geprüft', solution_type: 'Ursache', solution_final: true })).statusCode).toBe(201);
      expect(f.tables.ticket_notes![1]).toMatchObject({ note_type: 'Ursache', is_resolution: false });
    } finally { await f.app.close(); }
  });
  it('accepts an adjusted duration within limits and records the deviation in the ticket log', async () => {
    const f = await fixture();
    try {
      const timer = (await f.post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      await f.post(`/api/v2/work-timer/${timer.id}/stop`);
      for (const minutes of [0, 20161, 1.5, '30']) {
        expect((await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fixed', minutes })).statusCode).toBe(400);
      }
      const done = await f.post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fixed', minutes: 45 });
      expect(done.statusCode).toBe(201);
      expect(done.json()).toMatchObject({ minutes: 45, measured: 1 });
      expect(f.tables.ticket_time_entries![0].minutes).toBe(45);
      expect(f.tables.ticket_audit_log).toEqual([expect.objectContaining({ ticket_id: tid, actor_user_id: uid,
        action: 'work_time_adjusted', field: 'work_minutes', old_value: '1', new_value: '45' })]);
    } finally { await f.app.close(); }
  });
  it('restricts timers to admins and their own timer IDs', async () => {
    const f = await fixture();
    try {
      const timer = (await f.post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      f.actor.uid = 'other'; expect((await f.post(`/api/v2/work-timer/${timer.id}/stop`)).statusCode).toBe(404);
      f.actor.role = 'user'; expect((await f.post('/api/v2/work-timer', { ticketId: tid })).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });
  it('refuses unavailable and archived tickets', async () => {
    const f = await fixture();
    try { f.tables.tickets![0].archived_at = new Date(); expect((await f.post('/api/v2/work-timer', { ticketId: tid })).statusCode).toBe(404); }
    finally { await f.app.close(); }
  });
  it('rounds elapsed durations up to minutes without accepting client durations', () => {
    expect(timerMinutes(new Date(0), new Date(1))).toBe(1);
    expect(timerMinutes(new Date(0), new Date(60001))).toBe(2);
  });
  it('pages ticket and todo bookings through the route and isolates users', async () => {
    const f = await fixture();
    const todoId = '33333333-3333-4333-8333-333333333333';
    try {
      f.tables.admin_todos = [{ id: todoId, done: false }];
      f.tables.admin_todo_members = [{ todo_id: todoId, user_id: uid, hidden: false }];
      const ticketTimer = (await f.post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      await f.post(`/api/v2/work-timer/${ticketTimer.id}/stop`);
      expect((await f.post(`/api/v2/work-timer/${ticketTimer.id}/complete`, { activity: 'Ticket work' })).statusCode).toBe(201);
      const todoTimer = (await f.post('/api/v2/work-timer', { todoId })).json().timer;
      await f.post(`/api/v2/work-timer/${todoTimer.id}/stop`);
      expect((await f.post(`/api/v2/work-timer/${todoTimer.id}/complete`, { activity: 'Task work' })).statusCode).toBe(201);
      const month = new Date().toISOString().slice(0, 7);
      const first = await f.app.inject(`/api/v2/work-time-entries/history?month=${month}&limit=1`);
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json().entries).toHaveLength(1);
      expect(first.json().next_cursor).toBeTruthy();
      const second = await f.app.inject(`/api/v2/work-time-entries/history?month=${month}&limit=1&cursor=${encodeURIComponent(first.json().next_cursor)}`);
      expect(second.statusCode).toBe(200);
      expect(second.json().entries).toHaveLength(1);
      expect(second.json().entries[0].id).not.toBe(first.json().entries[0].id);
      expect(new Set([first.json().entries[0].kind, second.json().entries[0].kind])).toEqual(new Set(['ticket', 'todo']));
      f.actor.uid = 'other';
      const outsider = await f.app.inject(`/api/v2/work-time-entries/history?month=${month}`);
      expect(outsider.statusCode).toBe(200);
      expect(outsider.json().entries).toEqual([]);
      f.actor.role = 'user';
      expect((await f.app.inject(`/api/v2/work-time-entries/history?month=${month}`)).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });
  it('pages the merged time history newest-first with a stable cursor and only when more remain', () => {
    const rows = [
      { id: 'a', created_at: '2026-05-10T09:00:00.000Z', kind: 'ticket' },
      { id: 'b', created_at: '2026-05-10T09:00:00.000Z', kind: 'todo' },
      { id: 'c', created_at: '2026-05-11T09:00:00.000Z', kind: 'ticket' }
    ];
    const first = historyPage(rows, 2);
    // Neuester zuerst; bei gleichem Zeitstempel entscheidet die id absteigend -- deterministisch ueber beide Tabellen.
    expect(first.entries.map(r => r.id)).toEqual(['c', 'b']);
    expect(first.next_cursor).not.toBeNull();
    const cursor = decodeHistoryCursor(first.next_cursor);
    expect(cursor).toMatchObject({ t: new Date('2026-05-10T09:00:00.000Z').getTime(), i: 'b' });
    // Keine naechste Seite, wenn genau alle verbleibenden Eintraege passen.
    expect(historyPage(rows, 3).next_cursor).toBeNull();
    expect(historyPage(rows, 2).entries).toHaveLength(2);
    expect(historyPage([], 50)).toEqual({ entries: [], next_cursor: null });
  });
  it('round-trips a history cursor and rejects malformed input', () => {
    const encoded = encodeHistoryCursor('2026-05-10T09:00:00.000Z', 'xyz');
    expect(decodeHistoryCursor(encoded)).toEqual({ t: new Date('2026-05-10T09:00:00.000Z').getTime(), i: 'xyz' });
    for (const bad of [undefined, '', 'not-base64!!', Buffer.from('{}').toString('base64url'), Buffer.from('{"t":"x","i":1}').toString('base64url'), 'a'.repeat(300)]) {
      expect(decodeHistoryCursor(bad)).toBeNull();
    }
  });
});
describe('MFA policy enforcement', () => {
  it('enrolls TOTP inside the password-proven flow and rejects code reuse', async () => {
    const f = await fixture();
    try {
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      // Security-Audit R-25: Passwort allein reicht nicht -- erst nach einem Einrichtungscode.
      expect((await f.post('/api/v2/mfa/login/totp-setup', { token })).statusCode).toBe(403);
      Object.assign(f.tables.users![0], { mfa_enroll_code_hash: enrollCodeHash(secret, uid, 'ABCD-EFGH-JKLM', 'admin'),
        mfa_enroll_code_expires_at: new Date(Date.now() + 60_000) });
      expect((await f.post('/api/v2/mfa/login/enroll-verify', { token, code: 'abcd efgh jklm' })).statusCode).toBe(200);
      expect(f.tables.users![0].mfa_enroll_code_hash).toBeNull();
      const setup = await f.post('/api/v2/mfa/login/totp-setup', { token }); expect(setup.statusCode).toBe(200);
      const code = new TOTP({ secret: setup.json().secret }).generate();
      expect((await f.post('/api/v2/mfa/login/totp', { token, code })).statusCode).toBe(200);
      expect(f.tables.users![0].totp_enabled).toBe(true);
      expect((await f.post('/api/v2/mfa/login/totp', { token, code })).statusCode).toBe(401);
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });
  it('invalidates pending login and management proofs when the password changes', async () => {
    const f = await fixture();
    try {
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      f.tables.users![0].password_hash = 'new-password-hash';
      expect((await f.post('/api/v2/mfa/login/status', { token })).statusCode).toBe(401);
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
  it('requires both proofs and only relaxes the extra passkey for a fresh device', () => {
    expect(mfaSatisfied('both', { totp: true, passkey: false })).toBe(false);
    expect(mfaSatisfied('both', { totp: true, passkey: false }, true)).toBe(true);
    expect(mfaSatisfied('both', { totp: false, passkey: true }, true)).toBe(false);
    expect(mfaSatisfied('passkey', { totp: false, passkey: false }, true)).toBe(false);
    expect(mfaSatisfied('either', { totp: true, passkey: false })).toBe(true);
  });
  it('never issues a session for incomplete, expired or reused flows', async () => {
    const f = await fixture();
    try {
      const start = await beginAdvancedMfa(f.app, f.tables.users![0]); const token = start!.mfaToken;
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(403); expect(f.finished()).toBe(0);
      f.tables.mfa_flows![0].state_json = JSON.stringify({ ...JSON.parse(f.tables.mfa_flows![0].state_json), totp: true, passkey: true });
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(200);
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(401); expect(f.finished()).toBe(1);
      const again = (await beginAdvancedMfa(f.app, f.tables.users![0]))!;
      f.tables.mfa_flows![0].expires_at = new Date(0);
      expect((await f.post('/api/v2/mfa/login/status', { token: again.mfaToken })).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
  it('binds the 14-day device proof to the correct account and rejects expired proof', async () => {
    const f = await fixture();
    try {
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      f.tables.mfa_flows![0].state_json = JSON.stringify({ ...JSON.parse(f.tables.mfa_flows![0].state_json), totp: true, passkey: false });
      const device = randomBytes(32).toString('base64url');
      f.tables.mfa_devices = [{ token_hash: createHash('sha256').update(device).digest('hex'), user_id: uid, verified_at: new Date() }];
      const status = () => f.app.inject({ method: 'POST', url: '/api/v2/mfa/login/status', payload: { token }, cookies: { '__Host-ticket_mfa_device': device } });
      expect((await status()).json().satisfied).toBe(true);
      f.tables.mfa_devices![0].user_id = 'other'; expect((await status()).json().satisfied).toBe(false);
      f.tables.mfa_devices![0].user_id = uid; f.tables.mfa_devices![0].verified_at = new Date(Date.now() - 15 * 86400000);
      expect((await status()).json().satisfied).toBe(false);
    } finally { await f.app.close(); }
  });
  it('consumes failed WebAuthn challenges and never treats an invalid assertion as proof', async () => {
    const f = await fixture();
    try {
      f.tables.user_passkeys = [{ id: 'existing-key', user_id: uid, transports_json: '[]' }];
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      const options = await f.post('/api/v2/mfa/passkeys/options', { token }); expect(options.statusCode).toBe(200);
      expect((await f.post('/api/v2/mfa/passkeys/verify', { token, credential: { id: 'missing' } })).statusCode).toBe(401);
      expect((await f.post('/api/v2/mfa/passkeys/verify', { token, credential: { id: 'missing' } })).statusCode).toBe(409);
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });
  it('names the only address where passkeys work, and none for an IP address', async () => {
    const f = await fixture();
    try {
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      const origins = async () => [(await f.post('/api/v2/mfa/login/status', { token })).json().passkeyOrigin, (await f.app.inject('/api/v2/mfa/passkeys')).json().origin];
      f.deps.env.WEBAUTHN_ORIGIN = 'https://tickets.example.com:8443/';
      expect(await origins()).toEqual(['https://tickets.example.com:8443', 'https://tickets.example.com:8443']);
      for (const value of ['https://192.0.2.10', 'http://tickets.example.com', '', undefined]) {
        f.deps.env.WEBAUTHN_ORIGIN = value;
        expect(await origins()).toEqual([null, null]);
      }
    } finally { await f.app.close(); }
  });
  it('allows a replacement passkey during sign-in only after the authenticator was proven', async () => {
    const f = await fixture();
    try {
      f.tables.app_settings![0].config_json = JSON.stringify({ securityConfig: { mfaMode: 'passkey' } });
      f.tables.users![0].totp_enabled = true;
      f.tables.user_passkeys = [{ id: 'old-address-key', user_id: uid, transports_json: '[]' }];
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      const register = () => f.post('/api/v2/mfa/passkeys/options', { token, register: true });
      expect((await register()).statusCode).toBe(403);
      f.tables.mfa_flows![0].state_json = JSON.stringify({ ...JSON.parse(f.tables.mfa_flows![0].state_json), totp: true });
      expect((await register()).statusCode).toBe(200);
      // Der Authenticator allein genuegt bei Passkey-Pflicht weiterhin nicht.
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(403);
    } finally { await f.app.close(); }
  });
  it('prevents adding methods until an existing factor has been proven', async () => {
    const f = await fixture();
    try {
      f.tables.users![0].totp_enabled = true;
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      expect((await f.post('/api/v2/mfa/passkeys/options', { token, register: true })).statusCode).toBe(403);
      f.tables.users![0].locked_permanent = true;
      expect((await f.post('/api/v2/mfa/login/status', { token })).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
  it('stores only hashed recovery codes, consumes them once and requires new enrollment', async () => {
    const f = await fixture();
    try {
      const managementToken = randomBytes(32).toString('base64url');
      f.tables.mfa_flows = [{ token_hash: createHash('sha256').update(managementToken).digest('hex'), user_id: uid, purpose: 'manage',
        state_json: JSON.stringify({ totp: true, passkey: false, passwordVersion: createHash('sha256').update('').digest('hex') }), expires_at: new Date(Date.now() + 60000) }];
      const generated = await f.post('/api/v2/mfa/recovery/generate', { token: managementToken });
      expect(generated.statusCode).toBe(200); const code = generated.json().codes[0];
      expect(f.tables.mfa_recovery_codes).toHaveLength(10); expect(JSON.stringify(f.tables.mfa_recovery_codes)).not.toContain(code.replaceAll('-', ''));
      const token = (await beginAdvancedMfa(f.app, f.tables.users![0]))!.mfaToken;
      const recovered = await f.post('/api/v2/mfa/login/recovery', { token, code }); expect(recovered.statusCode).toBe(200);
      expect(f.tables.mfa_recovery_codes).toHaveLength(9);
      const newToken = recovered.json().token;
      expect((await f.post('/api/v2/mfa/login/finish', { token: newToken })).statusCode).toBe(403);
      expect((await f.post('/api/v2/mfa/login/recovery', { token: newToken, code })).statusCode).toBe(401);
      expect((await f.post('/api/v2/mfa/login/finish', { token })).statusCode).toBe(401);
    } finally { await f.app.close(); }
  });
});
describe('read-only Office capabilities', () => {
  it('accepts detected presentation/OpenDocument packages and rejects spoofed extensions', async () => {
    const JSZip = createRequire(import.meta.url)('../../tests/fixtures/jszip.min.js');
    for (const [extension, mime] of [['odt', 'application/vnd.oasis.opendocument.text'], ['ods', 'application/vnd.oasis.opendocument.spreadsheet'], ['odp', 'application/vnd.oasis.opendocument.presentation']]) {
      const zip = new JSZip(); zip.file('mimetype', mime, { compression: 'STORE' }); zip.file('content.xml', '<?xml version="1.0"?><document/>');
      const data = await zip.generateAsync({ type: 'nodebuffer' });
      expect((await validateUploadedFile({ filename: `Office.${extension}`, declaredMimeType: mime!, data })).mimeType).toBe(mime);
    }
    const presentation = new JSZip(); presentation.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'); presentation.file('ppt/presentation.xml', '<?xml version="1.0"?><presentation/>');
    const data = await presentation.generateAsync({ type: 'nodebuffer' });
    expect((await validateUploadedFile({ filename: 'Office.pptx', declaredMimeType: '', data })).mimeType).toContain('presentationml');
    await expect(validateUploadedFile({ filename: 'Fake.pptx', declaredMimeType: '', data: Buffer.from('not an Office file') })).rejects.toMatchObject({ message: 'content_mismatch' });
  });
});
