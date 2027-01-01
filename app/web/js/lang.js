/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { q } from './utils.js';
import { Store } from './store.js';
import { de } from './lang/de.js';
import { en } from './lang/en.js';
import { deAssets } from './lang/de-assets.js';
import { enAssets } from './lang/en-assets.js';
import { deOps } from './lang/de-ops.js';
import { enOps } from './lang/en-ops.js';

// --- i18n ---
export const Lang = {
    // Texte der Geraeteverwaltung, des Monitorings und der Webhooks liegen in eigenen Dateien (Groessengrenze je Datei).
    translations: { de: { ...de, ...deAssets, ...deOps }, en: { ...en, ...enAssets, ...enOps } },
    current: 'de',
    t: (key) => {
        const trans = Lang.translations[Lang.current] || Lang.translations['de'];
        return trans[key] || key;
    },
    init: async () => {
        const s = await Store.getSettings();
        Lang.current = s.lang || 'de';
        Lang.applyToDOM();
    },
    applyToDOM: () => {
        document.documentElement.lang = Lang.current;
        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.dataset.i18n;
            el.textContent = Lang.t(key);
        });
        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            el.placeholder = Lang.t(el.dataset.i18nPlaceholder);
        });
        // Für Icon-only-Buttons, deren sichtbarer "Text" nur im title/aria-label steckt --
        // data-i18n allein würde hier nichts treffen (kein Textknoten), siehe js/auth.js & co.
        document.querySelectorAll('[data-i18n-title]').forEach(el => {
            el.title = Lang.t(el.dataset.i18nTitle);
        });
        document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
            el.setAttribute('aria-label', Lang.t(el.dataset.i18nAriaLabel));
        });
        document.querySelectorAll('[data-i18n-alt]').forEach(el => {
            el.alt = Lang.t(el.dataset.i18nAlt);
        });
        Lang.applyAdminDOM();
        Lang.applyUserDOM();
    },
    applyAdminDOM: () => {
        const setIconText = (selector, iconName, size, text) => {
            const el = q(selector);
            if (!el) return;
            const icon = document.createElement('i');
            icon.dataset.lucide = iconName;
            icon.setAttribute('width', String(size));
            icon.setAttribute('height', String(size));
            el.replaceChildren(icon, document.createTextNode(text));
        };
        const setText = (selector, text) => {
            const el = q(selector);
            if (el) el.textContent = text;
        };
        setIconText('#btn-to-dash', 'layout-dashboard', 16, Lang.t('dashboard'));
        setIconText('#btn-global-logs', 'bell', 16, Lang.t('systemLogs'));
        setIconText('#btn-archive', 'archive', 16, Lang.t('archive'));
        setIconText(
            '#btn-list-view',
            q('#list-view')?.style.display === 'block' ? 'layout-grid' : 'table-properties',
            16,
            q('#list-view')?.style.display === 'block' ? Lang.t('board') : Lang.t('list')
        );
        setIconText('#btn-admin-create-ticket', 'plus', 16, Lang.t('newTicket'));
        setIconText('#btn-admin-create-incident', 'siren', 16, Lang.t('createIncident'));
        const adminSearchLabel = q('label[for="admin-ticket-search"]');
        if (adminSearchLabel) adminSearchLabel.textContent = Lang.t('searchTickets');
        q('#admin-ticket-search')?.setAttribute('aria-label', Lang.t('searchTickets'));
        const adminTicketSearch = q('#admin-ticket-search');
        if (adminTicketSearch) adminTicketSearch.placeholder = Lang.t('ticketSearchPlaceholder');
        const notifBtn = q('#btn-notifications');
        if (notifBtn) {
            notifBtn.title = Lang.t('notifications');
            notifBtn.setAttribute('aria-label', Lang.t('notifications'));
        }
        setIconText('#archive-view .archive-header h3', 'archive', 18, Lang.t('archivedTickets'));
        setIconText('#btn-back-kanban', 'arrow-left', 16, Lang.t('backToOverview'));
        const archiveSearch = q('#archive-search');
        if (archiveSearch) archiveSearch.placeholder = Lang.t('archiveSearchPlaceholder');
        setText('#requests-board .request-banner-title', Lang.t('requests'));
        setText('#overdue-board .request-banner-title', Lang.t('overdue'));
        const replaceCountLabel = (currentSelector, id, label, className = '') => {
            const current = q(currentSelector);
            const wrapper = current?.parentElement;
            if (!wrapper) return;
            const value = current.textContent || '0';
            wrapper.textContent = '';
            const count = document.createElement('b');
            count.id = id;
            if (className) count.className = className;
            count.textContent = value;
            wrapper.append(count, document.createTextNode(` ${label}`));
        };
        replaceCountLabel('#request-count', 'request-count', Lang.t('open'));
        replaceCountLabel('#overdue-ticket-count', 'overdue-ticket-count', Lang.t('tickets'), 'overdue-count');
        setIconText('#requests-modal-title', 'user-round-plus', 18, Lang.t('requests'));
        setIconText('#col-new .col-header span:first-child', 'inbox', 16, Lang.t('statusNew'));
        setIconText('#col-doing .col-header span:first-child', 'loader', 16, Lang.t('statusDoing'));
        setIconText('#col-waiting .col-header span:first-child', 'pause-circle', 16, Lang.t('statusWaiting'));
        setIconText('#col-done .col-header span:first-child', 'check-circle', 16, Lang.t('statusClosed'));
        setText('#ticket-modal .tab-btn[data-tab="details"]', Lang.t('details'));
        setText('#ticket-modal .tab-btn[data-tab="chat"]', Lang.t('chat'));
        setText('#ticket-modal .tab-btn[data-tab="internal"]', Lang.t('internalCommunication'));
        setText('#ticket-modal .tab-btn[data-tab="solution"]', Lang.t('solutionTab'));
        const setMetaLabel = (fieldSelector, text) => {
            const label = q(fieldSelector)?.closest('.meta-item')?.querySelector('strong');
            if (label) label.textContent = text;
        };
        setMetaLabel('#m-author', Lang.t('from'));
        setMetaLabel('#m-date', Lang.t('date'));
        setMetaLabel('#m-status-edit', Lang.t('status'));
        setMetaLabel('#m-prio-edit', Lang.t('prio'));
        setMetaLabel('#m-cat-container', Lang.t('category'));
        document.querySelectorAll('#m-status-edit option').forEach(option => {
            option.textContent = Lang.status(option.value);
        });
        const descHead = q('#tab-details h4');
        if (descHead) descHead.textContent = Lang.t('description');
        const notesHead = q('.comments-section h4');
        if (notesHead) notesHead.textContent = Lang.t('internalCommunication');
        setIconText('#btn-archive-ticket', 'archive', 16, Lang.t('archive'));
        setIconText('#user-man-modal h3', 'users', 18, Lang.t('userManagement'));
        q('#m-prio-edit option[value="Niedrig"]') && (q('#m-prio-edit option[value="Niedrig"]').textContent = Lang.t('low'));
        q('#m-prio-edit option[value="Normal"]') && (q('#m-prio-edit option[value="Normal"]').textContent = Lang.t('normal'));
        q('#m-prio-edit option[value="Hoch"]') && (q('#m-prio-edit option[value="Hoch"]').textContent = Lang.t('high'));
        q('#m-prio-edit option[value="Kritisch"]') && (q('#m-prio-edit option[value="Kritisch"]').textContent = Lang.t('critical'));
        if (window.lucide) lucide.createIcons();
    },
    // Entsprechung zu applyAdminDOM() für dashboard.html/user-dash.js. Anders als bei der
    // Admin-Oberfläche steht data-i18n in dashboard.html immer auf einem reinen Text-Element
    // (<span>/<strong>), nie auf dem Icon-Elternelement -- el.textContent überschreibt daher
    // nirgends ein Icon, und es sind keine manuellen Patches nötig. Bleibt als Platzhalter für
    // künftige Fälle, bei denen das nicht mehr gilt.
    applyUserDOM: () => {
        if (!q('#btn-create-ticket') && !q('#user-tickets')) return;
    }
};

// Security-Audit (Frontend-Abschnitt): String.replace() behandelt Sonderfolgen wie "$&" im
// Ersetzungstext als Verweis auf den Treffer -- wuerde ein eingesetzter Wert (z.B. ein Namensfeld)
// zufaellig "$&" enthalten, verfaelschte das bisher die Ausgabe. replace(key, () => v) umgeht das,
// da eine Ersetzungsfunktion den Rueckgabewert immer woertlich einsetzt.
Lang.format = (key, values = {}) =>
    Object.entries(values).reduce((txt, [k, v]) => txt.replace(`{${k}}`, () => v), Lang.t(key));

Lang.status = (status) => ({
    'Neu': Lang.t('statusNew'),
    'In Bearbeitung': Lang.t('statusDoing'),
    'Warten auf Benutzer': Lang.t('waitingForUser'),
    'Warten auf externen Dienstleister': Lang.t('waitingForExternalProvider'),
    'Warten auf interne Rückmeldung': Lang.t('waitingForInternalFeedback'),
    'Geschlossen': Lang.t('statusClosed')
} [status] || status || '-');

Lang.prio = (prio) => ({
    'Niedrig': Lang.t('low'),
    'Normal': Lang.t('normal'),
    'Hoch': Lang.t('high'),
    'Kritisch': Lang.t('critical')
} [prio] || prio || '-');

// --- TOTP Helper ---
// Das frühere clientseitige TOTP-Objekt (eigenes Secret im Browser erzeugt, Prüfung im Browser,
// mit einem Fallback der token === '123456' akzeptierte, falls OTPAuth nicht geladen war) ist
// entfernt. 2FA läuft jetzt ausschließlich serverseitig über /api/v2/mfa/* und
// /api/v1/auth/mfa-verify (siehe Auth.login/Auth.verifyMfa, AdminBoard/Settings-2FA-Dialoge).
