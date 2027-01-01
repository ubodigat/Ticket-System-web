/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemprotokoll
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Systemprotokoll mit Filterleiste wie in der Listenansicht: Suche, Person, Bereich, Aktion,
    // Ergebnis und Zeitraum; weitere Filter (eigener Zeitraum, enthaelt/enthaelt nicht) aufklappbar.
    openGlobalLogsModal: async () => {
        let modal = q('#global-logs-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'global-logs-modal';
            modal.className = 'modal-overlay';
            const opt = (value, key) => `<option value="${value}">${Utils.esc(Lang.t(key))}</option>`;
            modal.innerHTML = `
                <div class="modal modal-xl">
                    <div class="modal-header">
                        <h3>${Icon('scroll-text', 18)} ${Lang.t('systemLog')}</h3>
                        <div class="modal-actions">
                            <button class="btn-ghost btn-icon" id="btn-gl-print" title="${Lang.t('printLog')}" aria-label="${Lang.t('printLog')}">${Icon('printer', 16)}</button>
                            <button class="btn-ghost btn-icon" id="global-logs-modal-close" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="list-view-toolbar log-toolbar">
                        <input type="search" id="gl-search" class="section-search" placeholder="${Lang.t('searchLogsPlaceholder')}" aria-label="${Lang.t('searchLogsPlaceholder')}">
                        <select id="gl-user" aria-label="${Utils.esc(Lang.t('logFilterUser'))}"><option value="">${Utils.esc(Lang.t('logAllUsers'))}</option></select>
                        <select id="gl-area" aria-label="${Utils.esc(Lang.t('logFilterArea'))}">${opt('', 'logAllAreas')}${opt('auth', 'logAreaAuth')}${opt('tickets', 'logAreaTickets')}${opt('users', 'logAreaUsers')}${opt('kb', 'logAreaKb')}${opt('system', 'logAreaSystem')}${opt('other', 'logAreaOther')}</select>
                        <select id="gl-kind" aria-label="${Utils.esc(Lang.t('logFilterKind'))}">${opt('', 'logAllKinds')}${opt('read', 'logKindRead')}${opt('create', 'logKindCreate')}${opt('update', 'logKindUpdate')}${opt('delete', 'logKindDelete')}${opt('auth', 'logKindAuth')}</select>
                        <select id="gl-result" aria-label="${Utils.esc(Lang.t('logFilterResult'))}">${opt('', 'logAllResults')}${opt('ok', 'logResultOk')}${opt('failed', 'logResultFailed')}</select>
                        <select id="gl-range" aria-label="${Utils.esc(Lang.t('logFilterRange'))}">${opt('', 'logRangeAll')}${opt('1h', 'logRangeHour')}${opt('today', 'logRangeToday')}${opt('7d', 'logRange7')}${opt('30d', 'logRange30')}${opt('custom', 'logRangeCustom')}</select>
                        <details class="lv-more" id="gl-more">
                            <summary class="btn-secondary btn-sm">${Icon('sliders-horizontal', 15)}${Lang.t('logMoreFilters')}</summary>
                            <div class="lv-more-body log-more-body">
                                <label>${Lang.t('from')} ${UI.dateTimePickerMarkup('gl-from')}</label>
                                <label>${Lang.t('until')} ${UI.dateTimePickerMarkup('gl-to')}</label>
                                <label><span>${Lang.t('contains')}</span><input type="text" id="gl-include" placeholder="${Lang.t('termsCommaSeparated')}"></label>
                                <label><span>${Lang.t('doesNotContain')}</span><input type="text" id="gl-exclude" placeholder="${Lang.t('termsCommaSeparated')}"></label>
                            </div>
                        </details>
                        <button type="button" class="btn-ghost btn-sm" id="gl-reset">${Icon('rotate-ccw', 14)}${Lang.t('kbFilterReset')}</button>
                        <span class="hint log-count" id="gl-count" role="status"></span>
                    </div>
                    <div class="modal-body flush" id="gl-body"></div>
                </div>`;
            document.body.appendChild(modal);

            const rerender = () => AdminBoard.renderGlobalLogs();
            ['#gl-search', '#gl-include', '#gl-exclude'].forEach(selector => { q(selector).oninput = rerender; });
            ['#gl-user', '#gl-area', '#gl-kind', '#gl-result'].forEach(selector => { q(selector).onchange = rerender; });
            AdminBoard.glFromMs = null;
            AdminBoard.glToMs = null;
            const reload = async () => { await AdminBoard.loadGlobalLogs(); AdminBoard.renderGlobalLogs(); };
            const fromPicker = UI.createDateTimePicker(q('#gl-from'), { onChange: async (ms) => { AdminBoard.glFromMs = ms; q('#gl-range').value = 'custom'; await reload(); } });
            const toPicker = UI.createDateTimePicker(q('#gl-to'), { onChange: async (ms) => { AdminBoard.glToMs = ms; q('#gl-range').value = 'custom'; await reload(); } });
            // Schnellauswahl Zeitraum: setzt den Beginn und laedt die Eintraege dieses Zeitraums vom Server.
            q('#gl-range').onchange = async () => {
                const range = q('#gl-range').value;
                if (range === 'custom') { q('#gl-more').open = true; return; }
                const now = Date.now();
                const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
                AdminBoard.glFromMs = { '1h': now - 3600000, today: startOfDay.getTime(), '7d': now - 7 * 86400000, '30d': now - 30 * 86400000 }[range] ?? null;
                AdminBoard.glToMs = null;
                fromPicker?.setValue?.(AdminBoard.glFromMs);
                toPicker?.setValue?.(null);
                await reload();
            };
            q('#gl-reset').onclick = async () => {
                ['#gl-search', '#gl-include', '#gl-exclude'].forEach(selector => { q(selector).value = ''; });
                ['#gl-user', '#gl-area', '#gl-kind', '#gl-result', '#gl-range'].forEach(selector => { q(selector).value = ''; });
                const reloadNeeded = AdminBoard.glFromMs || AdminBoard.glToMs;
                AdminBoard.glFromMs = null; AdminBoard.glToMs = null;
                fromPicker?.setValue?.(null); toPicker?.setValue?.(null);
                if (reloadNeeded) await AdminBoard.loadGlobalLogs();
                AdminBoard.renderGlobalLogs();
            };
            q('#btn-gl-print').onclick = () => AdminBoard.printGlobalLogs();
            q('#global-logs-modal-close').onclick = () => modal.classList.remove('open');
        }

        await AdminBoard.loadGlobalLogs();
        AdminBoard.renderGlobalLogs();
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    // Laedt die erste Seite fuer den gewaehlten Zeitraum neu oder haengt (append) die naechstaelteren an.
    glEntries: [],
    glHasMore: false,
    loadGlobalLogs: async (append = false) => {
        const last = append ? AdminBoard.glEntries[AdminBoard.glEntries.length - 1] : null;
        const page = await Store.getGlobalLogs({
            from: AdminBoard.glFromMs ?? null,
            to: AdminBoard.glToMs ? AdminBoard.glToMs + 59999 : null,
            before: last?.raw?.created_at ?? null,
            beforeId: last?.raw?.id ?? null
        });
        AdminBoard.glEntries = append ? [...AdminBoard.glEntries, ...page.entries] : page.entries;
        AdminBoard.glHasMore = page.hasMore;
    },

    getFilteredGlobalLogs: async () => {
        const logs = AdminBoard.glEntries || [];
        const search = q('#gl-search')?.value.toLowerCase().trim() || '';
        const from = AdminBoard.glFromMs ?? -Infinity;
        const to = AdminBoard.glToMs ? AdminBoard.glToMs + 59999 : Infinity;
        const terms = value => String(value || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
        const include = terms(q('#gl-include')?.value);
        const exclude = terms(q('#gl-exclude')?.value);
        const user = q('#gl-user')?.value || '';
        const area = q('#gl-area')?.value || '';
        const kind = q('#gl-kind')?.value || '';
        const result = q('#gl-result')?.value || '';
        return logs.filter(log => {
            const timestamp = new Date(log.date).getTime();
            const text = `${log.user || ''} ${log.action || ''} ${log.details || ''}`.toLowerCase();
            return Utils.matchesSearch(search, log)
                && timestamp >= from && timestamp <= to
                && (!user || log.user === user)
                && (!area || log.area === area)
                && (!kind || log.kind === kind)
                && (!result || (result === 'failed') === !!log.failed)
                && include.every(term => text.includes(term))
                && !exclude.some(term => text.includes(term));
        });
    },

    printGlobalLogs: async () => {
        const visibleLogs = await AdminBoard.getFilteredGlobalLogs();
        const settings = await Store.getSettings();
        const company = settings.companyConfig || {};
        const companyLogo = AdminBoard.companyLogoUrl(settings);
        const actor = await Store.currentUser();
        const rows = visibleLogs.map(l => `
            <tr>
                <td>${Utils.esc(Utils.fmtDate(l.date))}</td>
                <td>${Utils.esc(l.user || '-')}</td>
                <td>${Utils.esc(l.action || '-')}</td>
                <td>${Utils.esc(l.details || '')}</td>
            </tr>`).join('');
        const html = `<!DOCTYPE html><html lang="${Lang.current}"><head><meta charset="UTF-8"><title>${Lang.t('systemLog')}</title>
            <link rel="stylesheet" href="/js/print.css"></head><body>
            <div class="print-head">
                <div>
                    <h1>${Lang.t('systemLog')}</h1>
                    <div class="meta">${Lang.format('printedByOnEntries', { name: Utils.esc(actor?.name || actor?.username || '-'), date: Utils.esc(Utils.fmtDate(new Date().toISOString())), count: visibleLogs.length })}</div>
                </div>
                ${companyLogo ? `<img src="${Utils.esc(companyLogo)}" alt="Logo">` : ''}
            </div>
            <table><thead><tr><th>${Lang.t('dateTime')}</th><th>${Lang.t('user')}</th><th>${Lang.t('action')}</th><th>${Lang.t('details')}</th></tr></thead>
            <tbody>${rows || `<tr><td colspan="4">${Lang.t('noEntriesFound')}</td></tr>`}</tbody></table>
            </body></html>`;
        UI.printHTML(html);
    },

    renderGlobalLogs: async () => {
        const body = q('#gl-body');
        if (!body) return;

        const userSelect = q('#gl-user');
        if (userSelect) {
            const keep = userSelect.value;
            const people = [...new Set((AdminBoard.glEntries || []).map(log => log.user).filter(Boolean))].sort((a, b) => a.localeCompare(b, Lang.current));
            userSelect.innerHTML = `<option value="">${Utils.esc(Lang.t('logAllUsers'))}</option>` + people.map(name => `<option value="${Utils.esc(name)}">${Utils.esc(name)}</option>`).join('');
            if (people.includes(keep)) userSelect.value = keep;
        }
        const visibleLogs = await AdminBoard.getFilteredGlobalLogs();
        const countEl = q('#gl-count');
        if (countEl) countEl.textContent = Lang.format(AdminBoard.glHasMore ? 'logCountMore' : 'logCount', { count: visibleLogs.length, total: (AdminBoard.glEntries || []).length });
        const iconForLog = (action = '') => {
            const text = action.toLowerCase();
            if (text.includes('geloescht') || text.includes('geaendert')) return text.includes('geloescht') ? 'trash-2' : 'refresh-cw';
            if (text.includes('gelöscht') || text.includes('geleert')) return 'trash-2';
            if (text.includes('erstellt') || text.includes('genehmigt')) return 'plus-circle';
            if (text.includes('status') || text.includes('geändert') || text.includes('bearbeitet')) return 'refresh-cw';
            if (text.includes('anmeldung')) return 'log-in';
            if (text.includes('abmeldung')) return 'log-out';
            if (text.includes('ticket')) return 'ticket';
            if (text.includes('benutzer')) return 'user-round';
            return 'activity';
        };
        body.innerHTML = (visibleLogs.length ?
            visibleLogs.map(l => UI.logRow({
                icon: l.icon || iconForLog(l.action),
                user: l.user,
                date: l.date,
                action: l.action,
                details: l.details
            })).join('') :
            `<div class="empty-state">${Lang.t('noEntriesFound')}</div>`)
            + (AdminBoard.glHasMore ? `<div class="log-load-more"><button type="button" class="btn-secondary btn-sm" id="gl-load-more">${Lang.t('loadOlderEntries')}</button></div>` : '');
        const more = q('#gl-load-more');
        if (more) more.onclick = async () => {
            more.disabled = true;
            await AdminBoard.loadGlobalLogs(true);
            AdminBoard.renderGlobalLogs();
        };
        if (window.lucide) lucide.createIcons();
    }
});
