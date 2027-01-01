/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Zeigt die Markdown-Dokumente des Repositorys direkt auf der Webseite an.
// Der Renderer kennt nur, was die Dokumente nutzen: Ueberschriften, Absaetze, Listen, Tabellen, Code,
// Zitate, Trennlinien und <details>/<summary>. Jeder Text wird maskiert, fremdes HTML erscheint als Text.
(() => {
    const REPO = 'https://github.com/ubodigat/Ticket-System-web';
    const RAW = 'https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/';
    const DOCS = [
        { id: 'readme', file: 'README.md', title: 'Überblick und Einrichtung' },
        { id: 'betrieb', file: 'app/docs/OPERATIONS.md', title: 'Betrieb' },
        { id: 'datenschutz', file: 'app/docs/DATENSCHUTZ.md', title: 'Datenschutz' },
        { id: 'aenderungen', file: 'app/docs/CHANGES.md', title: 'Änderungen' },
        { id: 'architektur', file: 'app/docs/ARCHITECTURE.md', title: 'Architektur' },
        { id: 'mobile-api', file: 'app/docs/MOBILE_API.md', title: 'Mobile API (Android/iOS)' },
        { id: 'kryptografie', file: 'app/docs/CRYPTOGRAPHY.md', title: 'Kryptografie' },
        { id: 'bedrohungsmodell', file: 'app/docs/THREAT_MODEL.md', title: 'Bedrohungsmodell' },
        { id: 'sicherheitsvorgaben', file: 'app/docs/SECURITY_TARGET.md', title: 'Sicherheitsvorgaben' },
        { id: 'iso27001', file: 'app/docs/ISO27001.md', title: 'ISO/IEC 27001' },
        { id: 'entwicklung', file: 'app/docs/SECURE_DEVELOPMENT.md', title: 'Sichere Entwicklung' },
        { id: 'pruefstand', file: 'app/docs/VERIFICATION.md', title: 'Prüfstand und Grenzen' },
        { id: 'anforderungen', file: 'app/docs/PRD.md', title: 'Produktanforderungen' },
        { id: 'design', file: 'app/docs/DESIGN.md', title: 'Designkonzept' },
        { id: 'sicherheitsluecke', file: '.github/SECURITY.md', title: 'Sicherheitslücke melden' },
        { id: 'lizenzhinweis', file: 'NOTICE.md', title: 'Copyright und Originalprojekt' },
        { id: 'mitwirkende', file: 'app/docs/CONTRIBUTORS.md', title: 'Mitwirkende' }
    ];
    const byFile = new Map(DOCS.map(doc => [doc.file.toLowerCase(), doc]));

    const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const unesc = value => String(value).replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

    function normalize(path) {
        const out = [];
        for (const part of path.split('/')) {
            if (!part || part === '.') continue;
            if (part === '..') out.pop();
            else out.push(part);
        }
        return out.join('/');
    }

    // Links zwischen den Dokumenten bleiben auf der Webseite, alles andere zeigt auf GitHub.
    function resolveLink(url, base) {
        if (/^(https?:|mailto:)/i.test(url)) return url;
        if (url.startsWith('#')) return url;
        if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return '#';
        const [pathPart, hash] = url.split('#');
        const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '';
        const path = normalize(pathPart.startsWith('/') ? pathPart : dir + pathPart);
        const doc = byFile.get(path.toLowerCase());
        if (doc) return `doku.html?d=${doc.id}${hash ? `#${hash}` : ''}`;
        return `${REPO}/blob/main/${path}${hash ? `#${hash}` : ''}`;
    }

    function inline(source, base) {
        const keep = [];
        const hold = html => `\u0000${keep.push(html) - 1}\u0000`;
        let text = source.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, ticks, code) => hold(`<code>${esc(code.replace(/^ ([\s\S]*) $/, '$1'))}</code>`));
        text = text.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, (_, char) => hold(esc(char)));
        text = esc(text);
        text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
            const href = resolveLink(unesc(url), base);
            return hold(`<a href="${esc(href)}">`) + label + hold('</a>');
        });
        text = text.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (_, url) => hold(`<a href="${esc(unesc(url))}">${url}</a>`));
        text = text.replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,;:!?)])/g, (_, lead, url) => lead + hold(`<a href="${esc(unesc(url))}">${url}</a>`));
        text = text.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
        text = text.replace(/(^|[^\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?![\w*])/g, '$1<em>$2</em>');
        text = text.replace(/(?: {2,}|\\)\n/g, '<br>\n');
        for (let round = 0; round < 3 && text.includes('\u0000'); round += 1) {
            text = text.replace(/\u0000(\d+)\u0000/g, (_, index) => keep[Number(index)]);
        }
        return text;
    }

    // Tags so lange entfernen, bis keine mehr da sind ("<scr<b>ipt>" ergibt sonst "<script>"), danach einzelne
    // spitze Klammern verwerfen: im Ergebnis kann kein HTML-Element mehr entstehen.
    const stripTags = text => {
        let previous;
        do {
            previous = text;
            text = text.replace(/<[^>]*>/g, '');
        } while (text !== previous);
        return text.replace(/[<>]/g, '');
    };
    const plain = text => stripTags(text.replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|\*/g, '')).trim();

    const isFence = line => /^\s*(```|~~~)/.test(line);
    const isHeading = line => /^#{1,6}\s+\S/.test(line);
    const isRule = line => /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line);
    const listMarker = line => line.match(/^(\s*)([-*+]|\d{1,3}[.)])\s+/);
    const isQuote = line => /^\s{0,3}>/.test(line);
    const isDetails = line => /^\s*<\/?(details|summary)\b/i.test(line);
    const isTableStart = (lines, i) => /^\s*\|/.test(lines[i]) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1]);
    const indentOf = line => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;

    function splitRow(line) {
        const cells = [];
        let cell = '';
        let code = false;
        const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
        for (let i = 0; i < body.length; i += 1) {
            const char = body[i];
            if (char === '\\' && body[i + 1] === '|') { cell += '\\|'; i += 1; continue; }
            if (char === '`') code = !code;
            if (char === '|' && !code) { cells.push(cell.trim()); cell = ''; continue; }
            cell += char;
        }
        cells.push(cell.trim());
        return cells;
    }

    function renderBlocks(lines, ctx) {
        const out = [];
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            if (!line.trim()) { i += 1; continue; }

            if (isFence(line)) {
                const fence = line.trim().slice(0, 3);
                const pad = indentOf(line);
                const code = [];
                i += 1;
                while (i < lines.length && !lines[i].trim().startsWith(fence)) {
                    code.push(lines[i].replace(new RegExp(`^ {0,${pad}}`), ''));
                    i += 1;
                }
                i += 1;
                out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
                continue;
            }

            const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
            if (heading) {
                const level = heading[1].length;
                const id = ctx.slug(plain(heading[2]));
                const inner = inline(heading[2], ctx.base);
                if (level <= 3) ctx.headings.push({ level, id, text: plain(heading[2]) });
                out.push(`<h${level} id="${esc(id)}">${inner}${level > 1 ? `<a class="anchor" href="#${esc(id)}" aria-hidden="true">#</a>` : ''}</h${level}>`);
                i += 1;
                continue;
            }

            if (isRule(line)) { out.push('<hr>'); i += 1; continue; }

            if (isDetails(line)) {
                const trimmed = line.trim();
                const summary = trimmed.match(/<summary>([\s\S]*?)<\/summary>/i);
                if (/^<details\b/i.test(trimmed)) out.push('<details>');
                if (summary) out.push(`<summary>${inline(plain(summary[1]), ctx.base)}</summary>`);
                if (/<\/details>\s*$/i.test(trimmed)) out.push('</details>');
                i += 1;
                continue;
            }

            if (isTableStart(lines, i)) {
                const head = splitRow(lines[i]);
                i += 2;
                const rows = [];
                while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
                const cell = (tag, value) => `<${tag}>${inline(value, ctx.base)}</${tag}>`;
                out.push(`<table><thead><tr>${head.map(value => cell('th', value)).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${head.map((_, index) => cell('td', row[index] || '')).join('')}</tr>`).join('')}</tbody></table>`);
                continue;
            }

            if (isQuote(line)) {
                const quoted = [];
                while (i < lines.length && lines[i].trim() && isQuote(lines[i])) { quoted.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i += 1; }
                out.push(`<blockquote>${renderBlocks(quoted, ctx)}</blockquote>`);
                continue;
            }

            const marker = listMarker(line);
            if (marker) {
                const base = indentOf(line);
                const ordered = /\d/.test(marker[2]);
                const items = [];
                let loose = false;
                while (i < lines.length) {
                    const current = lines[i];
                    const own = listMarker(current);
                    if (!own || indentOf(current) !== base || /\d/.test(own[2]) !== ordered) break;
                    const offset = own[0].length;
                    const body = [current.slice(offset)];
                    i += 1;
                    while (i < lines.length) {
                        const next = lines[i];
                        if (!next.trim()) {
                            let k = i + 1;
                            while (k < lines.length && !lines[k].trim()) k += 1;
                            if (k < lines.length && indentOf(lines[k]) > base) { body.push(''); i += 1; loose = true; continue; }
                            break;
                        }
                        const nextMarker = listMarker(next);
                        if (indentOf(next) <= base && (nextMarker || isHeading(next) || isFence(next) || isQuote(next) || isDetails(next) || /^\s*\|/.test(next))) break;
                        if (indentOf(next) < base) break;
                        body.push(next.replace(new RegExp(`^ {0,${offset}}`), ''));
                        i += 1;
                    }
                    items.push(body);
                    let k = i;
                    while (k < lines.length && !lines[k].trim()) k += 1;
                    if (k !== i && k < lines.length && listMarker(lines[k]) && indentOf(lines[k]) === base) { loose = true; i = k; }
                }
                const start = ordered ? Number.parseInt(marker[2], 10) : 1;
                const tag = ordered ? 'ol' : 'ul';
                const html = items.map(body => {
                    let inner = renderBlocks(body, ctx);
                    if (!loose) inner = inner.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
                    return `<li>${inner}</li>`;
                }).join('');
                out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${html}</${tag}>`);
                continue;
            }

            const para = [];
            while (i < lines.length && lines[i].trim()) {
                const current = lines[i];
                if (para.length && (isFence(current) || isHeading(current) || isRule(current) || isQuote(current) || isDetails(current) || listMarker(current) || isTableStart(lines, i))) break;
                para.push(current.replace(/^\s+/, ''));
                i += 1;
            }
            out.push(`<p>${inline(para.join('\n'), ctx.base)}</p>`);
        }
        return out.join('\n');
    }

    function render(markdown, file) {
        const used = new Map();
        const ctx = {
            base: file,
            headings: [],
            slug(text) {
                const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
                const count = used.get(base) || 0;
                used.set(base, count + 1);
                return count ? `${base}-${count}` : base;
            }
        };
        const html = renderBlocks(markdown.replace(/\r\n?/g, '\n').split('\n'), ctx);
        return { html, headings: ctx.headings };
    }

    async function load(file) {
        for (const url of [file, RAW + file]) {
            try {
                const response = await fetch(url, { cache: 'no-cache' });
                if (response.ok) return await response.text();
            } catch { /* naechste Quelle */ }
        }
        throw new Error('nicht erreichbar');
    }

    const article = document.getElementById('doc');
    const pageToc = document.getElementById('page-toc');
    const pageTocWrap = document.getElementById('page-toc-wrap');
    const params = new URLSearchParams(location.search);
    const doc = DOCS.find(entry => entry.id === params.get('d'));

    document.querySelectorAll('[data-doc]').forEach(link => {
        if (doc && link.dataset.doc === doc.id) link.setAttribute('aria-current', 'page');
    });
    if (!doc) document.querySelector('.toc a[href="doku.html"]')?.setAttribute('aria-current', 'page');
    if (!doc || !article) return;

    document.title = `${doc.title} – Dokumentation – Ticket-System`;
    article.innerHTML = `<p class="doc-loading">${esc(doc.title)} wird geladen …</p>`;
    load(doc.file).then(markdown => {
        const { html, headings } = render(markdown, doc.file);
        const source = `<div class="doc-head"><span>Quelle: <code>${esc(doc.file)}</code></span><a href="${esc(`${REPO}/blob/main/${doc.file}`)}">Auf GitHub ansehen</a></div>`;
        article.innerHTML = source + html;
        const sections = headings.filter(entry => entry.level === 2);
        if (pageToc && pageTocWrap && sections.length > 1) {
            pageToc.innerHTML = sections.map(entry => `<li><a href="#${esc(entry.id)}">${esc(entry.text)}</a></li>`).join('');
            pageTocWrap.hidden = false;
        }
        if (location.hash) {
            const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
            if (target) target.scrollIntoView();
        }
    }).catch(() => {
        article.innerHTML = `<h1>${esc(doc.title)}</h1><p>Das Dokument konnte nicht geladen werden. <a href="${esc(`${REPO}/blob/main/${doc.file}`)}">Auf GitHub öffnen</a></p>`;
    });
})();
