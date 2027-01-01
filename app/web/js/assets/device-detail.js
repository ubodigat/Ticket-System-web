/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung: Geraeteakte (#device/<id>) mit Stammdaten, eigenen Feldern, Dateien, Wartung, Vertraegen,
// Tickets und Verlauf sowie das Formular zum Anlegen und Bearbeiten.
import { Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { A, Api, iconHtml, categoryName, categoryOf, categoryOptions, conditionLabel, conditionOptions, confirmAction, dialog, emptyState, esc, fail,
    fmtDateTime, fmtDay, fmtMoney, icons, label, locationText, num, pathOf, statusBadge, statusLabel, statusOf, statusOptions, treeOptions,
    userName, userOptions, val } from './core.js';
import { bindFieldInputs, fieldDisplay, fieldInputs, readFieldInputs } from './fields.js';
import { openLabelPrint } from './label-render.js';
import { renderDeviceMaintenance } from './maintenance.js';
import { renderDeviceContracts } from './contracts.js';
import { openAssignDialog } from './assign.js';
import { bindIconField, iconFieldHtml } from './icon-picker.js';
import { planFor } from './floorplan.js';

const FILE_KINDS = ['image', 'invoice', 'manual', 'protocol', 'other'];
const TABS = [['overview', 'info', 'assetTabOverview'], ['files', 'paperclip', 'assetTabFiles'], ['maintenance', 'wrench', 'assetTabMaintenance'],
    ['contracts', 'file-text', 'assetTabContracts'], ['tickets', 'ticket', 'assetTabTickets'], ['history', 'history', 'assetTabHistory']];
let activeTab = 'overview';

// Allowed status targets for the current device (Uebergaenge aus der Administration; mit Lebenszyklus-Recht alle).
function allowedStatuses(current) {
    if (!current) return A.config.statuses;
    const from = statusOf(current);
    const list = A.config.transitions?.[current];
    return A.config.statuses.filter(status => status.key === current || A.can.lifecycle
        || (!from?.locked && (!list?.length || list.includes(status.key))));
}

export async function renderDevice(root, id) {
    root.innerHTML = `<p class="hint">${esc(Lang.t('loading'))}</p>`;
    const result = await Api.device(id);
    if (!result.ok) { root.innerHTML = emptyState('package-x', Lang.t(result.status === 404 ? 'assetDeviceNotFound' : 'requestFailed')); return; }
    const { device, children = [], parent = null } = result.data;
    const category = categoryOf(device.category_id);
    const fields = (category?.fields || []);
    const archived = !!device.archived_at;
    root.innerHTML = `
        <a class="asset-back" href="#devices">${Icon('arrow-left', 14)}<span>${esc(Lang.t('assetBackToList'))}</span></a>
        <div class="asset-head asset-device-head">
            <div>
                <p class="asset-kicker"><span class="asset-mono">${esc(device.inventory_number)}</span>${category ? ` · ${esc(category.name)}` : ''}</p>
                <h1><span class="asset-head-icon">${iconHtml(device.icon || category?.icon || 'box', 22)}</span>${esc(device.name)}</h1>
                <div class="asset-head-meta">${statusBadge(device.status)}${device.asset_condition ? `<span class="asset-tag">${esc(conditionLabel(device.asset_condition))}</span>` : ''}
                    ${archived ? `<span class="asset-tag is-muted">${esc(Lang.t('assetArchived'))}</span>` : ''}</div>
            </div>
            <div class="asset-head-actions">
                ${A.can.edit ? `<button type="button" class="btn-primary" id="dv-edit">${Icon('pencil', 15)}<span>${esc(Lang.t('edit'))}</span></button>` : ''}
                ${A.can.edit && !archived ? `<button type="button" class="btn-secondary" id="dv-assign">${Icon('user-round-cog', 15)}<span>${esc(Lang.t('assetAssign'))}</span></button>` : ''}
                <button type="button" class="btn-secondary" id="dv-label">${Icon('tag', 15)}<span>${esc(Lang.t('assetPrintLabel'))}</span></button>
                <button type="button" class="btn-secondary" id="dv-defect">${Icon('triangle-alert', 15)}<span>${esc(Lang.t('assetReportDefect'))}</span></button>
                <button type="button" class="btn-ghost btn-icon" id="dv-more" aria-label="${esc(Lang.t('assetMoreActions'))}" title="${esc(Lang.t('assetMoreActions'))}">${Icon('ellipsis', 16)}</button>
            </div>
        </div>
        <div class="asset-tabs" role="tablist">${TABS.map(([key, icon, text]) => `
            <button type="button" role="tab" class="asset-tab${key === activeTab ? ' is-active' : ''}" data-tab="${key}" aria-selected="${key === activeTab}">${Icon(icon, 14)}<span>${esc(Lang.t(text))}</span></button>`).join('')}</div>
        <div id="dv-pane"></div>`;
    const pane = root.querySelector('#dv-pane');
    const show = async tab => {
        activeTab = tab;
        root.querySelectorAll('.asset-tab').forEach(btn => { btn.classList.toggle('is-active', btn.dataset.tab === tab); btn.setAttribute('aria-selected', String(btn.dataset.tab === tab)); });
        pane.innerHTML = `<p class="hint">${esc(Lang.t('loading'))}</p>`;
        if (tab === 'overview') pane.innerHTML = overview(device, fields, children, parent);
        if (tab === 'files') await renderFiles(pane, device);
        if (tab === 'maintenance') await renderDeviceMaintenance(pane, device);
        if (tab === 'contracts') await renderDeviceContracts(pane, device);
        if (tab === 'tickets') await renderTickets(pane, device);
        if (tab === 'history') await renderHistory(pane, device, fields);
        icons();
    };
    root.querySelectorAll('.asset-tab').forEach(btn => btn.onclick = () => show(btn.dataset.tab));
    const reload = () => renderDevice(root, id);
    root.querySelector('#dv-edit')?.addEventListener('click', () => openDeviceEditor(device, reload));
    root.querySelector('#dv-assign')?.addEventListener('click', () => openAssignDialog(device, reload));
    const plan = device.location_id ? planFor(device.location_id) : null;
    root.querySelector('#dv-label').onclick = () => openLabelPrint({ target: 'device', ids: [device.id] });
    root.querySelector('#dv-defect').onclick = () => openDefectTicket(device, () => { activeTab = 'tickets'; reload(); });
    root.querySelector('#dv-more').onclick = event => {
        const rect = event.currentTarget.getBoundingClientRect();
        UI.contextMenu([
            ...(A.can.edit ? [{ icon: 'copy', label: Lang.t('assetDuplicate'), run: () => openDeviceEditor({ ...device, id: null, inventory_number: '', serial_number: null, notes: device.notes }, saved => { location.hash = `device/${saved.id}`; }) }] : []),
            ...(A.can.edit ? [{ icon: archived ? 'archive-restore' : 'archive', label: Lang.t(archived ? 'assetRestoreAction' : 'assetArchiveAction'), run: () => toggleArchive(device, reload) }] : []),
            ...(plan ? [{ icon: 'map', label: Lang.t('assetShowOnPlan'), run: () => { location.hash = `plan/${plan}?device=${device.id}`; } }] : []),
            { icon: 'link', label: Lang.t('assetCopyLink'), run: () => UI.copyText(`${A.publicOrigin || location.origin}/a/${device.id}`) },
            ...(A.can.lifecycle ? [{ icon: 'trash-2', label: Lang.t('assetDeletePermanently'), danger: true, run: () => deleteDevice(device) }] : [])
        ], rect.left, rect.bottom + 4);
    };
    await show(activeTab);
}

const dl = rows => {
    const visible = rows.filter(([, value]) => value !== null && value !== undefined && value !== '');
    return visible.length ? `<dl class="asset-dl">${visible.map(([term, value, raw]) => `<dt>${esc(term)}</dt><dd>${raw ? value : esc(value)}</dd>`).join('')}</dl>` : `<p class="hint">–</p>`;
};

function overview(device, fields, children, parent) {
    const visibleFields = fields;
    const custom = visibleFields.length ? `<dl class="asset-dl">${visibleFields.map(field => `<dt>${esc(field.label)}</dt><dd>${fieldDisplay(field, device.custom?.[field.key])}</dd>`).join('')}</dl>` : '';
    return `<div class="asset-grid-2">
        <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetGeneral'))}</h2>${dl([
            [Lang.t('inventoryNumber'), device.inventory_number], [Lang.t('assetCategory'), categoryName(device.category_id)],
            [Lang.t('assetManufacturer'), device.manufacturer], [Lang.t('assetModel'), device.model], [Lang.t('serialNumber'), device.serial_number],
            [Lang.t('status'), statusLabel(device.status)], [Lang.t('assetCondition'), conditionLabel(device.asset_condition)]])}</section>
        <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetAssignment'))}</h2>${dl([
            [Lang.t('assignedPerson'), userName(device.assigned_user_id)], [Lang.t('location'), locationText(device)],
            [Lang.t('assetOrgUnit'), device.org_unit_id ? pathOf(A.orgUnits, device.org_unit_id) : ''], [Lang.t('assetCostCenter'), device.cost_center],
            [Lang.t('assetParentDevice'), parent ? `<a href="#device/${esc(parent.id)}">${esc(parent.inventory_number)} · ${esc(parent.name)}</a>` : '', true]])}</section>
        <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetProcurement'))}</h2>${dl([
            [Lang.t('assetSupplier'), device.supplier], [Lang.t('purchaseDate'), fmtDay(device.purchase_date)],
            [Lang.t('assetPurchasePrice'), fmtMoney(device.purchase_price, device.currency)], [Lang.t('warrantyUntil'), fmtDay(device.warranty_until)],
            [Lang.t('assetCreatedAt'), fmtDateTime(device.created_at)], [Lang.t('assetUpdatedAt'), fmtDateTime(device.updated_at)]])}</section>
        ${custom ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetCustomFields'))}</h2>${custom}</section>` : ''}
        ${children.length ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetChildDevices'))}</h2><ul class="asset-link-list">${children.map(child => `
            <li><a href="#device/${esc(child.id)}"><span class="asset-mono">${esc(child.inventory_number)}</span> ${esc(child.name)}</a>${statusBadge(child.status)}</li>`).join('')}</ul></section>` : ''}
        ${device.notes ? `<section class="card asset-card asset-span-2"><h2 class="asset-card-title">${esc(Lang.t('notes'))}</h2><p class="asset-pre">${esc(device.notes)}</p></section>` : ''}
    </div>`;
}

async function renderFiles(pane, device) {
    const result = await Api.files(device.id);
    if (!result.ok) { pane.innerHTML = emptyState('circle-alert', Lang.t('requestFailed')); return; }
    const files = result.data.files || [];
    const size = bytes => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
    const url = file => `/api/v2/uploads/${encodeURIComponent(file.id)}/content`;
    pane.innerHTML = `
        <section class="card asset-card">
            <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetTabFiles'))}</h2>
                ${A.can.edit ? `<label class="btn-secondary btn-sm asset-upload">${Icon('upload', 14)}<span>${esc(Lang.t('assetUploadFiles'))}</span><input type="file" id="dv-file-input" multiple hidden></label>` : ''}</div>
            <p class="hint">${esc(Lang.t('assetFilesHint'))}</p>
            ${files.length ? `<ul class="asset-files">${files.map(file => `
                <li data-id="${esc(file.id)}">
                    ${file.mime_type.startsWith('image/') ? `<img src="${esc(url(file))}" alt="" loading="lazy" class="asset-thumb">` : `<span class="asset-file-icon">${Icon(file.mime_type === 'application/pdf' ? 'file-text' : 'file', 18)}</span>`}
                    <div class="asset-file-main"><a href="${esc(url(file))}" download>${esc(file.filename)}</a>
                        <small class="hint">${esc(size(file.size_bytes))} · ${esc(file.uploaded_by_username)} · ${esc(fmtDateTime(file.created_at))}</small></div>
                    ${A.can.edit ? `<select data-kind aria-label="${esc(Lang.t('assetFileKind'))}">${FILE_KINDS.map(kind => `<option value="${kind}"${kind === file.kind ? ' selected' : ''}>${esc(label('assetFileKind_', kind))}</option>`).join('')}</select>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-delete aria-label="${esc(Lang.t('delete'))}" title="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button>`
                        : `<span class="asset-tag">${esc(label('assetFileKind_', file.kind))}</span>`}
                </li>`).join('')}</ul>` : emptyState('paperclip', Lang.t('assetNoFiles'))}
        </section>`;
    const input = pane.querySelector('#dv-file-input');
    if (input) input.onchange = async () => {
        const chosen = [...input.files];
        input.value = '';
        if (!chosen.length) return;
        UI.toast(Lang.t('assetUploading'));
        const { saved, errors } = await Store.uploadFiles(chosen, file => Store.saveChunkedAttachment(file, { device_id: device.id }));
        if (errors.length) UI.toast(errors.join(' · '));
        else UI.toast(Lang.format('assetFilesUploaded', { count: saved.length }));
        renderFiles(pane, device).then(icons);
    };
    pane.querySelectorAll('li[data-id]').forEach(item => {
        item.querySelector('[data-kind]')?.addEventListener('change', async event => {
            const r = await Api.setFileKind(device.id, item.dataset.id, event.target.value);
            if (!r.ok) fail(r);
        });
        item.querySelector('[data-delete]')?.addEventListener('click', async () => {
            if (!(await confirmAction(Lang.t('assetDeleteFileConfirm')))) return;
            const r = await Api.deleteFile(device.id, item.dataset.id);
            if (!r.ok) return fail(r);
            renderFiles(pane, device).then(icons);
        });
    });
}

async function renderTickets(pane, device) {
    const result = await Api.tickets(device.id);
    const tickets = result.ok ? result.data.tickets || [] : [];
    pane.innerHTML = `<section class="card asset-card">
        <div class="asset-card-head"><h2 class="asset-card-title">${esc(Lang.t('assetTabTickets'))}</h2>
            <button type="button" class="btn-secondary btn-sm" id="dv-ticket-new">${Icon('plus', 14)}<span>${esc(Lang.t('assetReportDefect'))}</span></button></div>
        ${tickets.length ? `<ul class="asset-link-list">${tickets.map(ticket => `
            <li><a href="admin.html?ticket=${encodeURIComponent(ticket.id)}"><span class="asset-mono">${esc(ticket.ticket_number)}</span> ${esc(ticket.title)}</a>
                <span class="hint">${esc(ticket.status)} · ${esc(fmtDateTime(ticket.created_at))}</span></li>`).join('')}</ul>` : emptyState('ticket', Lang.t('assetNoTickets'))}
    </section>`;
    pane.querySelector('#dv-ticket-new').onclick = () => openDefectTicket(device, () => renderTickets(pane, device).then(icons));
}

// Verlauf: eine Zeile je Aktion; Aenderungen als "Feld: alt -> neu" in lesbaren Werten.
// Woher ein "kind" stammt, ergibt sich erst aus der Aktion (Datei, Vertrag, Wartung, ...).
const KIND_PREFIX = [['device.file', 'assetFileKind_'], ['contract', 'assetContractKind_'], ['label_template', 'assetLabelKind_'],
    ['location', 'assetLocationKind_'], ['org_unit', 'assetOrgKind_'], ['', 'assetMaintKind_']];
export function historyValue(key, value, fields = [], action = '') {
    if (value === null || value === undefined || value === '') return '–';
    if (key === 'result') return label('assetMaintResult_', value);
    if (key === 'kind') return label(KIND_PREFIX.find(([start]) => String(action).startsWith(start))[1], value);
    if (key === 'status' || key === 'missing_status') return statusLabel(value);
    if (key === 'assigned_user_id') return userName(value);
    if (key === 'location_id') return pathOf(A.locations, value) || value;
    if (key === 'org_unit_id') return pathOf(A.orgUnits, value) || value;
    if (key === 'category_id') return categoryName(value) || value;
    if (key === 'asset_condition') return conditionLabel(value);
    if (/(_date|_until|_on|next_due)$/.test(key)) return fmtDay(value) || value;
    if (typeof value === 'boolean') return Lang.t(value ? 'yes' : 'no');
    if (key.startsWith('custom.')) {
        const field = fields.find(f => f.key === key.slice(7));
        if (field && ['user', 'location'].includes(field.type)) return historyValue(field.type === 'user' ? 'assigned_user_id' : 'location_id', value);
    }
    return Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value);
}
export function historyKey(key, fields = []) {
    if (key.startsWith('custom.')) return fields.find(field => field.key === key.slice(7))?.label || key.slice(7);
    return label('assetField_', key);
}
export function historyDetail(detail, fields = [], action = '') {
    if (!detail || typeof detail !== 'object') return '';
    const items = Object.entries(detail).map(([key, value]) => {
        if (key === 'notes') return `<li>${esc(historyKey(key))}: ${esc(Lang.t('assetChanged'))}</li>`;
        if (value && typeof value === 'object' && !Array.isArray(value) && 'to' in value) {
            return `<li>${esc(historyKey(key, fields))}: <span class="asset-old">${esc(historyValue(key, value.from, fields, action))}</span> → ${esc(historyValue(key, value.to, fields, action))}</li>`;
        }
        if (key === 'ticket_id') return `<li><a href="admin.html?ticket=${encodeURIComponent(value)}">${esc(Lang.t('assetOpenTicket'))}</a></li>`;
        return `<li>${esc(historyKey(key, fields))}: ${esc(historyValue(key, value, fields, action))}</li>`;
    });
    return items.length ? `<ul>${items.join('')}</ul>` : '';
}
export const actionLabel = action => label('assetAction_', String(action).replace(/\./g, '_'));

async function renderHistory(pane, device, fields) {
    const result = await Api.history(device.id);
    const entries = result.ok ? result.data.entries || [] : [];
    pane.innerHTML = `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetTabHistory'))}</h2>
        ${entries.length ? `<ol class="asset-timeline">${entries.map(entry => `
            <li><div class="asset-timeline-head"><strong>${esc(actionLabel(entry.action))}</strong><span class="hint">${esc(entry.actor_username)} · ${esc(fmtDateTime(entry.created_at))}</span></div>
                ${historyDetail(entry.detail, fields, entry.action)}</li>`).join('')}</ol>` : emptyState('history', Lang.t('assetNoHistory'))}</section>`;
}

async function toggleArchive(device, done) {
    const archived = !!device.archived_at;
    if (!archived && !(await confirmAction(Lang.format('assetArchiveConfirm', { name: device.name })))) return;
    const result = await Api.updateDevice(device.id, { archived: !archived });
    if (!result.ok) return fail(result);
    UI.toast(Lang.t(archived ? 'assetRestored' : 'assetArchivedDone'));
    done();
}

async function deleteDevice(device) {
    if (!(await confirmAction(Lang.format('assetDeleteConfirm', { name: `${device.inventory_number} · ${device.name}` }), Lang.t('assetDeleteConfirmDetail')))) return;
    const result = await Api.deleteDevice(device.id);
    if (!result.ok) return fail(result);
    UI.toast(Lang.t('assetDeleted'));
    location.hash = 'devices';
}

// Defekt melden: legt ein Ticket mit diesem Geraet an (Kategorie aus den Grundeinstellungen, falls gesetzt).
export function openDefectTicket(device, done) {
    const modal = dialog({
        id: 'asset-defect-dialog', icon: 'triangle-alert', size: 'md', title: Lang.t('assetReportDefect'),
        body: `<p class="hint">${esc(Lang.format('assetDefectHint', { name: `${device.inventory_number} · ${device.name}` }))}</p>
            <div class="field"><label for="df-title">${esc(Lang.t('subject'))}</label><input type="text" id="df-title" maxlength="255" value="${esc(Lang.format('assetDefectTitle', { name: device.name, number: device.inventory_number }))}"></div>
            <div class="field"><label for="df-desc">${esc(Lang.t('description'))}</label><textarea id="df-desc" rows="5" maxlength="50000"></textarea></div>
            <div class="field"><label for="df-prio">${esc(Lang.t('priority'))}</label><select id="df-prio">
                ${['Niedrig', 'Normal', 'Hoch', 'Kritisch'].map(p => `<option value="${p}"${p === 'Normal' ? ' selected' : ''}>${esc(Lang.t(({ Niedrig: 'low', Normal: 'normal', Hoch: 'high', Kritisch: 'critical' })[p]))}</option>`).join('')}</select></div>
            <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="df-save">${Icon('send', 15)}<span>${esc(Lang.t('assetCreateTicket'))}</span></button></div>`
    });
    modal.querySelector('#df-save').onclick = async () => {
        const title = modal.querySelector('#df-title').value.trim();
        const description = modal.querySelector('#df-desc').value.trim();
        if (!title || !description) return UI.toast(Lang.t('fillFields'));
        const result = await Api.createTicket({ title, description, priority: modal.querySelector('#df-prio').value, device_id: device.id,
            ...(A.config.defectCategory ? { category: A.config.defectCategory } : {}) });
        if (!result.ok) return fail(result);
        modal.remove();
        UI.toast(Lang.t('assetTicketCreated'));
        done?.();
    };
}

// --- Formular ---------------------------------------------------------------------------------------------
export function openDeviceEditor(device, onSaved) {
    if (!A.categories.some(category => !category.archived)) return UI.toast(Lang.t(A.can.settings ? 'assetCreateCategoryFirst' : 'assetNoCategories'));
    const creating = !device?.id;
    const d = device || { status: A.config.statuses.find(status => status.key === 'in_stock') ? 'in_stock' : A.config.statuses[0]?.key, currency: A.config.currency };
    const firstCategory = A.categories.find(category => !category.archived)?.id || '';
    const modal = dialog({
        id: 'asset-device-dialog', icon: creating ? 'plus' : 'pencil', size: 'lg', title: Lang.t(creating ? 'newDevice' : 'assetEditDevice'),
        body: `<form class="asset-form" id="dv-form" novalidate>
            <h3 class="asset-form-title">${esc(Lang.t('assetGeneral'))}</h3>
            <div class="form-grid">
                <div class="field"><label for="dv-category">${esc(Lang.t('assetCategory'))} *</label><select id="dv-category">${categoryOptions(d.category_id || firstCategory)}</select></div>
                <div class="field"><label for="dv-icon">${esc(Lang.t('assetIcon'))}</label>${iconFieldHtml('dv-icon', d.icon || '', categoryOf(d.category_id || firstCategory)?.icon || 'box')}
                    <small class="hint">${esc(Lang.t('assetDeviceIconHint'))}</small></div>
                <div class="field"><label for="dv-name">${esc(Lang.t('assetDeviceName'))} *</label><input type="text" id="dv-name" maxlength="255" value="${esc(d.name || '')}" required></div>
                <div class="field"><label for="dv-number">${esc(Lang.t('inventoryNumber'))}</label><input type="text" id="dv-number" maxlength="64" value="${esc(d.inventory_number || '')}" placeholder="${esc(Lang.t('assetNumberAuto'))}"></div>
                <div class="field"><label for="dv-serial">${esc(Lang.t('serialNumber'))}</label><input type="text" id="dv-serial" maxlength="128" value="${esc(d.serial_number || '')}"></div>
                <div class="field"><label for="dv-manufacturer">${esc(Lang.t('assetManufacturer'))}</label><input type="text" id="dv-manufacturer" maxlength="128" value="${esc(d.manufacturer || '')}" list="dv-manufacturers"></div>
                <div class="field"><label for="dv-model">${esc(Lang.t('assetModel'))}</label><input type="text" id="dv-model" maxlength="128" value="${esc(d.model || '')}"></div>
                <div class="field"><label for="dv-status">${esc(Lang.t('status'))}</label><select id="dv-status">${allowedStatuses(creating ? null : d.status).map(status => `<option value="${esc(status.key)}"${status.key === d.status ? ' selected' : ''}>${esc(statusLabel(status.key))}</option>`).join('')}</select></div>
                <div class="field"><label for="dv-condition">${esc(Lang.t('assetCondition'))}</label><select id="dv-condition">${conditionOptions(d.asset_condition || '', Lang.t('none'))}</select></div>
            </div>
            <h3 class="asset-form-title">${esc(Lang.t('assetAssignment'))}</h3>
            <div class="form-grid">
                <div class="field"><label for="dv-user">${esc(Lang.t('assignedPerson'))}</label><select id="dv-user">${userOptions(d.assigned_user_id || '', Lang.t('assetUnassigned'))}</select>
                    <small class="hint" id="dv-user-hint"></small></div>
                <div class="field"><label for="dv-location">${esc(Lang.t('location'))}</label><select id="dv-location">${treeOptions(A.locations, d.location_id || '', { empty: Lang.t('none') })}</select></div>
                <div class="field"><label for="dv-location-detail">${esc(Lang.t('assetLocationDetail'))}</label><input type="text" id="dv-location-detail" maxlength="128" value="${esc(d.location_detail || '')}" placeholder="${esc(Lang.t('assetLocationDetailPlaceholder'))}"></div>
                <div class="field"><label for="dv-org">${esc(Lang.t('assetOrgUnit'))}</label><select id="dv-org">${treeOptions(A.orgUnits, d.org_unit_id || '', { empty: Lang.t('none') })}</select></div>
                <div class="field"><label for="dv-cost">${esc(Lang.t('assetCostCenter'))}</label><input type="text" id="dv-cost" maxlength="64" value="${esc(d.cost_center || '')}"></div>
                <div class="field"><label for="dv-parent">${esc(Lang.t('assetParentDevice'))}</label><input type="text" id="dv-parent" maxlength="128" data-id="${esc(d.parent_device_id || '')}" placeholder="${esc(Lang.t('assetDeviceRefPlaceholder'))}"><small class="hint" id="dv-parent-hint"></small></div>
            </div>
            <h3 class="asset-form-title">${esc(Lang.t('assetProcurement'))}</h3>
            <div class="form-grid">
                <div class="field"><label for="dv-supplier">${esc(Lang.t('assetSupplier'))}</label><input type="text" id="dv-supplier" maxlength="128" value="${esc(d.supplier || '')}"></div>
                <div class="field"><label for="dv-purchase">${esc(Lang.t('purchaseDate'))}</label><input type="date" id="dv-purchase" value="${esc(d.purchase_date || '')}"></div>
                <div class="field"><label for="dv-price">${esc(Lang.t('assetPurchasePrice'))}</label><input type="number" id="dv-price" min="0" step="0.01" value="${esc(d.purchase_price ?? '')}"></div>
                <div class="field"><label for="dv-currency">${esc(Lang.t('assetCurrency'))}</label><input type="text" id="dv-currency" maxlength="3" value="${esc(d.currency || A.config.currency)}"></div>
                <div class="field"><label for="dv-warranty">${esc(Lang.t('warrantyUntil'))}</label><input type="date" id="dv-warranty" value="${esc(d.warranty_until || '')}"></div>
            </div>
            <div id="dv-custom-wrap"></div>
            <div class="field"><label for="dv-notes">${esc(Lang.t('notes'))}</label><textarea id="dv-notes" rows="3" maxlength="5000">${esc(d.notes || '')}</textarea><small class="hint">${esc(Lang.t('assetNotesHint'))}</small></div>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary" id="dv-save">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div>
        </form>`
    });
    const form = modal.querySelector('#dv-form');
    let fields = [];
    const renderCustom = () => {
        const previous = fields.length ? { ...(d.custom || {}), ...readFieldInputs(form, fields) } : (d.custom || {});
        fields = categoryOf(form.querySelector('#dv-category').value)?.fields || [];
        form.querySelector('#dv-custom-wrap').innerHTML = fields.length ? `<h3 class="asset-form-title">${esc(Lang.t('assetCustomFields'))}</h3>${fieldInputs(fields, previous, { canRestricted: !!A.can.settings, creating })}` : '';
        bindFieldInputs(form);
    };
    renderCustom();
    const categoryIcon = () => categoryOf(form.querySelector('#dv-category').value)?.icon || 'box';
    const drawIcon = bindIconField(form.querySelector('#dv-icon'), categoryIcon, Lang.t('assetIconDefault'));
    form.querySelector('#dv-category').onchange = () => { renderCustom(); drawIcon(); };
    // Gesperrte Status (z. B. ausgemustert) lassen keine Zuweisung an Personen zu.
    const statusSelect = form.querySelector('#dv-status');
    const userSelect = form.querySelector('#dv-user');
    const syncAssignable = () => {
        const status = statusOf(statusSelect.value);
        const blocked = status && !status.assignable;
        form.querySelector('#dv-user-hint').textContent = blocked && userSelect.value ? Lang.t('assetStatusNotAssignable') : '';
    };
    statusSelect.onchange = syncAssignable;
    userSelect.onchange = () => {
        // Zuweisen an eine Person setzt einen zuweisbaren Status ("In Benutzung"), falls der aktuelle es nicht ist.
        const status = statusOf(statusSelect.value);
        if (userSelect.value && status && !status.assignable) {
            const target = A.config.statuses.find(s => s.key === 'in_use' && [...statusSelect.options].some(o => o.value === 'in_use'))
                || A.config.statuses.find(s => s.assignable && [...statusSelect.options].some(o => o.value === s.key));
            if (target) statusSelect.value = target.key;
        }
        syncAssignable();
    };
    syncAssignable();
    const parent = form.querySelector('#dv-parent');
    const parentHint = form.querySelector('#dv-parent-hint');
    if (parent.dataset.id) Api.device(parent.dataset.id).then(r => { if (r.ok) { parent.value = r.data.device.inventory_number; parentHint.textContent = r.data.device.name; } });
    parent.onchange = async () => {
        const code = parent.value.trim();
        if (!code) { parent.dataset.id = ''; parentHint.textContent = ''; return; }
        const r = await Api.lookup(code);
        parent.dataset.id = r.ok ? r.data.device.id : '';
        parent.classList.toggle('is-invalid', !r.ok);
        parentHint.textContent = r.ok ? r.data.device.name : Lang.t('assetDeviceNotFound');
    };
    form.onsubmit = async event => {
        event.preventDefault();
        const name = val(form, '#dv-name');
        if (!name) { form.querySelector('#dv-name').classList.add('is-invalid'); return UI.toast(Lang.t('assetNameRequired')); }
        const price = num(form, '#dv-price');
        if (Number.isNaN(price)) return UI.toast(Lang.t('assetPriceInvalid'));
        if (parent.value.trim() && !parent.dataset.id) return UI.toast(Lang.t('assetDeviceNotFound'));
        const body = {
            name, category_id: form.querySelector('#dv-category').value, manufacturer: val(form, '#dv-manufacturer'), model: val(form, '#dv-model'),
            serial_number: val(form, '#dv-serial'), status: statusSelect.value, asset_condition: val(form, '#dv-condition'),
            assigned_user_id: val(form, '#dv-user'), location_id: val(form, '#dv-location'), location_detail: val(form, '#dv-location-detail'),
            org_unit_id: val(form, '#dv-org'), cost_center: val(form, '#dv-cost'), parent_device_id: parent.dataset.id || null,
            supplier: val(form, '#dv-supplier'), purchase_date: val(form, '#dv-purchase'), purchase_price: price,
            currency: (val(form, '#dv-currency') || A.config.currency).toUpperCase(), warranty_until: val(form, '#dv-warranty'),
            custom: readFieldInputs(form, fields), notes: val(form, '#dv-notes'), icon: form.querySelector('#dv-icon').dataset.value || null
        };
        const number = val(form, '#dv-number');
        if (number && number !== d.inventory_number) body.inventory_number = number;
        const save = form.querySelector('#dv-save');
        save.disabled = true;
        const result = creating ? await Api.createDevice(body) : await Api.updateDevice(d.id, body);
        save.disabled = false;
        if (!result.ok) {
            const problems = Array.isArray(result.data?.fields) ? result.data.fields : [];
            form.querySelectorAll('.is-invalid').forEach(el => el.classList.remove('is-invalid'));
            problems.forEach(problem => form.querySelector(`#cf-${problem.key}`)?.classList.add('is-invalid'));
            const first = problems[0];
            if (first) return UI.toast(`${fields.find(field => field.key === first.key)?.label || first.key}: ${label('assetFieldProblem_', first.problem)}`);
            return fail(result);
        }
        modal.remove();
        UI.toast(Lang.format(creating ? 'assetDeviceCreated' : 'assetDeviceSaved', { number: result.data.inventory_number }));
        onSaved?.(result.data);
    };
    icons();
}
