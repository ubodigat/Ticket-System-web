/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Wartung und Pruefungen: faellige Termine, erfasste Massnahmen, Plaene und Nachweise je Geraet.
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, adminOptions, confirmAction, csvCell, daysUntil, dialog, download, emptyState, enumOptions, esc, fail, fileStamp, fmtDay, fmtMoney,
    filterRows, head, icons, label, noMatches, num, searchBox, todayIso, userName, val } from './core.js';

export const MAINTENANCE_KINDS = ['maintenance', 'inspection', 'calibration', 'cleaning', 'update', 'other'];
export const MAINTENANCE_RESULTS = ['done', 'passed', 'failed', 'partial'];
const kindLabel = kind => label('assetMaintKind_', kind);
const resultLabel = result => label('assetMaintResult_', result);
const resultTone = result => ({ passed: 'ok', done: 'ok', failed: 'bad', partial: 'warn' })[result] || 'neutral';

// Faelligkeit als farbige Marke: ueberfaellig, bald faellig, geplant.
export function dueBadge(iso, warnDays = 14) {
    const days = daysUntil(iso);
    if (days === null) return '';
    if (days < 0) return `<span class="asset-status tone-bad">${esc(Lang.format('assetOverdueDays', { days: -days }))}</span>`;
    if (days === 0) return `<span class="asset-status tone-warn">${esc(Lang.t('assetDueToday'))}</span>`;
    return `<span class="asset-status tone-${days <= warnDays ? 'warn' : 'neutral'}">${esc(Lang.format('assetDueInDays', { days }))}</span>`;
}

const checklistFromText = text => String(text || '').split('\n').map(line => line.trim()).filter(Boolean).slice(0, 50).map(line => ({ label: line.slice(0, 200) }));

export function openPlanEditor(device, plan, done) {
    const creating = !plan?.id;
    const p = plan || { kind: 'inspection', interval_months: 12, next_due: todayIso(), reminder_days: 14, active: true, checklist: [] };
    const modal = dialog({
        id: 'asset-plan-dialog', icon: 'calendar-clock', size: 'md', title: Lang.t(creating ? 'assetNewPlan' : 'assetEditPlan'),
        body: `<form class="asset-form" id="mp-form" novalidate>
            <p class="hint">${esc(`${device.inventory_number} · ${device.name}`)}</p>
            <div class="form-grid">
                <div class="field"><label for="mp-kind">${esc(Lang.t('assetMaintKind'))}</label><select id="mp-kind">${enumOptions(MAINTENANCE_KINDS, 'assetMaintKind_', p.kind)}</select></div>
                <div class="field"><label for="mp-title">${esc(Lang.t('assetTitle'))} *</label><input type="text" id="mp-title" maxlength="160" value="${esc(p.title || '')}" placeholder="${esc(Lang.t('assetPlanTitlePlaceholder'))}"></div>
                <div class="field"><label for="mp-interval">${esc(Lang.t('assetIntervalMonths'))} *</label><input type="number" id="mp-interval" min="1" max="240" step="1" value="${esc(p.interval_months)}"></div>
                <div class="field"><label for="mp-next">${esc(Lang.t('assetNextDue'))} *</label><input type="date" id="mp-next" value="${esc(p.next_due || '')}"></div>
                <div class="field"><label for="mp-user">${esc(Lang.t('assetResponsible'))}</label><select id="mp-user">${adminOptions(p.responsible_user_id || '', Lang.t('assetResponsibleAny'))}</select></div>
                <div class="field"><label for="mp-remind">${esc(Lang.t('assetReminderDays'))}</label><input type="number" id="mp-remind" min="0" max="365" step="1" value="${esc(p.reminder_days ?? 14)}"></div>
            </div>
            <div class="field"><label for="mp-checklist">${esc(Lang.t('assetChecklist'))}</label><textarea id="mp-checklist" rows="5" maxlength="10000" placeholder="${esc(Lang.t('assetChecklistPlaceholder'))}">${esc((p.checklist || []).map(item => item.label).join('\n'))}</textarea>
                <small class="hint">${esc(Lang.t('assetChecklistHint'))}</small></div>
            <label class="check-row compact"><input type="checkbox" id="mp-active"${p.active ? ' checked' : ''}><span>${esc(Lang.t('assetPlanActive'))}</span></label>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div>
        </form>`
    });
    const form = modal.querySelector('#mp-form');
    form.onsubmit = async event => {
        event.preventDefault();
        const body = {
            kind: form.querySelector('#mp-kind').value, title: val(form, '#mp-title'), interval_months: num(form, '#mp-interval'),
            next_due: val(form, '#mp-next'), responsible_user_id: val(form, '#mp-user'), reminder_days: num(form, '#mp-remind') ?? 0,
            checklist: checklistFromText(form.querySelector('#mp-checklist').value), active: form.querySelector('#mp-active').checked
        };
        if (!body.title || !body.next_due || !Number.isInteger(body.interval_months) || body.interval_months < 1) return UI.toast(Lang.t('fillFields'));
        const result = creating ? await Api.createPlan(device.id, body) : await Api.updatePlan(plan.id, body);
        if (!result.ok) return fail(result);
        modal.remove();
        UI.toast(Lang.t('assetSaved'));
        done?.();
    };
}

// Massnahme erfassen; mit Plan wird dessen Checkliste abgefragt und der naechste Termin fortgeschrieben.
export async function openRecordEditor(device, plan, done) {
    let plans = plan ? [plan] : [];
    if (!plan) { const r = await Api.deviceMaintenance(device.id); if (r.ok) plans = (r.data.plans || []).filter(item => item.active); }
    const modal = dialog({
        id: 'asset-record-dialog', icon: 'wrench', size: 'md', title: Lang.t('assetRecordMaintenance'),
        body: `<form class="asset-form" id="mr-form" novalidate>
            <p class="hint">${esc(`${device.inventory_number} · ${device.name}`)}</p>
            <div class="form-grid">
                <div class="field"><label for="mr-plan">${esc(Lang.t('assetPlan'))}</label><select id="mr-plan"><option value="">${esc(Lang.t('assetNoPlan'))}</option>
                    ${plans.map(item => `<option value="${esc(item.id)}"${item.id === plan?.id ? ' selected' : ''}>${esc(item.title)}</option>`).join('')}</select></div>
                <div class="field"><label for="mr-kind">${esc(Lang.t('assetMaintKind'))}</label><select id="mr-kind">${enumOptions(MAINTENANCE_KINDS, 'assetMaintKind_', plan?.kind || 'maintenance')}</select></div>
                <div class="field"><label for="mr-title">${esc(Lang.t('assetTitle'))} *</label><input type="text" id="mr-title" maxlength="160" value="${esc(plan?.title || '')}"></div>
                <div class="field"><label for="mr-date">${esc(Lang.t('assetPerformedOn'))} *</label><input type="date" id="mr-date" value="${esc(todayIso())}"></div>
                <div class="field"><label for="mr-result">${esc(Lang.t('assetMaintResult'))}</label><select id="mr-result">${enumOptions(MAINTENANCE_RESULTS, 'assetMaintResult_', 'passed')}</select></div>
                <div class="field"><label for="mr-cost">${esc(Lang.t('assetCost'))} (${esc(A.config.currency)})</label><input type="number" id="mr-cost" min="0" step="0.01"></div>
                <div class="field"><label for="mr-by">${esc(Lang.t('assetPerformedBy'))}</label><input type="text" id="mr-by" maxlength="160" placeholder="${esc(Lang.t('assetPerformedByPlaceholder'))}"></div>
                <div class="field"><label for="mr-ticket">${esc(Lang.t('assetTicketId'))}</label><input type="text" id="mr-ticket" maxlength="36" placeholder="${esc(Lang.t('assetOptional'))}"></div>
            </div>
            <div id="mr-checklist"></div>
            <div class="field"><label for="mr-notes">${esc(Lang.t('notes'))}</label><textarea id="mr-notes" rows="3" maxlength="5000"></textarea></div>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div>
        </form>`
    });
    const form = modal.querySelector('#mr-form');
    const renderChecklist = () => {
        const chosen = plans.find(item => item.id === form.querySelector('#mr-plan').value);
        const items = chosen?.checklist || [];
        if (chosen) { form.querySelector('#mr-kind').value = chosen.kind; if (!form.querySelector('#mr-title').value) form.querySelector('#mr-title').value = chosen.title; }
        form.querySelector('#mr-checklist').innerHTML = items.length ? `<h3 class="asset-form-title">${esc(Lang.t('assetChecklist'))}</h3><ul class="asset-checklist">${items.map((item, index) => `
            <li><span>${esc(item.label)}</span><select data-check="${index}" aria-label="${esc(item.label)}">
                <option value="ok">${esc(Lang.t('assetCheckOk'))}</option><option value="fail">${esc(Lang.t('assetCheckFail'))}</option><option value="na">${esc(Lang.t('assetCheckNa'))}</option></select></li>`).join('')}</ul>` : '';
        form.querySelectorAll('[data-check]').forEach(select => select.onchange = () => {
            const values = [...form.querySelectorAll('[data-check]')].map(s => s.value);
            form.querySelector('#mr-result').value = values.includes('fail') ? 'failed' : 'passed';
        });
    };
    form.querySelector('#mr-plan').onchange = renderChecklist;
    renderChecklist();
    form.onsubmit = async event => {
        event.preventDefault();
        const chosen = plans.find(item => item.id === form.querySelector('#mr-plan').value);
        const cost = num(form, '#mr-cost');
        const body = {
            plan_id: chosen?.id || null, kind: form.querySelector('#mr-kind').value, title: val(form, '#mr-title'), performed_on: val(form, '#mr-date'),
            result: form.querySelector('#mr-result').value, cost: Number.isNaN(cost) ? null : cost, performed_by: val(form, '#mr-by'),
            ticket_id: val(form, '#mr-ticket'), notes: val(form, '#mr-notes'),
            checklist: (chosen?.checklist || []).map((item, index) => {
                const value = form.querySelector(`[data-check="${index}"]`)?.value;
                return { label: item.label, ok: value === 'ok' ? true : value === 'fail' ? false : null };
            })
        };
        if (!body.title || !body.performed_on) return UI.toast(Lang.t('fillFields'));
        const result = await Api.createRecord(device.id, body);
        if (!result.ok) return fail(result);
        modal.remove();
        UI.toast(result.data.next_due ? Lang.format('assetRecordSavedNext', { date: fmtDay(result.data.next_due) }) : Lang.t('assetSaved'));
        done?.();
    };
}

const checklistSummary = list => {
    if (!list?.length) return '';
    return `<ul class="asset-checklist is-readonly">${list.map(item => `<li><span>${esc(item.label)}</span><span class="asset-status tone-${item.ok === true ? 'ok' : item.ok === false ? 'bad' : 'neutral'}">${esc(Lang.t(item.ok === true ? 'assetCheckOk' : item.ok === false ? 'assetCheckFail' : 'assetCheckNa'))}</span></li>`).join('')}</ul>`;
};

export async function renderDeviceMaintenance(pane, device) {
    const result = await Api.deviceMaintenance(device.id);
    if (!result.ok) { pane.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const { plans = [], records = [] } = result.data;
    const can = !!A.can.maintenance;
    const total = records.reduce((sum, record) => sum + (Number(record.cost) || 0), 0);
    pane.innerHTML = `
        <section class="card asset-card">
            <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetPlans'))}</h2>
                ${can ? `<button type="button" class="btn-secondary btn-sm" id="dm-plan-new">${Icon('plus', 14)}<span>${esc(Lang.t('assetNewPlan'))}</span></button>` : ''}</div>
            ${plans.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>
                <th>${esc(Lang.t('assetTitle'))}</th><th>${esc(Lang.t('assetMaintKind'))}</th><th>${esc(Lang.t('assetInterval'))}</th><th>${esc(Lang.t('assetLastDone'))}</th><th>${esc(Lang.t('assetNextDue'))}</th><th>${esc(Lang.t('assetResponsible'))}</th><th></th></tr></thead>
                <tbody>${plans.map(plan => `<tr data-plan="${esc(plan.id)}"${plan.active ? '' : ' class="is-muted"'}>
                    <td>${esc(plan.title)}${plan.active ? '' : ` <span class="asset-tag is-muted">${esc(Lang.t('assetInactive'))}</span>`}</td><td>${esc(kindLabel(plan.kind))}</td>
                    <td>${esc(Lang.format('assetEveryMonths', { months: plan.interval_months }))}</td><td>${esc(fmtDay(plan.last_done) || '–')}</td>
                    <td>${esc(fmtDay(plan.next_due))} ${plan.active ? dueBadge(plan.next_due, plan.reminder_days) : ''}</td><td>${esc(userName(plan.responsible_user_id) || '–')}</td>
                    <td class="asset-row-actions">${can ? `<button type="button" class="btn-secondary btn-sm" data-record>${Icon('check', 14)}<span>${esc(Lang.t('assetRecord'))}</span></button>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-edit title="${esc(Lang.t('edit'))}" aria-label="${esc(Lang.t('edit'))}">${Icon('pencil', 14)}</button>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
                : emptyState('calendar-clock', Lang.t('assetNoPlans'))}
        </section>
        <section class="card asset-card">
            <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetRecords'))}</h2>
                ${can ? `<button type="button" class="btn-secondary btn-sm" id="dm-record-new">${Icon('wrench', 14)}<span>${esc(Lang.t('assetRecordMaintenance'))}</span></button>` : ''}</div>
            ${records.length ? `<p class="hint">${esc(Lang.format('assetMaintTotalCost', { amount: fmtMoney(total) }))}</p><ol class="asset-timeline">${records.map(record => `
                <li data-record-id="${esc(record.id)}"><div class="asset-timeline-head"><strong>${esc(record.title)}</strong>
                    <span class="asset-status tone-${resultTone(record.result)}">${esc(resultLabel(record.result))}</span>
                    <span class="hint">${esc(fmtDay(record.performed_on))} · ${esc(kindLabel(record.kind))}${record.performed_by ? ` · ${esc(record.performed_by)}` : ''}${record.cost !== null && record.cost !== undefined ? ` · ${esc(fmtMoney(record.cost))}` : ''}</span>
                    ${can ? `<button type="button" class="btn-ghost btn-icon btn-sm" data-record-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button>` : ''}</div>
                    ${checklistSummary(record.checklist)}
                    ${record.notes ? `<p class="asset-pre">${esc(record.notes)}</p>` : ''}
                    ${record.ticket_id ? `<a href="admin.html?ticket=${encodeURIComponent(record.ticket_id)}">${esc(Lang.t('assetOpenTicket'))}</a>` : ''}
                    <small class="hint">${esc(Lang.format('assetRecordedBy', { name: record.created_by_username || '' }))}</small></li>`).join('')}</ol>`
                : emptyState('wrench', Lang.t('assetNoRecords'))}
        </section>`;
    const refresh = () => renderDeviceMaintenance(pane, device).then(icons);
    pane.querySelector('#dm-plan-new')?.addEventListener('click', () => openPlanEditor(device, null, refresh));
    pane.querySelector('#dm-record-new')?.addEventListener('click', () => openRecordEditor(device, null, refresh));
    pane.querySelectorAll('tr[data-plan]').forEach(row => {
        const plan = plans.find(item => item.id === row.dataset.plan);
        row.querySelector('[data-record]')?.addEventListener('click', () => openRecordEditor(device, plan, refresh));
        row.querySelector('[data-edit]')?.addEventListener('click', () => openPlanEditor(device, plan, refresh));
        row.querySelector('[data-delete]')?.addEventListener('click', async () => {
            if (!(await confirmAction(Lang.format('assetDeletePlanConfirm', { name: plan.title })))) return;
            const r = await Api.deletePlan(plan.id);
            if (!r.ok) return fail(r);
            refresh();
        });
    });
    pane.querySelectorAll('[data-record-delete]').forEach(btn => btn.addEventListener('click', async () => {
        if (!(await confirmAction(Lang.t('assetDeleteRecordConfirm')))) return;
        const r = await Api.deleteRecord(btn.closest('[data-record-id]').dataset.recordId);
        if (!r.ok) return fail(r);
        refresh();
    }));
}

// Seite "Wartung & Pruefungen": faellige Termine und erfasste Massnahmen eines Zeitraums.
const view = { days: 60, from: '', to: '' };
export async function renderMaintenance(root) {
    if (!view.from) { const start = new Date(Date.now() - 365 * 86_400_000); view.from = start.toISOString().slice(0, 10); view.to = todayIso(); }
    const [due, records] = await Promise.all([Api.maintenanceDue(view.days), Api.maintenanceRecords({ from: view.from, to: view.to })]);
    if (!due.ok) { root.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const plans = due.data.plans || [];
    const list = records.ok ? records.data.records || [] : [];
    const overdue = plans.filter(plan => daysUntil(plan.next_due) < 0).length;
    const total = list.reduce((sum, record) => sum + (Number(record.cost) || 0), 0);
    root.innerHTML = `
        ${head(Lang.t('assetNavMaintenance'), Lang.t('assetMaintenanceHint'))}
        <div class="asset-kpis">
            <div class="asset-kpi${overdue ? ' is-bad' : ''}"><span>${esc(Lang.t('assetOverdue'))}</span><strong>${overdue}</strong></div>
            <div class="asset-kpi"><span>${esc(Lang.format('assetDueWithin', { days: view.days }))}</span><strong>${plans.length - overdue}</strong></div>
            <div class="asset-kpi"><span>${esc(Lang.t('assetRecordsInPeriod'))}</span><strong>${list.length}</strong></div>
            <div class="asset-kpi"><span>${esc(Lang.t('assetCostsInPeriod'))}</span><strong>${esc(fmtMoney(total))}</strong></div>
        </div>
        <section class="card asset-card">
            <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetDueDates'))}</h2>
                <select id="mt-days" aria-label="${esc(Lang.t('assetPeriod'))}">${[14, 30, 60, 90, 180, 365].map(days => `<option value="${days}"${days === view.days ? ' selected' : ''}>${esc(Lang.format('assetNextDays', { days }))}</option>`).join('')}</select></div>
            ${plans.length > 1 ? `<div class="asset-filters">${searchBox('mt-due-q', Lang.t('assetMaintenanceSearch'))}</div>${noMatches()}` : ''}
            ${plans.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>
                <th>${esc(Lang.t('assetNextDue'))}</th><th>${esc(Lang.t('device'))}</th><th>${esc(Lang.t('assetTitle'))}</th><th>${esc(Lang.t('assetMaintKind'))}</th><th>${esc(Lang.t('assetResponsible'))}</th><th></th></tr></thead>
                <tbody>${plans.map(plan => `<tr data-plan="${esc(plan.id)}">
                    <td>${esc(fmtDay(plan.next_due))} ${dueBadge(plan.next_due, plan.reminder_days)}</td>
                    <td><a href="#device/${esc(plan.device_id)}"><span class="asset-mono">${esc(plan.inventory_number)}</span> ${esc(plan.device_name)}</a></td>
                    <td>${esc(plan.title)}</td><td>${esc(kindLabel(plan.kind))}</td><td>${esc(userName(plan.responsible_user_id) || '–')}</td>
                    <td class="asset-row-actions">${A.can.maintenance ? `<button type="button" class="btn-secondary btn-sm" data-record>${Icon('check', 14)}<span>${esc(Lang.t('assetRecord'))}</span></button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
                : emptyState('calendar-check', Lang.t('assetNothingDue'))}
        </section>
        <section class="card asset-card">
            <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetRecords'))}</h2>
                <div class="asset-inline"><label class="sr-only" for="mt-from">${esc(Lang.t('assetFrom'))}</label><input type="date" id="mt-from" value="${esc(view.from)}">
                <span>–</span><label class="sr-only" for="mt-to">${esc(Lang.t('assetTo'))}</label><input type="date" id="mt-to" value="${esc(view.to)}">
                <button type="button" class="btn-secondary btn-sm" id="mt-csv"${list.length ? '' : ' disabled'}>${Icon('download', 14)}<span>CSV</span></button></div></div>
            ${list.length > 1 ? `<div class="asset-filters">${searchBox('mt-rec-q', Lang.t('assetMaintenanceSearch'))}</div>${noMatches()}` : ''}
            ${list.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>
                <th>${esc(Lang.t('assetPerformedOn'))}</th><th>${esc(Lang.t('device'))}</th><th>${esc(Lang.t('assetTitle'))}</th><th>${esc(Lang.t('assetMaintResult'))}</th><th>${esc(Lang.t('assetPerformedBy'))}</th><th class="num">${esc(Lang.t('assetCost'))}</th></tr></thead>
                <tbody>${list.map(record => `<tr><td>${esc(fmtDay(record.performed_on))}</td>
                    <td><a href="#device/${esc(record.device_id)}"><span class="asset-mono">${esc(record.inventory_number)}</span> ${esc(record.device_name)}</a></td>
                    <td>${esc(record.title)} <span class="hint">${esc(kindLabel(record.kind))}</span></td>
                    <td><span class="asset-status tone-${resultTone(record.result)}">${esc(resultLabel(record.result))}</span></td>
                    <td>${esc(record.performed_by || record.created_by_username || '')}</td><td class="num">${esc(fmtMoney(record.cost))}</td></tr>`).join('')}</tbody></table></div>`
                : emptyState('wrench', Lang.t('assetNoRecords'))}
        </section>`;
    for (const input of [root.querySelector('#mt-due-q'), root.querySelector('#mt-rec-q')]) {
        const box = input?.closest('section');
        if (box) filterRows(input, () => box.querySelectorAll('tbody tr'), { empty: box.querySelector('.asset-no-matches') });
    }
    root.querySelector('#mt-days').onchange = event => { view.days = Number(event.target.value); renderMaintenance(root).then(icons); };
    const period = () => { view.from = root.querySelector('#mt-from').value || view.from; view.to = root.querySelector('#mt-to').value || view.to; renderMaintenance(root).then(icons); };
    root.querySelector('#mt-from').onchange = period;
    root.querySelector('#mt-to').onchange = period;
    root.querySelector('#mt-csv').onclick = () => {
        const headers = [Lang.t('assetPerformedOn'), Lang.t('inventoryNumber'), Lang.t('device'), Lang.t('assetTitle'), Lang.t('assetMaintKind'), Lang.t('assetMaintResult'), Lang.t('assetPerformedBy'), Lang.t('assetCost')];
        const rows = list.map(r => [r.performed_on, r.inventory_number, r.device_name, r.title, kindLabel(r.kind), resultLabel(r.result), r.performed_by || r.created_by_username || '', r.cost ?? '']);
        const csv = '\ufeff' + [headers, ...rows].map(row => row.map(csvCell).join(';')).join('\r\n');
        download(`wartung-${fileStamp()}.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    };
    root.querySelectorAll('tr[data-plan] [data-record]').forEach(btn => btn.addEventListener('click', () => {
        const plan = plans.find(item => item.id === btn.closest('tr').dataset.plan);
        openRecordEditor({ id: plan.device_id, name: plan.device_name, inventory_number: plan.inventory_number }, plan, () => renderMaintenance(root).then(icons));
    }));
}
