// Geraeteuebergreifende Synchronisation der Zeiterfassung (Timer-Revision, ETag/304, If-Match/412) und bedingte
// Ticketaenderungen fuer den Offline-Abgleich der App. Zwei "Geraete" derselben Person teilen sich die Datenbank.
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it } from 'vitest';
import { registerWorkTimerRoutes, timerEtag, timerPreconditionFails } from '../src/http/routes/workTimers.js';
import { registerTicketDetailRoutes, ticketEtag, ticketPreconditionFails } from '../src/http/routes/tickets/detail.js';
import { encryptTicketField, loadTicketDeks } from '../src/http/routes/tickets/shared.js';
import { registerIdempotency } from '../src/http/idempotency.js';
import { memoryDb } from './helpers/memoryDb.js';

const uid = '11111111-1111-4111-8111-111111111111';
const otherUid = '66666666-6666-4666-8666-666666666666';
const tid = '22222222-2222-4222-8222-222222222222';
const keyProvider = { currentKekVersion: async () => 1, wrapDek: async (value: Buffer) => value, unwrapDek: async (value: Buffer) => value } as any;
const env = { INSTALLATION_ID: 'test', COOKIE_SECRET: 'test-cookie-secret-'.repeat(4) } as any;

async function timerFixture(options: { idempotency?: boolean } = {}) {
  const tables: Record<string, any[]> = {
    users: [{ id: uid, role: 'admin', username: 'admin' }, { id: otherUid, role: 'admin', username: 'other' }],
    tickets: [{ id: tid, created_by_user_id: uid, archived_at: null }],
    app_settings: [{ id: 1, config_json: '{}' }]
  };
  const app = Fastify();
  await app.register(cookie);
  app.decorate('db', memoryDb(tables));
  // Zwei Geraete derselben Person: Telefon (gebunden) und Browser.
  const sessions: Record<string, any> = {
    phone: { uid, role: 'admin', username: 'admin', client: 'mobile', mobileDeviceId: 'phone-device' },
    web: { uid, role: 'admin', username: 'admin', client: 'web', mobileDeviceId: null },
    other: { uid: otherUid, role: 'admin', username: 'other', client: 'web', mobileDeviceId: null }
  };
  let current = 'phone';
  app.addHook('onRequest', async req => { req.ticketSession = sessions[current]; });
  if (options.idempotency) registerIdempotency(app, { env, keyProvider });
  registerWorkTimerRoutes(app, { env, keyProvider } as any);
  const on = (device: string) => {
    current = device;
    return {
      post: (url: string, payload: any = {}, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload, headers }),
      get: (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers })
    };
  };
  return { app, tables, on };
}

describe('cross-device time tracking sync', () => {
  it('versions every timer change and returns revision, server time and ETag', async () => {
    const f = await timerFixture();
    try {
      const started = await f.on('phone').post('/api/v2/work-timer', { ticketId: tid });
      expect(started.statusCode).toBe(201);
      const timer = started.json().timer;
      expect(timer.revision).toBe(1);
      expect(Math.abs(Date.parse(started.json().server_time) - Date.now())).toBeLessThan(5000);
      expect(started.headers.etag).toBe(`"timer-${timer.id}-1"`);
      expect(started.headers['cache-control']).toBe('no-store');

      const paused = await f.on('web').post(`/api/v2/work-timer/${timer.id}/pause`);
      expect(paused.json().timer).toMatchObject({ revision: 2, paused_at: expect.anything() });
      // Wiederholtes Pausieren aendert nichts (auch keine Revision).
      expect((await f.on('phone').post(`/api/v2/work-timer/${timer.id}/pause`)).json().timer.revision).toBe(2);
      expect((await f.on('phone').post(`/api/v2/work-timer/${timer.id}/resume`)).json().timer).toMatchObject({ revision: 3, paused_at: null });
      const stopped = await f.on('web').post(`/api/v2/work-timer/${timer.id}/stop`);
      expect(stopped.json().timer.revision).toBe(4);
      expect((await f.on('phone').post(`/api/v2/work-timer/${timer.id}/stop`)).json().timer.revision).toBe(4);
      expect(f.tables.ticket_work_timers![0].revision).toBe(4);
    } finally { await f.app.close(); }
  });

  it('answers polling with 304 until another device changes the timer', async () => {
    const f = await timerFixture();
    try {
      const none = await f.on('phone').get('/api/v2/work-timer');
      expect(none.json()).toMatchObject({ timer: null });
      expect(none.headers.etag).toBe('"timer-none"');
      expect((await f.on('phone').get('/api/v2/work-timer', { 'if-none-match': '"timer-none"' })).statusCode).toBe(304);

      const timer = (await f.on('web').post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      const changed = await f.on('phone').get('/api/v2/work-timer', { 'if-none-match': '"timer-none"' });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().timer.id).toBe(timer.id);
      const etag = changed.headers.etag as string;
      const unchanged = await f.on('phone').get('/api/v2/work-timer', { 'if-none-match': `W/${etag}` });
      expect(unchanged.statusCode).toBe(304);
      expect(unchanged.body).toBe('');
      await f.on('web').post(`/api/v2/work-timer/${timer.id}/pause`);
      expect((await f.on('phone').get('/api/v2/work-timer', { 'if-none-match': etag })).statusCode).toBe(200);
    } finally { await f.app.close(); }
  });

  it('refuses stale actions with 412 and the current timer instead of overwriting another device', async () => {
    const f = await timerFixture();
    try {
      const timer = (await f.on('phone').post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      const phoneEtag = timerEtag(timer);
      // Browser pausiert, waehrend das Telefon offline ist.
      await f.on('web').post(`/api/v2/work-timer/${timer.id}/pause`);
      // Das Telefon will mit dem alten Stand stoppen.
      const stale = await f.on('phone').post(`/api/v2/work-timer/${timer.id}/stop`, {}, { 'if-match': phoneEtag });
      expect(stale.statusCode).toBe(412);
      expect(stale.json()).toMatchObject({ error: 'timer_changed', timer: { id: timer.id, revision: 2, stopped_at: null } });
      expect(stale.headers.etag).toBe(`"timer-${timer.id}-2"`);
      expect(f.tables.ticket_work_timers![0].stopped_at).toBeNull();
      // Mit aktuellem Stand (ETag oder nackte Revision) klappt es.
      expect((await f.on('phone').post(`/api/v2/work-timer/${timer.id}/resume`, {}, { 'if-match': '"2"' })).statusCode).toBe(200);
      expect((await f.on('phone').post(`/api/v2/work-timer/${timer.id}/stop`, {}, { 'if-match': `"timer-${timer.id}-3"` })).statusCode).toBe(200);
      // Abschluss mit veraltetem Stand ebenfalls 412; ohne Header wie bisher (Web, aeltere Apps).
      expect((await f.on('phone').post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'x' }, { 'if-match': phoneEtag })).statusCode).toBe(412);
      expect(f.tables.ticket_time_entries ?? []).toHaveLength(0);
      const done = await f.on('web').post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fertig' });
      expect(done.statusCode).toBe(201);
      expect(done.json().server_time).toBeTruthy();
      // Das andere Geraet versucht danach nochmals abzuschliessen: eindeutiger Code, Status wie bisher 409.
      const again = await f.on('phone').post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'Fertig' });
      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ error: 'timer_not_found', timer: null });
      expect(f.tables.ticket_time_entries).toHaveLength(1);
      // Pause/Fortsetzen eines gestoppten Timers liefert den aktuellen Timer mit.
    } finally { await f.app.close(); }
  });

  it('reports a concurrently started timer with 409 and keeps users isolated', async () => {
    const f = await timerFixture();
    try {
      const timer = (await f.on('web').post('/api/v2/work-timer', { ticketId: tid })).json().timer;
      const conflict = await f.on('phone').post('/api/v2/work-timer', { ticketId: tid });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toMatchObject({ conflict: true, timer: { id: timer.id } });
      await f.on('web').post(`/api/v2/work-timer/${timer.id}/stop`);
      const stoppedPause = await f.on('phone').post(`/api/v2/work-timer/${timer.id}/pause`);
      expect(stoppedPause.statusCode).toBe(409);
      expect(stoppedPause.json()).toMatchObject({ error: 'timer_stopped', timer: { id: timer.id } });
      // Fremde Person: weder sehen noch aendern, auch nicht mit passendem If-Match.
      expect((await f.on('other').get('/api/v2/work-timer')).json().timer).toBeNull();
      expect((await f.on('other').post(`/api/v2/work-timer/${timer.id}/resume`, {}, { 'if-match': timerEtag(timer) })).statusCode).toBe(404);
      expect((await f.on('other').post(`/api/v2/work-timer/${timer.id}/complete`, { activity: 'x' })).statusCode).toBe(409);
      expect(f.tables.ticket_work_timers).toHaveLength(1);
    } finally { await f.app.close(); }
  });

  it('replays a retried start or stop with the same Idempotency-Key instead of conflicting', async () => {
    const f = await timerFixture({ idempotency: true });
    try {
      const key = { 'idempotency-key': '0f5b8c1e-6a4f-4d2b-9c3e-7a1b2c3d4e5f' };
      const first = await f.on('phone').post('/api/v2/work-timer', { ticketId: tid }, key);
      expect(first.statusCode).toBe(201);
      const retry = await f.on('phone').post('/api/v2/work-timer', { ticketId: tid }, key);
      expect(retry.statusCode).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.json().timer.id).toBe(first.json().timer.id);
      const id = first.json().timer.id;
      const stopKey = { 'idempotency-key': '1f5b8c1e-6a4f-4d2b-9c3e-7a1b2c3d4e5f', 'if-match': '"1"' };
      expect((await f.on('phone').post(`/api/v2/work-timer/${id}/stop`, {}, stopKey)).statusCode).toBe(200);
      // Antwort ging verloren, die App wiederholt mit derselben Vorbedingung: Wiederholung statt 412.
      const replay = await f.on('phone').post(`/api/v2/work-timer/${id}/stop`, {}, stopKey);
      expect(replay.statusCode).toBe(200);
      expect(replay.json().timer.revision).toBe(2);
    } finally { await f.app.close(); }
  });

  it('parses If-Match values defensively', () => {
    const timer = { id: 'abc', revision: 3 };
    expect(timerPreconditionFails(undefined, timer)).toBe(false);
    expect(timerPreconditionFails('*', timer)).toBe(false);
    expect(timerPreconditionFails('"timer-abc-3"', timer)).toBe(false);
    expect(timerPreconditionFails('"timer-xyz-3"', timer)).toBe(true);
    expect(timerPreconditionFails('"2", "3"', timer)).toBe(false);
    expect(timerPreconditionFails('3', timer)).toBe(false);
    expect(timerPreconditionFails('"4"', timer)).toBe(true);
    expect(timerEtag({ id: 'abc', revision: null })).toBe('"timer-abc-1"');
  });
});

async function ticketFixture() {
  const tables: Record<string, any[]> = {
    users: [{ id: uid, role: 'admin', username: 'admin', account_archived: false }, { id: otherUid, role: 'user', username: 'mia', account_archived: false }],
    app_settings: [{ id: 1, config_json: '{}' }], ticket_audit_log: []
  };
  const app = Fastify();
  app.decorate('db', memoryDb(tables));
  const session: any = { uid, role: 'admin', username: 'admin' };
  app.addHook('onRequest', async req => { req.ticketSession = session; });
  const deps = { env, keyProvider } as any;
  const deks = await loadTicketDeks(app as any, keyProvider);
  tables.tickets = [{ id: tid, ticket_number: 'T-1', created_by_user_id: otherUid, status: 'Offen', priority: 'Normal', category: null,
    title: encryptTicketField('Drucker', deks.title, deps, tid, 'title'), description: encryptTicketField('Papierstau', deks.description, deps, tid, 'description'),
    archived_at: null, anonymized_at: null, closed_at: null, location_id: null, assigned_to_user_id: null, assigned_group_id: null,
    created_at: new Date('2026-12-01T08:00:00Z'), updated_at: new Date('2026-12-01T08:00:00Z') }];
  const notified: unknown[] = [];
  registerTicketDetailRoutes(app, deps, { participantIds: async () => [], notifyMany: async (...args: unknown[]) => { notified.push(args); } } as any);
  return { app, tables, session, notified };
}

describe('conditional ticket updates', () => {
  it('serves an ETag and rejects a stale PATCH with 412 without writing', async () => {
    const f = await ticketFixture();
    try {
      const read = await f.app.inject(`/api/v2/tickets/${tid}`);
      expect(read.statusCode, read.body).toBe(200);
      const etag = read.headers.etag as string;
      expect(etag).toMatch(/^"ticket-[A-Za-z0-9_-]{27}"$/);
      expect(etag).not.toContain('Drucker');

      // Eine andere Stelle aendert das Ticket.
      const web = await f.app.inject({ method: 'PATCH', url: `/api/v2/tickets/${tid}`, payload: { priority: 'Hoch' } });
      expect(web.statusCode, web.body).toBe(200);
      const fresh = web.headers.etag as string;
      expect(fresh).not.toBe(etag);

      const stale = await f.app.inject({ method: 'PATCH', url: `/api/v2/tickets/${tid}`, payload: { priority: 'Niedrig' }, headers: { 'if-match': etag } });
      expect(stale.statusCode).toBe(412);
      expect(stale.json()).toEqual({ error: 'ticket_changed' });
      expect(stale.headers.etag).toBe(fresh);
      expect(f.tables.tickets![0].priority).toBe('Hoch');

      const ok = await f.app.inject({ method: 'PATCH', url: `/api/v2/tickets/${tid}`, payload: { priority: 'Kritisch' }, headers: { 'if-match': fresh } });
      expect(ok.statusCode).toBe(200);
      expect(f.tables.tickets![0].priority).toBe('Kritisch');
    } finally { await f.app.close(); }
  });

  it('checks permissions before revealing or evaluating the version', async () => {
    const f = await ticketFixture();
    try {
      Object.assign(f.session, { uid: '77777777-7777-4777-8777-777777777777', role: 'user', username: 'fremd' });
      const read = await f.app.inject(`/api/v2/tickets/${tid}`);
      expect(read.statusCode).toBe(403);
      expect(read.headers.etag).toBeUndefined();
      const patch = await f.app.inject({ method: 'PATCH', url: `/api/v2/tickets/${tid}`, payload: { priority: 'Hoch' }, headers: { 'if-match': '"ticket-x"' } });
      expect(patch.statusCode).toBe(403);
      expect(patch.headers.etag).toBeUndefined();
    } finally { await f.app.close(); }
  });

  it('derives the version from every stored column', () => {
    const row = { id: 'a', status: 'Offen', title: Buffer.from('x'), updated_at: new Date(0) };
    const etag = ticketEtag(row);
    expect(ticketEtag({ ...row })).toBe(etag);
    expect(ticketEtag({ ...row, status: 'Geschlossen' })).not.toBe(etag);
    expect(ticketEtag({ ...row, title: Buffer.from('y') })).not.toBe(etag);
    expect(ticketPreconditionFails(undefined, etag)).toBe(false);
    expect(ticketPreconditionFails('*', etag)).toBe(false);
    expect(ticketPreconditionFails(`W/${etag}`, etag)).toBe(false);
    expect(ticketPreconditionFails('"ticket-old"', etag)).toBe(true);
  });
});
