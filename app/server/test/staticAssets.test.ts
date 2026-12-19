import Fastify, { type FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SETUP_CSS } from '../src/http/assets/setupPage.js';
import { loadWebAssets, registerStaticAssetRoutes } from '../src/http/routes/staticAssets.js';

const root = new URL('../../web/', import.meta.url);
const modules = ['/script.js', ...readdirSync(new URL('js/', root), { recursive: true, encoding: 'utf8' })
  .filter(name => name.endsWith('.js')).map(name => `/js/${name.replaceAll('\\', '/')}`)];

describe('public frontend module delivery', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = Fastify();
    registerStaticAssetRoutes(app);
    await app.ready();
  });
  afterAll(async () => { await app.close(); });

  it.each(modules)('serves %s without requiring a login', async path => {
    const response = await app.inject({ method: 'GET', url: path });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/javascript\b/);
    expect(response.body).toBe(readFileSync(new URL(path.slice(1), root), 'utf8'));
  });

  it.each(['/package.json', '/.env', '/app/server/src/config/env.ts', '/js/not-allowlisted.js', '/css/01-tokens.css', '/vendor/VERSIONS.md', '/js/', '/js/../../server/package.json', '/js/..%2f..%2fserver%2fpackage.json'])(
    'does not expose non-public files at %s', async path => {
      expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    }
  );

  it('serves the setup background as an image the setup page refers to', async () => {
    const path = /url\('(\/picture\/[^']+)'\)/.exec(SETUP_CSS)![1]!;
    const response = await app.inject({ method: 'GET', url: path });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/webp');
  });

  it('joins the style parts in name order into one stylesheet', async () => {
    const parts = readdirSync(new URL('css/', root)).sort();
    const response = await app.inject({ method: 'GET', url: '/style.css' });
    expect(response.headers['content-type']).toMatch(/^text\/css\b/);
    expect(response.body).toBe(parts.map(name => readFileSync(new URL(`css/${name}`, root), 'utf8')).join(''));
  });

  it('delivers every file again only when it has changed', async () => {
    const first = await app.inject({ method: 'GET', url: '/script.js' });
    expect(first.headers['cache-control']).toBe('no-cache');
    const etag = String(first.headers.etag);
    for (const known of [etag, `W/${etag}`, `"other", ${etag}`]) {
      const again = await app.inject({ method: 'GET', url: '/script.js', headers: { 'if-none-match': known } });
      expect(again.statusCode).toBe(304);
      expect(again.body).toBe('');
    }
    expect((await app.inject({ method: 'GET', url: '/script.js', headers: { 'if-none-match': '"other"' } })).statusCode).toBe(200);
  });

  it('never publishes hidden files, unknown types or links out of the web folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-assets-'));
    try {
      mkdirSync(join(dir, 'js', '.git'), { recursive: true });
      for (const file of ['js/app.js', 'js/.env', 'js/.hidden.js', 'js/notes.md', 'js/key.pem', 'js/.git/config.js', 'secret.json']) writeFileSync(join(dir, file), 'x');
      let linked = true;
      try { symlinkSync(join(dir, 'secret.json'), join(dir, 'js', 'link.js')); } catch { linked = false; }
      const published = [...loadWebAssets(dir).keys()].filter(path => !path.startsWith('/vendor/'));
      expect(published).toEqual(['/js/app.js']);
      expect(linked || process.platform === 'win32').toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
