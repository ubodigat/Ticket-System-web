/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung > Geraete & Inventar: Liste mit Filtern, Sortierung und Seiten (gefiltert wird auf dem Server)
// sowie Sammelbearbeitung der markierten Geraete.
import { Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, button, categoryName, categoryOptions, conditionOptions, confirmAction, daysUntil, dialog, emptyState, esc, fail, fmtDay,
    fmtNumber, head, icons, locationText, statusBadge, statusOptions, treeOptions, userName, userOptions } from './core.js';
import { openDeviceEditor } from './device-detail.js';
import { openLabelPrint } from './label-render.js';
import { openExport, openImport } from './transfer.js';

const PAGE = 50;
const FILTERS = ['q', 'category', 'status', 'location', 'org', 'user', 'condition', 'warranty', 'archived'];
const state = { filter: { archived: '0' }, sort: 'inventory_number', dir: 'asc', offset: 0, selected: new Set(), rows: [], total: 0 };

export const currentFilter = () => ({ ...state.filter, sort: state.sort, dir: state.dir });

export async function renderDevices(root, params) {
    // Aufruf mit Filter aus der Uebersicht (#devices?status=...): ersetzt die bisherigen Filter.
    if (params && [...params.keys()].length) {
        state.filter = { archived: '0' };
        FILTERS.forEach(key => { if (params.get(key)) state.filter[key] = params.get(key); });
        state.offset = 0;
    }
    const f = state.filter;
    root.innerHTML = `
        ${head(Lang.t('assetNavDevices'), Lang.t('assetDevicesHint'), `
            ${button('dev-import', 'file-up', Lang.t('assetImport'))}
            ${button('dev-export', 'file-down', Lang.t('assetExport'))}
            ${A.can.edit ? button('dev-new', 'plus', Lang.t('newDevice'), 'btn-primary') : ''}`)}
        <section class="card asset-card">
            <div class="asset-filters">
                <div class="module-search"><i data-lucide="search"></i><input type="search" id="dev-q" value="${esc(f.q || '')}" placeholder="${esc(Lang.t('inventorySearchPlaceholder'))}" aria-label="${esc(Lang.t('search'))}"></div>
                <select id="dev-f-category" aria-label="${esc(Lang.t('assetCategory'))}">${categoryOptions(f.category || '', Lang.t('assetAllCategories'))}</select>
                <select id="dev-f-status" aria-label="${esc(Lang.t('status'))}">${statusOptions(f.status || '', Lang.t('assetAllStatuses'))}</select>
                <select id="dev-f-location" aria-label="${esc(Lang.t('location'))}">${treeOptions(A.locations, f.location || '', { empty: Lang.t('assetAllLocations'), includeArchived: true })}</select>
                <button type="button" class="btn-ghost btn-sm" id="dev-more" aria-expanded="false">${Icon('sliders-horizontal', 14)}<span>${esc(Lang.t('assetMoreFilters'))}</span></button>
            </div>
            <div class="asset-filters asset-filters-more" id="dev-more-filters" hidden>
                <select id="dev-f-user" aria-label="${esc(Lang.t('assignedPerson'))}">${userOptions(f.user || '', Lang.t('assetAllPeople')).replace('</option>', `</option><option value="none"${f.user === 'none' ? ' selected' : ''}>${esc(Lang.t('assetUnassigned'))}</option>`)}</select>
                <select id="dev-f-org" aria-label="${esc(Lang.t('assetOrgUnit'))}">${treeOptions(A.orgUnits, f.org || '', { empty: Lang.t('assetAllOrgUnits'), includeArchived: true })}</select>
                <select id="dev-f-condition" aria-label="${esc(Lang.t('assetCondition'))}">${conditionOptions(f.condition || '', Lang.t('assetAllConditions'))}</select>
                <select id="dev-f-warranty" aria-label="${esc(Lang.t('warrantyUntil'))}">
                    <option value="">${esc(Lang.t('assetAnyWarranty'))}</option>
                    <option value="expiring"${f.warranty === 'expiring' ? ' selected' : ''}>${esc(Lang.t('warrantyExpiringFilter'))}</option>
                    <option value="expired"${f.warranty === 'expired' ? ' selected' : ''}>${esc(Lang.t('assetWarrantyExpired'))}</option></select>
                <select id="dev-f-archived" aria-label="${esc(Lang.t('assetArchive'))}">
                    <option value="0"${f.archived === '0' ? ' selected' : ''}>${esc(Lang.t('assetActiveOnly'))}</option>
                    <option value="1"${f.archived === '1' ? ' selected' : ''}>${esc(Lang.t('assetArchivedOnly'))}</option>
                    <option value="all"${f.archived === 'all' ? ' selected' : ''}>${esc(Lang.t('assetActiveAndArchived'))}</option></select>
                <button type="button" class="btn-ghost btn-sm" id="dev-reset">${Icon('rotate-ccw', 14)}<span>${esc(Lang.t('assetResetFilters'))}</span></button>
            </div>
            <div class="asset-bulk" id="dev-bulk" hidden></div>
            <div class="asset-table-wrap"><table class="asset-table" id="dev-table">
                <thead><tr>
                    <th class="col-check"><input type="checkbox" id="dev-all" aria-label="${esc(Lang.t('assetSelectAll'))}"></th>
                    ${th('inventory_number', Lang.t('inventoryNumber'))}${th('name', Lang.t('device'))}<th>${esc(Lang.t('assetCategory'))}</th>
                    ${th('status', Lang.t('status'))}<th>${esc(Lang.t('assignedPerson'))}</th><th>${esc(Lang.t('location'))}</th>${th('warranty_until', Lang.t('warrantyUntil'))}
                    <th class="col-num" title="${esc(Lang.t('assetOpenTickets'))}">${Icon('ticket', 14)}</th>
                </tr></thead>
                <tbody id="dev-rows"><tr><td colspan="9" class="hint">${esc(Lang.t('loading'))}</td></tr></tbody>
            </table></div>
            <div class="asset-pager" id="dev-pager"></div>
        </section>`;
    const reload = () => { state.offset = 0; load(root); };
    root.querySelector('#dev-q').oninput = Utils.debounce(event => { state.filter.q = event.target.value.trim(); reload(); }, 300);
    [['category', '#dev-f-category'], ['status', '#dev-f-status'], ['location', '#dev-f-location'], ['user', '#dev-f-user'], ['org', '#dev-f-org'],
        ['condition', '#dev-f-condition'], ['warranty', '#dev-f-warranty'], ['archived', '#dev-f-archived']].forEach(([key, selector]) => {
        root.querySelector(selector).onchange = event => { state.filter[key] = event.target.value; reload(); };
    });
    const more = root.querySelector('#dev-more');
    const moreBox = root.querySelector('#dev-more-filters');
    moreBox.hidden = !['user', 'org', 'condition', 'warranty'].some(key => f[key]) && f.archived === '0';
    more.setAttribute('aria-expanded', String(!moreBox.hidden));
    more.onclick = () => { moreBox.hidden = !moreBox.hidden; more.setAttribute('aria-expanded', String(!moreBox.hidden)); };
    root.querySelector('#dev-reset').onclick = () => { state.filter = { archived: '0' }; state.offset = 0; renderDevices(root); };
    root.querySelectorAll('th[data-sort]').forEach(cell => cell.querySelector('button').onclick = () => {
        state.dir = state.sort === cell.dataset.sort && state.dir === 'asc' ? 'desc' : 'asc';
        state.sort = cell.dataset.sort;
        renderDevices(root);
    });
    root.querySelector('#dev-new')?.addEventListener('click', () => openDeviceEditor(null, saved => { location.hash = `device/${saved.id}`; }));
    root.querySelector('#dev-export').onclick = () => openExport(currentFilter(), [...state.selected]);
    root.querySelector('#dev-import').onclick = () => openImport(() => load(root));
    root.querySelector('#dev-all').onchange = event => {
        state.rows.forEach(row => { if (event.target.checked) state.selected.add(row.id); else state.selected.delete(row.id); });
        paintRows(root); paintBulk(root);
    };
    icons();
    await load(root);
}

function th(key, text) {
    const active = state.sort === key;
    return `<th data-sort="${key}" aria-sort="${active ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="asset-sort${active ? ' is-active' : ''}">${esc(text)}${active ? Icon(state.dir === 'asc' ? 'chevron-up' : 'chevron-down', 13) : ''}</button></th>`;
}

async function load(root) {
    const result = await Api.devices({ ...state.filter, sort: state.sort, dir: state.dir, offset: state.offset, limit: PAGE });
    const body = root.querySelector('#dev-rows');
    if (!body) return;
    if (!result.ok) { body.innerHTML = `<tr><td colspan="9">${emptyState('circle-alert', Lang.t('requestFailed'))}</td></tr>`; return; }
    state.rows = result.data.devices || [];
    state.total = result.data.total || 0;
    if (state.rows.length === 0 && state.offset > 0) { state.offset = Math.max(0, state.offset - PAGE); return load(root); }
    paintRows(root);
    paintBulk(root);
    paintPager(root);
}

function warrantyCell(device) {
    if (!device.warranty_until) return '';
    const days = daysUntil(device.warranty_until);
    const cls = days < 0 ? 'is-bad' : days <= A.config.warrantyWarningDays ? 'is-warn' : '';
    return `<span class="asset-date ${cls}">${esc(fmtDay(device.warranty_until))}</span>`;
}

function paintRows(root) {
    const body = root.querySelector('#dev-rows');
    if (!state.rows.length) {
        body.innerHTML = `<tr><td colspan="9">${emptyState('package-search', Lang.t(Object.keys(state.filter).some(key => key !== 'archived' && state.filter[key]) ? 'assetNoMatches' : 'assetNoDevicesYet'))}</td></tr>`;
    } else {
        body.innerHTML = state.rows.map(device => `
            <tr data-id="${esc(device.id)}" class="${device.archived_at ? 'is-archived' : ''}${state.selected.has(device.id) ? ' is-selected' : ''}">
                <td class="col-check"><input type="checkbox" data-select${state.selected.has(device.id) ? ' checked' : ''} aria-label="${esc(Lang.format('assetSelectDevice', { name: device.inventory_number }))}"></td>
                <td class="asset-mono"><a href="#device/${esc(device.id)}">${esc(device.inventory_number)}</a></td>
                <td><div class="asset-name"><strong>${esc(device.name)}</strong><small>${esc([device.manufacturer, device.model, device.serial_number ? `SN ${device.serial_number}` : ''].filter(Boolean).join(' · '))}</small></div></td>
                <td>${esc(categoryName(device.category_id))}</td>
                <td>${statusBadge(device.status)}</td>
                <td>${esc(userName(device.assigned_user_id))}</td>
                <td><span class="asset-ellipsis" title="${esc(locationText(device))}">${esc(locationText(device))}</span></td>
                <td>${warrantyCell(device)}</td>
                <td class="col-num">${device.open_ticket_count ? `<span class="asset-count">${Utils.esc(device.open_ticket_count)}</span>` : ''}</td>
            </tr>`).join('');
    }
    body.querySelectorAll('tr[data-id]').forEach(row => {
        row.onclick = event => { if (!event.target.closest('input, a')) location.hash = `device/${row.dataset.id}`; };
        row.querySelector('[data-select]').onchange = event => {
            if (event.target.checked) state.selected.add(row.dataset.id); else state.selected.delete(row.dataset.id);
            row.classList.toggle('is-selected', event.target.checked);
            paintBulk(root);
        };
    });
    const all = root.querySelector('#dev-all');
    all.checked = state.rows.length > 0 && state.rows.every(row => state.selected.has(row.id));
    all.indeterminate = !all.checked && state.rows.some(row => state.selected.has(row.id));
}

function paintPager(root) {
    const pager = root.querySelector('#dev-pager');
    const from = state.total ? state.offset + 1 : 0;
    const to = Math.min(state.total, state.offset + PAGE);
    pager.innerHTML = `
        <span class="hint">${esc(Lang.format('assetRange', { from: fmtNumber(from), to: fmtNumber(to), total: fmtNumber(state.total) }))}</span>
        <span class="toolbar-spacer"></span>
        <button type="button" class="btn-ghost btn-sm" data-page="-1"${state.offset === 0 ? ' disabled' : ''}>${Icon('chevron-left', 14)}<span>${esc(Lang.t('assetPrevious'))}</span></button>
        <button type="button" class="btn-ghost btn-sm" data-page="1"${to >= state.total ? ' disabled' : ''}><span>${esc(Lang.t('assetNext'))}</span>${Icon('chevron-right', 14)}</button>`;
    pager.querySelectorAll('[data-page]').forEach(btn => btn.onclick = () => {
        state.offset = Math.max(0, state.offset + Number(btn.dataset.page) * PAGE);
        load(root);
        root.querySelector('.asset-table-wrap')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    icons();
}

function paintBulk(root) {
    const bar = root.querySelector('#dev-bulk');
    const count = state.selected.size;
    bar.hidden = !count;
    if (!count) return;
    bar.innerHTML = `
        <strong>${esc(Lang.format('assetSelectedCount', { count }))}</strong>
        ${A.can.edit ? `<button type="button" class="btn-secondary btn-sm" data-bulk="edit">${Icon('pencil', 14)}<span>${esc(Lang.t('assetBulkEdit'))}</span></button>` : ''}
        <button type="button" class="btn-secondary btn-sm" data-bulk="labels">${Icon('tag', 14)}<span>${esc(Lang.t('assetPrintLabels'))}</span></button>
        <button type="button" class="btn-secondary btn-sm" data-bulk="export">${Icon('file-down', 14)}<span>${esc(Lang.t('assetExport'))}</span></button>
        <span class="toolbar-spacer"></span>
        <button type="button" class="btn-ghost btn-sm" data-bulk="clear">${Icon('x', 14)}<span>${esc(Lang.t('assetClearSelection'))}</span></button>`;
    bar.querySelector('[data-bulk="edit"]')?.addEventListener('click', () => openBulkEditor(root));
    bar.querySelector('[data-bulk="labels"]').onclick = () => openLabelPrint({ target: 'device', ids: [...state.selected] });
    bar.querySelector('[data-bulk="export"]').onclick = () => openExport(currentFilter(), [...state.selected]);
    bar.querySelector('[data-bulk="clear"]').onclick = () => { state.selected.clear(); paintRows(root); paintBulk(root); };
    icons();
}

// Sammelbearbeitung: nur angehakte Felder werden geaendert; Status, Sperren und Rechte prueft der Server je Geraet.
function openBulkEditor(root) {
    const ids = [...state.selected];
    const row = (key, text, input) => `<div class="asset-bulk-row"><label class="check-row compact"><input type="checkbox" data-apply="${Utils.esc(key)}"><span>${esc(text)}</span></label>${input}</div>`;
    const modal = dialog({
        id: 'asset-bulk-dialog', icon: 'pencil', size: 'md', title: Lang.format('assetBulkTitle', { count: ids.length }),
        body: `<p class="hint">${esc(Lang.t('assetBulkHint'))}</p>
            ${row('status', Lang.t('status'), `<select data-value="status">${statusOptions('')}</select>`)}
            ${row('asset_condition', Lang.t('assetCondition'), `<select data-value="asset_condition">${conditionOptions('', Lang.t('none'))}</select>`)}
            ${row('assigned_user_id', Lang.t('assignedPerson'), `<select data-value="assigned_user_id">${userOptions('', Lang.t('assetUnassigned'))}</select>`)}
            ${row('location_id', Lang.t('location'), `<select data-value="location_id">${treeOptions(A.locations, '', { empty: Lang.t('none') })}</select>`)}
            ${row('location_detail', Lang.t('assetLocationDetail'), `<input type="text" data-value="location_detail" maxlength="128">`)}
            ${row('org_unit_id', Lang.t('assetOrgUnit'), `<select data-value="org_unit_id">${treeOptions(A.orgUnits, '', { empty: Lang.t('none') })}</select>`)}
            ${row('cost_center', Lang.t('assetCostCenter'), `<input type="text" data-value="cost_center" maxlength="64">`)}
            ${row('archived', Lang.t('assetArchive'), `<select data-value="archived"><option value="1">${esc(Lang.t('assetArchiveAction'))}</option><option value="0">${esc(Lang.t('assetRestoreAction'))}</option></select>`)}
            <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="asset-bulk-save">${Icon('check', 15)}<span>${esc(Lang.t('assetApply'))}</span></button></div>`
    });
    modal.querySelectorAll('[data-value]').forEach(input => input.addEventListener('input', () => { modal.querySelector(`[data-apply="${input.dataset.value}"]`).checked = true; }));
    modal.querySelector('#asset-bulk-save').onclick = async () => {
        const changes = {};
        modal.querySelectorAll('[data-apply]:checked').forEach(box => {
            const value = modal.querySelector(`[data-value="${box.dataset.apply}"]`).value.trim();
            changes[box.dataset.apply] = box.dataset.apply === 'archived' ? value === '1' : (value === '' ? null : value);
        });
        if (!Object.keys(changes).length) return UI.toast(Lang.t('assetNothingSelected'));
        if (!(await confirmAction(Lang.format('assetBulkConfirm', { count: ids.length })))) return;
        const result = await Api.bulk(ids, changes);
        if (!result.ok) return fail(result);
        modal.remove();
        const skipped = result.data.skipped || [];
        UI.toast(skipped.length ? Lang.format('assetBulkPartial', { updated: result.data.updated, skipped: skipped.length }) : Lang.format('assetBulkDone', { count: result.data.updated }));
        load(root);
    };
}
