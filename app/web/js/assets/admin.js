/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Administration der Asset-Verwaltung: Kategorien mit eigenen Feldern, Status und erlaubte Uebergaenge,
// Organisationseinheiten und Standortbaum. Grundeinstellungen (Nummernkreis, Waehrung ...) bleiben in den Systemeinstellungen.
import { Utils } from '../utils.js';
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { A, Api, confirmAction, dialog, emptyState, enumOptions, esc, fail, filterRows, head, icons, label, noMatches, reloadCategories, reloadLocations,
    reloadOrgUnits, searchBox, statusLabel, treeOptions, treeOrder, val } from './core.js';
import { mountFieldDesigner } from './fields.js';
import { openLabelPrint } from './label-render.js';

const TABS = ['categories', 'statuses', 'locations', 'org_units'];
const TONES = ['neutral', 'info', 'ok', 'warn', 'bad'];
const LOCATION_KINDS = ['site', 'building', 'floor', 'room', 'storage', 'shelf'];
const ORG_UNIT_KINDS = ['company', 'department', 'team'];
// Wie DEFAULT_STATUSES auf dem Server (domain/devices.ts); Texte kommen aus dem Woerterbuch.
const DEFAULT_STATUSES = [
    { key: 'ordered', tone: 'info', assignable: false, locked: false }, { key: 'received', tone: 'info', assignable: false, locked: false },
    { key: 'in_stock', tone: 'neutral', assignable: false, locked: false }, { key: 'in_use', tone: 'ok', assignable: true, locked: false },
    { key: 'loaned', tone: 'ok', assignable: true, locked: false }, { key: 'maintenance', tone: 'warn', assignable: true, locked: false },
    { key: 'returned', tone: 'neutral', assignable: false, locked: false }, { key: 'retired', tone: 'bad', assignable: false, locked: true },
    { key: 'disposed', tone: 'bad', assignable: false, locked: true }, { key: 'lost', tone: 'bad', assignable: false, locked: true }
];
let currentTab = 'categories';

export async function renderAdmin(root, tab) {
    if (TABS.includes(tab)) currentTab = tab;
    root.innerHTML = `
        ${head(Lang.t('assetNavAdmin'), Lang.t('assetAdminHint'), `<a class="btn-secondary" href="admin.html#settings">${Icon('settings', 15)}<span>${esc(Lang.t('assetBasicSettings'))}</span></a>`)}
        <div class="asset-tabs" role="tablist">${TABS.map(key => `<a role="tab" class="asset-tab${key === currentTab ? ' is-active' : ''}" href="#admin/${key}" aria-selected="${key === currentTab}">${esc(Lang.t(`assetAdminTab_${key}`))}</a>`).join('')}</div>
        <div id="asset-admin-pane"></div>`;
    const pane = root.querySelector('#asset-admin-pane');
    if (currentTab === 'categories') await renderCategories(pane);
    if (currentTab === 'statuses') renderStatuses(pane);
    if (currentTab === 'locations') await renderTree(pane, 'locations');
    if (currentTab === 'org_units') await renderTree(pane, 'org_units');
}

// --- Kategorien ------------------------------------------------------------------------------------------------
async function renderCategories(pane) {
    await reloadCategories();
    const categories = [...A.categories].sort((a, b) => (a.archived - b.archived) || (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
    pane.innerHTML = `<section class="card asset-card">
        <div class="asset-card-head"><div><h2 class="asset-card-title">${esc(Lang.t('assetCategories'))}</h2><p class="hint">${esc(Lang.t('assetCategoriesHint'))}</p></div>
            <button type="button" class="btn-primary btn-sm" id="cat-new">${Icon('plus', 14)}<span>${esc(Lang.t('assetNewCategory'))}</span></button></div>
        ${categories.length > 1 ? `<div class="asset-filters">${searchBox('cat-q', Lang.t('assetCategorySearch'))}</div>` : ''}
        ${categories.length ? `${noMatches()}<div class="asset-table-wrap"><table class="asset-table"><thead><tr><th>${esc(Lang.t('name'))}</th><th>${esc(Lang.t('assetPrefix'))}</th>
            <th class="num">${esc(Lang.t('assetFieldsCount'))}</th><th class="num">${esc(Lang.t('assetDevicesCount'))}</th><th></th></tr></thead>
            <tbody>${categories.map(c => `<tr data-id="${esc(c.id)}" data-search="${esc(`${c.name} ${c.inventory_prefix || ''}`)}"${c.archived ? ' class="is-muted"' : ''}>
                <td>${Icon(c.icon || 'package', 15)} <button type="button" class="link-button" data-edit>${esc(c.name)}</button>${c.archived ? ` <span class="asset-tag is-muted">${esc(Lang.t('assetArchived'))}</span>` : ''}</td>
                <td class="asset-mono">${esc(c.inventory_prefix || A.config.inventoryPrefix)}</td><td class="num">${(c.fields || []).length}</td>
                <td class="num"><a href="#devices?category=${esc(c.id)}">${Utils.esc(c.device_count)}</a></td>
                <td class="asset-row-actions"><button type="button" class="btn-ghost btn-sm" data-archive>${esc(Lang.t(c.archived ? 'assetRestore' : 'assetArchive'))}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}"${c.device_count ? ' disabled' : ''}>${Icon('trash-2', 14)}</button></td></tr>`).join('')}</tbody></table></div>`
            : emptyState('shapes', Lang.t('assetNoCategoriesYet'))}
    </section>`;
    filterRows(pane.querySelector('#cat-q'), () => pane.querySelectorAll('tr[data-id]'), { empty: pane.querySelector('.asset-no-matches') });
    const refresh = () => renderCategories(pane).then(icons);
    pane.querySelector('#cat-new').onclick = () => openCategoryEditor(null, refresh);
    pane.querySelectorAll('tr[data-id]').forEach(row => {
        const category = categories.find(c => c.id === row.dataset.id);
        row.querySelector('[data-edit]').onclick = () => openCategoryEditor(category, refresh);
        row.querySelector('[data-archive]').onclick = async () => {
            const r = await Api.updateCategory(category.id, { archived: !category.archived });
            if (!r.ok) return fail(r);
            refresh();
        };
        row.querySelector('[data-delete]').onclick = async () => {
            if (!(await confirmAction(Lang.format('assetDeleteCategoryConfirm', { name: category.name })))) return;
            const r = await Api.deleteCategory(category.id);
            if (!r.ok) return fail(r);
            refresh();
        };
    });
}

async function openCategoryEditor(category, done) {
    const templates = await Api.templates();
    const list = templates.ok ? (templates.data.templates || []).filter(t => !t.archived) : [];
    const c = category || { name: '', icon: 'package', inventory_prefix: '', fields: [], sort_order: 0 };
    const modal = dialog({
        id: 'asset-category-dialog', icon: 'shapes', size: 'lg', title: Lang.t(category ? 'assetEditCategory' : 'assetNewCategory'),
        body: `<form class="asset-form" id="cat-form" novalidate>
            <div class="form-grid">
                <div class="field"><label for="cat-name">${esc(Lang.t('name'))} *</label><input type="text" id="cat-name" maxlength="128" value="${esc(c.name)}"></div>
                <div class="field"><label for="cat-icon">${esc(Lang.t('assetIcon'))}</label><input type="text" id="cat-icon" maxlength="40" value="${esc(c.icon || '')}" placeholder="laptop, monitor, printer ...">
                    <small class="hint">${esc(Lang.t('assetIconHint'))}</small></div>
                <div class="field"><label for="cat-prefix">${esc(Lang.t('assetPrefix'))}</label><input type="text" id="cat-prefix" maxlength="16" value="${esc(c.inventory_prefix || '')}" placeholder="${esc(A.config.inventoryPrefix)}">
                    <small class="hint">${esc(Lang.t('assetPrefixHint'))}</small></div>
                <div class="field"><label for="cat-template">${esc(Lang.t('assetDefaultLabel'))}</label><select id="cat-template"><option value="">${esc(Lang.t('assetDefaultLabelGlobal'))}</option>
                    ${list.map(t => `<option value="${esc(t.id)}"${t.id === c.label_template_id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>
                <div class="field"><label for="cat-sort">${esc(Lang.t('assetSortOrder'))}</label><input type="number" id="cat-sort" min="0" max="10000" step="1" value="${esc(c.sort_order ?? 0)}"></div>
            </div>
            <h3 class="asset-form-title">${esc(Lang.t('assetCustomFields'))}</h3>
            <p class="hint">${esc(Lang.t('assetCustomFieldsHint'))}</p>
            <div id="cat-fields"></div>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div>
        </form>`
    });
    const form = modal.querySelector('#cat-form');
    const designer = mountFieldDesigner(form.querySelector('#cat-fields'), c.fields || []);
    form.onsubmit = async event => {
        event.preventDefault();
        const problem = designer.problem();
        if (problem) return UI.toast(problem);
        const icon = (val(form, '#cat-icon') || 'package').toLowerCase();
        if (!/^[a-z0-9-]{1,40}$/.test(icon)) return UI.toast(Lang.t('assetIconInvalid'));
        const body = { name: val(form, '#cat-name'), icon, inventory_prefix: val(form, '#cat-prefix'), label_template_id: val(form, '#cat-template'),
            sort_order: Number(form.querySelector('#cat-sort').value) || 0, fields: designer.getValue() };
        if (!body.name) return UI.toast(Lang.t('fillFields'));
        const r = category ? await Api.updateCategory(category.id, body) : await Api.createCategory(body);
        if (!r.ok) return fail(r);
        modal.remove();
        UI.toast(Lang.t('assetSaved'));
        done();
    };
}

// --- Status und Uebergaenge -----------------------------------------------------------------------------------
function renderStatuses(pane) {
    let statuses = A.config.statuses.map(status => ({ ...status }));
    const transitions = Object.fromEntries(Object.entries(A.config.transitions || {}).map(([key, list]) => [key, [...list]]));
    const draw = () => {
        pane.innerHTML = `<section class="card asset-card">
            <div class="asset-card-head"><div><h2 class="asset-card-title">${esc(Lang.t('assetStatuses'))}</h2><p class="hint">${esc(Lang.t('assetStatusesHint'))}</p></div>
                <button type="button" class="btn-secondary btn-sm" id="st-add"${statuses.length >= 30 ? ' disabled' : ''}>${Icon('plus', 14)}<span>${esc(Lang.t('assetAddStatus'))}</span></button></div>
            <div class="asset-table-wrap"><table class="asset-table asset-status-table"><thead><tr><th>${esc(Lang.t('assetKey'))}</th><th>${esc(Lang.t('assetLabel'))}</th><th>${esc(Lang.t('assetTone'))}</th>
                <th>${esc(Lang.t('assetAssignable'))}</th><th>${esc(Lang.t('assetLocked'))}</th><th>${esc(Lang.t('assetAllowedNext'))}</th><th></th></tr></thead>
            <tbody>${statuses.map((status, index) => `<tr data-index="${index}">
                <td>${status._new ? `<input type="text" data-k="key" maxlength="32" value="${esc(status.key)}" aria-label="${esc(Lang.t('assetKey'))}">` : `<code>${esc(status.key)}</code>`}</td>
                <td><input type="text" data-k="label" maxlength="64" value="${esc(status.label || '')}" placeholder="${esc(label('assetStatus_', status.key))}" aria-label="${esc(Lang.t('assetLabel'))}"></td>
                <td><select data-k="tone" aria-label="${esc(Lang.t('assetTone'))}">${TONES.map(t => `<option value="${t}"${t === status.tone ? ' selected' : ''}>${esc(Lang.t(`assetTone_${t}`))}</option>`).join('')}</select></td>
                <td><input type="checkbox" data-k="assignable"${status.assignable ? ' checked' : ''} aria-label="${esc(Lang.t('assetAssignable'))}"></td>
                <td><input type="checkbox" data-k="locked"${status.locked ? ' checked' : ''} aria-label="${esc(Lang.t('assetLocked'))}"></td>
                <td><button type="button" class="btn-ghost btn-sm" data-next>${esc((transitions[status.key] || []).length ? (transitions[status.key] || []).map(statusLabel).join(', ') : Lang.t('assetAllAllowed'))}</button></td>
                <td class="asset-row-actions"><button type="button" class="btn-ghost btn-icon btn-sm" data-up title="${esc(Lang.t('assetMoveUp'))}" aria-label="${esc(Lang.t('assetMoveUp'))}"${index ? '' : ' disabled'}>${Icon('arrow-up', 14)}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-remove title="${esc(Lang.t('remove'))}" aria-label="${esc(Lang.t('remove'))}"${statuses.length > 1 ? '' : ' disabled'}>${Icon('trash-2', 14)}</button></td></tr>`).join('')}</tbody></table></div>
            <p class="hint">${esc(Lang.t('assetLockedHint'))}</p>
            <div class="asset-inline"><button type="button" class="btn-primary" id="st-save">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button>
                <button type="button" class="btn-ghost" id="st-reset">${esc(Lang.t('assetResetStatuses'))}</button></div>
        </section>`;
        const read = () => pane.querySelectorAll('tr[data-index]').forEach(row => {
            const status = statuses[Number(row.dataset.index)];
            const keyInput = row.querySelector('[data-k="key"]');
            if (keyInput) status.key = keyInput.value.trim().toLowerCase();
            status.label = row.querySelector('[data-k="label"]').value.trim();
            status.tone = row.querySelector('[data-k="tone"]').value;
            status.assignable = row.querySelector('[data-k="assignable"]').checked;
            status.locked = row.querySelector('[data-k="locked"]').checked;
        });
        pane.querySelector('#st-add').onclick = () => { read(); statuses.push({ key: '', label: '', tone: 'neutral', assignable: false, locked: false, _new: true }); draw(); icons(); };
        pane.querySelectorAll('tr[data-index]').forEach(row => {
            const index = Number(row.dataset.index);
            row.querySelector('[data-up]').onclick = () => { read(); [statuses[index - 1], statuses[index]] = [statuses[index], statuses[index - 1]]; draw(); icons(); };
            row.querySelector('[data-remove]').onclick = () => { read(); const [gone] = statuses.splice(index, 1); delete transitions[gone.key]; Object.values(transitions).forEach(list => { const i = list.indexOf(gone.key); if (i >= 0) list.splice(i, 1); }); draw(); icons(); };
            row.querySelector('[data-next]').onclick = () => {
                read();
                const status = statuses[index];
                if (!status.key) return UI.toast(Lang.t('assetStatusKeyFirst'));
                const modal = dialog({
                    id: 'asset-transition-dialog', icon: 'git-branch', size: 'sm', title: Lang.format('assetTransitionsFor', { name: status.label || statusLabel(status.key) }),
                    body: `<p class="hint">${esc(Lang.t('assetTransitionsHint'))}</p>
                        ${statuses.filter(s => s.key && s.key !== status.key).map(s => `<label class="check-row compact"><input type="checkbox" value="${esc(s.key)}"${(transitions[status.key] || []).includes(s.key) ? ' checked' : ''}><span>${esc(s.label || label('assetStatus_', s.key))}</span></label>`).join('')}
                        <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="tr-ok">${esc(Lang.t('assetApply'))}</button></div>`
                });
                modal.querySelector('#tr-ok').onclick = () => {
                    const chosen = [...modal.querySelectorAll('input:checked')].map(input => input.value);
                    if (chosen.length) transitions[status.key] = chosen; else delete transitions[status.key];
                    modal.remove();
                    draw(); icons();
                };
            };
        });
        pane.querySelector('#st-reset').onclick = async () => {
            if (!(await confirmAction(Lang.t('assetResetStatusesConfirm')))) return;
            save(DEFAULT_STATUSES.map(status => ({ ...status })), {});
        };
        pane.querySelector('#st-save').onclick = () => {
            read();
            const keys = new Set();
            for (const status of statuses) {
                if (!/^[a-z][a-z0-9_]{0,31}$/.test(status.key)) return UI.toast(Lang.format('assetStatusKeyInvalid', { key: status.key || '–' }));
                if (keys.has(status.key)) return UI.toast(Lang.format('assetStatusKeyDuplicate', { key: status.key }));
                if (!status.label && !DEFAULT_STATUSES.some(known => known.key === status.key)) return UI.toast(Lang.format('assetStatusLabelMissing', { key: status.key }));
                keys.add(status.key);
            }
            const clean = statuses.map(({ _new, label: text, ...rest }) => ({ ...rest, ...(text ? { label: text } : {}) }));
            const cleanTransitions = Object.fromEntries(Object.entries(transitions).filter(([key]) => keys.has(key)).map(([key, list]) => [key, list.filter(k => keys.has(k))]).filter(([, list]) => list.length));
            save(clean, cleanTransitions);
        };
    };
    const save = async (list, map) => {
        const r = await Api.saveDeviceConfig({ statuses: list, transitions: map });
        if (!r.ok) return fail(r);
        const probe = await Api.devices({ limit: 1 });
        if (probe.ok) A.config = probe.data.config || A.config;
        statuses = A.config.statuses.map(status => ({ ...status }));
        Object.keys(transitions).forEach(key => delete transitions[key]);
        Object.assign(transitions, A.config.transitions || {});
        UI.toast(Lang.t('assetSaved'));
        draw(); icons();
    };
    draw();
}

// --- Standorte und Organisationseinheiten (gleicher Baum-Editor) -----------------------------------------------
const TREE = {
    locations: {
        title: 'assetLocationsTree', hint: 'assetLocationsTreeHint', search: 'assetLocationSearch', kinds: LOCATION_KINDS, kindPrefix: 'assetLocationKind_', icon: 'map-pin', empty: 'assetNoLocations',
        nodes: () => A.locations, reload: reloadLocations, filter: 'location',
        create: body => Store.createLocation(body), update: (id, body) => Store.updateLocation(id, body), remove: id => Store.deleteLocation(id),
        extraFields: node => `<div class="field"><label for="tn-code">${esc(Lang.t('assetLocationCode'))}</label><input type="text" id="tn-code" maxlength="64" value="${esc(node.code || '')}" placeholder="B1-2.14"></div>
            <div class="field"><label for="tn-address">${esc(Lang.t('assetAddress'))}</label><input type="text" id="tn-address" maxlength="255" value="${esc(node.address || '')}"></div>`,
        readExtra: form => ({ code: val(form, '#tn-code'), address: val(form, '#tn-address') }),
        meta: node => [node.code ? `<span class="asset-mono">${esc(node.code)}</span>` : '', node.device_count ? `<a href="#devices?location=${esc(node.id)}">${esc(Lang.format('assetDevicesN', { count: node.device_count }))}</a>` : '',
            node.member_count ? esc(Lang.format('assetPeopleN', { count: node.member_count })) : ''].filter(Boolean).join(' · ')
    },
    org_units: {
        title: 'assetOrgUnits', hint: 'assetOrgUnitsHint', search: 'assetOrgUnitSearch', kinds: ORG_UNIT_KINDS, kindPrefix: 'assetOrgKind_', icon: 'building-2', empty: 'assetNoOrgUnits',
        nodes: () => A.orgUnits, reload: reloadOrgUnits, filter: 'org',
        create: body => Api.createOrgUnit(body), update: (id, body) => Api.updateOrgUnit(id, body), remove: id => Api.deleteOrgUnit(id),
        extraFields: node => `<div class="field"><label for="tn-cost">${esc(Lang.t('assetCostCenter'))}</label><input type="text" id="tn-cost" maxlength="64" value="${esc(node.cost_center || '')}"></div>`,
        readExtra: form => ({ cost_center: val(form, '#tn-cost') }),
        meta: node => [node.cost_center ? esc(`${Lang.t('assetCostCenter')}: ${node.cost_center}`) : '', node.device_count ? `<a href="#devices?org=${esc(node.id)}">${esc(Lang.format('assetDevicesN', { count: node.device_count }))}</a>` : ''].filter(Boolean).join(' · ')
    }
};

async function renderTree(pane, type) {
    const t = TREE[type];
    await t.reload();
    const nodes = t.nodes();
    const rows = treeOrder(nodes);
    pane.innerHTML = `<section class="card asset-card">
        <div class="asset-card-head"><div><h2 class="asset-card-title">${esc(Lang.t(t.title))}</h2><p class="hint">${esc(Lang.t(t.hint))}</p></div>
            <button type="button" class="btn-primary btn-sm" data-add="">${Icon('plus', 14)}<span>${esc(Lang.t('assetAddTopLevel'))}</span></button></div>
        ${rows.length > 1 ? `<div class="asset-filters">${searchBox(`tree-q-${type}`, Lang.t(t.search))}</div>${noMatches()}` : ''}
        ${rows.length ? `<ul class="asset-tree">${rows.map(({ node, depth }) => `<li class="asset-depth-${Math.min(depth, 6)}${node.archived ? ' is-muted' : ''}" data-id="${esc(node.id)}" data-parent="${esc(node.parent_id || '')}"
            data-search="${esc([node.name, node.code, node.address, node.cost_center, label(t.kindPrefix, node.kind)].filter(Boolean).join(' '))}">
            <span class="asset-tree-main">${Icon(t.icon, 14)} <strong>${esc(node.name)}</strong> <span class="asset-tag">${esc(label(t.kindPrefix, node.kind))}</span>${node.archived ? ` <span class="asset-tag is-muted">${esc(Lang.t('assetArchived'))}</span>` : ''}
                <small class="hint">${t.meta(node)}</small></span>
            <span class="asset-row-actions">
                <button type="button" class="btn-ghost btn-icon btn-sm" data-add="${esc(node.id)}" title="${esc(Lang.t('assetAddChild'))}" aria-label="${esc(Lang.t('assetAddChild'))}">${Icon('plus', 14)}</button>
                ${type === 'locations' && A.can.labels ? `<button type="button" class="btn-ghost btn-icon btn-sm" data-label title="${esc(Lang.t('assetPrintLabel'))}" aria-label="${esc(Lang.t('assetPrintLabel'))}">${Icon('tag', 14)}</button>` : ''}
                <button type="button" class="btn-ghost btn-icon btn-sm" data-edit title="${esc(Lang.t('edit'))}" aria-label="${esc(Lang.t('edit'))}">${Icon('pencil', 14)}</button>
                <button type="button" class="btn-ghost btn-icon btn-sm" data-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button>
            </span></li>`).join('')}</ul>` : emptyState(t.icon, Lang.t(t.empty))}
    </section>`;
    // Ein Treffer zeigt auch seine uebergeordneten Eintraege, sonst fehlte der Zusammenhang (Gebaeude, Etage ...).
    const byId = new Map([...pane.querySelectorAll('li[data-id]')].map(item => [item.dataset.id, item]));
    const ancestors = item => { const chain = []; let parent = byId.get(item.dataset.parent); while (parent && !chain.includes(parent)) { chain.push(parent); parent = byId.get(parent.dataset.parent); } return chain; };
    filterRows(pane.querySelector(`#tree-q-${type}`), () => byId.values(), { empty: pane.querySelector('.asset-no-matches'), related: ancestors });
    const refresh = () => renderTree(pane, type).then(icons);
    pane.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => openTreeEditor(type, null, btn.dataset.add || null, refresh));
    pane.querySelectorAll('li[data-id]').forEach(item => {
        const node = nodes.find(n => n.id === item.dataset.id);
        item.querySelector('[data-edit]').onclick = () => openTreeEditor(type, node, node.parent_id, refresh);
        item.querySelector('[data-label]')?.addEventListener('click', () => openLabelPrint({ target: 'location', ids: [node.id] }));
        item.querySelector('[data-delete]').onclick = async () => {
            if (!(await confirmAction(Lang.format('assetDeleteNodeConfirm', { name: node.name })))) return;
            const r = await t.remove(node.id);
            if (!r.ok) return fail(r);
            refresh();
        };
    });
}

function openTreeEditor(type, node, parentId, done) {
    const t = TREE[type];
    const n = node || { name: '', kind: t.kinds[Math.min(t.kinds.length - 1, parentId ? 1 : 0)] };
    const modal = dialog({
        id: 'asset-tree-dialog', icon: t.icon, size: 'md', title: Lang.t(node ? 'assetEditNode' : 'assetNewNode'),
        body: `<form class="asset-form" id="tn-form" novalidate><div class="form-grid">
            <div class="field"><label for="tn-name">${esc(Lang.t('name'))} *</label><input type="text" id="tn-name" maxlength="128" value="${esc(n.name)}"></div>
            <div class="field"><label for="tn-kind">${esc(Lang.t('assetKind'))}</label><select id="tn-kind">${enumOptions(t.kinds, t.kindPrefix, n.kind)}</select></div>
            <div class="field"><label for="tn-parent">${esc(Lang.t('assetParent'))}</label><select id="tn-parent">${treeOptions(t.nodes(), parentId || '', { empty: Lang.t('assetTopLevel'), exclude: node?.id || null })}</select></div>
            ${t.extraFields(n)}</div>
            ${node ? `<label class="check-row compact"><input type="checkbox" id="tn-archived"${n.archived ? ' checked' : ''}><span>${esc(Lang.t('assetArchived'))}</span></label>` : ''}
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div></form>`
    });
    const form = modal.querySelector('#tn-form');
    form.onsubmit = async event => {
        event.preventDefault();
        const body = { name: val(form, '#tn-name'), kind: form.querySelector('#tn-kind').value, parent_id: val(form, '#tn-parent'), ...t.readExtra(form) };
        if (node) body.archived = form.querySelector('#tn-archived').checked;
        if (!body.name) return UI.toast(Lang.t('fillFields'));
        const r = node ? await t.update(node.id, body) : await t.create(body);
        if (!r.ok) return fail(r);
        modal.remove();
        UI.toast(Lang.t('assetSaved'));
        done();
    };
}
