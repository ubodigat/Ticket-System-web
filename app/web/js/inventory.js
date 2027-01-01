/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Modul Geraeteverwaltung: die Seite inventar.html. Ein kleiner Hash-Router verteilt auf die Bereiche in js/assets/.
// Grundeinstellungen (Nummernkreis, Waehrung, Sichtbarkeit fuer Benutzer) stehen in den Systemeinstellungen.
import { Utils } from './utils.js';
import { q, Icon } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { Announcements } from './announcements.js';
import { A, Api, emptyState, errorText, esc, head, icons, loadBase, userName } from './assets/core.js';
import { renderDevices } from './assets/devices.js';
import { renderDevice } from './assets/device-detail.js';
import { renderScan, leaveScanner, bindHandScanner } from './assets/scan.js';
import { renderAudits, renderAudit, leaveAudit } from './assets/audits.js';
import { renderMaintenance } from './assets/maintenance.js';
import { renderContracts } from './assets/contracts.js';
import { renderLabels, renderDesigner, leaveDesigner } from './assets/label-designer.js';
import { renderOverview, renderReports, renderActivity } from './assets/reports.js';
import { renderAdmin } from './assets/admin.js';
import { renderFloorPlan } from './assets/floorplan.js';
import { startPickers } from './assets/pickers.js';

// Navigation; "right" blendet Eintraege ohne passendes Recht aus (der Server prueft trotzdem jede Aktion).
const NAV = [
    { key: 'overview', icon: 'layout-dashboard', text: 'assetNavOverview' },
    { key: 'devices', icon: 'boxes', text: 'assetNavDevices' },
    { key: 'scan', icon: 'scan-line', text: 'assetNavScan' },
    { key: 'people', icon: 'users', text: 'assetNavPeople' },
    { key: 'plan', icon: 'map', text: 'assetNavPlan' },
    { key: 'admin/locations', icon: 'map-pin', text: 'assetNavLocations', right: 'settings' },
    { key: 'audits', icon: 'clipboard-check', text: 'assetNavAudits' },
    { key: 'maintenance', icon: 'wrench', text: 'assetNavMaintenance' },
    { key: 'contracts', icon: 'file-signature', text: 'assetNavContracts' },
    { key: 'labels', icon: 'tag', text: 'assetNavLabels', right: 'labels' },
    { key: 'reports', icon: 'chart-no-axes-column', text: 'assetNavReports' },
    { key: 'activity', icon: 'history', text: 'assetNavActivity' },
    { key: 'admin', icon: 'sliders-horizontal', text: 'assetNavAdmin', right: 'settings' }
];
const SECTION_OF = { device: 'devices', audit: 'audits', label: 'labels' };

function parseHash() {
    const raw = decodeURIComponent(location.hash.replace(/^#/, ''));
    const [path, query = ''] = raw.split('?');
    const parts = path.split('/').filter(Boolean);
    return { name: parts[0] || 'overview', arg: parts[1] || '', params: new URLSearchParams(query) };
}

function renderNav(route) {
    const active = route.name === 'admin' && route.arg === 'locations' ? 'admin/locations' : (SECTION_OF[route.name] || route.name);
    q('#asset-nav').innerHTML = NAV.filter(item => !item.right || A.can[item.right]).map(item => `
        <a href="#${item.key}" class="asset-nav-link${item.key === active ? ' is-active' : ''}"${item.key === active ? ' aria-current="page"' : ''}>${Icon(item.icon, 16)}<span>${esc(Lang.t(item.text))}</span></a>`).join('');
}

// Personen mit ihren zugewiesenen Geraeten (Absprung in die gefilterte Liste).
async function renderPeople(root) {
    const result = await Api.devices({ archived: '0', limit: 100000 });
    if (!result.ok) { root.innerHTML = emptyState('circle-alert', errorText(result)); return; }
    const counts = new Map();
    (result.data.devices || []).forEach(device => { const key = device.assigned_user_id || ''; counts.set(key, (counts.get(key) || 0) + 1); });
    const people = A.users.map(user => ({ user, count: counts.get(user.id) || 0 })).sort((a, b) => b.count - a.count || (a.user.name || a.user.username).localeCompare(b.user.name || b.user.username));
    root.innerHTML = `
        ${head(Lang.t('assetNavPeople'), Lang.t('assetPeopleHint'))}
        <section class="card asset-card">
            <div class="asset-filters"><input type="search" id="pp-q" placeholder="${esc(Lang.t('search'))}" aria-label="${esc(Lang.t('search'))}">
                <a class="hint" href="#devices?user=none">${esc(Lang.format('assetUnassignedN', { count: counts.get('') || 0 }))}</a></div>
            <div class="asset-table-wrap"><table class="asset-table"><thead><tr><th>${esc(Lang.t('name'))}</th><th>${esc(Lang.t('assetUsername'))}</th><th>${esc(Lang.t('location'))}</th><th class="num">${esc(Lang.t('assetDevicesCount'))}</th></tr></thead>
            <tbody>${people.map(({ user, count }) => `<tr data-search="${esc(`${user.name || ''} ${user.username}`.toLowerCase())}">
                <td>${count ? `<a href="#devices?user=${esc(user.id)}">${esc(userName(user.id))}</a>` : esc(userName(user.id))}</td><td class="asset-mono">${esc(user.username)}</td>
                <td>${esc((user.locationIds || []).map(id => A.locations.find(l => l.id === id)?.name).filter(Boolean).join(', ') || '–')}</td><td class="num">${Utils.esc(count)}</td></tr>`).join('')}</tbody></table></div>
        </section>`;
    const search = root.querySelector('#pp-q');
    search.oninput = () => { const needle = search.value.trim().toLowerCase(); root.querySelectorAll('tr[data-search]').forEach(row => { row.hidden = !!needle && !row.dataset.search.includes(needle); }); };
}

let rendering = 0;
async function route() {
    const current = ++rendering;
    leaveDesigner();
    leaveScanner();
    leaveAudit();
    const r = parseHash();
    renderNav(r);
    const view = q('#asset-view');
    // Jeder Seitenwechsel bekommt einen eigenen Container; ein spaeterer Wechsel ersetzt ihn, die alte Darstellung
    // schreibt dann nur noch in einen abgehaengten Knoten.
    const target = document.createElement('div');
    target.className = 'asset-view-inner';
    target.innerHTML = `<div class="asset-loading">${esc(Lang.t('loading'))}</div>`;
    view.replaceChildren(target);
    try {
        switch (r.name) {
            case 'devices': await renderDevices(target, r.params); break;
            case 'device': await renderDevice(target, r.arg); break;
            case 'scan': await renderScan(target); break;
            case 'people': await renderPeople(target); break;
            case 'plan': await renderFloorPlan(target, r.arg, r.params); break;
            case 'audits': await renderAudits(target); break;
            case 'audit': await renderAudit(target, r.arg); break;
            case 'maintenance': await renderMaintenance(target); break;
            case 'contracts': await renderContracts(target); break;
            case 'labels': if (A.can.labels) await renderLabels(target); else target.innerHTML = emptyState('lock', Lang.t('assetNoPermission')); break;
            case 'label': if (A.can.labels) await renderDesigner(target, r.arg); else target.innerHTML = emptyState('lock', Lang.t('assetNoPermission')); break;
            case 'reports': await renderReports(target); break;
            case 'activity': await renderActivity(target); break;
            case 'admin': if (A.can.settings) await renderAdmin(target, r.arg); else target.innerHTML = emptyState('lock', Lang.t('assetNoPermission')); break;
            default: await renderOverview(target);
        }
    } catch (error) {
        console.error(error);
        target.innerHTML = emptyState('circle-alert', Lang.t('requestFailed'));
    }
    if (current !== rendering) return;
    document.title = `${Lang.t('inventory')} | ${q('#asset-nav .is-active span')?.textContent || ''}`;
    icons();
    window.scrollTo(0, 0);
}

export const Inventory = {
    init: async () => {
        await Store.getSettings();
        await Announcements.render(q('#announcement-banners'));
        if (!Store.modules.devices) { q('#inventory-off').hidden = false; return; }
        const base = await loadBase();
        if (base !== true) {
            q('#inventory-off').hidden = false;
            q('#inventory-off h2').textContent = Lang.t(base?.status === 403 ? 'assetNoPermission' : 'requestFailed');
            q('#inventory-off p').textContent = base?.status === 403 ? Lang.t('assetNoPermissionHint') : errorText(base);
            return;
        }
        q('#inventory-content').hidden = false;
        startPickers();
        // Alte Links (?device=<id>) auf die neue Geraeteseite umleiten.
        const linked = new URLSearchParams(location.search).get('device');
        if (linked && /^[0-9a-f-]{36}$/i.test(linked)) { history.replaceState(null, '', `inventar.html#device/${linked}`); }
        window.addEventListener('hashchange', route);
        bindHandScanner();
        await route();
    }
};
