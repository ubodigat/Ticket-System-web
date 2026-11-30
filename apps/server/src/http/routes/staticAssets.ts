/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Liefert die (weiterhin als Design-Basis verwendeten) Oberflächen-Dateien aus. Bewusst KEIN
// generischer Verzeichnis-Server: eine feste Allowlist exakter Pfade, kein Pfad-Parameter aus
// der Anfrage -- Path Traversal ist dadurch strukturell ausgeschlossen (siehe Anforderungsliste
// "Path Traversal"/"Directory Listing"). Diese Dateien enthalten selbst keine Geheimnisse; der
// eigentliche Schutz liegt in der v2-API, die sie aufrufen (Session-Cookie + Rechteprüfung).
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

type Asset = { file: string; contentType: string; root: 'app' | 'vendor' | 'pdfjs' };
const ASSETS: Record<string, Asset> = {
  '/js/print.css': { file: 'js/print.css', contentType: 'text/css; charset=utf-8', root: 'app' },
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8', root: 'app' },
  '/dashboard.html': { file: 'dashboard.html', contentType: 'text/html; charset=utf-8', root: 'app' },
  '/admin.html': { file: 'admin.html', contentType: 'text/html; charset=utf-8', root: 'app' },
  '/script.js': { file: 'script.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  // Native ES-Module (type="module" in den HTML-Dateien, kein Bundler) -- script.js ist nur noch
  // der schlanke Einstiegspunkt (DOMContentLoaded/Bootstrap), die eigentliche Logik liegt in
  // diesen Modulen. Jede Datei einzeln in der Allowlist, aus demselben Grund wie oben.
  '/js/utils.js': { file: 'js/utils.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/lang.js': { file: 'js/lang.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/store.js': { file: 'js/store.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/browser-notifications.js': { file: 'js/browser-notifications.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/log-diff.js': { file: 'js/log-diff.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/auth.js': { file: 'js/auth.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/ui.js': { file: 'js/ui.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/settings.js': { file: 'js/settings.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/user-dash.js': { file: 'js/user-dash.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/ticket-helpers.js': { file: 'js/ticket-helpers.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/admin-board.js': { file: 'js/admin-board.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/context-menu.js': { file: 'js/context-menu.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/todos.js': { file: 'js/todos.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/outlook-calendar.js': { file: 'js/outlook-calendar.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/work-timer.js': { file: 'js/work-timer.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/report-period.js': { file: 'js/report-period.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/kb-search.js': { file: 'js/kb-search.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/text-lists.js': { file: 'js/text-lists.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/web-access-form.js': { file: 'js/web-access-form.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/category-faq.js': { file: 'js/category-faq.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/mfa.js': { file: 'js/mfa.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/office-view.js': { file: 'js/office-view.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/office-view.css': { file: 'js/office-view.css', contentType: 'text/css; charset=utf-8', root: 'app' },
  '/js/web-access-form.css': { file: 'js/web-access-form.css', contentType: 'text/css; charset=utf-8', root: 'app' },
  '/js/excel-preview.js': { file: 'js/excel-preview.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/js/pdf-preview.js': { file: 'js/pdf-preview.js', contentType: 'application/javascript; charset=utf-8', root: 'app' },
  '/vendor/pdfjs/pdf.mjs': { file: 'build/pdf.mjs', contentType: 'application/javascript; charset=utf-8', root: 'pdfjs' },
  '/vendor/pdfjs/pdf.worker.mjs': { file: 'build/pdf.worker.mjs', contentType: 'application/javascript; charset=utf-8', root: 'pdfjs' },
  '/style.css': { file: 'style.css', contentType: 'text/css; charset=utf-8', root: 'app' },
  '/favicon.ico': { file: 'picture/favicon.png', contentType: 'image/png', root: 'app' },
  '/picture/favicon.png': { file: 'picture/favicon.png', contentType: 'image/png', root: 'app' },
  '/picture/setup-background.png': { file: 'picture/setup-background.png', contentType: 'image/png', root: 'app' },
  // Platzhalter-Profilbilder (Utils.avatarUrl).
  '/picture/avatars/avatar-1.png': { file: 'picture/avatars/avatar-1.png', contentType: 'image/png', root: 'app' },
  '/picture/avatars/avatar-2.png': { file: 'picture/avatars/avatar-2.png', contentType: 'image/png', root: 'app' },
  '/picture/avatars/avatar-3.png': { file: 'picture/avatars/avatar-3.png', contentType: 'image/png', root: 'app' },
  '/picture/avatars/avatar-4.png': { file: 'picture/avatars/avatar-4.png', contentType: 'image/png', root: 'app' },
  '/picture/avatars/avatar-5.png': { file: 'picture/avatars/avatar-5.png', contentType: 'image/png', root: 'app' },
  '/picture/avatars/avatar-6.png': { file: 'picture/avatars/avatar-6.png', contentType: 'image/png', root: 'app' },
  // Self-hosted statt CDN (Anforderung "Bibliotheken lokal statt per CDN") -- feste Versionen,
  // heruntergeladen und einmalig ins Repository gelegt, kein Build-Schritt zur Laufzeit nötig.
  '/vendor/lucide.min.js': { file: 'lucide.min.js', contentType: 'application/javascript; charset=utf-8', root: 'vendor' },
  '/vendor/dompurify.min.js': { file: 'dompurify.min.js', contentType: 'application/javascript; charset=utf-8', root: 'vendor' },
  '/vendor/mammoth.browser.min.js': { file: 'mammoth.browser.min.js', contentType: 'application/javascript; charset=utf-8', root: 'vendor' },
  '/vendor/xlsx.full.min.js': { file: 'xlsx.full.min.js', contentType: 'application/javascript; charset=utf-8', root: 'vendor' },
  '/vendor/jszip.min.js': { file: 'jszip.min.js', contentType: 'application/javascript; charset=utf-8', root: 'vendor' }
};

// Im Docker-Image liegen die Oberflächen-Dateien unter ./public (siehe Dockerfile.server), in
// der lokalen Entwicklung ohne Docker liegen sie im Projekt-Wurzelverzeichnis. vendor/ liegt in
// beiden Fällen eine Ebene über apps/server bzw. im Image direkt neben public/.
function appRoot(): string {
  const candidates = [join(process.cwd(), 'public'), join(process.cwd(), '..', '..'), process.cwd()];
  return candidates.find(dir => existsSync(join(dir, 'dashboard.html'))) ?? candidates[0]!;
}

function vendorRoot(): string {
  const candidates = [join(process.cwd(), 'vendor'), join(process.cwd(), '..', '..', 'vendor')];
  return candidates.find(dir => existsSync(join(dir, 'lucide.min.js'))) ?? candidates[0]!;
}

function pdfjsRoot(): string {
  const candidates = [join(process.cwd(), 'node_modules', 'pdfjs-dist'), join(process.cwd(), '..', '..', 'node_modules', 'pdfjs-dist')];
  return candidates.find(dir => existsSync(join(dir, 'build', 'pdf.mjs'))) ?? candidates[0]!;
}

async function sendAsset(app: FastifyInstance, reply: FastifyReply, asset: Asset) {
  const root = normalize(asset.root === 'vendor' ? vendorRoot() : asset.root === 'pdfjs' ? pdfjsRoot() : appRoot());
  const full = normalize(join(root, asset.file));
  try {
    const data = await readFile(full);
    return reply.type(asset.contentType).send(data);
  } catch (err) {
    app.log.error({ err, file: asset.file }, 'Statische Oberflächen-Datei nicht gefunden');
    return reply.code(404).send('Nicht gefunden');
  }
}

export function registerStaticAssetRoutes(app: FastifyInstance): void {
  app.get('/vendor/webauthn.js', async (_req, reply) => {
    const roots = [join(process.cwd(), 'node_modules'), join(process.cwd(), '..', '..', 'node_modules')];
    const root = roots.find(dir => existsSync(join(dir, '@simplewebauthn/browser/dist/bundle/index.umd.min.js')));
    if (!root) return reply.code(503).send('Passkey browser library unavailable');
    return reply.type('application/javascript; charset=utf-8').send(await readFile(join(root, '@simplewebauthn/browser/dist/bundle/index.umd.min.js')));
  });
  for (const [path, asset] of Object.entries(ASSETS)) {
    app.get(path, async (_req, reply) => sendAsset(app, reply, asset));
  }
  // Enumerate only installed public font/CMap files; no request-controlled filesystem paths.
  for (const directory of ['cmaps', 'standard_fonts']) {
    const full = join(pdfjsRoot(), directory);
    if (!existsSync(full)) continue;
    for (const name of readdirSync(full).filter(n => /^[a-zA-Z0-9_.-]+\.(bcmap|pfb|ttf)$/.test(n))) {
      app.get(`/vendor/pdfjs/${directory}/${name}`, async (_req, reply) => sendAsset(app, reply,
        { root: 'pdfjs', file: `${directory}/${name}`, contentType: 'application/octet-stream' }));
    }
  }
}
