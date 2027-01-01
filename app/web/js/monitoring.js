/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Monitoring-Seite (monitoring.html): Lage der Tickets auf einen Blick, aktualisiert sich im eingestellten Abstand.
// Angemeldet mit dem Recht "Auswertung" oder ohne Anmeldung ueber einen Freigabelink (#key=...) fuer einen
// Wandbildschirm. Der Schluessel steht nur im Fragment der Adresse und geht als Kopfzeile an den Server.
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { Settings } from './settings.js';
import { UI } from './ui.js';
import { refreshInterval } from './monitoring-settings.js';

// Abstand aus den Systemeinstellungen (kommt mit jeder Antwort, wirkt also auch auf offenen Bildschirmen).
let refreshSeconds = 60;
const key = new URLSearchParams(location.hash.replace(/^#/, '')).get('key') || '';
let timer = null;
let lastOk = 0;
let portalSettings = null;
let appliedDisplay = '';
let backgroundUrl = null;
// Auf einer Seite: lange Listen zeigen die groessten Eintraege und "+ N weitere".
const BAR_LIMIT = 6;

const esc = value => Utils.esc(value);
const n = value => new Intl.NumberFormat(Lang.current === 'en' ? 'en-GB' : 'de-DE').format(Number(value) || 0);
function duration(seconds) {
    if (seconds === null || seconds === undefined) return '–';
    const hours = seconds / 3600;
    if (hours >= 48) return Lang.format('monitoringDays', { count: Math.round(hours / 24) });
    if (hours >= 1) return Lang.format('monitoringHours', { count: (Math.round(hours * 10) / 10).toLocaleString(Lang.current === 'en' ? 'en-GB' : 'de-DE') });
    return Lang.format('monitoringMinutes', { count: Math.max(1, Math.round(seconds / 60)) });
}
const STATUS_TONE = { 'Neu': 'new', 'In Bearbeitung': 'progress' };

async function load() {
    const res = await fetch(key ? '/api/v2/monitoring/public' : '/api/v2/monitoring', {
        credentials: key ? 'omit' : 'same-origin', cache: 'no-store', ...(key ? { headers: { 'x-monitoring-key': key } } : {})
    }).catch(() => null);
    if (!res) return { ok: false, error: 'network' };
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, data } : { ok: false, status: res.status, error: data.error };
}

const kpi = (label, value, note = '', tone = '') => `<div class="mon-kpi${tone ? ` is-${tone}` : ''}"><span>${esc(label)}</span><strong>${esc(value)}</strong>${note ? `<small>${esc(note)}</small>` : ''}</div>`;
function bars(rows, { labelOf = row => row.key, toneOf = () => '', limit = BAR_LIMIT } = {}) {
    if (!rows.length) return `<p class="hint">${esc(Lang.t('monitoringNothing'))}</p>`;
    const max = Math.max(1, ...rows.map(row => row.count));
    const shown = rows.length > limit ? rows.slice(0, limit - 1) : rows;
    const rest = rows.slice(shown.length);
    const more = rest.length ? `<li class="mon-bar-more">${esc(Lang.format('monitoringMore', { count: rest.length, tickets: n(rest.reduce((sum, row) => sum + row.count, 0)) }))}</li>` : '';
    return `<ul class="mon-bars">${shown.map(row => `<li class="mon-bar"><span class="mon-bar-label" title="${esc(labelOf(row))}">${esc(labelOf(row))}</span>
        <span class="mon-bar-track"><span class="mon-bar-fill${Utils.esc(toneOf(row) ? ` tone-${toneOf(row)}` : '')}" data-width="${(row.count / max) * 100}"></span></span>
        <span class="mon-bar-value">${n(row.count)}</span></li>`).join('')}${more}</ul>`;
}

// Hintergrund wie in den Systemeinstellungen festgelegt (nicht die persoenliche Einstellung). Ein eigenes Bild wird
// mit dem Freigabeschluessel bzw. der Anmeldung geladen und als blob:-Adresse gesetzt.
async function applyDisplay(display = { background: 'portal' }) {
    const signature = `${display.background}:${display.image || ''}`;
    if (signature === appliedDisplay || !portalSettings) return;
    appliedDisplay = signature;
    const base = { ...portalSettings };
    let next = base;
    if (display.background === 'stars') next = { ...base, bgType: 'default', bgValue: '' };
    else if (display.background === 'plain') next = { ...base, bgType: 'plain', bgValue: '' };
    else if (display.background.startsWith('bg-')) next = { ...base, bgType: 'class', bgValue: display.background };
    else if (display.background === 'image' && display.image) {
        const res = await fetch('/api/v2/monitoring/background', { credentials: key ? 'omit' : 'same-origin', ...(key ? { headers: { 'x-monitoring-key': key } } : {}) }).catch(() => null);
        const blob = res?.ok ? await res.blob().catch(() => null) : null;
        if (blob && /^image\/(png|jpeg)$/.test(blob.type)) {
            if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
            backgroundUrl = URL.createObjectURL(blob);
            next = { ...base, bgType: 'image', bgValue: backgroundUrl };
        }
    }
    Settings.apply(next);
    if (next.bgType === 'plain') {
        document.body.style.background = '';
        const stars = q('#stars');
        if (stars) stars.style.display = 'none';
    }
    // Settings.apply setzt die Klassen des body zurueck.
    document.body.classList.add('mon-body');
    if (key) document.body.classList.add('mon-public');
}

// Balkendiagramm der letzten 14 Tage: neu (links) und geschlossen (rechts) je Tag.
function chart(daily) {
    const width = 720; const height = 220; const left = 32; const bottom = 24; const top = 10;
    const max = Math.max(1, ...daily.flatMap(day => [day.created, day.closed]));
    const step = (width - left) / daily.length;
    const bar = Math.max(3, step * 0.32);
    const y = value => top + (height - top - bottom) * (1 - value / max);
    const ticks = [0, Math.round(max / 2), max].filter((value, index, list) => list.indexOf(value) === index);
    const fmt = new Intl.DateTimeFormat(Lang.current === 'en' ? 'en-GB' : 'de-DE', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
    return `<svg class="mon-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(Lang.t('monitoringChartLabel'))}">
        ${ticks.map(value => `<line class="grid" x1="${left}" x2="${width}" y1="${y(value)}" y2="${y(value)}"></line><text x="${left - 6}" y="${y(value) + 4}" text-anchor="end">${value}</text>`).join('')}
        ${daily.map((day, index) => {
            const x = left + index * step + step / 2;
            return `<rect class="bar-created" x="${x - bar - 1}" y="${y(day.created)}" width="${bar}" height="${height - bottom - y(day.created)}"><title>${esc(Lang.format('monitoringChartCreated', { count: day.created }))}</title></rect>
                <rect class="bar-closed" x="${x + 1}" y="${y(day.closed)}" width="${bar}" height="${height - bottom - y(day.closed)}"><title>${esc(Lang.format('monitoringChartClosed', { count: day.closed }))}</title></rect>
                ${index % 2 === (daily.length - 1) % 2 ? `<text x="${x}" y="${height - 6}" text-anchor="middle">${esc(fmt.format(new Date(`${day.day}T00:00:00Z`)))}</text>` : ''}`;
        }).join('')}
        <line class="axis" x1="${left}" x2="${width}" y1="${height - bottom}" y2="${height - bottom}"></line></svg>
        <div class="mon-legend"><span><i class="created"></i>${esc(Lang.t('monitoringCreated'))}</span><span><i class="closed"></i>${esc(Lang.t('monitoringClosed'))}</span></div>`;
}

function render(payload) {
    const { snapshot: s, mode } = payload;
    const t = s.tickets;
    const sla = t.last30.withDeadline ? Math.round((t.last30.deadlineMet / t.last30.withDeadline) * 100) : null;
    const updated = new Date(s.generatedAt).toLocaleTimeString(Lang.current === 'en' ? 'en-GB' : 'de-DE', { hour: '2-digit', minute: '2-digit' });
    applyDisplay(payload.display);
    // Unterste Reihe: so viele Felder, wie es gibt, gleich breit.
    const lastRow = 2 + (s.staff ? 1 : 0) + (s.system ? 1 : 0);
    const rowClass = `is-span-${12 / lastRow}`;
    q('#mon-portal').textContent = payload.portal || Lang.t('monitoringTitle');
    document.title = `${payload.portal ? `${payload.portal} | ` : ''}${Lang.t('monitoringTitle')}`;
    q('#mon-root').innerHTML = `
        <div class="mon-head">
            <div><h1>${esc(Lang.t('monitoringTitle'))}</h1><p class="hint">${esc(Lang.format(mode === 'public' ? 'monitoringPublicHint' : 'monitoringStaffHint', { interval: refreshInterval(refreshSeconds) }))}</p></div>
            <span class="mon-updated" role="status"><span class="mon-live" id="mon-live"></span>${esc(Lang.format('monitoringUpdated', { time: updated }))}</span>
        </div>
        <section class="mon-kpis" aria-label="${esc(Lang.t('monitoringNow'))}">
            ${kpi(Lang.t('monitoringOpen'), n(t.open), Lang.format('monitoringWaitingNote', { count: n(t.waiting) }))}
            ${kpi(Lang.t('monitoringUnassigned'), n(t.unassigned), '', t.unassigned ? 'warn' : 'ok')}
            ${t.overdue !== null ? kpi(Lang.t('monitoringOverdue'), n(t.overdue), '', t.overdue ? 'bad' : 'ok') : ''}
            ${kpi(Lang.t('monitoringCreatedToday'), n(t.createdToday))}
            ${kpi(Lang.t('monitoringClosedToday'), n(t.closedToday))}
            ${kpi(Lang.t('monitoringFirstResponse'), duration(t.last30.avgFirstResponseSeconds), Lang.t('monitoringLast30'))}
            ${kpi(Lang.t('monitoringResolution'), duration(t.last30.avgResolutionSeconds), Lang.t('monitoringLast30'))}
            ${sla !== null ? kpi(Lang.t('monitoringSlaMet'), `${sla} %`, Lang.t('monitoringLast30'), sla >= 90 ? 'ok' : sla >= 70 ? 'warn' : 'bad') : ''}
        </section>
        <div class="mon-grid">
            <section class="mon-panel is-span-4"><h2>${esc(Lang.t('monitoringByStatus'))}</h2>${bars(t.byStatus, { labelOf: row => Lang.status(row.key), toneOf: row => STATUS_TONE[row.key] || (row.key.startsWith('Warten') ? 'wait' : '') })}</section>
            <section class="mon-panel is-span-8 mon-trend"><h2>${esc(Lang.t('monitoringTrend'))}</h2>${chart(t.daily)}</section>
            <section class="mon-panel is-third"><h2>${esc(Lang.t('monitoringByPriority'))}</h2>${bars(t.byPriority, { labelOf: row => Lang.prio(row.key) })}</section>
            <section class="mon-panel is-third"><h2>${esc(Lang.t('monitoringByCategory'))}</h2>${bars(t.byCategory, { labelOf: row => row.key || Lang.t('monitoringNoCategory') })}</section>
            <section class="mon-panel is-third"><h2>${esc(Lang.t('monitoringByGroup'))}</h2>${bars(t.byGroup, { labelOf: row => row.key || Lang.t('monitoringNoGroup') })}</section>
            <section class="mon-panel ${rowClass}"><h2>${esc(Lang.t('monitoringAge'))}</h2>${bars([
                { key: Lang.t('monitoringAgeDay'), count: t.age.day }, { key: Lang.t('monitoringAgeWeek'), count: t.age.week },
                { key: Lang.t('monitoringAgeMonth'), count: t.age.month }, { key: Lang.t('monitoringAgeOlder'), count: t.age.older }])}
                <p class="hint">${esc(Lang.format('monitoringOldest', { age: duration(t.oldestOpenSeconds) }))}</p></section>
            <section class="mon-panel ${rowClass}"><h2>${esc(Lang.t('monitoringLast30Title'))}</h2><dl class="mon-facts">
                <div><dt>${esc(Lang.t('monitoringCreated'))}</dt><dd>${n(t.last30.created)}</dd></div>
                <div><dt>${esc(Lang.t('monitoringClosed'))}</dt><dd>${n(t.last30.closed)}</dd></div>
                ${s.satisfaction ? `<div><dt>${esc(Lang.t('monitoringSatisfaction'))}</dt><dd>${Utils.esc(s.satisfaction.average === null ? '–' : `${String(s.satisfaction.average).replace('.', Lang.current === 'en' ? '.' : ',')} / 5`)}</dd></div>` : ''}
                ${s.devices ? `<div><dt>${esc(Lang.t('monitoringDevicesMaintenance'))}</dt><dd>${n(s.devices.maintenance)}</dd></div>
                    <div><dt>${esc(Lang.t('monitoringDevicesDefective'))}</dt><dd>${n(s.devices.defective)}</dd></div>
                    <div><dt>${esc(Lang.t('monitoringDevicesOverdue'))}</dt><dd>${n(s.devices.maintenanceOverdue)}</dd></div>` : ''}</dl></section>
            ${s.staff ? `<section class="mon-panel ${rowClass}"><h2>${esc(Lang.t('monitoringByStaff'))}</h2>${bars(s.staff)}</section>` : ''}
            ${s.system ? `<section class="mon-panel ${rowClass}"><h2>${esc(Lang.t('monitoringSystem'))}</h2><dl class="mon-facts">
                <div><dt>${esc(Lang.t('monitoringUptime'))}</dt><dd>${esc(duration(s.system.uptimeSeconds))}</dd></div>
                <div><dt>${esc(Lang.t('monitoringMailQueued'))}</dt><dd>${n(s.system.mailQueued)}</dd></div>
                <div><dt>${esc(Lang.t('monitoringMailFailed'))}</dt><dd>${n(s.system.mailFailed)}</dd></div>
                <div><dt>${esc(Lang.t('monitoringJobFailures'))}</dt><dd>${n(s.system.jobFailures24h)}</dd></div>
                <div><dt>${esc(Lang.t('monitoringWebhooks'))}</dt><dd>${n(s.system.webhooksActive)}${s.system.webhooksFailing ? ` <small class="hint">(${esc(Lang.format('monitoringWebhooksFailing', { count: s.system.webhooksFailing }))})</small>` : ''}</dd></div>
            </dl></section>` : ''}
        </div>`;
    // Balkenbreiten per CSSOM (die Inhaltsrichtlinie verbietet style-Attribute im Markup).
    q('#mon-root').querySelectorAll('.mon-bar-fill').forEach(el => { el.style.width = `${Math.max(Number(el.dataset.width) || 0, 0)}%`; });
    if (window.lucide) lucide.createIcons();
}

function renderError(result) {
    const text = result.error === 'module_disabled' ? 'monitoringDisabled' : result.status === 401 && key ? 'monitoringKeyInvalid' : result.status === 403 ? 'monitoringNoPermission' : 'monitoringLoadFailed';
    q('#mon-root').innerHTML = `<section class="card asset-card mon-error">${Icon('circle-alert', 20)} <strong>${esc(Lang.t(text))}</strong></section>`;
    if (window.lucide) lucide.createIcons();
}

async function refresh() {
    clearTimeout(timer);
    const result = await load();
    if (result.ok) { lastOk = Date.now(); refreshSeconds = Number(result.data.display?.refreshSeconds) || 60; render(result.data); }
    else if (!lastOk) renderError(result);
    else q('#mon-live')?.classList.add('is-stale');
    timer = setTimeout(refresh, refreshSeconds * 1000);
}

document.addEventListener('DOMContentLoaded', async () => {
    await Lang.init();
    portalSettings = await Store.getSettings();
    Settings.apply(portalSettings);
    document.body.classList.add('mon-body');
    if (key) {
        document.body.classList.add('mon-public');
    } else {
        const user = await Store.currentUser();
        if (!user) { location.href = '/login'; return; }
        if (user.role === 'user') { location.href = 'dashboard.html'; return; }
    }
    q('#mon-refresh').onclick = () => { UI.toast(Lang.t('monitoringRefreshing')); refresh(); };
    if (q('#stars')) UI.starfield();
    await refresh();
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastOk > refreshSeconds * 1000) refresh(); });
});
