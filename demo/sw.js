/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Demo des Ticketsystems ohne Server: Dieser Service Worker liefert unter demo/ die echte Oberflaeche aus app/web aus
// und beantwortet /api/... mit Testdaten. Aenderungen bleiben nur in diesem Browser (Cache-Speicher) und lassen sich
// jederzeit zuruecksetzen. Es werden keine Daten an einen Server geschickt.
/* global importScripts, DemoData, DemoApi */
importScripts('_demo/data.js', '_demo/api.js', '_demo/api-assets.js');

const VERSION = 'demo-2026-12-20';
const STATE_CACHE = 'ticket-demo-state';
const STATE_KEY = 'state.json';
const SCOPE = new URL(self.registration.scope).pathname;          // z. B. /Ticket-System-web/demo/
const BASE = new URL('../', self.registration.scope).pathname;    // Wurzel der Webseite
const APP = `${BASE}app/web/`;

// Reihenfolge wie im Server (staticAssets.ts haengt css/*.css nach Namen sortiert zu /style.css zusammen).
// Ein Test (app/server/test/demo-site.test.ts) prueft, dass diese Liste zum Ordner app/web/css passt.
const CSS_FILES = ['01-tokens.css', '02-base.css', '03-layout.css', '04-surfaces.css', '05-forms.css', '06-buttons-badges.css',
    '07-lists.css', '08-board.css', '09-modals.css', '10-chat.css', '11-settings.css', '12-feedback.css', '13-ticket-knowledge.css',
    '14-features.css', '15-organisation.css', '16-assets.css', '17-plan-monitoring.css'];

const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#1f2937"/><path d="M8 11h16v3a2 2 0 0 0 0 4v3H8v-3a2 2 0 0 0 0-4z" fill="none" stroke="#f9fafb" stroke-width="2"/></svg>';

let state = null;
let loading = null;

async function loadState() {
    if (state) return state;
    if (!loading) {
        loading = (async () => {
            const cache = await caches.open(STATE_CACHE);
            const hit = await cache.match(STATE_KEY);
            const saved = hit ? await hit.json().catch(() => null) : null;
            state = saved && saved.version === DemoData.VERSION ? saved : DemoData.seed(Date.now());
            return state;
        })();
    }
    return loading;
}

async function saveState() {
    const cache = await caches.open(STATE_CACHE);
    await cache.put(STATE_KEY, new Response(JSON.stringify(state), { headers: { 'content-type': 'application/json' } }));
}

async function resetState() {
    state = DemoData.seed(Date.now());
    loading = Promise.resolve(state);
    await saveState();
}

self.addEventListener('install', event => { event.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });

const json = (status, body, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
});

// Absolute Adressen der Oberflaeche (/login, /index.html, /) zeigen in der Demo auf die Anmeldeseite unter demo/.
function rewriteScript(text) {
    return text
        .replace(/(['"`])\/login\1/g, '$1index.html$1')
        .replace(/(['"`])\/index\.html\1/g, '$1index.html$1')
        .replace(/(['"`])\/admin\.html\1/g, '$1admin.html$1')
        .replace(/location\.href = '\/'/g, "location.href = 'index.html'");
}

function rewriteHtml(text) {
    return rewriteScript(text)
        .replace(/href="\/"/g, 'href="index.html"')
        .replace(/href="\/login"/g, 'href="index.html"')
        .replace('</head>', '    <link rel="stylesheet" href="_demo/banner.css">\n</head>')
        .replace('</body>', '    <script src="_demo/banner.js" defer></script>\n</body>');
}

async function fromApp(path, request) {
    const response = await fetch(APP + path, { cache: 'no-cache', credentials: 'omit' });
    if (!response.ok) return new Response('Nicht gefunden', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const type = response.headers.get('content-type') || '';
    if (/\.html$/.test(path) || type.includes('text/html')) {
        return new Response(rewriteHtml(await response.text()), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (/\.js$/.test(path)) {
        return new Response(rewriteScript(await response.text()), { headers: { 'content-type': 'text/javascript; charset=utf-8' } });
    }
    return new Response(response.body, { status: response.status, headers: response.headers });
}

async function styleSheet() {
    const parts = await Promise.all(CSS_FILES.map(file => fetch(`${APP}css/${file}`, { cache: 'no-cache' }).then(r => (r.ok ? r.text() : ''))));
    return new Response(parts.join('\n'), { headers: { 'content-type': 'text/css; charset=utf-8' } });
}

async function handleStart(url) {
    await loadState();
    const params = url.searchParams;
    if (params.get('reset') === '1') await resetState();
    const as = params.get('as');
    const user = state.users.find(entry => entry.username === as);
    if (user) {
        state.session = { userId: user.id };
        await saveState();
    }
    const target = params.get('to') || (user && user.role === 'user' ? 'dashboard.html' : 'admin.html');
    const safe = /^[a-z]+\.html([?#][\w/?=&.-]*)?$/i.test(target) ? target : 'index.html';
    return Response.redirect(new URL(safe, self.registration.scope).href, 302);
}

async function handleApi(request, url) {
    await loadState();
    const path = url.pathname.startsWith(SCOPE) ? `/${url.pathname.slice(SCOPE.length)}` : url.pathname;
    let body = null;
    if (!['GET', 'HEAD'].includes(request.method)) {
        const text = await request.text();
        try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
    }
    const ctx = { method: request.method, path, query: url.searchParams, body, headers: request.headers, state, now: Date.now(), scope: self.registration.scope };
    let result;
    try {
        result = DemoApi.handle(ctx);
    } catch (error) {
        result = { status: 500, body: { error: 'demo_error', message: String(error && error.message || error) } };
    }
    if (result.raw) return result.raw;
    if (request.method !== 'GET') await saveState();
    return json(result.status || 200, result.body, result.headers);
}

self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    const p = url.pathname;
    if (p.startsWith('/api/') || p.startsWith(`${SCOPE}api/`)) { event.respondWith(handleApi(event.request, url)); return; }
    if (p.startsWith(`${SCOPE}_demo/`) || p === `${SCOPE}sw.js`) return;
    if (p.startsWith('/vendor/')) { event.respondWith(fromApp(p.slice(1), event.request)); return; }
    if (p === '/js/print.css') { event.respondWith(fromApp('js/print.css', event.request)); return; }
    if (!p.startsWith(SCOPE)) return;
    const rel = decodeURIComponent(p.slice(SCOPE.length)) || 'index.html';
    if (rel === '__start') { event.respondWith(handleStart(url)); return; }
    if (rel === 'style.css') { event.respondWith(styleSheet()); return; }
    if (rel === 'login') { event.respondWith(Response.redirect(new URL('index.html', self.registration.scope).href, 302)); return; }
    if (rel === 'picture/favicon.png' || rel === 'favicon.ico') {
        event.respondWith(new Response(FAVICON, { headers: { 'content-type': 'image/svg+xml' } }));
        return;
    }
    const label = /^a\/([0-9a-f-]{36})$/i.exec(rel);
    if (label) { event.respondWith(Response.redirect(new URL(`inventar.html#device/${label[1]}`, self.registration.scope).href, 302)); return; }
    if (rel.includes('..')) { event.respondWith(new Response('', { status: 400 })); return; }
    event.respondWith(fromApp(rel, event.request));
});

self.addEventListener('message', event => {
    if (event.data === 'version') event.source?.postMessage({ version: VERSION });
});
