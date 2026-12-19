import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { registerSystemInfoRoutes } from '../src/http/routes/systemInfo.js';
import { registerKnowledgeRoutes } from '../src/http/routes/knowledge.js';
import { fieldCipher } from '../src/crypto/fieldCrypto.js';
import { testDek } from './helpers/testDek.js';

vi.mock('../src/crypto/dekService.js', () => ({ ensureDek: async () => ({ purpose: 'test', keyVersion: 1, rawDek: Buffer.alloc(32, 7), keys: new Map([[1, Buffer.alloc(32, 7)]]) }) }));
const deps = { env: { INSTALLATION_ID: 'test', NODE_ENV: 'test' } as any, keyProvider: {} as any, server: { webProxy: () => null } as any };

function dummyDb() {
  return new Kysely<any>({ dialect: { createAdapter: () => new MysqlAdapter(), createDriver: () => new DummyDriver(),
    createIntrospector: db => new MysqlIntrospector(db), createQueryCompiler: () => new MysqlQueryCompiler() } });
}

describe('system information', () => {
  it.each(['user', 'admin'] as const)('is not available to %s accounts', async role => {
    const app = Fastify(); app.decorate('db', dummyDb());
    app.addHook('onRequest', async req => { req.ticketSession = { uid: 'u', username: 'u', role }; });
    registerSystemInfoRoutes(app, deps);
    try { expect((await app.inject({ method: 'GET', url: '/api/v2/system/info' })).statusCode).toBe(403); }
    finally { await app.close(); }
  });
  it('returns versions and installation state to superadmins without exposing secrets', async () => {
    const app = Fastify(); app.decorate('db', dummyDb());
    app.addHook('onRequest', async req => { req.ticketSession = { uid: 'u', username: 'u', role: 'superadmin' }; });
    registerSystemInfoRoutes(app, deps);
    try {
      const response = await app.inject({ method: 'GET', url: '/api/v2/system/info' });
      expect(response.statusCode).toBe(200);
      const info = response.json();
      expect(info.runtime.node).toBe(process.version);
      expect(info.installation.installationId).toBe('test');
      expect(Array.isArray(info.libraries.server)).toBe(true);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(info.systemPackages).toBeNull();
    } finally { await app.close(); }
  });
  it('shows the state of the daily package refresh and passes on nothing unexpected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packages-')); mkdirSync(join(dir, 'state'));
    const app = Fastify(); app.decorate('db', dummyDb());
    app.addHook('onRequest', async req => { req.ticketSession = { uid: 'u', username: 'u', role: 'superadmin' }; });
    registerSystemInfoRoutes(app, { ...deps, env: { ...deps.env, UPDATE_BRIDGE_DIR: dir, DB_SOCKET_PATH: '/run/mysqld/mysqld.sock' } });
    const read = async (text: string) => {
      writeFileSync(join(dir, 'state', 'packages.env'), text);
      return (await app.inject('/api/v2/system/info')).json();
    };
    try {
      const good = await read('checkedAt=2026-12-16T04:10:00Z\nok=1\nerror=\nupdatedAt=2026-12-15T04:20:00Z\n');
      expect(good.systemPackages).toEqual({ ok: true, checkedAt: '2026-12-16T04:10:00Z', updatedAt: '2026-12-15T04:20:00Z', error: null });
      expect(good.database.local).toBe(true);
      expect((await read('checkedAt=2026-12-16T04:10:00Z\nok=0\nerror=check_failed\nupdatedAt=\n')).systemPackages).toEqual({ ok: false, checkedAt: '2026-12-16T04:10:00Z', updatedAt: null, error: 'check_failed' });
      expect((await read('checkedAt=2026-12-16T04:10:00Z\nok=0\nerror=<b>x</b>\nupdatedAt=x\n')).systemPackages).toMatchObject({ updatedAt: null, error: 'failed' });
      expect((await read('checkedAt=heute\nok=1\n')).systemPackages).toBeNull();
    } finally { await app.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

type KbState = { ticketCategories: any[]; kbCategories: any[]; articles: any[]; articleCategories: any[] };
function kbDb(state: KbState, permissions: unknown, links: any[]) {
  const inserted: any[] = [];
  const operations: any[] = [];
  const rowsOf = (table: string) => table === 'categories' ? state.ticketCategories : table === 'kb_categories' ? state.kbCategories
    : table === 'ticket_kb_links' ? links : table === 'kb_articles' ? state.articles : table === 'kb_article_categories' ? state.articleCategories : [];
  // Nur Spalten vergleichen, die die Testzeile hat (aeltere Testdaten tragen nicht alle Spalten).
  const matches = (filters: any[]) => (row: any) => filters.every(([key, , value]) => {
    const column = String(key).replace(/^.*\./, '');
    return !(column in row) || row[column] === value;
  });
  const db: any = {
    selectFrom: (table: string) => {
      const filters: any[] = [];
      const chain: any = {
        select: () => chain, selectAll: () => chain, orderBy: () => chain, leftJoin: () => chain, innerJoin: () => chain,
        where: (...args: any[]) => { filters.push(args); return chain; },
        execute: async () => rowsOf(table).filter(matches(filters)),
        executeTakeFirst: async () => {
          if (table === 'users') return { permissions_json: permissions };
          if (table === 'tickets') return { id: 'ticket', archived_at: null };
          return rowsOf(table).find(matches(filters));
        }
      };
      return chain;
    },
    insertInto: (table: string) => ({ values: (values: any) => ({ execute: async () => {
      inserted.push({ table, values });
      if (table === 'kb_article_categories') state.articleCategories.push(values);
    } }) }),
    deleteFrom: (table: string) => {
      const filters: any[] = [];
      const chain: any = { where: (...args: any[]) => { filters.push(args); return chain; }, execute: async () => {
        operations.push({ op: 'delete', table, filters });
        if (table === 'kb_article_categories') state.articleCategories = state.articleCategories.filter(row => !matches(filters)(row));
      } };
      return chain;
    },
    updateTable: (table: string) => {
      const filters: any[] = []; let values: any;
      const chain: any = { set: (v: any) => { values = v; return chain; }, where: (...args: any[]) => { filters.push(args); return chain; }, execute: async () => {
        operations.push({ op: 'update', table, values, filters });
        rowsOf(table).filter(matches(filters)).forEach(row => Object.assign(row, values));
      } };
      return chain;
    }
  };
  return { db, inserted, operations };
}
function kbState(): KbState {
  return { ticketCategories: [{ id: 't1', name: 'Netzwerk' }], kbCategories: [{ id: 'k1', name: 'Anleitungen' }, { id: 'k2', name: 'netzwerk' }], articles: [], articleCategories: [] };
}
async function kbRequest(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: any, role: 'user' | 'admin' | 'superadmin' = 'superadmin', permissions: unknown = JSON.stringify({ kb: 'edit' }), links: any[] = [], state: KbState = kbState()) {
  const { db, inserted, operations } = kbDb(state, permissions, links);
  const app = Fastify(); app.decorate('db', db);
  app.addHook('onRequest', async req => { req.ticketSession = { uid: 'admin', username: 'admin', role }; });
  registerKnowledgeRoutes(app, deps);
  try { return { response: await app.inject({ method, url, payload }), inserted, operations, state }; }
  finally { await app.close(); }
}

describe('knowledge base categories', () => {
  it('returns linked solution titles with decoded read permissions, without granting write access', async () => {
    const title = fieldCipher.encryptField('Linked printer solution', testDek(), { installationId: 'test', tableName: 'kb_articles', recordId: 'article', fieldName: 'title' });
    for (const permissions of [{ kb: 'read' }, JSON.stringify({ kb: 'read' })]) {
      const result = await kbRequest('GET', '/api/v2/tickets/ticket/kb-links', undefined, 'admin', permissions,
        [{ id: 'article', title, category: 'Drucker', linked_at: new Date() }]);
      expect(result.response.statusCode).toBe(200);
      expect(result.response.json().links[0]).toMatchObject({ article_id: 'article', title: 'Linked printer solution' });
      expect((await kbRequest('POST', '/api/v2/kb/articles', { title: 'No', content: 'No' }, 'admin', permissions)).response.statusCode).toBe(403);
    }
  });
  it('denies requesters (role user) every knowledge base read endpoint', async () => {
    for (const url of ['/api/v2/kb/articles', '/api/v2/kb/categories', '/api/v2/kb/articles/a1/attachments', '/api/v2/kb/attachments/f1']) {
      expect((await kbRequest('GET', url, undefined, 'user')).response.statusCode).toBe(403);
    }
  });
  it('lists ticket categories plus own knowledge base categories without duplicates', async () => {
    const { response } = await kbRequest('GET', '/api/v2/kb/categories');
    expect(response.json().categories).toEqual([
      { id: 't1', name: 'Netzwerk', source: 'ticket' },
      { id: 'k1', name: 'Anleitungen', source: 'kb' }
    ]);
  });
  it('rejects articles with an unknown category and accepts known ones', async () => {
    const unknown = await kbRequest('POST', '/api/v2/kb/articles', { title: 'T', content: '<p>Inhalt</p>', category: 'Gibt es nicht' });
    expect(unknown.response.statusCode).toBe(400);
    expect(unknown.response.json().error).toBe('invalid_category');
    expect(unknown.inserted).toHaveLength(0);
    const known = await kbRequest('POST', '/api/v2/kb/articles', { title: 'T', content: '<p>Inhalt</p>', category: 'Anleitungen' });
    expect(known.response.statusCode).toBe(201);
    expect(known.inserted[0].values.category).toBe('Anleitungen');
  });
  it('stores several categories per article in order, without duplicates, and only known ones', async () => {
    const created = await kbRequest('POST', '/api/v2/kb/articles', { title: 'T', content: '<p>Inhalt</p>', categories: ['Netzwerk', 'Anleitungen', 'anleitungen'] });
    expect(created.response.statusCode).toBe(201);
    expect(created.inserted.find(entry => entry.table === 'kb_articles').values.category).toBe('Netzwerk');
    expect(created.state.articleCategories).toEqual([
      { article_id: created.response.json().id, category: 'Netzwerk', position: 0 },
      { article_id: created.response.json().id, category: 'Anleitungen', position: 1 }
    ]);
    for (const body of [{ categories: ['Netzwerk', 'Gibt es nicht'] }, { categories: ['Netzwerk'], category: 'Netzwerk' },
      { categories: Array.from({ length: 21 }, (_, i) => `K${i}`) }, { categories: [''] }]) {
      const rejected = await kbRequest('POST', '/api/v2/kb/articles', { title: 'T', content: '<p>Inhalt</p>', ...body });
      expect(rejected.response.statusCode).toBe(400);
      expect(rejected.inserted).toHaveLength(0);
    }
  });
  it('replaces the categories of an article and keeps the first one as main category', async () => {
    const state = kbState();
    state.articles.push({ id: 'a1', category: 'Netzwerk' });
    state.articleCategories.push({ article_id: 'a1', category: 'Netzwerk', position: 0 }, { article_id: 'a2', category: 'Netzwerk', position: 0 });
    const updated = await kbRequest('PATCH', '/api/v2/kb/articles/a1', { categories: ['Anleitungen'] }, 'superadmin', JSON.stringify({ kb: 'edit' }), [], state);
    expect(updated.response.statusCode).toBe(200);
    expect(state.articleCategories).toEqual([{ article_id: 'a2', category: 'Netzwerk', position: 0 }, { article_id: 'a1', category: 'Anleitungen', position: 0 }]);
    expect(state.articles[0].category).toBe('Anleitungen');
    expect((await kbRequest('PATCH', '/api/v2/kb/articles/a1', { categories: [] }, 'superadmin', JSON.stringify({ kb: 'edit' }), [], state)).response.statusCode).toBe(200);
    expect(state.articles[0].category).toBeNull();
    expect(state.articleCategories.filter(row => row.article_id === 'a1')).toHaveLength(0);
    // Ohne Kategorienangabe bleibt die Zuordnung unveraendert; unbekannte Artikel gibt es nicht.
    expect((await kbRequest('PATCH', '/api/v2/kb/articles/a1', { title: 'Neu' }, 'superadmin', JSON.stringify({ kb: 'edit' }), [], state)).operations
      .some(op => op.table === 'kb_article_categories')).toBe(false);
    expect((await kbRequest('PATCH', '/api/v2/kb/articles/missing', { categories: ['Netzwerk'] }, 'superadmin', JSON.stringify({ kb: 'edit' }), [], state)).response.statusCode).toBe(404);
  });
  it('lists all categories of an article and falls back to the old single category', async () => {
    const enc = (id: string, field: string, value: string) => fieldCipher.encryptField(value, testDek(), { installationId: 'test', tableName: 'kb_articles', recordId: id, fieldName: field });
    const state = kbState();
    state.articles.push({ id: 'a1', title: enc('a1', 'title', 'Eins'), content: enc('a1', 'content', '<p>x</p>'), category: 'Netzwerk' },
      { id: 'a2', title: enc('a2', 'title', 'Zwei'), content: enc('a2', 'content', '<p>y</p>'), category: 'Anleitungen' });
    state.articleCategories.push({ article_id: 'a1', category: 'Netzwerk', position: 0 }, { article_id: 'a1', category: 'Anleitungen', position: 1 });
    const { response } = await kbRequest('GET', '/api/v2/kb/articles', undefined, 'superadmin', JSON.stringify({ kb: 'edit' }), [], state);
    expect(response.statusCode).toBe(200);
    expect(response.json().articles.map((a: any) => [a.id, a.categories])).toEqual([['a1', ['Netzwerk', 'Anleitungen']], ['a2', ['Anleitungen']]]);
  });
  it('removes a deleted knowledge base category from every article and moves the next one up', async () => {
    const state = kbState();
    state.articles.push({ id: 'a1', category: 'Anleitungen' }, { id: 'a2', category: 'Anleitungen' });
    state.articleCategories.push({ article_id: 'a1', category: 'Anleitungen', position: 0 }, { article_id: 'a1', category: 'Netzwerk', position: 1 });
    const { response } = await kbRequest('DELETE', '/api/v2/kb/categories/k1', undefined, 'superadmin', JSON.stringify({ kb: 'edit' }), [], state);
    expect(response.statusCode).toBe(200);
    expect(state.articleCategories).toEqual([{ article_id: 'a1', category: 'Netzwerk', position: 1 }]);
    expect(state.articles.map(a => a.category)).toEqual(['Netzwerk', null]);
  });
  it('refuses a new knowledge base category that already exists', async () => {
    const { response, inserted } = await kbRequest('POST', '/api/v2/kb/categories', { name: 'Netzwerk' });
    expect(response.statusCode).toBe(409);
    expect(inserted).toHaveLength(0);
  });
});
