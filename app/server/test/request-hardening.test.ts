import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/http/app.js';
import { csrfTokenFor, invalidRouteParam, PERMISSIONS_POLICY } from '../src/http/requestGuards.js';
import { createRateLimitStore } from '../src/http/rateLimitStore.js';
import { clientKey, defaultRateLimit, STRICT_LIMITS, WRITES_PER_MINUTE } from '../src/http/rateLimits.js';
import { checkCustomFields, customFieldValuesSchema, parseCustomFieldDefinitions } from '../src/domain/customFields.js';
import { sanitizeMailSignature } from '../src/domain/sanitizer.js';
import { idField, singleLine } from '../src/domain/inputFields.js';
import { recordingDb } from './helpers/recordingDb.js';

// Schutz, der fuer JEDE Anfrage gilt: Herkunft, CSRF-Token, Cookies, Kennungen, Anfragebegrenzung, Header.
const SECRET = 'a'.repeat(32);
const sourceDir = new URL('../src/', import.meta.url);
const sources = readdirSync(sourceDir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'))
  .map(file => ({ file: file.replaceAll('\\', '/'), text: readFileSync(new URL(file.replaceAll('\\', '/'), sourceDir), 'utf8') }));
const routes = sources.filter(entry => entry.file.startsWith('http/')).flatMap(entry =>
  [...entry.text.matchAll(/\b(?:app|scoped)\.(get|post|put|patch|delete)\(\s*'(\/[^']+)'/g)].map(match => ({ method: match[1]!.toUpperCase(), route: match[2]! })));

const user = { id: 'boss', username: 'boss', role: 'superadmin', account_archived: false, locked_until: null, locked_permanent: false, account_valid_until: null };
const { db } = recordingDb(sql => {
  if (/ from `sessions`/.test(sql)) return [{ revoked_at: null, expires_at: new Date(Date.now() + 3600_000), last_seen_at: new Date() }];
  if (/ from `users`/.test(sql)) return [user];
  if (/ from `app_settings`/.test(sql)) return [{ id: 1, config_json: '{}', setup_completed_at: new Date() }];
  return [];
});
const start = async () => {
  const app = await buildApp({
    env: { NODE_ENV: 'test', PORT: 3000, HOST: '127.0.0.1', COOKIE_SECRET: SECRET, TRUSTED_PROXY_CIDR: '127.0.0.1',
      INSTALLATION_ID: '123e4567-e89b-12d3-a456-426614174000' } as any,
    db, keyProvider: { currentKekVersion: async () => 1, wrapDek: async (raw: Buffer) => raw, unwrapDek: async (wrapped: Buffer) => wrapped } as any,
    rateLimitStore: createRateLimitStore(db) // wie im Betrieb, mit gemeinsamen Zaehlern
  });
  await app.ready();
  return app;
};
const HTTPS = { 'x-forwarded-proto': 'https', host: 'tickets.example.com' };
const sessionCookie = (app: FastifyInstance, sid = 'sid-1') =>
  app.signCookie(Buffer.from(JSON.stringify({ uid: 'boss', sid, iat: Date.now() })).toString('base64url'));
const signedIn = (app: FastifyInstance, csrf = csrfTokenFor(SECRET, 'sid-1')) =>
  ({ cookies: { '__Host-ticket_session': sessionCookie(app), '__Host-csrf_token': csrf }, headers: { ...HTTPS, 'x-csrf-token': csrf } });

describe('jede Anfrage', () => {
  let app: FastifyInstance;
  beforeAll(async () => { app = await start(); });
  afterAll(async () => { await app.close(); });
  const write = (extra: Record<string, unknown> = {}, sign = signedIn(app)) =>
    app.inject({ method: 'POST', url: '/api/v2/notifications/read-all', payload: {}, ...sign, ...extra, headers: { ...sign.headers, ...(extra.headers as object) } });

  it.each([
    ['cross-site', { 'sec-fetch-site': 'cross-site' }], ['andere Subdomain', { 'sec-fetch-site': 'same-site' }],
    ['fremder Origin', { origin: 'https://evil.example.net' }], ['Origin "null"', { origin: 'null' }],
    ['anderer Port', { origin: 'https://tickets.example.com:8444' }]
  ])('weist veraendernde Anfragen fremder Seiten ab, auch ohne Anmeldung: %s', async (_label, headers) => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { ...HTTPS, ...headers }, payload: { username: 'x', password: 'y' } });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'foreign_origin' });
  });
  it.each([['same-origin', { 'sec-fetch-site': 'same-origin' }], ['gleicher Origin', { origin: 'https://tickets.example.com' }], ['kein Browser', {}]])(
    'laesst die eigene Seite durch: %s', async (_label, headers) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { ...HTTPS, ...headers }, payload: {} });
      expect(response.statusCode).not.toBe(403);
    });
  it('laesst das Lesen ueber einen Link von aussen zu', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v2/me', headers: { ...HTTPS, 'sec-fetch-site': 'cross-site' } });
    expect(response.body).not.toContain('foreign_origin');
  });

  it('verlangt ein CSRF-Token, das zur Sitzung gehoert', async () => {
    const failed = { error: 'csrf_failed' };
    expect((await write()).body).not.toContain('csrf_failed');
    expect((await write({ headers: { 'x-csrf-token': '' } })).json()).toEqual(failed);
    // Untergeschobenes Cookie samt passendem Header (Double-Submit allein liesse das zu) oder Token einer anderen Sitzung.
    expect((await write({}, signedIn(app, 'selbst-gewaehlt'))).json()).toEqual(failed);
    expect((await write({}, signedIn(app, csrfTokenFor(SECRET, 'sid-2')))).json()).toEqual(failed);
  });

  it('akzeptiert ueber HTTPS nur Cookies mit __Host-', async () => {
    const csrf = csrfTokenFor(SECRET, 'sid-1');
    const plain = await app.inject({ method: 'GET', url: '/api/v2/users', cookies: { ticket_session: sessionCookie(app), csrf_token: csrf }, headers: HTTPS });
    expect(plain.statusCode).toBe(401);
    const host = await app.inject({ method: 'GET', url: '/api/v2/users', cookies: { '__Host-ticket_session': sessionCookie(app) }, headers: HTTPS });
    expect(host.statusCode).not.toBe(401);
    // Fehlendes Token wird beim Lesen nachgereicht: Secure, SameSite=Strict, ohne Domain.
    const cookie = [host.headers['set-cookie']].flat().find(value => String(value).startsWith('__Host-csrf_token='))!;
    expect(cookie).toMatch(/; Path=\/;?/); expect(cookie).toContain('Secure'); expect(cookie).toContain('SameSite=Strict'); expect(cookie).not.toContain('Domain');
  });
  it('lehnt eine veraenderte Sitzung ab', async () => {
    const tampered = sessionCookie(app).replace(/^./, first => first === 'e' ? 'f' : 'e');
    const response = await app.inject({ method: 'GET', url: '/api/v2/users', cookies: { '__Host-ticket_session': tampered }, headers: HTTPS });
    expect(response.statusCode).toBe(401);
  });

  it.each(['%27%20OR%201=1--', '%3Cscript%3E', '..%2F..%2Fetc', 'a%00b', 'a'.repeat(65)])('beendet ungueltige Kennungen in der Adresse: %s', async id => {
    const response = await app.inject({ method: 'GET', url: `/api/v2/attachments/${id}`, ...signedIn(app) });
    expect(response.statusCode).toBe(404);
  });
  it('kennt fuer Kennungen nur Buchstaben, Ziffern, "_" und "-"', () => {
    expect(invalidRouteParam({ id: '6f1c2a90-1111-4222-8333-944455556666', part: '12' })).toBeNull();
    for (const params of [{ id: '' }, { id: "x'" }, { id: 'a b' }, { id: 'ä' }, { part: '-1' }, { part: '1e3' }]) expect(invalidRouteParam(params), JSON.stringify(params)).not.toBeNull();
  });

  it('nimmt keinen frei waehlbaren Text und keine Formulare an', async () => {
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])
      expect((await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { ...HTTPS, 'content-type': type }, payload: '{"username":"a"}' })).statusCode, type).toBe(415);
  });

  it('antwortet mit allen Schutz-Headern, auch bei Fehlern', async () => {
    for (const url of ['/', '/api/v2/users', '/gibt-es-nicht']) {
      const { headers } = await app.inject({ method: 'GET', url, headers: HTTPS });
      const csp = String(headers['content-security-policy']);
      expect(csp, url).toMatch(/default-src 'self'/); expect(csp).toContain("frame-ancestors 'none'"); expect(csp).toContain("object-src 'none'"); expect(csp).toContain("base-uri 'none'");
      expect(csp).toContain("script-src-attr 'none'"); expect(csp).not.toMatch(/script-src[^;]*unsafe/);
      expect(headers['permissions-policy']).toBe(PERMISSIONS_POLICY);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['strict-transport-security']).toContain('max-age=31536000');
      expect(headers['referrer-policy']).toBeTruthy();
      if (url.startsWith('/api/')) expect(headers['cache-control']).toBe('no-store');
    }
  });

  it('begrenzt jede veraendernde Route', async () => {
    const mutating = routes.filter(entry => entry.method !== 'GET');
    expect(mutating.length).toBeGreaterThan(100);
    for (const { method, route } of mutating) {
      const url = route.replace(':part', '0').replace(/:([A-Za-z]+)/g, 'probe-$1');
      const { headers } = await app.inject({ method: method as any, url, payload: method === 'DELETE' ? undefined : {}, headers: HTTPS }); // ohne Anmeldung: auch abgewiesene Anfragen zaehlen
      expect(Number(headers['x-ratelimit-limit']), `${method} ${route}`).toBeLessThanOrEqual(WRITES_PER_MINUTE);
    }
  });
  it('kennt jede streng begrenzte Route auch wirklich', () => {
    const known = new Set(routes.map(entry => `${entry.method} ${entry.route}`));
    for (const key of Object.keys(STRICT_LIMITS)) expect(known.has(key), key).toBe(true);
  });
});

describe('Anfragebegrenzung', () => {
  it('zaehlt Schreibzugriffe ueber alle Routen hinweg je Person', async () => {
    const app = await start();
    try {
      const csrf = signedIn(app);
      let last = 0;
      for (let count = 0; count <= WRITES_PER_MINUTE; count++) {
        const url = count % 2 ? '/api/v2/notifications/read-all' : '/api/v2/todos';
        last = (await app.inject({ method: 'POST', url, payload: {}, ...csrf })).statusCode;
        if (count < WRITES_PER_MINUTE) expect(last, `Anfrage ${count + 1}`).not.toBe(429);
      }
      expect(last).toBe(429);
      // Lesen geht weiter.
      expect((await app.inject({ method: 'GET', url: '/api/v2/users', ...csrf })).statusCode).not.toBe(429);
    } finally { await app.close(); }
  });
  it('bremst das Durchprobieren unbekannter Adressen', async () => {
    const app = await start();
    try {
      const codes: number[] = [];
      for (let count = 0; count < 121; count++) codes.push((await app.inject({ method: 'GET', url: `/wp-admin-${count}`, headers: HTTPS })).statusCode);
      expect(new Set(codes.slice(0, 120))).toEqual(new Set([404]));
      expect(codes[120]).toBe(429);
    } finally { await app.close(); }
  });
  it('zaehlt angemeldet je Person, sonst je Quellnetz', () => {
    expect(clientKey({ ip: '192.0.2.1', ticketSession: { uid: 'u1' } })).toBe('user:u1');
    expect(clientKey({ ip: '2001:db8:1:2::1' })).toBe(clientKey({ ip: '2001:db8:1:2:ffff::9' }));
    expect(clientKey({ ip: '2001:db8:1:2::1' })).not.toBe(clientKey({ ip: '2001:db8:1:3::1' }));
    expect(defaultRateLimit('GET', '/api/v2/irgendwas')).toBeNull();
    expect(defaultRateLimit('DELETE', '/api/v2/irgendwas')).toMatchObject({ max: WRITES_PER_MINUTE, bucket: 'writes' });
  });
});

describe('Eingaben', () => {
  it('prueft eigene Felder anhand der Kategorie, nicht anhand der Anfrage', () => {
    const fields = parseCustomFieldDefinitions(JSON.stringify([
      { id: 'room', label: 'Raum', type: 'text', required: true }, { id: 'size', label: 'Anzahl', type: 'number' }, { id: 'kind', label: 'Art', type: 'select', options: ['A', 'B'] }]));
    expect(checkCustomFields(fields, { room: ' 12 ', size: '1,5', kind: 'B', fremd: 'x' }, true)).toEqual({ values: { room: '12', size: '1,5', kind: 'B' } });
    expect(checkCustomFields(fields, {}, true)).toEqual({ problem: 'custom_field_required', field: 'Raum' });
    expect(checkCustomFields(fields, {}, false)).toEqual({ values: {} });
    expect(checkCustomFields(fields, { room: '1', size: 'viele' }, true)).toEqual({ problem: 'custom_field_invalid', field: 'Anzahl' });
    expect(checkCustomFields(fields, { room: '1', kind: 'C' }, true)).toEqual({ problem: 'custom_field_invalid', field: 'Art' });
    expect(customFieldValuesSchema.safeParse({ a: { $ne: 1 } }).success).toBe(false);
    expect(customFieldValuesSchema.safeParse({ a: 'x'.repeat(2001) }).success).toBe(false);
    expect(parseCustomFieldDefinitions('kaputt')).toEqual([]);
  });
  it('laesst in Kennungen und einzeiligen Feldern nichts Ausfuehrbares oder Mehrzeiliges zu', () => {
    for (const value of ['"><img src=x onerror=alert(1)>', "' OR 1=1", '../x', 'a b', '']) expect(idField.safeParse(value).success, value).toBe(false);
    expect(singleLine(50).safeParse('Support\r\nBcc: x@example.net').success).toBe(false);
    expect(singleLine(50).parse(' Support ')).toBe('Support');
  });
  it('bereinigt die HTML-Signatur ausgehender E-Mails', () => {
    const clean = sanitizeMailSignature('<table width="300"><tr><td style="color:#336699;background-image:url(https://t.example.net/x);font-size:12px">IT</td></tr></table>'
      + '<img src="https://www.example.com/logo.png" onerror="x()"><script>x()</script><form action="https://x.example.net"><input></form><a href="javascript:x()">a</a><iframe src="//x"></iframe><style>*{}</style>');
    expect(clean).toContain('<td style="color:#336699;font-size:12px">IT</td>');
    expect(clean).toContain('<img src="https://www.example.com/logo.png" />');
    expect(clean).not.toMatch(/script|onerror|form|input|iframe|url\(|<style/i);
    expect(sanitizeMailSignature('<b style="width:expression(alert(1))">x</b>')).toBe('<b>x</b>');
    // Security-Audit I-22: eingebettet nur PNG, JPEG und GIF.
    for (const type of ['png', 'jpeg', 'gif']) expect(sanitizeMailSignature(`<img src="data:image/${type};base64,iVBORw0KGgo=" alt="Logo">`)).toContain(`data:image/${type};base64,iVBORw0KGgo=`);
    for (const src of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PHNjcmlwdD4=', ' DATA:image/svg+xml,x', 'data:image/png,x', 'data:image/png;base64,x"y', 'http://example.com/a.png', '//example.com/a.png', '']) {
      expect(sanitizeMailSignature(`a<img src='${src}'>b`), src).not.toMatch(/src=/);
    }
    expect(sanitizeMailSignature(undefined)).toBe('');
  });
});

describe('Datenbankabfragen und Programmaufrufe im Quelltext', () => {
  it('enthalten keinen zusammengebauten SQL-Text', () => {
    for (const { file, text } of sources) {
      // sql.raw nur fuer feste Schritte des Schemaabgleichs; alles andere sind Parameter (sql`... ${wert}`) oder der Query-Builder.
      const raw = [...text.matchAll(/\bsql\.(?:raw|lit|unsafe)\b|\bCompiledQuery\.raw\(/g)].length;
      expect(raw, file).toBe(file === 'db/schemaSync.ts' ? 1 : 0);
      expect(text, `${file}: eigener Text an die Datenbank`).not.toMatch(/\.(?:query|execute)\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)/);
    }
  });
  it('fuehren keine Eingaben als Code oder Shell-Befehl aus', () => {
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/\beval\s*\(|\bnew\s+Function\s*\(|\bvm\.run|\bexec(?:Sync)?\s*\(\s*[`'"]|shell:\s*true/);
    }
  });
});
