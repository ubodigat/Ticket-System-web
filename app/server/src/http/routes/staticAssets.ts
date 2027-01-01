/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Liefert die Oberflaechen-Dateien aus. Die erlaubten Pfade entstehen beim Start aus dem Inhalt von web/: eine
// Anfrage waehlt nur aus dieser festen Liste, ihr Pfad gelangt nie ins Dateisystem -- Path Traversal und
// Verzeichnislisten sind dadurch strukturell ausgeschlossen. Die Dateien enthalten keine Geheimnisse; der
// eigentliche Schutz liegt in der v2-API, die sie aufrufen (Sitzung und Rechtepruefung).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'application/octet-stream'
};
// Nur einfache Namen mit bekanntem Typ; Symlinks, versteckte und unbekannte Dateien werden nie ausgeliefert.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface Asset { body: Buffer; type: string; etag: string }
const asset = (body: Buffer, name: string): Asset =>
  ({ body, type: CONTENT_TYPES[extname(name)]!, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"` });

// Im Container liegt die Oberflaeche unter ./public (siehe docker/Dockerfile), in der lokalen Entwicklung unter app/web.
function webRoot(): string {
  const candidates = [join(process.cwd(), 'public'), join(process.cwd(), '..', 'web')];
  return candidates.find(dir => existsSync(join(dir, 'dashboard.html'))) ?? candidates[0]!;
}
function packageDir(name: string, probe: string): string | null {
  const candidates = [join(process.cwd(), 'node_modules', name), join(process.cwd(), '..', 'node_modules', name)];
  return candidates.find(dir => existsSync(join(dir, probe))) ?? null;
}

export function loadWebAssets(root = webRoot()): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  const addDirectory = (dir: string, prefix: string, extensions: string[], recursive = true) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!SAFE_NAME.test(entry.name)) continue;
      if (entry.isDirectory() && recursive) addDirectory(join(dir, entry.name), `${prefix}${entry.name}/`, extensions);
      else if (entry.isFile() && extensions.includes(extname(entry.name))) assets.set(prefix + entry.name, asset(readFileSync(join(dir, entry.name)), entry.name));
    }
  };
  addDirectory(root, '/', ['.html', '.js'], false);
  addDirectory(join(root, 'js'), '/js/', ['.js', '.css']);
  addDirectory(join(root, 'picture'), '/picture/', ['.png', '.webp']);
  // Feste Versionen im Repository statt CDN (siehe web/vendor/VERSIONS.md).
  addDirectory(join(root, 'vendor'), '/vendor/', ['.js'], false);

  // web/css/*.css ergeben in Namensreihenfolge EIN Stylesheet -- ein Abruf, Reihenfolge der Regeln bleibt fest.
  const styles = existsSync(join(root, 'css')) ? readdirSync(join(root, 'css')).filter(name => SAFE_NAME.test(name) && name.endsWith('.css')).sort() : [];
  if (styles.length) assets.set('/style.css', asset(Buffer.concat(styles.map(name => readFileSync(join(root, 'css', name)))), 'style.css'));
  const favicon = assets.get('/picture/favicon.png');
  if (favicon) assets.set('/favicon.ico', favicon);

  const pdfjs = packageDir('pdfjs-dist', 'build/pdf.mjs');
  if (pdfjs) {
    for (const name of ['pdf.mjs', 'pdf.worker.mjs']) assets.set(`/vendor/pdfjs/${name}`, asset(readFileSync(join(pdfjs, 'build', name)), name));
    for (const dir of ['cmaps', 'standard_fonts']) addDirectory(join(pdfjs, dir), `/vendor/pdfjs/${dir}/`, ['.bcmap', '.pfb', '.ttf'], false);
  }
  const webauthn = packageDir('@simplewebauthn/browser', 'dist/bundle/index.umd.min.js');
  if (webauthn) assets.set('/vendor/webauthn.js', asset(readFileSync(join(webauthn, 'dist/bundle/index.umd.min.js')), 'webauthn.js'));
  // QR-Erkennung per Kamera in Browsern ohne BarcodeDetector (Safari/iOS, Firefox, Chrome unter Windows).
  const jsqr = packageDir('jsqr', 'dist/jsQR.js');
  if (jsqr) assets.set('/vendor/jsqr.js', asset(readFileSync(join(jsqr, 'dist/jsQR.js')), 'jsqr.js'));
  return assets;
}

// Immer nachfragen (no-cache), aber nur uebertragen, was sich geaendert hat: nach einem Update passen alle
// Module sofort zusammen. cache=false: gar nicht zwischenspeichern (Seite der geheimen Nachrichten).
function sendAsset(req: FastifyRequest, reply: FastifyReply, file: Asset, cache = true) {
  if (!cache) return reply.header('cache-control', 'no-store').type(file.type).send(file.body);
  reply.header('etag', file.etag).header('cache-control', 'no-cache');
  const known = String(req.headers['if-none-match'] ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
  if (known.includes(file.etag)) return reply.code(304).send();
  return reply.type(file.type).send(file.body);
}

// Seiten mit eigener Adresse statt Dateiname: die Anmeldeseite unter "/" (Route in auth.ts), die Leseseite
// geheimer Nachrichten unter /s/<kennung> (secrets.ts). Unter ihrem Dateinamen sind sie nicht erreichbar.
const PAGES_WITH_OWN_ROUTE = ['/index.html', '/secret.html'];
const pages = new Map<string, Asset>();
export function sendWebPage(req: FastifyRequest, reply: FastifyReply, name: string, cache = true) {
  const page = pages.get(name);
  if (!page) return reply.code(404).send({ error: 'not_found' });
  return sendAsset(req, reply, page, cache);
}
export const sendLoginPage = (req: FastifyRequest, reply: FastifyReply) => sendWebPage(req, reply, '/index.html');

export function registerStaticAssetRoutes(app: FastifyInstance): void {
  const assets = loadWebAssets();
  if (!assets.has('/dashboard.html')) app.log.error('Oberflaechen-Dateien nicht gefunden');
  for (const name of PAGES_WITH_OWN_ROUTE) { const page = assets.get(name); if (page) pages.set(name, page); }
  for (const [path, file] of assets) {
    if (PAGES_WITH_OWN_ROUTE.includes(path)) continue;
    app.get(path, async (req: FastifyRequest, reply: FastifyReply) => sendAsset(req, reply, file));
  }
  // Alte Adresse /index.html dauerhaft auf "/" umleiten; die Abfrage (z. B. ?next=...) bleibt erhalten. Ziel ist
  // immer derselbe Ursprung -- kein offener Redirect.
  app.get('/index.html', async (req, reply) => {
    const url = req.raw.url ?? '';
    const query = url.includes('?') ? url.slice(url.indexOf('?')) : '';
    return reply.redirect(`/${query}`, 301);
  });
}
