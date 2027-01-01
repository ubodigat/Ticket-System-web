/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Inventuren: Soll-Bestand eines Standorts (mit Unterstandorten) oder einer Kategorie anlegen, Geraete scannen,
// Fehlendes und Unerwartetes auswerten und beim Abschluss Orte, Zustaende und Status uebernehmen.
import { Utils } from '../utils.js';
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, categoryName, categoryOptions, conditionLabel, conditionOptions, confirmAction, csvCell, dialog, download, emptyState, esc, fail,
    fileStamp, filterRows, fmtDateTime, head, icons, noMatches, pathOf, searchBox, statusBadge, statusOptions, treeOptions, val } from './core.js';
import { cameraSupported, setScanHandler, startCamera } from './scan.js';

let stopCamera = null;
export function leaveAudit() { stopCamera?.(); stopCamera = null; }

function openAuditCreate() {
    const modal = dialog({
        id: 'asset-audit-dialog', icon: 'clipboard-check', size: 'md', title: Lang.t('assetNewAudit'),
        body: `<form class="asset-form" id="au-form" novalidate>
            <div class="field"><label for="au-title">${esc(Lang.t('assetTitle'))} *</label><input type="text" id="au-title" maxlength="160" value="${esc(Lang.format('assetAuditDefaultTitle', { year: new Date().getFullYear() }))}"></div>
            <div class="field"><label for="au-location">${esc(Lang.t('location'))}</label><select id="au-location">${treeOptions(A.locations, '', { empty: Lang.t('assetAllLocations') })}</select>
                <small class="hint">${esc(Lang.t('assetAuditLocationHint'))}</small></div>
            <div class="field"><label for="au-category">${esc(Lang.t('assetCategory'))}</label><select id="au-category">${categoryOptions('', Lang.t('assetAllCategories'))}</select></div>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('play', 15)}<span>${esc(Lang.t('assetStartAudit'))}</span></button></div>
        </form>`
    });
    const form = modal.querySelector('#au-form');
    form.onsubmit = async event => {
        event.preventDefault();
        const body = { title: val(form, '#au-title'), location_id: val(form, '#au-location'), category_id: val(form, '#au-category') };
        if (!body.title) return UI.toast(Lang.t('fillFields'));
        const result = await Api.createAudit(body);
        if (!result.ok) return fail(result);
        modal.remove();
        location.hash = `audit/${result.data.id}`;
    };
}

const progress = audit => {
    const percent = audit.expected ? Math.round((audit.found / audit.expected) * 100) : 0;
    return `<div class="asset-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
        <rect width="100" height="4" class="asset-progress-track"></rect><rect width="${percent}" height="4" class="asset-progress-bar"></rect></svg><span>${percent} %</span></div>`;
};

export async function renderAudits(root) {
    leaveAudit();
    const result = await Api.audits();
    if (!result.ok) { root.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const audits = result.data.audits || [];
    root.innerHTML = `
        ${head(Lang.t('assetNavAudits'), Lang.t('assetAuditsHint'), A.can.audits ? `<button type="button" class="btn-primary" id="au-new">${Icon('plus', 15)}<span>${esc(Lang.t('assetNewAudit'))}</span></button>` : '')}
        <section class="card asset-card">
        ${audits.length > 1 ? `<div class="asset-filters">${searchBox('au-list-q', Lang.t('assetAuditSearch'))}</div>${noMatches()}` : ''}
        ${audits.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>
            <th>${esc(Lang.t('assetTitle'))}</th><th>${esc(Lang.t('assetScope'))}</th><th>${esc(Lang.t('status'))}</th><th>${esc(Lang.t('assetProgress'))}</th>
            <th class="num">${esc(Lang.t('assetMissing'))}</th><th class="num">${esc(Lang.t('assetUnexpected'))}</th><th>${esc(Lang.t('assetCreatedAt'))}</th></tr></thead>
            <tbody>${audits.map(audit => `<tr>
                <td><a href="#audit/${esc(audit.id)}">${esc(audit.title)}</a></td>
                <td>${esc([audit.location_id ? pathOf(A.locations, audit.location_id) : Lang.t('assetAllLocations'), audit.category_id ? categoryName(audit.category_id) : ''].filter(Boolean).join(' · '))}</td>
                <td><span class="asset-status tone-${audit.status === 'open' ? 'info' : 'neutral'}">${esc(Lang.t(audit.status === 'open' ? 'assetAuditOpen' : 'assetAuditClosed'))}</span></td>
                <td>${progress(audit)}<small class="hint">${esc(Lang.format('assetFoundOf', { found: audit.found, expected: audit.expected }))}</small></td>
                <td class="num">${Utils.esc(audit.missing)}</td><td class="num">${Utils.esc(audit.unexpected)}</td>
                <td>${esc(fmtDateTime(audit.created_at))}<br><small class="hint">${esc(audit.created_by_username)}</small></td></tr>`).join('')}</tbody></table></div>`
            : emptyState('clipboard-check', Lang.t('assetNoAudits'))}
        </section>`;
    filterRows(root.querySelector('#au-list-q'), () => root.querySelectorAll('tbody tr'), { empty: root.querySelector('.asset-no-matches') });
    root.querySelector('#au-new')?.addEventListener('click', openAuditCreate);
}

const resultTone = { found: 'ok', again: 'info', unexpected: 'warn', unknown: 'bad' };

export async function renderAudit(root, id) {
    leaveAudit();
    const result = await Api.audit(id);
    if (!result.ok) { root.innerHTML = emptyState('circle-alert', result.status === 404 ? Lang.t('assetNotFound') : Lang.t('requestFailed')); return; }
    const { audit, items = [] } = result.data;
    const open = audit.status === 'open';
    const can = !!A.can.audits && open;
    const filter = root.dataset.auditFilter || 'missing';
    const groups = {
        missing: items.filter(item => item.expected && !item.found_at),
        found: items.filter(item => item.found_at && item.device_id),
        unexpected: items.filter(item => !item.expected),
        all: items
    };
    const expected = items.filter(item => item.expected).length;
    const found = items.filter(item => item.expected && item.found_at).length;
    const moved = groups.found.filter(item => item.found_location_id && item.found_location_id !== item.current_location_id).length;
    root.innerHTML = `
        <a class="asset-back" href="#audits">${Icon('arrow-left', 14)}<span>${esc(Lang.t('assetNavAudits'))}</span></a>
        ${head(audit.title, [audit.location_id ? pathOf(A.locations, audit.location_id) : Lang.t('assetAllLocations'), audit.category_id ? categoryName(audit.category_id) : ''].filter(Boolean).join(' · '), `
            <button type="button" class="btn-secondary" id="au-csv">${Icon('download', 15)}<span>CSV</span></button>
            ${can ? `<button type="button" class="btn-primary" id="au-close">${Icon('flag', 15)}<span>${esc(Lang.t('assetCloseAudit'))}</span></button>` : ''}
            ${A.can.audits ? `<button type="button" class="btn-ghost btn-icon" id="au-delete" title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 15)}</button>` : ''}`)}
        <div class="asset-kpis">
            <div class="asset-kpi"><span>${esc(Lang.t('assetExpected'))}</span><strong>${expected}</strong></div>
            <div class="asset-kpi is-ok"><span>${esc(Lang.t('assetFound'))}</span><strong>${found}</strong></div>
            <div class="asset-kpi${expected - found ? ' is-bad' : ''}"><span>${esc(Lang.t('assetMissing'))}</span><strong>${expected - found}</strong></div>
            <div class="asset-kpi${groups.unexpected.length ? ' is-warn' : ''}"><span>${esc(Lang.t('assetUnexpected'))}</span><strong>${groups.unexpected.length}</strong></div>
            <div class="asset-kpi"><span>${esc(Lang.t('assetMovedFound'))}</span><strong>${moved}</strong></div>
        </div>
        ${open ? '' : `<p class="asset-note">${esc(Lang.format('assetAuditClosedBy', { name: audit.closed_by_username || '', date: fmtDateTime(audit.closed_at) }))}</p>`}
        ${can ? `<section class="card asset-card">
            <h2 class="asset-card-title">${esc(Lang.t('assetScanDevices'))}</h2>
            <div class="form-grid">
                <div class="field"><label for="au-code">${esc(Lang.t('assetScanOrNumber'))}</label><input type="text" id="au-code" autocomplete="off" placeholder="${esc(Lang.t('assetScanPlaceholder'))}"></div>
                <div class="field"><label for="au-place">${esc(Lang.t('assetFoundAt'))}</label><select id="au-place">${treeOptions(A.locations, root.dataset.auditPlace || audit.location_id || '', { empty: Lang.t('assetFoundAtUnchanged') })}</select></div>
                <div class="field"><label for="au-condition">${esc(Lang.t('assetCondition'))}</label><select id="au-condition">${conditionOptions('', Lang.t('assetConditionUnchanged'))}</select></div>
            </div>
            <div class="asset-inline">
                <button type="button" class="btn-primary btn-sm" id="au-go">${Icon('check', 14)}<span>${esc(Lang.t('assetBook'))}</span></button>
                <button type="button" class="btn-secondary btn-sm" id="au-camera"${cameraSupported() ? '' : ' disabled'}>${Icon('camera', 14)}<span>${esc(Lang.t('assetStartCamera'))}</span></button>
            </div>
            <div class="asset-camera" id="au-video" hidden></div>
            <ol class="asset-scan-log" id="au-log" aria-live="polite"></ol>
        </section>` : ''}
        <section class="card asset-card">
            <div class="asset-tabs" role="tablist">${['missing', 'found', 'unexpected', 'all'].map(key => `<button type="button" role="tab" class="asset-tab${key === filter ? ' is-active' : ''}" data-filter="${key}" aria-selected="${key === filter}">${esc(Lang.t(`assetAuditTab_${key}`))} <span class="asset-count">${groups[key].length}</span></button>`).join('')}</div>
            ${groups[filter].length > 1 ? `<div class="asset-filters">${searchBox('au-item-q', Lang.t('assetAuditItemSearch'))}</div>${noMatches()}` : ''}
            ${groups[filter].length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr>
                <th>${esc(Lang.t('inventoryNumber'))}</th><th>${esc(Lang.t('device'))}</th><th>${esc(Lang.t('assetExpectedAt'))}</th><th>${esc(Lang.t('assetFoundAt'))}</th>
                <th>${esc(Lang.t('assetCondition'))}</th><th>${esc(Lang.t('assetFound'))}</th><th></th></tr></thead>
                <tbody>${groups[filter].map(item => `<tr data-item="${esc(item.id)}">
                    <td class="asset-mono">${item.device_id ? `<a href="#device/${esc(item.device_id)}">${esc(item.inventory_number)}</a>` : esc(item.scanned_code || '')}</td>
                    <td>${item.device_id ? `${esc(item.name)} ${statusBadge(item.status)}` : `<span class="asset-status tone-bad">${esc(Lang.t('assetUnknownCode'))}</span>`}</td>
                    <td>${esc(item.expected_location_id ? pathOf(A.locations, item.expected_location_id) : '–')}</td>
                    <td>${esc(item.found_location_id ? pathOf(A.locations, item.found_location_id) : '–')}${item.found_location_id && item.expected_location_id && item.found_location_id !== item.expected_location_id ? ` <span class="asset-status tone-warn">${esc(Lang.t('assetMovedShort'))}</span>` : ''}</td>
                    <td>${esc(conditionLabel(item.asset_condition) || '–')}</td>
                    <td>${item.found_at ? `${esc(fmtDateTime(item.found_at))}<br><small class="hint">${esc(item.found_by_username || '')}</small>` : '–'}${item.note ? `<br><small class="hint">${esc(item.note)}</small>` : ''}</td>
                    <td class="asset-row-actions">${can && item.device_id ? `<button type="button" class="btn-ghost btn-sm" data-toggle>${esc(Lang.t(item.found_at ? 'assetMarkMissing' : 'assetMarkFound'))}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
                : emptyState('check', Lang.t('assetAuditNothing'))}
        </section>`;
    filterRows(root.querySelector('#au-item-q'), () => root.querySelectorAll('tr[data-item]'), { empty: root.querySelector('.asset-no-matches') });
    const reload = () => renderAudit(root, id).then(icons);
    root.querySelectorAll('[data-filter]').forEach(btn => btn.onclick = () => { root.dataset.auditFilter = btn.dataset.filter; reload(); });
    root.querySelector('#au-csv').onclick = () => {
        const headers = [Lang.t('inventoryNumber'), Lang.t('device'), Lang.t('assetExpected'), Lang.t('assetExpectedAt'), Lang.t('assetFound'), Lang.t('assetFoundAt'), Lang.t('assetCondition'), Lang.t('notes')];
        const rows = items.map(item => [item.inventory_number || item.scanned_code, item.name || '', Lang.t(item.expected ? 'yes' : 'no'),
            item.expected_location_id ? pathOf(A.locations, item.expected_location_id) : '', item.found_at ? fmtDateTime(item.found_at) : '',
            item.found_location_id ? pathOf(A.locations, item.found_location_id) : '', conditionLabel(item.asset_condition), item.note || '']);
        download(`inventur-${fileStamp()}.csv`, new Blob(['\ufeff' + [headers, ...rows].map(r => r.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    };
    root.querySelector('#au-delete')?.addEventListener('click', async () => {
        if (!(await confirmAction(Lang.format('assetDeleteAuditConfirm', { name: audit.title })))) return;
        const r = await Api.deleteAudit(id);
        if (!r.ok) return fail(r);
        location.hash = 'audits';
    });
    root.querySelector('#au-close')?.addEventListener('click', () => openClose(id, expected - found, reload));
    root.querySelectorAll('tr[data-item] [data-toggle]').forEach(btn => btn.onclick = async () => {
        const item = items.find(entry => entry.id === btn.closest('tr').dataset.item);
        const r = await Api.updateAuditItem(id, item.id, { found: !item.found_at });
        if (!r.ok) return fail(r);
        reload();
    });
    if (!can) return;
    const code = root.querySelector('#au-code');
    const log = root.querySelector('#au-log');
    let dirty = false;
    const book = async value => {
        const text = String(value || '').trim();
        if (!text) return;
        code.value = '';
        const place = root.querySelector('#au-place').value || null;
        root.dataset.auditPlace = place || '';
        const r = await Api.scanAudit(id, { code: text, location_id: place, asset_condition: root.querySelector('#au-condition').value || null });
        if (!r.ok) return fail(r);
        dirty = true;
        const entry = document.createElement('li');
        const device = r.data.device;
        entry.innerHTML = `<span class="asset-status tone-${resultTone[r.data.result]}">${esc(Lang.t(`assetAuditResult_${r.data.result}`))}</span>
            <span>${device ? `<span class="asset-mono">${esc(device.inventory_number)}</span> ${esc(device.name)}` : esc(text.slice(0, 80))}</span>`;
        log.prepend(entry);
        while (log.children.length > 12) log.lastElementChild.remove();
        code.focus();
    };
    code.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); book(code.value); } };
    // Handscanner ohne Fokus im Feld: direkt in dieser Inventur buchen.
    setScanHandler(value => book(value));
    root.querySelector('#au-go').onclick = () => book(code.value);
    // Zaehler und Listen werden erst beim Verlassen des Eingabefeldes neu geladen, damit Serienscans nicht stocken.
    code.addEventListener('blur', () => { if (dirty && !stopCamera) { dirty = false; setTimeout(() => { if (!root.contains(document.activeElement) || document.activeElement === document.body) reload(); }, 300); } });
    const cameraButton = root.querySelector('#au-camera');
    cameraButton.onclick = async () => {
        if (stopCamera) { leaveAudit(); cameraButton.querySelector('span').textContent = Lang.t('assetStartCamera'); if (dirty) reload(); return; }
        stopCamera = await startCamera(root.querySelector('#au-video'), book);
        if (stopCamera) cameraButton.querySelector('span').textContent = Lang.t('assetStopCamera');
    };
    code.focus();
}

function openClose(id, missingCount, done) {
    const modal = dialog({
        id: 'asset-audit-close', icon: 'flag', size: 'md', title: Lang.t('assetCloseAudit'),
        body: `<p class="hint">${esc(Lang.t('assetCloseAuditHint'))}</p>
            <label class="check-row compact"><input type="checkbox" id="ac-locations" checked><span>${esc(Lang.t('assetApplyLocations'))}</span></label>
            <label class="check-row compact"><input type="checkbox" id="ac-conditions" checked><span>${esc(Lang.t('assetApplyConditions'))}</span></label>
            ${missingCount && A.can.lifecycle ? `<div class="field"><label for="ac-status">${esc(Lang.format('assetMissingStatus', { count: missingCount }))}</label>
                <select id="ac-status">${statusOptions('', Lang.t('assetKeepStatus'))}</select></div>` : ''}
            <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="ac-save">${Icon('flag', 15)}<span>${esc(Lang.t('assetCloseAudit'))}</span></button></div>`
    });
    modal.querySelector('#ac-save').onclick = async () => {
        const r = await Api.closeAudit(id, {
            apply_locations: modal.querySelector('#ac-locations').checked, apply_conditions: modal.querySelector('#ac-conditions').checked,
            missing_status: modal.querySelector('#ac-status')?.value || null
        });
        if (!r.ok) return fail(r);
        modal.remove();
        UI.toast(Lang.format('assetAuditClosedResult', { moved: r.data.moved, conditions: r.data.conditions, missing: r.data.missing }));
        done();
    };
}
