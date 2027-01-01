/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Vertraege und Lizenzen: Wartungs-, Leasing-, Miet-, Garantie- und Supportvertraege mit Laufzeit, Kuendigungsfrist
// und Kosten; jeder Vertrag kann beliebig vielen Geraeten zugeordnet werden.
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, confirmAction, csvCell, daysUntil, dialog, download, emptyState, enumOptions, esc, fail, fileStamp, fmtDay, fmtMoney, head, icons,
    label, num, statusBadge, val } from './core.js';

export const CONTRACT_KINDS = ['service', 'leasing', 'rental', 'warranty', 'support', 'license', 'other'];
export const COST_INTERVALS = ['once', 'monthly', 'quarterly', 'yearly'];
const kindLabel = kind => label('assetContractKind_', kind);
const intervalLabel = interval => label('assetCostInterval_', interval);

// Letzter Kuendigungstag = Ende minus Kuendigungsfrist.
const noticeDate = contract => {
    if (!contract.ends_on || contract.notice_days === null || contract.notice_days === undefined) return null;
    return new Date(Date.parse(`${contract.ends_on}T00:00:00Z`) - contract.notice_days * 86_400_000).toISOString().slice(0, 10);
};
function termBadge(contract) {
    if (contract.archived) return `<span class="asset-status tone-neutral">${esc(Lang.t('assetArchived'))}</span>`;
    const end = daysUntil(contract.ends_on);
    if (end !== null && end < 0) return `<span class="asset-status tone-neutral">${esc(Lang.t('assetContractEnded'))}</span>`;
    const notice = daysUntil(noticeDate(contract));
    if (notice !== null && notice >= 0 && notice <= 30) return `<span class="asset-status tone-warn">${esc(Lang.format('assetNoticeInDays', { days: notice }))}</span>`;
    if (end !== null && end <= 60) return `<span class="asset-status tone-warn">${esc(Lang.format('assetEndsInDays', { days: end }))}</span>`;
    return `<span class="asset-status tone-ok">${esc(Lang.t('assetContractActive'))}</span>`;
}

export async function openContractEditor(contractId, { presetDevice = null, done } = {}) {
    let contract = { kind: 'service', cost_interval: 'yearly', currency: A.config.currency };
    let linked = presetDevice ? [presetDevice] : [];
    if (contractId) {
        const r = await Api.contract(contractId);
        if (!r.ok) return fail(r);
        contract = r.data.contract;
        linked = r.data.devices || [];
    }
    const creating = !contractId;
    const modal = dialog({
        id: 'asset-contract-dialog', icon: 'file-signature', size: 'lg', title: Lang.t(creating ? 'assetNewContract' : 'assetEditContract'),
        body: `<form class="asset-form" id="ct-form" novalidate>
            <div class="form-grid">
                <div class="field"><label for="ct-kind">${esc(Lang.t('assetContractKind'))}</label><select id="ct-kind">${enumOptions(CONTRACT_KINDS, 'assetContractKind_', contract.kind)}</select></div>
                <div class="field"><label for="ct-title">${esc(Lang.t('assetTitle'))} *</label><input type="text" id="ct-title" maxlength="160" value="${esc(contract.title || '')}"></div>
                <div class="field"><label for="ct-number">${esc(Lang.t('assetContractNumber'))}</label><input type="text" id="ct-number" maxlength="128" value="${esc(contract.contract_number || '')}"></div>
                <div class="field"><label for="ct-supplier">${esc(Lang.t('assetSupplier'))}</label><input type="text" id="ct-supplier" maxlength="160" value="${esc(contract.supplier || '')}"></div>
                <div class="field"><label for="ct-start">${esc(Lang.t('assetStartsOn'))}</label><input type="date" id="ct-start" value="${esc(contract.starts_on || '')}"></div>
                <div class="field"><label for="ct-end">${esc(Lang.t('assetEndsOn'))}</label><input type="date" id="ct-end" value="${esc(contract.ends_on || '')}"></div>
                <div class="field"><label for="ct-notice">${esc(Lang.t('assetNoticeDays'))}</label><input type="number" id="ct-notice" min="0" max="3650" step="1" value="${esc(contract.notice_days ?? '')}"></div>
                <div class="field"><label for="ct-cost">${esc(Lang.t('assetCost'))}</label><input type="number" id="ct-cost" min="0" step="0.01" value="${esc(contract.cost ?? '')}"></div>
                <div class="field"><label for="ct-interval">${esc(Lang.t('assetCostInterval'))}</label><select id="ct-interval">${enumOptions(COST_INTERVALS, 'assetCostInterval_', contract.cost_interval)}</select></div>
                <div class="field"><label for="ct-currency">${esc(Lang.t('assetCurrency'))}</label><input type="text" id="ct-currency" maxlength="3" value="${esc(contract.currency || A.config.currency)}"></div>
            </div>
            <div class="field"><label for="ct-notes">${esc(Lang.t('notes'))}</label><textarea id="ct-notes" rows="3" maxlength="5000">${esc(contract.notes || '')}</textarea><small class="hint">${esc(Lang.t('assetNotesHint'))}</small></div>
            <h3 class="asset-form-title">${esc(Lang.t('assetLinkedDevices'))}</h3>
            <div class="asset-inline"><input type="text" id="ct-add" maxlength="128" placeholder="${esc(Lang.t('assetDeviceRefPlaceholder'))}" aria-label="${esc(Lang.t('assetAddDevice'))}">
                <button type="button" class="btn-secondary btn-sm" id="ct-add-btn">${Icon('plus', 14)}<span>${esc(Lang.t('assetAddDevice'))}</span></button></div>
            <ul class="asset-link-list" id="ct-devices"></ul>
            ${creating ? '' : `<label class="check-row compact"><input type="checkbox" id="ct-archived"${contract.archived ? ' checked' : ''}><span>${esc(Lang.t('assetArchiveContract'))}</span></label>`}
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div>
        </form>`
    });
    const form = modal.querySelector('#ct-form');
    const list = form.querySelector('#ct-devices');
    const renderLinked = () => {
        list.innerHTML = linked.length ? linked.map(device => `<li data-id="${esc(device.id)}"><span><span class="asset-mono">${esc(device.inventory_number)}</span> ${esc(device.name)}</span>
            <button type="button" class="btn-ghost btn-icon btn-sm" data-remove title="${esc(Lang.t('remove'))}" aria-label="${esc(Lang.t('remove'))}">${Icon('x', 14)}</button></li>`).join('')
            : `<li class="hint">${esc(Lang.t('assetNoLinkedDevices'))}</li>`;
        list.querySelectorAll('[data-remove]').forEach(btn => btn.onclick = () => { linked = linked.filter(d => d.id !== btn.closest('li').dataset.id); renderLinked(); });
        icons();
    };
    renderLinked();
    const addInput = form.querySelector('#ct-add');
    const add = async () => {
        const code = addInput.value.trim();
        if (!code) return;
        const r = await Api.lookup(code);
        if (!r.ok) return UI.toast(Lang.t('assetDeviceNotFound'));
        if (!linked.some(d => d.id === r.data.device.id)) linked.push(r.data.device);
        addInput.value = '';
        renderLinked();
    };
    form.querySelector('#ct-add-btn').onclick = add;
    addInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); add(); } };
    form.onsubmit = async event => {
        event.preventDefault();
        const cost = num(form, '#ct-cost');
        const notice = num(form, '#ct-notice');
        const body = {
            kind: form.querySelector('#ct-kind').value, title: val(form, '#ct-title'), contract_number: val(form, '#ct-number'), supplier: val(form, '#ct-supplier'),
            starts_on: val(form, '#ct-start'), ends_on: val(form, '#ct-end'), notice_days: Number.isNaN(notice) ? null : notice,
            cost: Number.isNaN(cost) ? null : cost, cost_interval: form.querySelector('#ct-interval').value,
            currency: (val(form, '#ct-currency') || A.config.currency).toUpperCase(), notes: val(form, '#ct-notes'), device_ids: linked.map(d => d.id)
        };
        if (!creating) body.archived = form.querySelector('#ct-archived').checked;
        if (!body.title) return UI.toast(Lang.t('fillFields'));
        if (body.starts_on && body.ends_on && body.starts_on > body.ends_on) return UI.toast(Lang.t('assetInvalidPeriod'));
        const result = creating ? await Api.createContract(body) : await Api.updateContract(contractId, body);
        if (!result.ok) return fail(result);
        modal.remove();
        UI.toast(Lang.t('assetSaved'));
        done?.();
    };
}

const row = (contract, { withDevices = true, can = false } = {}) => `<tr data-id="${esc(contract.id)}"${contract.archived ? ' class="is-muted"' : ''}>
    <td><button type="button" class="link-button" data-open>${esc(contract.title)}</button>${contract.contract_number ? `<br><small class="hint asset-mono">${esc(contract.contract_number)}</small>` : ''}</td>
    <td>${esc(kindLabel(contract.kind))}</td><td>${esc(contract.supplier || '–')}</td>
    <td>${esc(fmtDay(contract.starts_on) || '…')} – ${esc(fmtDay(contract.ends_on) || '…')}${noticeDate(contract) ? `<br><small class="hint">${esc(Lang.format('assetNoticeBy', { date: fmtDay(noticeDate(contract)) }))}</small>` : ''}</td>
    <td>${termBadge(contract)}</td>
    <td class="num">${contract.cost !== null && contract.cost !== undefined ? `${esc(fmtMoney(contract.cost, contract.currency))}<br><small class="hint">${esc(intervalLabel(contract.cost_interval))}</small>` : '–'}</td>
    ${withDevices ? `<td class="num">${esc(contract.device_count)}</td>` : ''}
    <td class="asset-row-actions">${can ? `<button type="button" class="btn-ghost btn-icon btn-sm" data-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button>` : ''}</td></tr>`;

async function removeContract(contract, done) {
    if (!(await confirmAction(Lang.format('assetDeleteContractConfirm', { name: contract.title })))) return;
    const result = await Api.deleteContract(contract.id);
    if (!result.ok) return fail(result);
    done();
}

const view = { archived: false, q: '' };
export async function renderContracts(root) {
    const result = await Api.contracts({});
    if (!result.ok) { root.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const all = result.data.contracts || [];
    const can = !!A.can.contracts;
    const needle = view.q.toLowerCase();
    const contracts = all.filter(c => (view.archived || !c.archived) && (!needle || [c.title, c.contract_number, c.supplier].some(v => String(v || '').toLowerCase().includes(needle))));
    const active = all.filter(c => !c.archived && (daysUntil(c.ends_on) === null || daysUntil(c.ends_on) >= 0));
    const yearly = active.reduce((sum, c) => sum + (c.currency === A.config.currency ? Number(c.yearly_cost) || 0 : 0), 0);
    const noticeSoon = active.filter(c => { const d = daysUntil(noticeDate(c)); return d !== null && d >= 0 && d <= 30; }).length;
    root.innerHTML = `
        ${head(Lang.t('assetNavContracts'), Lang.t('assetContractsHint'), `
            <button type="button" class="btn-secondary" id="ct-csv"${all.length ? '' : ' disabled'}>${Icon('download', 15)}<span>CSV</span></button>
            ${can ? `<button type="button" class="btn-primary" id="ct-new">${Icon('plus', 15)}<span>${esc(Lang.t('assetNewContract'))}</span></button>` : ''}`)}
        <div class="asset-kpis">
            <div class="asset-kpi"><span>${esc(Lang.t('assetActiveContracts'))}</span><strong>${active.length}</strong></div>
            <div class="asset-kpi${noticeSoon ? ' is-warn' : ''}"><span>${esc(Lang.t('assetNoticeSoon'))}</span><strong>${noticeSoon}</strong></div>
            <div class="asset-kpi"><span>${esc(Lang.t('assetYearlyCost'))}</span><strong>${esc(fmtMoney(yearly))}</strong></div>
        </div>
        <section class="card asset-card">
            <div class="asset-filters">
                <input type="search" id="ct-q" value="${esc(view.q)}" placeholder="${esc(Lang.t('assetContractSearch'))}" aria-label="${esc(Lang.t('search'))}">
                <label class="check-row compact"><input type="checkbox" id="ct-archived-filter"${view.archived ? ' checked' : ''}><span>${esc(Lang.t('assetShowArchived'))}</span></label>
            </div>
            ${contracts.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>
                <th>${esc(Lang.t('assetTitle'))}</th><th>${esc(Lang.t('assetContractKind'))}</th><th>${esc(Lang.t('assetSupplier'))}</th><th>${esc(Lang.t('assetTerm'))}</th>
                <th>${esc(Lang.t('status'))}</th><th class="num">${esc(Lang.t('assetCost'))}</th><th class="num">${esc(Lang.t('assetDevicesCount'))}</th><th></th></tr></thead>
                <tbody>${contracts.map(c => row(c, { can })).join('')}</tbody></table></div>` : emptyState('file-signature', Lang.t('assetNoContracts'))}
        </section>`;
    const refresh = () => renderContracts(root).then(icons);
    root.querySelector('#ct-new')?.addEventListener('click', () => openContractEditor(null, { done: refresh }));
    const search = root.querySelector('#ct-q');
    search.oninput = () => { view.q = search.value; clearTimeout(search._t); search._t = setTimeout(() => { refresh().then(() => { const s = root.querySelector('#ct-q'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }); }, 250); };
    root.querySelector('#ct-archived-filter').onchange = event => { view.archived = event.target.checked; refresh(); };
    root.querySelectorAll('tr[data-id]').forEach(tr => {
        const contract = all.find(c => c.id === tr.dataset.id);
        tr.querySelector('[data-open]').onclick = () => (can ? openContractEditor(contract.id, { done: refresh }) : showContract(contract.id));
        tr.querySelector('[data-delete]')?.addEventListener('click', () => removeContract(contract, refresh));
    });
    root.querySelector('#ct-csv').onclick = () => {
        const headers = [Lang.t('assetTitle'), Lang.t('assetContractNumber'), Lang.t('assetContractKind'), Lang.t('assetSupplier'), Lang.t('assetStartsOn'), Lang.t('assetEndsOn'),
            Lang.t('assetNoticeDays'), Lang.t('assetCost'), Lang.t('assetCostInterval'), Lang.t('assetCurrency'), Lang.t('assetYearlyCost'), Lang.t('assetDevicesCount'), Lang.t('assetArchived')];
        const rows = all.map(c => [c.title, c.contract_number, kindLabel(c.kind), c.supplier, c.starts_on, c.ends_on, c.notice_days, c.cost, intervalLabel(c.cost_interval), c.currency,
            c.yearly_cost, c.device_count, Lang.t(c.archived ? 'yes' : 'no')]);
        download(`vertraege-${fileStamp()}.csv`, new Blob(['\ufeff' + [headers, ...rows].map(r => r.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    };
}

// Nur-Lesen-Ansicht fuer Personen ohne Vertragsrecht.
async function showContract(id) {
    const r = await Api.contract(id);
    if (!r.ok) return fail(r);
    const { contract, devices = [] } = r.data;
    dialog({
        id: 'asset-contract-view', icon: 'file-signature', size: 'md', title: contract.title,
        body: `<dl class="asset-dl">
            <dt>${esc(Lang.t('assetContractKind'))}</dt><dd>${esc(kindLabel(contract.kind))}</dd>
            <dt>${esc(Lang.t('assetContractNumber'))}</dt><dd>${esc(contract.contract_number || '–')}</dd>
            <dt>${esc(Lang.t('assetSupplier'))}</dt><dd>${esc(contract.supplier || '–')}</dd>
            <dt>${esc(Lang.t('assetTerm'))}</dt><dd>${esc(fmtDay(contract.starts_on) || '…')} – ${esc(fmtDay(contract.ends_on) || '…')}</dd>
            <dt>${esc(Lang.t('assetCost'))}</dt><dd>${esc(fmtMoney(contract.cost, contract.currency) || '–')} ${esc(intervalLabel(contract.cost_interval))}</dd></dl>
            ${contract.notes ? `<p class="asset-pre">${esc(contract.notes)}</p>` : ''}
            <h3 class="asset-form-title">${esc(Lang.t('assetLinkedDevices'))}</h3>
            <ul class="asset-link-list">${devices.map(d => `<li><a href="#device/${esc(d.id)}"><span class="asset-mono">${esc(d.inventory_number)}</span> ${esc(d.name)}</a>${statusBadge(d.status)}</li>`).join('') || `<li class="hint">${esc(Lang.t('assetNoLinkedDevices'))}</li>`}</ul>`
    });
}

export async function renderDeviceContracts(pane, device) {
    const result = await Api.contracts({ device: device.id });
    if (!result.ok) { pane.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const contracts = result.data.contracts || [];
    const can = !!A.can.contracts;
    pane.innerHTML = `<section class="card asset-card">
        <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetTabContracts'))}</h2>
            ${can ? `<div class="asset-inline"><button type="button" class="btn-secondary btn-sm" id="dc-link">${Icon('link', 14)}<span>${esc(Lang.t('assetLinkContract'))}</span></button>
                <button type="button" class="btn-secondary btn-sm" id="dc-new">${Icon('plus', 14)}<span>${esc(Lang.t('assetNewContract'))}</span></button></div>` : ''}</div>
        ${contracts.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr><th>${esc(Lang.t('assetTitle'))}</th><th>${esc(Lang.t('assetContractKind'))}</th>
            <th>${esc(Lang.t('assetSupplier'))}</th><th>${esc(Lang.t('assetTerm'))}</th><th>${esc(Lang.t('status'))}</th><th class="num">${esc(Lang.t('assetCost'))}</th><th></th></tr></thead>
            <tbody>${contracts.map(c => row(c, { withDevices: false, can: false })).join('')}</tbody></table></div>` : emptyState('file-signature', Lang.t('assetNoContracts'))}
    </section>`;
    const refresh = () => renderDeviceContracts(pane, device).then(icons);
    pane.querySelectorAll('tr[data-id] [data-open]').forEach(btn => btn.onclick = () => {
        const id = btn.closest('tr').dataset.id;
        return can ? openContractEditor(id, { done: refresh }) : showContract(id);
    });
    pane.querySelector('#dc-new')?.addEventListener('click', () => openContractEditor(null, { presetDevice: device, done: refresh }));
    pane.querySelector('#dc-link')?.addEventListener('click', async () => {
        const all = await Api.contracts({});
        const options = (all.ok ? all.data.contracts : []).filter(c => !c.archived && !contracts.some(own => own.id === c.id));
        if (!options.length) return UI.toast(Lang.t('assetNoContractsToLink'));
        const modal = dialog({
            id: 'asset-contract-link', icon: 'link', size: 'sm', title: Lang.t('assetLinkContract'),
            body: `<div class="field"><label for="dc-choice">${esc(Lang.t('assetContract'))}</label><select id="dc-choice">${options.map(c => `<option value="${esc(c.id)}">${esc(c.title)}${c.supplier ? ` · ${esc(c.supplier)}` : ''}</option>`).join('')}</select></div>
                <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="dc-save">${Icon('link', 15)}<span>${esc(Lang.t('assetLink'))}</span></button></div>`
        });
        modal.querySelector('#dc-save').onclick = async () => {
            const id = modal.querySelector('#dc-choice').value;
            const detail = await Api.contract(id);
            if (!detail.ok) return fail(detail);
            const ids = [...new Set([...(detail.data.devices || []).map(d => d.id), device.id])];
            const r = await Api.updateContract(id, { device_ids: ids });
            if (!r.ok) return fail(r);
            modal.remove();
            refresh();
        };
    });
}
