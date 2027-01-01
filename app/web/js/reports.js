/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Auswertung: alle Zahlen rechnet die Datenbank (GET /api/v2/reports/*). Der Browser bekommt nur
// Summen und blaettert lange Aufstellungen seitenweise -- er laedt dafuer keine Tickets.
import { Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { UI } from './ui.js';

const RANGES = [['7', 'repLast7'], ['30', 'repLast30'], ['90', 'repLast90'], ['365', 'repLast365'], ['month', 'repThisMonth'],
    ['previous-month', 'repPreviousMonth'], ['year', 'repThisYear'], ['all', 'repAllTime'], ['custom', 'repCustom']];

const locale = () => (Lang.current === 'en' ? 'en-GB' : 'de-DE');
const number = (value, digits = 0) => new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(value);

export function formatDuration(seconds) {
    if (seconds === null || seconds === undefined) return '–';
    if (seconds >= 86400) return Lang.format('repDays', { value: number(seconds / 86400, 1) });
    if (seconds >= 3600) return Lang.format('repHours', { value: number(seconds / 3600, 1) });
    return Lang.format('repMinutes', { value: number(seconds / 60) });
}

// "31.12.2026" -> "2026-12-31"; die Tagesgrenzen setzt der Server in der Zeitzone des Unternehmens.
export function toIsoDay(value) {
    const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(value || '').trim());
    if (!match) return null;
    const iso = `${match[3]}-${match[2]}-${match[1]}`;
    const date = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

async function load(path, params) {
    const res = await fetch(`/api/v2/reports/${path}?${new URLSearchParams(params)}`, { credentials: 'same-origin' }).catch(() => null);
    return res?.ok ? res.json() : null;
}

const kpi = (label, value) => `<div class="report-kpi"><span>${Utils.esc(label)}</span><strong>${Utils.esc(String(value))}</strong></div>`;
const empty = () => `<div class="empty-state compact">${Lang.t('noData')}</div>`;

export const Reports = {
    open: async ({ openDialog, logoUrl }) => {
        const user = await Store.currentUser();
        const modal = openDialog({
            id: 'reports-modal',
            title: Lang.t('reportsTitle'),
            icon: 'chart-column',
            size: 'lg',
            headerButtons: [{ id: 'rep-print', icon: 'printer', title: Lang.t('print') }],
            body: `
                <div class="report-toolbar">
                    <div class="field"><label for="rep-range">${Lang.t('repPeriod')}</label>
                        <select id="rep-range">${RANGES.map(([value, key]) => `<option value="${value}"${value === '30' ? ' selected' : ''}>${Utils.esc(Lang.t(key))}</option>`).join('')}</select>
                    </div>
                    <div id="rep-custom" class="report-custom-range" hidden>
                        <div class="field"><label for="rep-from">${Lang.t('repFrom')}</label>${UI.dateFieldMarkup('rep-from')}</div>
                        <div class="field"><label for="rep-until">${Lang.t('repUntil')}</label>${UI.dateFieldMarkup('rep-until')}</div>
                    </div>
                    ${user?.role === 'superadmin' ? `<label class="check-row compact" id="rep-personal-toggle"><input type="checkbox" id="rep-personal"><span>${Lang.t('repPersonalAllow')}</span></label>` : ''}
                </div>
                <p class="hint" id="rep-period-label" role="status"></p>
                <div id="rep-body"></div>`
        });
        const el = selector => modal.querySelector(selector);
        let generation = 0;

        const params = () => {
            const range = el('#rep-range').value;
            if (range !== 'custom') return { range };
            const from = toIsoDay(el('#rep-from').value), until = toIsoDay(el('#rep-until').value);
            return from && until && from <= until ? { range, from, until } : null;
        };

        // Eine Aufstellung (Status, Kategorie, ...) mit "Weitere laden", solange es weitere Zeilen gibt.
        const section = async (box, query, { title, render, wrap }, token) => {
            const rows = [];
            const loadPage = async offset => {
                const page = await load('groups', { ...query, offset });
                if (token !== generation || !modal.isConnected) return;
                if (!page) { box.innerHTML = `<h4 class="section-title">${title}</h4><div class="empty-state compact">${Lang.t('repLoadFailed')}</div>`; return; }
                rows.push(...page.rows);
                box.innerHTML = `<h4 class="section-title">${title}</h4>${rows.length ? wrap(rows.map(render).join('')) : empty()}`;
                if (page.nextOffset === null) return;
                const more = document.createElement('button');
                more.type = 'button';
                more.className = 'btn-secondary btn-sm report-more';
                more.textContent = Lang.t('loadMore');
                more.onclick = () => { more.disabled = true; loadPage(page.nextOffset); };
                box.appendChild(more);
            };
            await loadPage(0);
        };

        const render = async () => {
            const token = ++generation;
            el('#rep-custom').hidden = el('#rep-range').value !== 'custom';
            const query = params();
            el('#rep-print').disabled = !query;
            if (!query) {
                el('#rep-period-label').textContent = Lang.t('repInvalidPeriod');
                el('#rep-body').replaceChildren();
                return;
            }
            const data = await load('summary', query);
            if (token !== generation || !modal.isConnected) return;
            if (!data) {
                el('#rep-period-label').textContent = '';
                el('#rep-body').innerHTML = `<div class="empty-state">${Lang.t('repLoadFailed')}</div>`;
                el('#rep-print').disabled = true;
                return;
            }
            const { summary, period } = data;
            const day = value => new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeZone: period.timeZone }).format(value);
            el('#rep-period-label').textContent = query.range === 'all' ? Lang.t('repAllTime')
                : `${day(new Date(period.since))} – ${day(new Date(period.until).getTime() - 1)} (${period.timeZone})`;
            if (el('#rep-personal')) el('#rep-personal').checked = data.personal;

            const rate = summary.withDeadline ? `${number(100 * summary.deadlineMet / summary.withDeadline)} %` : '–';
            const slaOn = Store.modules.sla !== false;
            el('#rep-body').innerHTML = `
                <div class="report-kpis">
                    ${kpi(Lang.t('ticketsCreated'), number(summary.created))}
                    ${kpi(Lang.t('statusClosed'), number(summary.closed))}
                    ${kpi(Lang.t('avgFirstResponse'), formatDuration(summary.avgFirstResponseSeconds))}
                    ${kpi(Lang.t('avgResolutionTime'), formatDuration(summary.avgResolutionSeconds))}
                    ${slaOn ? kpi(Lang.t('deadlinesMet'), rate) : ''}
                    ${kpi(Lang.t('repOpenNow'), number(summary.open))}
                    ${slaOn ? kpi(Lang.t('repOverdueNow'), number(summary.overdue)) : ''}
                </div>
                <div data-group="status"></div><div data-group="priority"></div><div data-group="category"></div><div data-group="staff"></div>`;

            const box = group => el(`[data-group="${group}"]`);
            const list = (group, title, label) => section(box(group), { ...query, group }, {
                title, wrap: rows => `<div class="report-list">${rows}</div>`,
                render: row => `<div class="report-row"><span>${Utils.esc(label(row.key))}</span><strong>${number(row.count)}</strong></div>`
            }, token);
            const users = data.personal ? await Store.getUsers() : [];
            if (token !== generation || !modal.isConnected) return;
            const nameOf = username => users.find(person => person.username === username)?.name || username;
            await Promise.all([
                list('status', Lang.t('byStatus'), key => Lang.status(key)),
                list('priority', Lang.t('repByPriority'), key => Lang.prio(key)),
                list('category', Lang.t('byCategory'), key => key || Lang.t('repNoCategory')),
                data.personal && section(box('staff'), { ...query, group: 'staff' }, {
                    title: Lang.t('perEmployee'),
                    wrap: rows => `<table class="list-view-table"><thead><tr><th>${Lang.t('name')}</th><th>${Lang.t('ticketsResponsible')}</th><th>${Lang.t('statusClosed')}</th><th>${Lang.t('avgFirstResponse')}</th></tr></thead><tbody>${rows}</tbody></table>`,
                    render: row => `<tr><td>${Utils.esc(nameOf(row.key))}</td><td>${number(row.count)}</td><td>${number(row.closed)}</td><td>${formatDuration(row.avgFirstResponseSeconds)}</td></tr>`
                }, token)
            ]);
        };

        el('#rep-print').onclick = async () => {
            const settings = await Store.getSettings();
            const company = settings.companyConfig || {};
            const logo = logoUrl(settings);
            const body = el('#rep-body').cloneNode(true);
            body.querySelectorAll('button').forEach(button => button.remove());
            const meta = Lang.format('repPrintMeta', { period: el('#rep-period-label').textContent, name: user?.name || user?.username || '-', date: Utils.fmtDate(new Date().toISOString()) });
            UI.printHTML(`<!DOCTYPE html><html lang="${Lang.current === 'en' ? 'en' : 'de'}"><head><meta charset="UTF-8"><title>${Lang.t('reportsTitle')}</title>
                <link rel="stylesheet" href="/js/print.css"></head><body>
                <div class="print-head"><div><h1>${Utils.esc(company.name || 'Support Portal')} · ${Lang.t('reportsTitle')}</h1><div class="meta">${Utils.esc(meta)}</div></div>
                    ${logo ? `<img src="${Utils.esc(logo)}" alt="Logo">` : ''}</div>
                ${body.innerHTML}</body></html>`);
        };
        const toggle = el('#rep-personal');
        if (toggle) toggle.onchange = async () => {
            if (!(await Store.updateServerSettings({ config: { reportingConfig: { personal: toggle.checked } } }))) {
                toggle.checked = !toggle.checked;
                return UI.toast(Lang.t('saveFailed'));
            }
            await render();
        };
        const today = new Date(), monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
        for (const [id, date] of [['rep-from', monthStart], ['rep-until', today]]) {
            el(`#${id}`).value = Utils.fmtDateOnly(date);
            UI.bindDateField(id, { initialMs: date.getTime(), onChange: render });
            el(`#${id}`).addEventListener('change', render);
        }
        el('#rep-range').onchange = render;
        await render();
    }
};
