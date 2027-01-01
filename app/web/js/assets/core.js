/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung (inventar.html): gemeinsamer Zustand, Serveraufrufe und Formatierung fuer alle Bereiche.
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from '../admin/core.js';
import '../admin/dialogs.js';

const json = { 'content-type': 'application/json' };
const enc = encodeURIComponent;
const call = request => Store.apiResult(request);
const get = path => ({ credentials: 'same-origin', cache: 'no-store' });
const send = (method, body) => ({ method, credentials: 'same-origin', headers: json, body: JSON.stringify(body ?? {}) });
const del = () => ({ method: 'DELETE', credentials: 'same-origin' });
const query = params => new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => [k, String(v)]));

// Jeder Aufruf liefert { ok, data } bzw. { ok: false, error } (Store.apiResult).
export const Api = {
    devices: filter => Store.getDevices(filter),
    device: id => call(fetch(`/api/v2/devices/${enc(id)}`, get())),
    createDevice: body => call(fetch('/api/v2/devices', send('POST', body))),
    updateDevice: (id, body) => call(fetch(`/api/v2/devices/${enc(id)}`, send('PATCH', body))),
    deleteDevice: id => call(fetch(`/api/v2/devices/${enc(id)}`, del())),
    bulk: (ids, changes) => call(fetch('/api/v2/devices/bulk', send('POST', { ids, changes }))),
    history: id => call(fetch(`/api/v2/devices/${enc(id)}/history`, get())),
    tickets: id => call(fetch(`/api/v2/devices/${enc(id)}/tickets`, get())),
    files: id => call(fetch(`/api/v2/devices/${enc(id)}/files`, get())),
    setFileKind: (id, fileId, kind) => call(fetch(`/api/v2/devices/${enc(id)}/files/${enc(fileId)}`, send('PATCH', { kind }))),
    deleteFile: (id, fileId) => call(fetch(`/api/v2/devices/${enc(id)}/files/${enc(fileId)}`, del())),
    summary: () => call(fetch('/api/v2/devices/summary', get())),
    lookup: code => call(fetch(`/api/v2/devices/lookup?code=${enc(code)}`, get())),
    importRows: body => call(fetch('/api/v2/devices/import', send('POST', body))),
    categories: () => call(fetch('/api/v2/asset-categories', get())),
    createCategory: body => call(fetch('/api/v2/asset-categories', send('POST', body))),
    updateCategory: (id, body) => call(fetch(`/api/v2/asset-categories/${enc(id)}`, send('PATCH', body))),
    deleteCategory: id => call(fetch(`/api/v2/asset-categories/${enc(id)}`, del())),
    orgUnits: () => call(fetch('/api/v2/org-units', get())),
    createOrgUnit: body => call(fetch('/api/v2/org-units', send('POST', body))),
    updateOrgUnit: (id, body) => call(fetch(`/api/v2/org-units/${enc(id)}`, send('PATCH', body))),
    deleteOrgUnit: id => call(fetch(`/api/v2/org-units/${enc(id)}`, del())),
    activity: params => call(fetch(`/api/v2/assets/activity?${query(params)}`, get())),
    templates: () => call(fetch('/api/v2/label-templates', get())),
    templateVersions: id => call(fetch(`/api/v2/label-templates/${enc(id)}/versions`, get())),
    createTemplate: body => call(fetch('/api/v2/label-templates', send('POST', body))),
    updateTemplate: (id, body) => call(fetch(`/api/v2/label-templates/${enc(id)}`, send('PATCH', body))),
    restoreTemplate: (id, version) => call(fetch(`/api/v2/label-templates/${enc(id)}/restore`, send('POST', { version }))),
    deleteTemplate: id => call(fetch(`/api/v2/label-templates/${enc(id)}`, del())),
    qr: (texts, ecc) => call(fetch('/api/v2/labels/qr', send('POST', { texts, ecc }))),
    logPrint: body => call(fetch('/api/v2/labels/print-jobs', send('POST', body))),
    printJobs: () => call(fetch('/api/v2/labels/print-jobs', get())),
    audits: () => call(fetch('/api/v2/inventory-audits', get())),
    audit: id => call(fetch(`/api/v2/inventory-audits/${enc(id)}`, get())),
    createAudit: body => call(fetch('/api/v2/inventory-audits', send('POST', body))),
    scanAudit: (id, body) => call(fetch(`/api/v2/inventory-audits/${enc(id)}/scan`, send('POST', body))),
    updateAuditItem: (id, itemId, body) => call(fetch(`/api/v2/inventory-audits/${enc(id)}/items/${enc(itemId)}`, send('PATCH', body))),
    closeAudit: (id, body) => call(fetch(`/api/v2/inventory-audits/${enc(id)}/close`, send('POST', body))),
    deleteAudit: id => call(fetch(`/api/v2/inventory-audits/${enc(id)}`, del())),
    maintenanceDue: days => call(fetch(`/api/v2/maintenance/due?days=${enc(days)}`, get())),
    maintenanceRecords: params => call(fetch(`/api/v2/maintenance/records?${query(params)}`, get())),
    deviceMaintenance: id => call(fetch(`/api/v2/devices/${enc(id)}/maintenance`, get())),
    createPlan: (id, body) => call(fetch(`/api/v2/devices/${enc(id)}/maintenance-plans`, send('POST', body))),
    updatePlan: (id, body) => call(fetch(`/api/v2/maintenance-plans/${enc(id)}`, send('PATCH', body))),
    deletePlan: id => call(fetch(`/api/v2/maintenance-plans/${enc(id)}`, del())),
    createRecord: (id, body) => call(fetch(`/api/v2/devices/${enc(id)}/maintenance-records`, send('POST', body))),
    deleteRecord: id => call(fetch(`/api/v2/maintenance-records/${enc(id)}`, del())),
    contracts: params => call(fetch(`/api/v2/contracts?${query(params)}`, get())),
    contract: id => call(fetch(`/api/v2/contracts/${enc(id)}`, get())),
    createContract: body => call(fetch('/api/v2/contracts', send('POST', body))),
    updateContract: (id, body) => call(fetch(`/api/v2/contracts/${enc(id)}`, send('PATCH', body))),
    deleteContract: id => call(fetch(`/api/v2/contracts/${enc(id)}`, del())),
    // Status und Uebergaenge; der Server fuegt deviceConfig schluesselweise mit den Grundeinstellungen zusammen.
    saveDeviceConfig: patch => call(fetch('/api/v2/settings', send('PATCH', { deviceConfig: patch }))),
    // Raumplan
    floorPlan: id => call(fetch(`/api/v2/floor-plans/${enc(id)}`, get())),
    savePlan: (id, body) => call(fetch(`/api/v2/floor-plans/${enc(id)}`, send('PUT', body))),
    removePlan: id => call(fetch(`/api/v2/floor-plans/${enc(id)}`, del())),
    saveArea: (id, areaId, body) => call(fetch(`/api/v2/floor-plans/${enc(id)}/areas/${enc(areaId)}`, send('PUT', body))),
    uploadPlanImage: (id, body) => call(fetch(`/api/v2/floor-plans/${enc(id)}/image`, send('PUT', body))),
    removePlanImage: id => call(fetch(`/api/v2/floor-plans/${enc(id)}/image`, del())),
    placeDevice: (id, body) => call(fetch(`/api/v2/devices/${enc(id)}/placement`, send('PUT', body))),
    createPlanItem: (id, body) => call(fetch(`/api/v2/floor-plans/${enc(id)}/items`, send('POST', body))),
    updatePlanItem: (id, itemId, body) => call(fetch(`/api/v2/floor-plans/${enc(id)}/items/${enc(itemId)}`, send('PUT', body))),
    removePlanItem: (id, itemId) => call(fetch(`/api/v2/floor-plans/${enc(id)}/items/${enc(itemId)}`, del())),
    // Eigene Symbole (Bilder) fuer Geraete und Plan-Objekte
    assetIcons: () => call(fetch('/api/v2/asset-icons', get())),
    uploadAssetIcon: body => call(fetch('/api/v2/asset-icons', send('POST', body))),
    removeAssetIcon: id => call(fetch(`/api/v2/asset-icons/${enc(id)}`, del())),
    createTicket: body => call(fetch('/api/v2/tickets', send('POST', body)))
};

// Gemeinsamer Zustand der Seite. Stammdaten laedt loadBase(); Bereiche lesen nur daraus.
export const A = {
    config: { statuses: [], transitions: {}, currency: 'EUR', warrantyWarningDays: 30, inventoryPrefix: 'IT-', numberPadding: 6 },
    can: {},
    categories: [],
    locations: [],
    orgUnits: [],
    users: [],
    me: null,
    loaded: false
};

export async function loadBase(force = false) {
    if (A.loaded && !force) return true;
    const [probe, categories, locations, orgUnits, users, me] = await Promise.all([
        Api.devices({ limit: 1 }), Api.categories(), Store.getLocations(true), Api.orgUnits(),
        Store.getUserDirectory().catch(() => []), Store.currentUser()
    ]);
    if (!probe.ok) return probe;
    A.config = probe.data.config || A.config;
    // Adresse fuer QR-Codes und Geraete-Links: die oeffentliche Adresse der Installation, sonst die aktuelle.
    A.publicOrigin = /^https:\/\/[^/]+$/.test(probe.data.public_origin || '') ? probe.data.public_origin : location.origin;
    A.can = probe.data.can || {};
    A.categories = categories.ok ? categories.data.categories || [] : [];
    A.locations = locations || [];
    A.orgUnits = orgUnits.ok ? orgUnits.data.org_units || [] : [];
    A.users = users || [];
    A.me = me;
    A.loaded = true;
    return true;
}
export const reloadLocations = async () => { A.locations = await Store.getLocations(true); };
export const reloadCategories = async () => { const r = await Api.categories(); if (r.ok) A.categories = r.data.categories || []; };
export const reloadOrgUnits = async () => { const r = await Api.orgUnits(); if (r.ok) A.orgUnits = r.data.org_units || []; };

// --- Formatierung --------------------------------------------------------------------------------------
export const esc = value => Utils.esc(value);
const locale = () => (Lang.current === 'en' ? 'en-GB' : 'de-DE');
export const fmtDay = value => {
    if (!value) return '';
    const time = Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(time) ? '' : new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }).format(time);
};
export const fmtDateTime = value => (value ? Utils.fmtDate(value) : '');
export const fmtMoney = (value, currency) => {
    if (value === null || value === undefined || value === '') return '';
    try { return new Intl.NumberFormat(locale(), { style: 'currency', currency: currency || A.config.currency || 'EUR' }).format(Number(value)); }
    catch { return `${Number(value).toFixed(2)} ${currency || ''}`.trim(); }
};
export const fmtNumber = value => new Intl.NumberFormat(locale()).format(Number(value) || 0);
export const todayIso = () => { const now = new Date(); return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10); };
export const daysUntil = iso => (iso ? Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / 86_400_000) : null);
// Bekannte Texte (Status, Zustand, Arten) kommen aus dem Woerterbuch, sonst bleibt der Schluessel stehen.
export const known = key => !!(Lang.translations[Lang.current] || Lang.translations.de)?.[key];
export const label = (prefix, key) => (key ? (known(`${prefix}${key}`) ? Lang.t(`${prefix}${key}`) : key) : '');

export const statusOf = key => A.config.statuses.find(status => status.key === key);
export const statusLabel = key => statusOf(key)?.label || label('assetStatus_', key);
export const statusBadge = key => `<span class="asset-status tone-${esc(statusOf(key)?.tone || 'neutral')}">${esc(statusLabel(key))}</span>`;
export const conditionLabel = key => label('assetCondition_', key);
export const categoryOf = id => A.categories.find(category => category.id === id);
export const categoryName = id => categoryOf(id)?.name || '';
export const userOf = id => A.users.find(user => user.id === id);
export const userName = id => { const user = userOf(id); return user ? (user.name || user.username) : (id ? Lang.t('assetUnknownPerson') : ''); };

// Baeume (Standorte, Organisation): Pfad "A › B › C" und eingerueckte Auswahllisten.
export function pathOf(nodes, id) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const parts = [];
    const seen = new Set();
    let current = byId.get(id);
    while (current && !seen.has(current.id)) { seen.add(current.id); parts.unshift(current.name); current = current.parent_id ? byId.get(current.parent_id) : null; }
    return parts.join(' › ');
}
export function treeOrder(nodes) {
    const children = new Map();
    nodes.forEach(node => { const key = node.parent_id && nodes.some(n => n.id === node.parent_id) ? node.parent_id : ''; children.set(key, [...(children.get(key) || []), node]); });
    const result = [];
    const visit = (key, depth) => (children.get(key) || []).sort((a, b) => a.name.localeCompare(b.name)).forEach(node => { result.push({ node, depth }); if (depth < 12) visit(node.id, depth + 1); });
    visit('', 0);
    return result;
}
export function treeOptions(nodes, selected, { empty = null, exclude = null, includeArchived = false } = {}) {
    const blocked = exclude ? descendants(nodes, exclude) : [];
    return (empty !== null ? `<option value="">${esc(empty)}</option>` : '') + treeOrder(nodes)
        .filter(({ node }) => (includeArchived || !node.archived || node.id === selected) && !blocked.includes(node.id))
        .map(({ node, depth }) => `<option value="${esc(node.id)}"${node.id === selected ? ' selected' : ''}>${Utils.esc('\u2003'.repeat(depth))}${esc(node.name)}${node.code ? ` (${esc(node.code)})` : ''}</option>`).join('');
}
export function descendants(nodes, rootId) {
    const result = [rootId];
    for (let i = 0; i < result.length; i += 1) nodes.forEach(node => { if (node.parent_id === result[i] && !result.includes(node.id)) result.push(node.id); });
    return result;
}
export const locationText = device => [device.location_id ? pathOf(A.locations, device.location_id) : '', device.location_detail || ''].filter(Boolean).join(' · ');
export const userOptions = (selected, empty) => `<option value="">${esc(empty)}</option>` + [...A.users]
    .sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username))
    .map(user => `<option value="${esc(user.id)}"${user.id === selected ? ' selected' : ''}>${esc(user.name || user.username)}${user.name ? ` (${esc(user.username)})` : ''}</option>`).join('');
export const adminOptions = (selected, empty) => `<option value="">${esc(empty)}</option>` + A.users.filter(user => user.role === 'admin' || user.role === 'superadmin')
    .map(user => `<option value="${esc(user.id)}"${user.id === selected ? ' selected' : ''}>${esc(user.name || user.username)}</option>`).join('');
export const categoryOptions = (selected, empty = null) => (empty !== null ? `<option value="">${esc(empty)}</option>` : '')
    + A.categories.filter(category => !category.archived || category.id === selected)
        .map(category => `<option value="${esc(category.id)}"${category.id === selected ? ' selected' : ''}>${esc(category.name)}</option>`).join('');
export const statusOptions = (selected, empty = null) => (empty !== null ? `<option value="">${esc(empty)}</option>` : '')
    + A.config.statuses.map(status => `<option value="${esc(status.key)}"${status.key === selected ? ' selected' : ''}>${esc(statusLabel(status.key))}</option>`).join('');
export const CONDITIONS = ['new', 'good', 'fair', 'poor', 'defective'];
export const conditionOptions = (selected, empty) => `<option value="">${esc(empty)}</option>`
    + CONDITIONS.map(key => `<option value="${key}"${key === selected ? ' selected' : ''}>${esc(conditionLabel(key))}</option>`).join('');
export const enumOptions = (keys, prefix, selected) => keys.map(key => `<option value="${Utils.esc(key)}"${key === selected ? ' selected' : ''}>${esc(label(prefix, key))}</option>`).join('');

// --- Meldungen, Dialoge, Dateien -------------------------------------------------------------------------
export function errorText(result) {
    const code = typeof result === 'string' ? result : result?.error;
    return known(`assetError_${code}`) ? Lang.t(`assetError_${code}`) : Store.moduleErrorMessage(code);
}
export const fail = result => { UI.toast(errorText(result)); return false; };
export const dialog = options => AdminBoard.openDialog(options);
export const confirmAction = (message, detail = '') => new Promise(resolve => {
    UI.confirm(message, () => resolve(true), detail);
    // Abbrechen schliesst nur den Dialog; nach kurzer Zeit gilt die Frage als verneint, falls nichts geklickt wird.
    const modal = q('#confirm-modal');
    modal?.querySelectorAll('#cm-no, #cm-no-head').forEach(button => button.addEventListener('click', () => resolve(false), { once: true }));
});
export const icons = () => { if (window.lucide) lucide.createIcons(); };
// Symbol eines Geraets oder Plan-Objekts: Symbolname der Bibliothek oder eigenes Bild ("img:<id>").
const CUSTOM_ICON = /^img:([0-9a-f-]{36})$/;
export function iconHtml(ref, size = 16, fallback = 'box') {
    const custom = CUSTOM_ICON.exec(String(ref || ''));
    if (custom) return `<img class="asset-icon-img" src="/api/v2/asset-icons/${esc(custom[1])}/image" alt="" width="${Number(size)}" height="${Number(size)}" draggable="false">`;
    return Icon(/^[a-z0-9-]{1,40}$/.test(String(ref || '')) ? ref : fallback, size);
}
export function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = name;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const fileStamp = () => todayIso();
// Tabellenkalkulationen fuehren Werte mit = + - @ als Formel aus: solchen Werten ein ' voranstellen.
export const safeCell = value => { const text = String(value ?? ''); return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text; };
export const csvCell = value => `"${safeCell(value).replace(/"/g, '""')}"`;
export const emptyState = (icon, text) => `<div class="empty-state asset-empty">${Icon(icon, 22)}<span>${esc(text)}</span></div>`;
// Suchfeld fuer eine schon dargestellte Liste; filterRows blendet Zeilen aus, deren Text den Begriff nicht enthaelt.
// "related" nimmt Zeilen mit dazu (im Baum die uebergeordneten Eintraege, damit der Treffer seinen Ort behaelt).
const listTerms = new Map();
export const searchBox = (id, placeholder) => `<div class="module-search asset-search">${Icon('search', 16)}<input type="search" id="${esc(id)}" value="${esc(listTerms.get(id) || '')}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></div>`;
export function filterRows(input, rows, { empty = null, related = null } = {}) {
    if (!input) return () => {};
    const run = () => {
        const term = input.value.trim().toLocaleLowerCase();
        listTerms.set(input.id, input.value);
        const all = [...rows()];
        const hits = new Set(all.filter(row => !term || (row.dataset.search || row.textContent).toLocaleLowerCase().includes(term)));
        if (term && related) [...hits].forEach(row => related(row).forEach(other => hits.add(other)));
        all.forEach(row => { row.hidden = !hits.has(row); });
        if (empty) empty.hidden = !term || hits.size > 0;
    };
    input.addEventListener('input', run);
    run();
    return run;
}
export const noMatches = () => `<p class="hint asset-no-matches" hidden>${esc(Lang.t('noMatches'))}</p>`;
export const go = hash => { if (location.hash === `#${hash}`) window.dispatchEvent(new Event('hashchange')); else location.hash = hash; };
export const canAny = (...rights) => rights.some(right => A.can[right]);
// Wert eines Formularfeldes: leere Texte werden zu null.
export const val = (root, selector) => { const value = root.querySelector(selector)?.value.trim() ?? ''; return value === '' ? null : value; };
export const num = (root, selector) => { const raw = root.querySelector(selector)?.value.trim().replace(',', '.') ?? ''; if (raw === '') return null; const n = Number(raw); return Number.isFinite(n) ? n : NaN; };
export const head = (title, hint, actions = '') => `
    <div class="asset-head"><div><h1>${esc(title)}</h1>${hint ? `<p class="hint">${esc(hint)}</p>` : ''}</div>${actions ? `<div class="asset-head-actions">${actions}</div>` : ''}</div>`;
export const button = (id, icon, text, cls = 'btn-secondary') => `<button type="button" class="${Utils.esc(cls)}" id="${Utils.esc(id)}">${Icon(icon, 15)}<span>${esc(text)}</span></button>`;
