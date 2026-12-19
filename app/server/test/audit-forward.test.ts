import { createServer, type Server, type TLSSocket } from 'node:tls';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { auditForwardSchema, forwardAuditLog, parseAuditForward, sendSyslog, syslogMessage } from '../src/domain/auditForward.js';
import { createLocalCa, issueLocalCertificate } from '../src/domain/localCertificates.js';
import { registerAuditForwardRoutes } from '../src/http/routes/auditForward.js';

vi.mock('../src/http/routes/stepUp.js', () => ({
  requireStepUp: async (_app: unknown, _deps: unknown, req: any) => {
    if (req.body?.password !== 'correct-password') throw { statusCode: 401, message: 'wrong_password' };
  }
}));

const NAMES = ['localhost', '127.0.0.1'];
const ca = createLocalCa(NAMES);
const entry = (id: string, extra = {}) => ({
  id, created_at: new Date('2026-12-14T10:00:00Z'), actor_user_id: 'u1', actor_username: 'müller\n<1>1 fake', action: 'login.success',
  target_type: 'user', target_id: 'u1', detail_json: '{"ip":"192.0.2.1"}', ...extra
});

describe('audit log forwarding', () => {
  const servers: Server[] = [];
  afterEach(() => { for (const server of servers.splice(0)) server.close(); });
  async function receiver(names = NAMES) {
    const served = issueLocalCertificate(createLocalCa(names), names);
    const own = names === NAMES ? issueLocalCertificate(ca, NAMES) : served;
    const received: Buffer[] = [];
    const server = createServer({ cert: own.certificate, key: own.privateKey }, (socket: TLSSocket) => { socket.on('data', chunk => received.push(chunk)); socket.on('error', () => undefined); });
    server.on('tlsClientError', () => undefined);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as AddressInfo).port, text: () => Buffer.concat(received).toString('utf8') };
  }

  it('builds one RFC 5424 message per entry that cannot be split by its content', () => {
    const message = syslogMessage(entry('1'), 'helpdesk.example.test');
    expect(message).toMatch(/^<109>1 2026-12-14T10:00:00\.000Z helpdesk\.example\.test ticket-system - login\.success - \{/);
    expect(message).toMatch(/^[\x20-\x7e]+$/);
    expect(JSON.parse(message.slice(message.indexOf('{')))).toMatchObject({ id: '1', actor: 'müller\n<1>1 fake', detail: { ip: '192.0.2.1' } });
    expect(syslogMessage(entry('2', { action: 'x y\n<1>', detail_json: 'kein json' }), '')).toContain(' - ticket-system - x_y_<1> - {');
  });

  it('sends with octet counting over verified TLS and refuses untrusted or wrong certificates', async () => {
    const target = await receiver();
    const config = { enabled: true, host: 'localhost', port: target.port, caPem: ca.root };
    await sendSyslog(config, ['abc', 'ä']);
    await vi.waitFor(() => expect(target.text()).toBe('3 abc2 ä'));
    await expect(sendSyslog({ ...config, caPem: '' }, ['geheim'])).rejects.toMatchObject({ code: 'unreachable', reason: expect.stringMatching(/CERT|SELF_SIGNED|ISSUER|LEAF/) });
    await expect(sendSyslog({ ...config, caPem: createLocalCa(NAMES).root }, ['geheim'])).rejects.toMatchObject({ code: 'unreachable', reason: expect.any(String) });
    expect(target.text()).not.toContain('geheim');
    await expect(sendSyslog({ ...config, port: 1 }, ['x'], 2000)).rejects.toMatchObject({ code: 'unreachable', reason: 'ECONNREFUSED' });
  });

  it('only moves on after a complete transfer and repeats the rest later', async () => {
    const rows = [entry('a'), entry('b')];
    const settings: any = { audit_forward_json: JSON.stringify({ enabled: true, host: 'localhost', port: 6514, caPem: '' }), audit_forward_cursor: '2026-12-14 09:00:00|' };
    const db: any = {
      selectFrom: (table: string) => { const chain: any = { select: () => chain, where: () => chain, orderBy: () => chain, limit: () => chain,
        executeTakeFirst: async () => settings, execute: async () => (table === 'global_audit_log' && !settings.audit_forward_cursor.endsWith('|b') ? rows : []) }; return chain; },
      updateTable: () => { const chain: any = { set: (values: object) => { Object.assign(settings, values); return chain; }, where: () => chain, execute: async () => [] }; return chain; }
    };
    await expect(forwardAuditLog(db, 'h', async () => { throw new Error('down'); })).rejects.toThrow('down');
    expect(settings.audit_forward_cursor).toBe('2026-12-14 09:00:00|');
    const sent: string[][] = [];
    expect(await forwardAuditLog(db, 'h', async (_config, messages) => { sent.push(messages); })).toBe(2);
    expect(settings.audit_forward_cursor).toBe('2026-12-14 10:00:00|b');
    expect(sent[0]).toHaveLength(2);
    expect(await forwardAuditLog(db, 'h', async () => { throw new Error('nichts zu senden'); })).toBe(0);
    settings.audit_forward_json = null;
    settings.audit_forward_cursor = '';
    expect(await forwardAuditLog(db, 'h', async () => { throw new Error('aus'); })).toBe(0);
  });

  it('accepts only sensible targets and is off without a setting', () => {
    expect(parseAuditForward(null).enabled).toBe(false);
    expect(parseAuditForward('{kaputt').enabled).toBe(false);
    const valid = { enabled: true, host: 'siem.example.com', port: 6514, caPem: '' };
    expect(auditForwardSchema.safeParse(valid).success).toBe(true);
    expect(auditForwardSchema.safeParse({ ...valid, host: '2001:db8::1' }).success).toBe(true);
    for (const bad of [{ host: '' }, { host: 'a b' }, { host: 'http://x' }, { port: 0 }, { caPem: 'kein zertifikat' }, { extra: 1 }]) {
      expect(auditForwardSchema.safeParse({ ...valid, ...bad }).success).toBe(false);
    }
  });

  it('is reserved for superadmins and needs the current password', async () => {
    const audit: any[] = []; const updates: any[] = [];
    const settings = { audit_forward_json: null };
    const db: any = {
      selectFrom: () => { const chain: any = { select: () => chain, where: () => chain, executeTakeFirst: async () => settings }; return chain; },
      insertInto: () => ({ values: (values: any) => ({ execute: async () => { audit.push(values); } }) }),
      updateTable: () => { const chain: any = { set: (values: any) => { updates.push(values); return chain; }, where: () => chain, execute: async () => [] }; return chain; }
    };
    const build = (role: string) => {
      const app = Fastify();
      app.decorate('db', db);
      app.addHook('onRequest', async req => { (req as any).ticketSession = { uid: 'root', username: 'root', role }; });
      registerAuditForwardRoutes(app, { env: {} as any, keyProvider: {} as any });
      return app;
    };
    const target = await receiver();
    const config = { enabled: true, host: 'localhost', port: target.port, caPem: ca.root };
    const put = (app: ReturnType<typeof build>, payload: object) => app.inject({ method: 'PUT', url: '/api/v2/system/audit-forward', payload });
    const admin = build('admin');
    expect((await admin.inject('/api/v2/system/audit-forward')).statusCode).toBe(403);
    expect((await put(admin, { config, password: 'correct-password' })).statusCode).toBe(403);
    const root = build('superadmin');
    expect((await put(root, { config, password: 'falsch' })).json().error).toBe('wrong_password');
    // Security-Audit I-21: offener und geschlossener Port sind an der Antwort nicht zu unterscheiden.
    const wrongCertificate = await put(root, { config: { ...config, caPem: '' }, password: 'correct-password' });
    const closedPort = await put(root, { config: { ...config, port: 1 }, password: 'correct-password' });
    expect([wrongCertificate.statusCode, wrongCertificate.body]).toEqual([502, '{"error":"unreachable"}']);
    expect([closedPort.statusCode, closedPort.body]).toEqual([502, wrongCertificate.body]);
    expect(updates).toEqual([]);
    expect((await put(root, { config, password: 'correct-password' })).statusCode).toBe(200);
    expect(updates[0].audit_forward_cursor).toMatch(/^\d{4}-.*\|$/);
    expect(audit[0]).toMatchObject({ action: 'audit.forward_changed' });
    await vi.waitFor(() => expect(target.text()).toContain('audit.forward_changed'));
    await admin.close(); await root.close();
  });
});
