/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { Lang } from './lang.js';

// CSRF-Schutz: Der Server leitet aus der Sitzung ein Token ab, legt es in das lesbare Cookie "__Host-csrf_token"
// (nur in der lokalen Entwicklung ohne HTTPS: "csrf_token") und verlangt es bei jeder verändernden Anfrage
// (POST/PUT/PATCH/DELETE) einer angemeldeten Person als "x-csrf-token"-Header (app/server/src/http/app.ts). Diese Umwicklung von window.fetch läuft einmalig beim Laden der
// Anwendung und deckt dadurch automatisch jeden bestehenden und künftigen fetch()-Aufruf ab, ohne
// dass jede einzelne Aufrufstelle im Code angepasst werden muss.
(() => {
    if (typeof window === 'undefined' || window.fetch?.__csrfWrapped) return;
    const originalFetch = window.fetch.bind(window);
    const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    const readCookie = (name) => {
        if (typeof document === 'undefined' || !document.cookie) return null;
        const prefix = name + '=';
        const parts = document.cookie.split(';');
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i].trim();
            if (part.startsWith(prefix)) {
                return decodeURIComponent(part.substring(prefix.length));
            }
        }
        return null;
    };
    const wrapped = (input, init = {}) => {
        const method = (init.method || (input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase();
        if (mutatingMethods.has(method)) {
            const token = readCookie('__Host-csrf_token') || readCookie('csrf_token');
            if (token) {
                const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
                headers.set('x-csrf-token', token);
                init = { ...init, headers };
            }
        }
        return originalFetch(input, init);
    };
    wrapped.__csrfWrapped = true;
    window.fetch = wrapped;
})();

// Jahresangabe im Lizenzhinweis: Die Seiten tragen in data-copyright-year nur das Startjahr, das laufende Jahr kommt
// beim Anzeigen dazu. So stimmt die Fusszeile auch in einer Installation, die ueber den Jahreswechsel hinaus laeuft,
// und niemand muss die Jahreszahl jaehrlich nachtragen. Die Vermerke im Quelltext pflegt app/scripts/update-copyright.mjs.
export const copyrightYears = (startYear, year = new Date().getFullYear()) =>
    year > startYear ? `${startYear}–${year}` : String(startYear);
export const applyCopyrightYear = (root = document) => {
    root.querySelectorAll('[data-copyright-year]').forEach((el) => {
        const start = Number(el.dataset.copyrightYear);
        if (Number.isInteger(start)) el.textContent = copyrightYears(start);
    });
};
// Module laufen erst nach dem Aufbau des Dokuments, die Fusszeile steht also schon bereit.
if (typeof document !== 'undefined') applyCopyrightYear();

export const q = (s) => document.querySelector(s);
export const qa = (s) => Array.from(document.querySelectorAll(s));

// Icons: Größe per Parameter; Abstände kommen immer vom Container (gap), nie vom Icon
export const Icon = (name, size = 16) =>
    `<i data-lucide="${Utils.esc(name)}" width="${Number(size)}" height="${Number(size)}"></i>`;

// --- Utils ---
export const Utils = {
    // crypto.randomUUID() statt Math.random(): wird u.a. als vorlaeufige Objekt-ID verwendet,
    // bevor ein Datensatz die echte, serverseitig vergebene ID bekommt -- CodeQL stuft jede
    // Math.random()-Quelle, die in die Naehe eines Benutzer-/Auth-Objekts fliesst, pauschal als
    // "insecure randomness in security context" ein (CWE-338), unabhaengig davon, ob der
    // konkrete Wert hier tatsaechlich sicherheitsrelevant ist. crypto.randomUUID() ist in allen
    // unterstuetzten Browsern vorhanden, kryptographisch sicher und raeumt den Befund an der
    // Quelle aus, statt ihn von Fall zu Fall zu bewerten.
    uid: () => crypto.randomUUID(),
    // Kryptographisch sicherer Zufallswert (crypto.getRandomValues) -- NUR fuer
    // sicherheitsrelevante Werte wie das temporaere Fallback-Passwort beim Anlegen neuer
    // Benutzer, nie fuer DOM-IDs o.ae. (dort reicht Utils.uid). Mit Math.random() (Utils.uid)
    // waere ein solches Passwort fuer Angreifer vorhersagbar (CWE-338).
    secureToken: (byteLength = 24) => {
        const bytes = new Uint8Array(byteLength);
        crypto.getRandomValues(bytes);
        return Array.from(bytes, b => b.toString(36).padStart(2, '0')).join('');
    },
    nowISO: () => new Date().toISOString(),
    // Gewaehlte Profilbilder (Benutzer-ID bzw. Benutzername -> { id, preset, custom }), befuellt
    // vom Store beim Laden des Personenverzeichnisses.
    avatars: new Map(),
    // Systemeinstellungen > Allgemein: Profilbilder aktiv oder ganz aus (Store.getSettings setzt das).
    avatarsEnabled: true,
    avatarImg: (key, cls) => Utils.avatarsEnabled
        ? `<img class="${cls}" src="${Utils.esc(Utils.avatarUrl(key))}" alt="" aria-hidden="true">`
        : '',
    setAvatar: (user, avatar) => {
        if (!user?.id) return;
        const entry = { id: user.id, preset: avatar?.preset || null, custom: avatar?.custom || null };
        Utils.avatars.set(String(user.id), entry);
        if (user.username) Utils.avatars.set(String(user.username), entry);
    },
    // Automatisches Platzhalter-Profilbild: fest pro Person (Hash der Benutzer-ID bzw. des Benutzernamens).
    avatarFallbackUrl: (key) => {
        let hash = 0;
        for (const ch of String(key || '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
        return `picture/avatars/avatar-${(hash % 6) + 1}.png`;
    },
    avatarUrl: (key) => {
        const avatar = Utils.avatars.get(String(key || ''));
        if (avatar?.custom) return `/api/v2/users/${encodeURIComponent(avatar.id)}/avatar?v=${encodeURIComponent(avatar.custom)}`;
        if (avatar?.preset) return `picture/avatars/avatar-${avatar.preset}.png`;
        return Utils.avatarFallbackUrl(avatar?.id || key);
    },
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    } [c])),
    fmtDate: (iso) => {
        if (!iso) return '-';
        const d = new Date(iso);
        const locale = (typeof Lang !== 'undefined' && Lang.current === 'en') ? 'en-GB' : 'de-DE';
        return d.toLocaleDateString(locale, {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric'
            }) +
            ' ' + d.toLocaleTimeString(locale, {
                hour: '2-digit',
                minute: '2-digit'
            });
    },
    searchText: (...values) => {
        const seen = new Set();
        const parts = [];
        const walk = (value) => {
            if (value == null) return;
            if (value instanceof Date) {
                parts.push(value.toISOString(), Utils.fmtDate(value.toISOString()));
                return;
            }
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                const text = String(value);
                parts.push(text);
                if (/^\d{4}-\d{2}-\d{2}T/.test(text)) parts.push(Utils.fmtDate(text), text.slice(0, 10));
                return;
            }
            if (typeof value !== 'object' || seen.has(value)) return;
            seen.add(value);
            if (Array.isArray(value)) value.forEach(walk);
            else Object.entries(value).forEach(([key, val]) => {
                if (key === 'data') return;
                parts.push(key);
                walk(val);
            });
        };
        values.forEach(walk);
        return parts.join(' ').toLowerCase();
    },
    // Fuehrt fn erst aus, wenn `wait` ms lang kein weiterer Aufruf kam (Suchfelder).
    debounce: (fn, wait = 250) => {
        let timer;
        return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); };
    },
    matchesSearch: (query, ...values) => {
        const qv = String(query || '').toLowerCase().trim();
        return !qv || Utils.searchText(...values).includes(qv);
    },
    formatRichText: (value = '') => {
        let html = Utils.esc(value);
        html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/gi, (match, label, href) =>
            `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>` // beide Teile sind oben bereits maskiert
        );
        return html
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/\n/g, '<br>');
    },
    // Säubert HTML aus einem contenteditable-Editor, bevor es gespeichert/erneut angezeigt wird:
    // entfernt script/style/iframe & Co. sowie Event-Handler- und javascript:-Attribute.
    // Erkennt "@Vollständiger Name" (neu, direkt beim Tippen eingesetzt) genauso wie das ältere
    // "@benutzername" in gespeicherten Notizen - eine einzige Stelle für Erkennung und Hervorhebung.
    buildMentionRegex: (users) => {
        const names = [];
        users.forEach(u => {
            if (u.name) names.push(u.name);
            if (u.username) names.push(u.username);
        });
        const unique = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
        if (!unique.length) return null;
        const escaped = unique.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        return new RegExp(`@(${escaped.join('|')})(?!\\w)`, 'g');
    },
    sanitizeRichHtml: (html = '') => {
        if (window.DOMPurify?.sanitize) {
            const fragment = window.DOMPurify.sanitize(html, {
                ALLOWED_TAGS: ['a', 'b', 'blockquote', 'br', 'code', 'div', 'em', 'h2', 'h3', 'h4', 'hr', 'i', 'li', 'ol', 'p', 'pre', 's', 'span', 'strike', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul'],
                ALLOWED_ATTR: ['href'],
                ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i,
                RETURN_DOM_FRAGMENT: true
            });
            // target/rel werden immer selbst gesetzt (kein Reverse-Tabnabbing ueber target ohne noopener).
            fragment.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
            const container = document.createElement('div');
            container.appendChild(fragment);
            return container.innerHTML.trim();
        }
        // Ohne DOMPurify (Skript nicht geladen) nur noch reinen Text ausgeben: eine eigene
        // Blockliste liess u.a. "java&#9;script:"-Links, data:-URLs und SVG-Elemente durch.
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return Utils.esc(doc.body.textContent || '').trim();
    },
    // Rendert den in den Notiz-/Textfeldern verwendeten Markdown-Dialekt (fett, kursiv, Code, Links,
    // Listen, Tabellen) als HTML. Wird von internen Notizen und der Wissensdatenbank gemeinsam genutzt.
    renderMarkdown: (value = '') => {
        const lines = Utils.esc(value).replace(/\r/g, '').split('\n');
        const inline = text => text
            .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/gi, (match, label, href) =>
                `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`)
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/`([^`]+)`/g, '<code>$1</code>');
        const cellsFrom = line => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('|')) return null;
            return trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
        };
        const isTableSeparator = cells => cells?.length > 1 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
        const output = [];
        // Offene Listen je Einrueckungsebene (je zwei Leerzeichen bzw. ein Tab = eine Ebene, siehe
        // text-lists.js); ein tiefer eingerueckter Punkt wird als Unterliste im vorherigen Punkt angelegt.
        const lists = [];
        const closeTop = () => {
            const top = lists.pop();
            if (top.itemOpen) output.push('</li>');
            output.push(`</${top.type}>`);
        };
        const closeList = () => { while (lists.length) closeTop(); };
        for (let index = 0; index < lines.length;) {
            const header = cellsFrom(lines[index]);
            const separator = cellsFrom(lines[index + 1] || '');
            if (header?.length > 1 && isTableSeparator(separator)) {
                closeList();
                const rows = [];
                let rowIndex = index + 2;
                while (rowIndex < lines.length) {
                    const cells = cellsFrom(lines[rowIndex]);
                    if (!cells) break;
                    rows.push(cells);
                    rowIndex++;
                }
                output.push(`<div class="note-table-wrap"><table class="note-markdown-table"><thead><tr>${header.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${header.map((_, column) => `<td>${inline(row[column] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
                index = rowIndex;
                continue;
            }
            const bullet = lines[index].match(/^(\s*)-\s+(.*)$/);
            const numbered = lines[index].match(/^(\s*)\d+[.)]\s+(.*)$/);
            const listItem = bullet || numbered;
            if (listItem) {
                const type = bullet ? 'ul' : 'ol';
                const level = Math.min(6, Math.floor(listItem[1].replace(/\t/g, '  ').length / 2));
                while (lists.length && lists[lists.length - 1].level > level) closeTop();
                let top = lists[lists.length - 1];
                if (top && top.level === level && top.type !== type) { closeTop(); top = lists[lists.length - 1]; }
                if (!top || top.level < level) {
                    output.push(`<${type}>`);
                    top = { type, level, itemOpen: false };
                    lists.push(top);
                } else if (top.itemOpen) output.push('</li>');
                output.push(`<li>${inline(listItem[2])}`);
                top.itemOpen = true;
                index++;
                continue;
            }
            closeList();
            output.push(lines[index] ? `${inline(lines[index])}<br>` : '<br>');
            index++;
        }
        closeList();
        return output.join('');
    },
    read: (_key, fallback) => fallback,
    write: () => true,
    adjustColor: (color, amount) => {
        return '#' + color.replace(/^#/, '').replace(/../g, color => ('0' + Math.min(255, Math.max(0, parseInt(color, 16) + amount)).toString(16)).substr(-2));
    },
    normalizeHex: (value) => {
        let v = String(value || '').trim().replace(/^#/, '').toLowerCase();
        if (/^[0-9a-f]{3}$/.test(v)) v = v.split('').map(c => c + c).join('');
        return /^[0-9a-f]{6}$/.test(v) ? '#' + v : null;
    },
    hexToHsv: (hex) => {
        const n = parseInt((Utils.normalizeHex(hex) || '#6366f1').slice(1), 16);
        const r = ((n >> 16) & 255) / 255,
            g = ((n >> 8) & 255) / 255,
            b = (n & 255) / 255;
        const max = Math.max(r, g, b),
            min = Math.min(r, g, b),
            d = max - min;
        let h = 0;
        if (d) {
            if (max === r) h = ((g - b) / d) % 6;
            else if (max === g) h = (b - r) / d + 2;
            else h = (r - g) / d + 4;
            h *= 60;
            if (h < 0) h += 360;
        }
        return {
            h,
            s: max ? d / max : 0,
            v: max
        };
    },
    hsvToHex: ({
        h,
        s,
        v
    }) => {
        const f = (k) => {
            const x = (k + h / 60) % 6;
            return v - v * s * Math.max(0, Math.min(x, 4 - x, 1));
        };
        return '#' + [f(5), f(3), f(1)].map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
    },
    hexToRgb: (hex) => {
        const clean = String(hex || '').replace('#', '');
        if (clean.length !== 6) return '99, 102, 241';
        const n = parseInt(clean, 16);
        return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
    },
    fmtDateOnly: (value) => {
        const d = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(d.getTime())) return '';
        return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
    },
    fmtTimeOnly: (value) => {
        const d = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(d.getTime())) return '';
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    },
    // Zeitraum "06.11.2026 18:49 – 18:50"; ueber Tagesgrenzen mit vollem Datum am Ende.
    fmtPeriod: (start, end) => {
        const from = new Date(start), to = new Date(end);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return '';
        const sameDay = Utils.fmtDateOnly(from) === Utils.fmtDateOnly(to);
        return `${Utils.fmtDateOnly(from)} ${Utils.fmtTimeOnly(from)} – ${sameDay ? '' : `${Utils.fmtDateOnly(to)} `}${Utils.fmtTimeOnly(to)}`;
    },
    // Zeiteintraege von vor der Einfuehrung von started_at/ended_at zeigen nur den Erfassungszeitpunkt.
    fmtEntryPeriod: entry => (entry.started_at && entry.ended_at ? Utils.fmtPeriod(entry.started_at, entry.ended_at) : '') || Utils.fmtDate(entry.created_at),
    parseGermanDateTime: (dateValue, timeValue = '00:00') => {
        const match = String(dateValue || '').trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
        const time = String(timeValue || '').trim().match(/^(\d{2}):(\d{2})$/);
        if (!match || !time) return null;
        const [, dd, mm, yyyy] = match.map(Number);
        const [, hh, min] = time.map(Number);
        const d = new Date(yyyy, mm - 1, dd, hh, min, 0, 0);
        if (d.getFullYear() !== yyyy || d.getMonth() !== mm - 1 || d.getDate() !== dd || d.getHours() !== hh || d.getMinutes() !== min) return null;
        return d.getTime();
    }
};
