/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Uebersicht, Berichte und Aktivitaetsprotokoll der Asset-Verwaltung. Diagramme sind schlichte SVG-Balken
// (keine Inline-Styles wegen der Content-Security-Policy).
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { A, Api, categoryName, conditionLabel, csvCell, daysUntil, download, emptyState, esc, fileStamp, fmtDateTime, fmtDay, fmtMoney, fmtNumber,
    head, icons, label, pathOf, statusLabel, statusOf } from './core.js';
import { actionLabel, historyDetail, openDeviceEditor } from './device-detail.js';
import { dueBadge } from './maintenance.js';

const kpi = (labelText, value, href, tone = '') => `<a class="asset-kpi${tone ? ` is-${tone}` : ''}" href="${esc(href)}"><span>${esc(labelText)}</span><strong>${esc(value)}</strong></a>`;

// Horizontale Balken: Breite als SVG-Attribut, Beschriftung daneben.
function bars(rows, { money = false, link = null, tone = null } = {}) {
    if (!rows.length) return emptyState('chart-no-axes-column', Lang.t('assetNoData'));
    const max = Math.max(...rows.map(row => row.value), 1);
    return `<ul class="asset-bars">${rows.map(row => {
        const width = Math.max(0.5, (row.value / max) * 100);
        const text = esc(row.label || Lang.t('assetNotSet'));
        return `<li><span class="asset-bar-label">${link && row.key !== null && row.key !== undefined ? `<a href="${esc(link(row.key))}">${text}</a>` : text}</span>
            <svg class="asset-bar" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect width="${width.toFixed(2)}" height="10" class="tone-fill-${esc(tone ? tone(row) : 'info')}"></rect></svg>
            <span class="asset-bar-value">${esc(money ? fmtMoney(row.value) : fmtNumber(row.value))}${row.extra ? ` <small class="hint">${esc(row.extra)}</small>` : ''}</span></li>`;
    }).join('')}</ul>`;
}

export async function renderOverview(root) {
    const [summary, due, contracts, activity] = await Promise.all([
        Api.summary(), Api.maintenanceDue(30), Api.contracts({}), Api.activity({ type: 'device' })
    ]);
    if (!summary.ok) { root.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const s = summary.data;
    const plans = due.ok ? (due.data.plans || []).slice(0, 8) : [];
    const ending = (contracts.ok ? contracts.data.contracts || [] : [])
        .filter(c => !c.archived && c.ends_on && daysUntil(c.ends_on) >= 0 && daysUntil(c.ends_on) <= 90).slice(0, 6);
    const recent = activity.ok ? (activity.data.entries || []).slice(0, 8) : [];
    const statusRows = s.by_status.map(row => ({ key: row.key, label: statusLabel(row.key), value: row.count })).sort((a, b) => b.value - a.value);
    const categoryRows = s.by_category.map(row => ({ key: row.key, label: categoryName(row.key), value: row.count })).sort((a, b) => b.value - a.value).slice(0, 8);
    const totalValue = s.by_status.reduce((sum, row) => sum + row.value, 0);
    root.innerHTML = `
        ${head(Lang.t('assetNavOverview'), Lang.t('assetOverviewHint'), A.can.edit ? `<button type="button" class="btn-primary" id="ov-new">${Icon('plus', 15)}<span>${esc(Lang.t('newDevice'))}</span></button>` : '')}
        <div class="asset-kpis">
            ${kpi(Lang.t('assetKpiDevices'), fmtNumber(s.total), '#devices')}
            ${kpi(Lang.t('assetKpiUnassigned'), fmtNumber(s.unassigned), '#devices?user=none')}
            ${kpi(Lang.t('assetKpiWarrantyExpiring'), fmtNumber(s.warranty_expiring), '#devices?warranty=expiring', s.warranty_expiring ? 'warn' : '')}
            ${kpi(Lang.t('assetKpiMaintenanceOverdue'), fmtNumber(s.maintenance_overdue), '#maintenance', s.maintenance_overdue ? 'bad' : '')}
            ${kpi(Lang.t('assetKpiOpenAudits'), fmtNumber(s.open_audits), '#audits')}
            ${kpi(Lang.t('assetKpiValue'), fmtMoney(totalValue, s.currency), '#reports')}
        </div>
        <div class="asset-grid-2">
            <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetByStatus'))}</h2>
                ${bars(statusRows, { link: key => `#devices?status=${encodeURIComponent(key)}`, tone: row => statusOf(row.key)?.tone || 'neutral' })}</section>
            <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetByCategory'))}</h2>
                ${bars(categoryRows, { link: key => `#devices?category=${encodeURIComponent(key)}` })}</section>
            <section class="card asset-card"><div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetDueSoon'))}</h2><a href="#maintenance" class="hint">${esc(Lang.t('assetShowAll'))}</a></div>
                ${plans.length ? `<ul class="asset-link-list">${plans.map(plan => `<li><a href="#device/${esc(plan.device_id)}"><span class="asset-mono">${esc(plan.inventory_number)}</span> ${esc(plan.title)}</a>${dueBadge(plan.next_due, plan.reminder_days)}</li>`).join('')}</ul>`
                    : emptyState('calendar-check', Lang.t('assetNothingDue'))}</section>
            <section class="card asset-card"><div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetContractsEnding'))}</h2><a href="#contracts" class="hint">${esc(Lang.t('assetShowAll'))}</a></div>
                ${ending.length ? `<ul class="asset-link-list">${ending.map(c => `<li><span>${esc(c.title)}${c.supplier ? ` · ${esc(c.supplier)}` : ''}</span><span class="hint">${esc(fmtDay(c.ends_on))}</span></li>`).join('')}</ul>`
                    : emptyState('file-signature', Lang.t('assetNoContractsEnding'))}</section>
            <section class="card asset-card asset-span-2"><div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetRecentActivity'))}</h2><a href="#activity" class="hint">${esc(Lang.t('assetShowAll'))}</a></div>
                ${recent.length ? `<ul class="asset-link-list">${recent.map(entry => `<li><span>${esc(actionLabel(entry.action))}${entry.target_label ? ` · <a href="#device/${esc(entry.target_id)}">${esc(entry.target_label)}</a>` : ''}</span>
                    <span class="hint">${esc(entry.actor)} · ${esc(fmtDateTime(entry.created_at))}</span></li>`).join('')}</ul>` : emptyState('history', Lang.t('assetNoHistory'))}</section>
        </div>`;
    root.querySelector('#ov-new')?.addEventListener('click', () => openDeviceEditor(null, data => { if (data?.id) location.hash = `device/${data.id}`; }));
}

// --- Berichte -------------------------------------------------------------------------------------------------
const REPORTS = ['status', 'category', 'location', 'org_unit', 'cost_center', 'condition', 'maintenance', 'contracts'];
let currentReport = 'status';

export async function renderReports(root) {
    const [summary, contracts] = await Promise.all([Api.summary(), currentReport === 'contracts' ? Api.contracts({}) : Promise.resolve(null)]);
    if (!summary.ok) { root.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const s = summary.data;
    const grouped = (list, name, link) => list.map(row => ({ key: row.key, label: name(row.key), value: row.count, amount: row.value, link })).sort((a, b) => b.value - a.value);
    let rows = [];
    let money = false;
    let columns = [Lang.t('assetReportGroup'), Lang.t('assetDevicesCount'), Lang.t('assetPurchaseValue')];
    if (currentReport === 'status') rows = grouped(s.by_status, statusLabel, key => `#devices?status=${encodeURIComponent(key)}`);
    if (currentReport === 'category') rows = grouped(s.by_category, categoryName, key => `#devices?category=${encodeURIComponent(key)}`);
    if (currentReport === 'location') rows = grouped(s.by_location, key => (key ? pathOf(A.locations, key) : ''), key => `#devices?location=${encodeURIComponent(key)}`);
    if (currentReport === 'org_unit') rows = grouped(s.by_org_unit, key => (key ? pathOf(A.orgUnits, key) : ''), key => `#devices?org=${encodeURIComponent(key)}`);
    if (currentReport === 'cost_center') rows = grouped(s.by_cost_center, key => key || '', key => `#devices?q=${encodeURIComponent(key)}`);
    if (currentReport === 'condition') rows = grouped(s.by_condition, conditionLabel, key => `#devices?condition=${encodeURIComponent(key)}`);
    if (currentReport === 'maintenance') {
        money = true;
        columns = [Lang.t('assetMonth'), Lang.t('assetMaintCount'), Lang.t('assetCost')];
        rows = s.maintenance_costs.map(row => ({ key: null, label: row.month, value: row.cost, amount: row.cost, count: row.count, extra: Lang.format('assetMaintCountShort', { count: row.count }) }));
    }
    if (currentReport === 'contracts') {
        money = true;
        columns = [Lang.t('assetContractKind'), Lang.t('assetContractsCount'), Lang.t('assetYearlyCost')];
        const active = (contracts?.ok ? contracts.data.contracts || [] : []).filter(c => !c.archived && (!c.ends_on || daysUntil(c.ends_on) >= 0) && c.currency === s.currency);
        const byKind = new Map();
        active.forEach(c => { const entry = byKind.get(c.kind) || { count: 0, cost: 0 }; entry.count += 1; entry.cost += Number(c.yearly_cost) || 0; byKind.set(c.kind, entry); });
        rows = [...byKind].map(([kind, entry]) => ({ key: null, label: label('assetContractKind_', kind), value: entry.cost, amount: entry.cost, count: entry.count, extra: Lang.format('assetContractsCountShort', { count: entry.count }) }))
            .sort((a, b) => b.value - a.value);
    }
    const byCategoryCost = currentReport === 'maintenance'
        ? s.maintenance_by_category.map(row => ({ key: row.key, label: categoryName(row.key), value: row.cost })).sort((a, b) => b.value - a.value) : [];
    const total = rows.reduce((sum, row) => sum + (money ? row.value : row.amount), 0);
    root.innerHTML = `
        ${head(Lang.t('assetNavReports'), Lang.t('assetReportsHint'), `<button type="button" class="btn-secondary" id="rp-csv"${rows.length ? '' : ' disabled'}>${Icon('download', 15)}<span>CSV</span></button>`)}
        <div class="asset-tabs" role="tablist">${REPORTS.map(key => `<button type="button" role="tab" class="asset-tab${key === currentReport ? ' is-active' : ''}" data-report="${key}" aria-selected="${key === currentReport}">${esc(Lang.t(`assetReport_${key}`))}</button>`).join('')}</div>
        <div class="asset-grid-2">
            <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t(`assetReport_${currentReport}`))}</h2>
                ${bars(rows.map(row => ({ ...row })), { money, link: rows[0]?.link || null })}</section>
            <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetTable'))}</h2>
                ${rows.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>${columns.map((c, i) => `<th${i ? ' class="num"' : ''}>${esc(c)}</th>`).join('')}</tr></thead>
                <tbody>${rows.map(row => `<tr><td>${esc(row.label || Lang.t('assetNotSet'))}</td><td class="num">${esc(fmtNumber(money ? row.count : row.value))}</td><td class="num">${esc(fmtMoney(money ? row.value : row.amount, s.currency))}</td></tr>`).join('')}</tbody>
                <tfoot><tr><th>${esc(Lang.t('assetTotal'))}</th><th class="num">${esc(fmtNumber(rows.reduce((sum, row) => sum + (money ? row.count : row.value), 0)))}</th><th class="num">${esc(fmtMoney(total, s.currency))}</th></tr></tfoot></table></div>`
                    : emptyState('chart-no-axes-column', Lang.t('assetNoData'))}
                ${currentReport === 'contracts' ? `<p class="hint">${esc(Lang.format('assetContractsCurrencyHint', { currency: s.currency }))}</p>` : ''}</section>
            ${currentReport === 'maintenance' ? `<section class="card asset-card asset-span-2"><h2 class="asset-card-title">${esc(Lang.t('assetMaintByCategory'))}</h2>${bars(byCategoryCost, { money: true })}</section>` : ''}
        </div>`;
    root.querySelectorAll('[data-report]').forEach(btn => btn.onclick = () => { currentReport = btn.dataset.report; renderReports(root).then(icons); });
    root.querySelector('#rp-csv').onclick = () => {
        const lines = [columns, ...rows.map(row => [row.label || Lang.t('assetNotSet'), money ? row.count : row.value, (money ? row.value : row.amount).toFixed(2)])];
        download(`bericht-${currentReport}-${fileStamp()}.csv`, new Blob(['\ufeff' + lines.map(line => line.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    };
}

// --- Aktivitaetsprotokoll ---------------------------------------------------------------------------------------
const ACTIVITY_TYPES = ['', 'device', 'devices', 'asset_category', 'location', 'org_unit', 'inventory_audit', 'contract', 'label_template'];
const activityView = { type: '', entries: [], offset: 0, more: false };

export async function renderActivity(root, append = false) {
    if (!append) { activityView.entries = []; activityView.offset = 0; }
    const result = await Api.activity({ type: activityView.type, offset: activityView.offset });
    if (!result.ok) { root.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    activityView.entries.push(...(result.data.entries || []));
    activityView.more = !!result.data.more;
    activityView.offset = activityView.entries.length;
    const target = entry => {
        if (entry.target_type === 'device' && entry.target_id) return `<a href="#device/${esc(entry.target_id)}">${esc(entry.target_label || Lang.t('device'))}</a>`;
        if (entry.target_type === 'inventory_audit' && entry.target_id) return `<a href="#audit/${esc(entry.target_id)}">${esc(entry.detail?.title || Lang.t('assetAudit'))}</a>`;
        if (entry.target_type === 'label_template' && entry.target_id) return `<a href="#label/${esc(entry.target_id)}">${esc(entry.detail?.name || Lang.t('assetTemplate'))}</a>`;
        return esc(entry.detail?.title || entry.detail?.name || '');
    };
    root.innerHTML = `
        ${head(Lang.t('assetNavActivity'), Lang.t('assetActivityHint'))}
        <section class="card asset-card">
            <div class="asset-filters"><select id="ac-type" aria-label="${esc(Lang.t('assetActivityType'))}">${ACTIVITY_TYPES.map(type => `<option value="${type}"${type === activityView.type ? ' selected' : ''}>${esc(type ? Lang.t(`assetTarget_${type}`) : Lang.t('assetAllEntries'))}</option>`).join('')}</select></div>
            ${activityView.entries.length ? `<ol class="asset-timeline">${activityView.entries.map(entry => `
                <li><div class="asset-timeline-head"><strong>${esc(actionLabel(entry.action))}</strong> ${target(entry)}<span class="hint">${esc(entry.actor)} · ${esc(fmtDateTime(entry.created_at))}</span></div>
                ${historyDetail(Object.fromEntries(Object.entries(entry.detail || {}).filter(([key]) => !['title', 'name'].includes(key))), [], entry.action)}</li>`).join('')}</ol>
                ${activityView.more ? `<button type="button" class="btn-secondary" id="ac-more">${esc(Lang.t('assetLoadMore'))}</button>` : ''}`
                : emptyState('history', Lang.t('assetNoHistory'))}
        </section>`;
    root.querySelector('#ac-type').onchange = event => { activityView.type = event.target.value; renderActivity(root).then(icons); };
    root.querySelector('#ac-more')?.addEventListener('click', () => renderActivity(root, true).then(icons));
}
