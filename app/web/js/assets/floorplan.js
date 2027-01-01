/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Raumplan: Etage (oder ein anderer Standort) mit ihren Raeumen und Bueros als Flaechen und den Geraeten als Symbole.
// Ein Geraet in einen anderen Raum ziehen = diesem Raum zuordnen (Recht "Geraete bearbeiten"). Raeume einzeichnen,
// verschieben und den Grundriss hochladen gehoert zu den Grundeinstellungen. Positionen werden mit element.style
// gesetzt (CSSOM) -- die Inhaltsrichtlinie verbietet nur style-Attribute im Markup.
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import {
    A, Api, confirmAction, dialog, emptyState, enumOptions, errorText, esc, fail, head, iconHtml, known, icons, pathOf, reloadLocations, statusBadge,
    statusOf, treeOptions, userName, val
} from './core.js';
import { openAssignDialog } from './assign.js';
import { bindIconField, iconFieldHtml } from './icon-picker.js';
import { importPlanFile, PLAN_ACCEPT } from './plan-import.js';

const AREA_KINDS = ['room', 'storage', 'floor', 'building', 'shelf', 'site'];
// Moebel und Ausstattung (domain/floorPlans.ts PLAN_ITEM_KINDS): Symbol und Standardgroesse bei 1200 Plan-Einheiten.
const ITEM_KINDS = {
    desk: { icon: 'lamp-desk', w: 70, h: 35, group: 'furniture' }, chair: { icon: 'armchair', w: 22, h: 22, group: 'furniture' },
    table: { icon: 'table-2', w: 60, h: 40, group: 'furniture' }, meeting_table: { icon: 'presentation', w: 120, h: 50, group: 'furniture' },
    cabinet: { icon: 'archive', w: 45, h: 22, group: 'furniture' }, shelf: { icon: 'book-open', w: 60, h: 16, group: 'furniture' },
    sofa: { icon: 'sofa', w: 70, h: 30, group: 'furniture' }, plant: { icon: 'sprout', w: 16, h: 16, group: 'furniture' },
    whiteboard: { icon: 'presentation', w: 60, h: 8, group: 'furniture' }, kitchen: { icon: 'cooking-pot', w: 100, h: 30, group: 'furniture' },
    sink: { icon: 'droplet', w: 24, h: 20, group: 'furniture' }, toilet: { icon: 'toilet', w: 20, h: 26, group: 'furniture' },
    wall: { icon: '', w: 120, h: 6, group: 'building' }, door: { icon: 'door-open', w: 36, h: 8, group: 'building' },
    window: { icon: 'app-window', w: 50, h: 6, group: 'building' }, stairs: { icon: 'stairs-arrow-up-right', w: 50, h: 80, group: 'building' },
    elevator: { icon: 'arrow-up-down', w: 36, h: 36, group: 'building' }, column: { icon: 'circle-dot', w: 14, h: 14, group: 'building' },
    printer: { icon: 'printer', w: 26, h: 22, group: 'equipment' }, rack: { icon: 'server', w: 28, h: 40, group: 'equipment' },
    access_point: { icon: 'wifi', w: 16, h: 16, group: 'equipment' }, projector: { icon: 'projector', w: 18, h: 18, group: 'equipment' },
    screen: { icon: 'tv', w: 50, h: 8, group: 'equipment' }, camera: { icon: 'cctv', w: 16, h: 16, group: 'equipment' },
    network_socket: { icon: 'ethernet-port', w: 12, h: 12, group: 'equipment' }, power_socket: { icon: 'plug', w: 12, h: 12, group: 'equipment' },
    fire_extinguisher: { icon: 'fire-extinguisher', w: 14, h: 14, group: 'equipment' }, first_aid: { icon: 'briefcase-medical', w: 16, h: 16, group: 'equipment' },
    other: { icon: 'box', w: 24, h: 24, group: 'equipment' }
};
const ITEM_GROUPS = ['furniture', 'building', 'equipment'];
const kindOf = item => ITEM_KINDS[item.kind] || ITEM_KINDS.other;
const itemName = item => item.label || Lang.t(`assetPlanItem_${item.kind}`);
const MARKER = 0.022; // Abstand der automatisch angeordneten Symbole als Anteil der Planbreite
let state = null;

// Jeder aktive Standort kann einen Plan bekommen -- auch ein gerade angelegtes Gebaeude ohne Unterstandorte.
const planCandidates = () => A.locations.filter(location => !location.archived);
const PLAN_LOCATION_KINDS = ['site', 'building', 'floor', 'room'];
const toneOf = device => (device.asset_condition === 'defective' ? 'bad' : statusOf(device.status)?.tone || 'neutral');
const initials = id => (userName(id) || '').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();

// Plan zum Oeffnen: gewaehlter, sonst der erste mit Plan, sonst der erste Standort mit Unterstandorten.
function defaultPlan() {
    const candidates = planCandidates();
    return (candidates.find(location => location.has_plan) || candidates.find(location => location.kind === 'floor') || candidates[0])?.id || '';
}

export async function renderFloorPlan(root, id, params = new URLSearchParams()) {
    // Standorte frisch laden: auch an anderer Stelle (oder in einem anderen Tab) angelegte erscheinen sofort.
    await reloadLocations();
    const planId = id && A.locations.some(location => location.id === id) ? id : defaultPlan();
    const candidates = planCandidates();
    const canCreate = !!A.can.settings;
    root.innerHTML = `${head(Lang.t('assetNavPlan'), Lang.t('assetPlanHint'), `
        ${candidates.length ? `<select id="fp-select" aria-label="${esc(Lang.t('assetPlanChoose'))}">${treeOptions(candidates, planId)}</select>` : ''}
        ${canCreate ? `<button type="button" class="btn-secondary" id="fp-location-new" title="${esc(Lang.t('assetPlanNewLocation'))}">${Icon('map-pin-plus', 15)}<span>${esc(Lang.t('assetPlanNewLocation'))}</span></button>` : ''}`)}
        <div id="fp-body"></div>`;
    root.querySelector('#fp-select')?.addEventListener('change', event => { location.hash = `plan/${event.target.value}`; });
    root.querySelector('#fp-location-new')?.addEventListener('click', () => openNewLocation(planId));
    const body = root.querySelector('#fp-body');
    if (!planId) {
        body.innerHTML = `<section class="card asset-card fp-empty">
            ${Icon('map-pin', 28)}<h2>${esc(Lang.t('assetNoLocations'))}</h2>
            <p class="hint">${esc(Lang.t(canCreate ? 'assetPlanNoLocationsCreate' : 'assetPlanNoLocations'))}</p>
            ${canCreate ? `<div class="asset-inline"><button type="button" class="btn-primary" id="fp-first-location">${Icon('map-pin-plus', 15)}<span>${esc(Lang.t('assetPlanNewLocation'))}</span></button></div>` : ''}
        </section>`;
        body.querySelector('#fp-first-location')?.addEventListener('click', () => openNewLocation(''));
        icons();
        return;
    }
    const result = await Api.floorPlan(planId);
    if (!result.ok) { body.innerHTML = emptyState('circle-alert', errorText(result)); return; }
    state = { ...result.data, planId, editing: params.get('edit') === '1' && result.data.can.settings, focus: params.get('device') || '', root };
    if (!state.plan) return renderNoPlan(body);
    renderPlan(body);
}

function renderNoPlan(body) {
    const can = state.can.settings;
    body.innerHTML = `<section class="card asset-card fp-empty">
        ${Icon('map', 28)}<h2>${esc(Lang.format('assetPlanMissing', { name: state.location.name }))}</h2>
        <p class="hint">${esc(Lang.t(can ? 'assetPlanMissingHint' : 'assetPlanMissingReadOnly'))}</p>
        ${can ? `<div class="asset-inline"><button type="button" class="btn-primary" id="fp-create">${Icon('square-plus', 15)}<span>${esc(Lang.t('assetPlanCreate'))}</span></button>
            <label class="btn-secondary">${Icon('image-up', 15)}<span>${esc(Lang.t('assetPlanUpload'))}</span><input type="file" id="fp-upload" accept="${esc(PLAN_ACCEPT)}" hidden></label></div>
            <p class="hint">${esc(Lang.t('assetPlanFormatsHint'))}</p>` : ''}
    </section>`;
    body.querySelector('#fp-create')?.addEventListener('click', async () => {
        const saved = await Api.savePlan(state.planId, { width: 1200, height: 800 });
        if (!saved.ok) return fail(saved);
        await reloadLocations();
        location.hash = `plan/${state.planId}?edit=1`;
    });
    bindUpload(body.querySelector('#fp-upload'));
    icons();
}

function bindUpload(input) {
    if (!input) return;
    input.onchange = async () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        UI.toast(Lang.t('assetPlanImporting'));
        let image;
        try {
            image = await importPlanFile(file, { choosePage });
        } catch (error) {
            if (error?.code === 'cancelled') return;
            const key = `assetPlanImport_${error?.code || 'invalid'}`;
            return UI.toast(Lang.t(known(key) ? key : 'assetPlanImport_invalid'));
        }
        const saved = await Api.uploadPlanImage(state.planId, image);
        if (!saved.ok) return fail(saved);
        await reloadLocations();
        UI.toast(Lang.t('assetPlanImageSaved'));
        location.hash = `plan/${state.planId}?edit=1&v=${Date.now()}`;
    };
}

// Mehrseitiges PDF: Seite waehlen (Abbrechen = keine Seite).
function choosePage(pages) {
    return new Promise(resolve => {
        const modal = dialog({
            id: 'fp-pdf-page', icon: 'file-text', size: 'sm', title: Lang.t('assetPlanPdfPage'),
            body: `<form class="asset-form" id="fp-page-form" novalidate>
                <div class="field"><label for="fp-page">${esc(Lang.format('assetPlanPdfPageHint', { pages }))}</label><input type="number" id="fp-page" min="1" max="${Number(pages)}" value="1" required></div>
                <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('check', 15)}<span>${esc(Lang.t('assetPlanPdfUsePage'))}</span></button></div></form>`
        });
        let done = false;
        const finish = value => { if (done) return; done = true; resolve(value); };
        new MutationObserver((_, observer) => { if (!modal.isConnected) { observer.disconnect(); finish(0); } }).observe(document.body, { childList: true, subtree: true });
        modal.querySelector('#fp-page-form').onsubmit = event => {
            event.preventDefault();
            const page = Number(modal.querySelector('#fp-page').value);
            if (!Number.isInteger(page) || page < 1 || page > pages) return UI.toast(Lang.t('assetPlanPdfPageInvalid'));
            finish(page);
            modal.remove();
        };
        modal.querySelector('#fp-page').focus();
    });
}

// --- Geometrie -----------------------------------------------------------------------------------------------------

const areaById = id => state.areas.find(area => area.id === id);
// Rechteck (Plan-Einheiten), in dem ein Geraet erscheint: Flaeche seines Raums oder der ganze Plan.
function boxOf(device) {
    if (device.area_id) return areaById(device.area_id)?.rect || null;
    return { x: 0, y: 0, w: state.plan.width, h: state.plan.height };
}
// Lage aller Geraete: gespeicherte Lage, sonst der Reihe nach im Raum (unter dem Namen) angeordnet.
function layout() {
    const positions = new Map();
    const W = state.plan.width;
    const step = MARKER * W * 1.35;
    const counters = new Map();
    for (const device of state.devices) {
        const box = boxOf(device);
        if (!box) continue;
        if (device.plan_x !== null && device.plan_y !== null && (device.area_id || device.location_id === state.planId)) {
            positions.set(device.id, { x: box.x + device.plan_x * box.w, y: box.y + device.plan_y * box.h, auto: false });
            continue;
        }
        // Direkt am Standort ohne gespeicherte Lage: in der Seitenleiste, nicht im Plan.
        if (!device.area_id) continue;
        const index = counters.get(device.area_id) || 0;
        counters.set(device.area_id, index + 1);
        const perRow = Math.max(1, Math.floor((box.w - step * 0.4) / step));
        const top = Math.min(box.h * 0.5, Math.max(step * 1.1, box.h * 0.28));
        positions.set(device.id, {
            x: box.x + step * 0.75 + (index % perRow) * step,
            y: Math.min(box.y + box.h - step * 0.5, box.y + top + Math.floor(index / perRow) * step),
            auto: true
        });
    }
    return positions;
}
const pct = (value, total) => `${(value / total) * 100}%`;
const place = (el, rect) => {
    el.style.left = pct(rect.x, state.plan.width); el.style.top = pct(rect.y, state.plan.height);
    if (rect.w !== undefined) { el.style.width = pct(rect.w, state.plan.width); el.style.height = pct(rect.h, state.plan.height); }
};

// --- Darstellung ---------------------------------------------------------------------------------------------------

function renderPlan(body) {
    const { can, plan, editing } = state;
    const placed = state.areas.filter(area => area.rect);
    const unplacedAreas = state.areas.filter(area => !area.rect);
    const positions = layout();
    const loose = state.devices.filter(device => !positions.has(device.id));
    const membersOf = areaId => state.members.filter(member => member.area_id === areaId);
    body.innerHTML = `
        <div class="fp-toolbar">
            <div class="fp-legend">${['ok', 'info', 'warn', 'bad', 'neutral'].map(tone => `<span class="fp-legend-item"><span class="fp-dot tone-${tone}"></span>${esc(Lang.t(`assetPlanTone_${tone}`))}</span>`).join('')}</div>
            <div class="asset-inline">
                <input type="search" id="fp-search" placeholder="${esc(Lang.t('assetPlanSearch'))}" aria-label="${esc(Lang.t('assetPlanSearch'))}">
                ${can.settings ? `<button type="button" class="${editing ? 'btn-primary' : 'btn-secondary'}" id="fp-edit">${Icon(editing ? 'check' : 'pencil-ruler', 15)}<span>${esc(Lang.t(editing ? 'assetPlanDone' : 'assetPlanEdit'))}</span></button>` : ''}
            </div>
        </div>
        <div class="fp-layout">
            <div class="card fp-card">
                <div class="fp-stage${editing ? ' is-editing' : ''}${can.edit ? ' can-move' : ''}" id="fp-stage">
                    ${plan.image ? `<img class="fp-image" src="/api/v2/floor-plans/${esc(state.planId)}/image?v=${esc(plan.image)}" alt="${esc(Lang.format('assetPlanImageAlt', { name: state.location.name }))}" draggable="false">` : '<div class="fp-grid" aria-hidden="true"></div>'}
                    ${placed.map(area => `
                        <div class="fp-area kind-${esc(area.kind)}" data-area="${esc(area.id)}">
                            <div class="fp-area-label"><strong>${esc(area.name)}</strong>${area.code ? `<span>${esc(area.code)}</span>` : ''}
                                ${membersOf(area.id).length ? `<span class="fp-people" title="${esc(membersOf(area.id).map(member => userName(member.user_id)).join(', '))}">${Icon('users', 11)}${membersOf(area.id).length}</span>` : ''}</div>
                            ${area.has_plan ? `<a class="fp-area-open" href="#plan/${esc(area.id)}" title="${esc(Lang.t('assetPlanOpenRoom'))}" aria-label="${esc(Lang.t('assetPlanOpenRoom'))}">${Icon('zoom-in', 13)}</a>` : ''}
                            ${editing ? `<span class="fp-resize" data-resize="${esc(area.id)}" aria-hidden="true"></span>` : ''}
                        </div>`).join('')}
                    ${(state.items || []).map(item => itemHtml(item)).join('')}
                    ${state.devices.filter(device => positions.has(device.id)).map(device => markerHtml(device)).join('')}
                </div>
            </div>
            <aside class="fp-side">
                <section class="card asset-card" id="fp-detail">${detailHtml(null)}</section>
                ${loose.length ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanLoose'))}</h2>
                    <p class="hint">${esc(Lang.t(can.edit ? 'assetPlanLooseHint' : 'assetPlanLooseReadOnly'))}</p>
                    <ul class="fp-list">${loose.map(device => `<li><button type="button" class="fp-chip" data-chip="${esc(device.id)}">${iconHtml(device.icon, 14)}<span>${esc(device.inventory_number)} · ${esc(device.name)}</span></button></li>`).join('')}</ul></section>` : ''}
                ${can.edit ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanAddDevice'))}</h2>
                    <input type="search" id="fp-find" placeholder="${esc(Lang.t('assetPlanFindDevice'))}" aria-label="${esc(Lang.t('assetPlanFindDevice'))}">
                    <ul class="fp-list" id="fp-found"></ul></section>` : ''}
                ${editing ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanRooms'))}</h2>
                    ${unplacedAreas.length ? `<ul class="fp-list">${unplacedAreas.map(area => `<li class="fp-row"><span>${Icon('square-dashed', 14)} ${esc(area.name)}</span>
                        <button type="button" class="btn-ghost btn-sm" data-draw="${esc(area.id)}">${esc(Lang.t('assetPlanDraw'))}</button></li>`).join('')}</ul>` : `<p class="hint">${esc(Lang.t('assetPlanAllDrawn'))}</p>`}
                    <button type="button" class="btn-secondary btn-sm" id="fp-new-room">${Icon('plus', 14)}<span>${esc(Lang.t('assetPlanNewRoom'))}</span></button>
                    <div class="fp-side-actions">
                        <label class="btn-ghost btn-sm">${Icon('image-up', 14)}<span>${esc(Lang.t(plan.image ? 'assetPlanReplaceImage' : 'assetPlanUpload'))}</span><input type="file" id="fp-upload" accept="${esc(PLAN_ACCEPT)}" hidden></label>
                        ${plan.image ? `<button type="button" class="btn-ghost btn-sm" id="fp-image-remove">${Icon('image-off', 14)}<span>${esc(Lang.t('assetPlanRemoveImage'))}</span></button>` : ''}
                        <button type="button" class="btn-ghost btn-sm is-danger" id="fp-remove">${Icon('trash-2', 14)}<span>${esc(Lang.t('assetPlanRemove'))}</span></button>
                    </div>
                    <p class="hint">${esc(Lang.t('assetPlanEditHint'))}</p></section>
                    <section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanItems'))}</h2>
                    <p class="hint">${esc(Lang.t('assetPlanItemsHint'))}</p>
                    ${ITEM_GROUPS.map(group => `<h3 class="fp-palette-title">${esc(Lang.t(`assetPlanItemGroup_${group}`))}</h3>
                        <div class="fp-palette">${Object.entries(ITEM_KINDS).filter(([, kind]) => kind.group === group).map(([key, kind]) => `<button type="button" class="fp-palette-item" data-add-item="${esc(key)}" title="${esc(Lang.t(`assetPlanItem_${key}`))}">${kind.icon ? Icon(kind.icon, 15) : '<span class="fp-wall-swatch" aria-hidden="true"></span>'}<span>${esc(Lang.t(`assetPlanItem_${key}`))}</span></button>`).join('')}</div>`).join('')}
                    </section>` : ''}
            </aside>
        </div>`;
    const stage = body.querySelector('#fp-stage');
    stage.style.aspectRatio = `${plan.width} / ${plan.height}`;
    stage.querySelectorAll('[data-area]').forEach(el => place(el, areaById(el.dataset.area).rect));
    stage.querySelectorAll('[data-device]').forEach(el => { const p = positions.get(el.dataset.device); place(el, p); });
    stage.querySelectorAll('[data-item]').forEach(el => placeItem(el, itemById(el.dataset.item)));
    bindPlan(body, stage);
    icons();
    if (state.focus) select(state.focus, true);
}

const itemById = id => (state.items || []).find(item => item.id === id);
function placeItem(el, item, rect = item.rect, rotation = item.rotation) {
    place(el, rect);
    el.style.transform = rotation ? `rotate(${Number(rotation)}deg)` : '';
}
function itemHtml(item) {
    const kind = kindOf(item);
    const icon = item.icon || kind.icon;
    const name = itemName(item);
    const editing = state.editing;
    return `<div class="fp-item group-${esc(kind.group)} kind-${esc(item.kind)}" data-item="${esc(item.id)}" title="${esc(name)}"${editing ? ` tabindex="0" role="button" aria-label="${esc(name)}"` : ''}>
        ${icon ? `<span class="fp-item-icon">${iconHtml(icon, 14)}</span>` : ''}${item.label ? `<span class="fp-item-label">${esc(item.label)}</span>` : ''}
        ${editing ? '<span class="fp-resize" data-item-resize aria-hidden="true"></span>' : ''}</div>`;
}

function markerHtml(device) {
    const person = device.assigned_user_id ? userName(device.assigned_user_id) : '';
    return `<button type="button" class="fp-device tone-${esc(toneOf(device))}" data-device="${esc(device.id)}"
        title="${esc([`${device.inventory_number} · ${device.name}`, person, device.location_detail].filter(Boolean).join('\n'))}" aria-label="${esc(`${device.inventory_number} ${device.name}`)}">
        ${iconHtml(device.icon, 15)}${person ? `<span class="fp-initials">${esc(initials(device.assigned_user_id))}</span>` : ''}</button>`;
}

function detailHtml(device) {
    if (!device) {
        const total = state.devices.length;
        return `<h2 class="asset-card-title">${esc(state.location.name)}</h2>
            <p class="hint">${esc(pathOf(A.locations, state.planId))}</p>
            <dl class="asset-dl"><dt>${esc(Lang.t('assetPlanRooms'))}</dt><dd>${state.areas.length}</dd><dt>${esc(Lang.t('devices'))}</dt><dd>${total}</dd>
                <dt>${esc(Lang.t('assetPlanPeople'))}</dt><dd>${new Set(state.members.map(member => member.user_id)).size}</dd></dl>
            <p class="hint">${esc(Lang.t(state.can.edit ? 'assetPlanClickHint' : 'assetPlanClickHintReadOnly'))}</p>`;
    }
    const area = device.area_id ? areaById(device.area_id) : null;
    return `<p class="asset-kicker"><span class="asset-mono">${esc(device.inventory_number)}</span></p>
        <h2 class="asset-card-title">${iconHtml(device.icon, 16)} ${esc(device.name)}</h2>
        <div class="asset-head-meta">${statusBadge(device.status)}</div>
        <dl class="asset-dl">
            <dt>${esc(Lang.t('assignedPerson'))}</dt><dd>${esc(device.assigned_user_id ? userName(device.assigned_user_id) : Lang.t('assetUnassigned'))}</dd>
            <dt>${esc(Lang.t('assetOfficeOrRoom'))}</dt><dd>${esc(device.location_id ? pathOf(A.locations, device.location_id) : '–')}${area && device.location_id !== area.id ? ` <span class="hint">(${esc(area.name)})</span>` : ''}</dd>
            ${device.location_detail ? `<dt>${esc(Lang.t('assetLocationDetail'))}</dt><dd>${esc(device.location_detail)}</dd>` : ''}
        </dl>
        <div class="asset-inline">
            <a class="btn-secondary btn-sm" href="#device/${esc(device.id)}">${Icon('external-link', 14)}<span>${esc(Lang.t('assetOpenDevice'))}</span></a>
            ${state.can.edit ? `<button type="button" class="btn-secondary btn-sm" id="fp-assign">${Icon('user-round-cog', 14)}<span>${esc(Lang.t('assetAssign'))}</span></button>` : ''}
            ${state.can.edit && device.plan_x !== null ? `<button type="button" class="btn-ghost btn-sm" id="fp-auto">${Icon('layout-grid', 14)}<span>${esc(Lang.t('assetPlanAutoPlace'))}</span></button>` : ''}
        </div>`;
}

function select(id, scroll = false) {
    const device = state.devices.find(entry => entry.id === id);
    const root = state.root;
    root.querySelectorAll('.fp-device.is-selected').forEach(el => el.classList.remove('is-selected'));
    const marker = root.querySelector(`.fp-device[data-device="${CSS.escape(id)}"]`);
    marker?.classList.add('is-selected');
    if (scroll) marker?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const box = root.querySelector('#fp-detail');
    box.innerHTML = detailHtml(device || null);
    box.querySelector('#fp-assign')?.addEventListener('click', () => openAssignDialog(device, reload));
    box.querySelector('#fp-auto')?.addEventListener('click', async () => {
        const saved = await Api.placeDevice(device.id, { location_id: device.location_id, plan_x: null, plan_y: null });
        if (!saved.ok) return fail(saved);
        reload();
    });
    icons();
}

const reload = () => {
    const focus = state?.focus;
    return renderFloorPlan(state.root, state.planId, new URLSearchParams(`${state.editing ? 'edit=1' : ''}${focus ? `&device=${focus}` : ''}`));
};

// --- Bedienung -----------------------------------------------------------------------------------------------------

// Punkt im Plan (Plan-Einheiten) unter dem Zeiger.
function planPoint(stage, event) {
    const rect = stage.getBoundingClientRect();
    return {
        x: Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1) * state.plan.width,
        y: Math.min(Math.max((event.clientY - rect.top) / rect.height, 0), 1) * state.plan.height
    };
}
// Kleinste eingezeichnete Flaeche am Punkt (verschachtelte Flaechen: die innere gewinnt).
const areaAt = point => state.areas.filter(area => area.rect && point.x >= area.rect.x && point.x <= area.rect.x + area.rect.w
    && point.y >= area.rect.y && point.y <= area.rect.y + area.rect.h).sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0] || null;

async function dropDevice(device, point) {
    const area = areaAt(point);
    // Im selben Raum bleibt ein genauerer Standort (Regal, Platz) erhalten.
    const locationId = area ? (device.area_id === area.id ? device.location_id : area.id) : state.planId;
    const box = area ? area.rect : { x: 0, y: 0, w: state.plan.width, h: state.plan.height };
    const fraction = value => Math.round(Math.min(Math.max(value, 0), 1) * 10000) / 10000;
    const moved = locationId !== device.location_id;
    const saved = await Api.placeDevice(device.id, { location_id: locationId, plan_x: fraction((point.x - box.x) / box.w), plan_y: fraction((point.y - box.y) / box.h) });
    if (!saved.ok) { fail(saved); return reload(); }
    if (moved) UI.toast(Lang.format('assetPlanMoved', { device: device.inventory_number, location: area ? area.name : state.location.name }));
    state.focus = device.id;
    reload();
}

function bindPlan(body, stage) {
    const { can } = state;
    body.querySelector('#fp-edit')?.addEventListener('click', () => { location.hash = `plan/${state.planId}${state.editing ? '' : '?edit=1'}`; });
    const search = body.querySelector('#fp-search');
    search.oninput = () => {
        const needle = search.value.trim().toLowerCase();
        stage.querySelectorAll('.fp-device').forEach(el => {
            const device = state.devices.find(entry => entry.id === el.dataset.device);
            const hit = !!needle && `${device.inventory_number} ${device.name} ${userName(device.assigned_user_id)}`.toLowerCase().includes(needle);
            el.classList.toggle('is-hit', hit);
            el.classList.toggle('is-dim', !!needle && !hit);
        });
    };

    // Ziehen: Geraete (Recht bearbeiten), im Bearbeitungsmodus auch Flaechen und deren Groesse.
    const startDrag = (event, onMove, onEnd) => {
        event.preventDefault();
        const startX = event.clientX; const startY = event.clientY;
        let moved = false;
        const move = e => { if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return; moved = true; onMove(e); };
        const up = e => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onEnd(e, moved); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };
    stage.querySelectorAll('.fp-device').forEach(el => {
        const device = state.devices.find(entry => entry.id === el.dataset.device);
        el.addEventListener('pointerdown', event => {
            if (!can.edit || event.button !== 0) return;
            startDrag(event, e => { el.classList.add('is-dragging'); place(el, planPoint(stage, e)); },
                (e, moved) => { el.classList.remove('is-dragging'); if (moved) dropDevice(device, planPoint(stage, e)); else select(device.id); });
        });
        el.addEventListener('click', () => { if (!can.edit) select(device.id); });
        el.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(device.id); } });
    });
    // Aus der Seitenleiste in den Plan ziehen (nicht platzierte und gesuchte Geraete).
    const dragIn = (chip, device) => chip.addEventListener('pointerdown', event => {
        if (!can.edit || event.button !== 0) return;
        const ghost = document.createElement('div');
        ghost.className = `fp-device fp-ghost tone-${toneOf(device)}`;
        ghost.innerHTML = iconHtml(device.icon, 15);
        document.body.appendChild(ghost);
        icons();
        const follow = e => { ghost.style.left = `${e.clientX}px`; ghost.style.top = `${e.clientY}px`; };
        follow(event);
        startDrag(event, follow, (e, moved) => {
            ghost.remove();
            const rect = stage.getBoundingClientRect();
            const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
            if (moved && inside) dropDevice(device, planPoint(stage, e));
            else if (!moved && state.devices.includes(device)) select(device.id);
        });
    });
    body.querySelectorAll('[data-chip]').forEach(chip => dragIn(chip, state.devices.find(entry => entry.id === chip.dataset.chip)));

    const find = body.querySelector('#fp-find');
    if (find) {
        let timer = null;
        find.oninput = () => {
            clearTimeout(timer);
            timer = setTimeout(async () => {
                const list = body.querySelector('#fp-found');
                const needle = find.value.trim();
                if (needle.length < 2) { list.innerHTML = ''; return; }
                const result = await Api.devices({ q: needle, archived: '0', limit: 12 });
                const shown = new Set(state.devices.map(device => device.id));
                const devices = (result.ok ? result.data.devices || [] : []).filter(device => !shown.has(device.id));
                list.innerHTML = devices.length ? devices.map(device => `<li><button type="button" class="fp-chip" data-found="${esc(device.id)}">${iconHtml(device.icon || A.categories.find(c => c.id === device.category_id)?.icon, 14)}
                    <span>${esc(device.inventory_number)} · ${esc(device.name)}</span><small>${esc(device.location_id ? pathOf(A.locations, device.location_id) : Lang.t('assetNoLocation'))}</small></button></li>`).join('')
                    : `<li class="hint">${esc(Lang.t('assetPlanNothingFound'))}</li>`;
                list.querySelectorAll('[data-found]').forEach(chip => {
                    const device = devices.find(entry => entry.id === chip.dataset.found);
                    dragIn(chip, { ...device, icon: device.icon || A.categories.find(c => c.id === device.category_id)?.icon || 'box', area_id: null, plan_x: null, plan_y: null });
                });
                icons();
            }, 250);
        };
    }

    if (!state.editing) return;
    stage.querySelectorAll('.fp-area').forEach(el => {
        const area = areaById(el.dataset.area);
        const save = async rect => {
            const saved = await Api.saveArea(state.planId, area.id, rect);
            if (!saved.ok) { fail(saved); return reload(); }
            area.rect = saved.data.rect;
            reload();
        };
        el.addEventListener('pointerdown', event => {
            if (event.button !== 0 || event.target.closest('.fp-device, .fp-area-open')) return;
            const resizing = !!event.target.closest('[data-resize]');
            const origin = planPoint(stage, event);
            const start = { ...area.rect };
            const next = () => ({ ...start });
            let rect = next();
            startDrag(event, e => {
                const point = planPoint(stage, e);
                rect = resizing
                    ? { ...start, w: Math.max(20, start.w + point.x - origin.x), h: Math.max(20, start.h + point.y - origin.y) }
                    : { ...start, x: start.x + point.x - origin.x, y: start.y + point.y - origin.y };
                rect.x = Math.min(Math.max(rect.x, 0), state.plan.width - rect.w);
                rect.y = Math.min(Math.max(rect.y, 0), state.plan.height - rect.h);
                rect.w = Math.min(rect.w, state.plan.width - rect.x);
                rect.h = Math.min(rect.h, state.plan.height - rect.y);
                place(el, rect);
            }, (e, moved) => { if (moved) save(rect); });
        });
    });
    const defaultRect = () => ({ x: state.plan.width * 0.4, y: state.plan.height * 0.4, w: state.plan.width * 0.2, h: state.plan.height * 0.2 });
    body.querySelectorAll('[data-draw]').forEach(button => button.onclick = async () => {
        const saved = await Api.saveArea(state.planId, button.dataset.draw, defaultRect());
        if (!saved.ok) return fail(saved);
        reload();
    });
    body.querySelector('#fp-new-room').onclick = () => openNewRoom(defaultRect);
    bindItems(body, stage, startDrag);
    bindUpload(body.querySelector('#fp-upload'));
    body.querySelector('#fp-image-remove')?.addEventListener('click', async () => {
        if (!await confirmAction(Lang.t('assetPlanRemoveImageConfirm'))) return;
        const saved = await Api.removePlanImage(state.planId);
        if (!saved.ok) return fail(saved);
        reload();
    });
    body.querySelector('#fp-remove').onclick = async () => {
        if (!await confirmAction(Lang.t('assetPlanRemoveConfirm'), Lang.t('assetPlanRemoveConfirmHint'))) return;
        const saved = await Api.removePlan(state.planId);
        if (!saved.ok) return fail(saved);
        await reloadLocations();
        location.hash = `plan/${state.planId}`;
    };
}

// --- Moebel und Ausstattung -----------------------------------------------------------------------------------

const unit = () => Math.max(state.plan.width, state.plan.height) / 1200;
async function saveItem(item, patch) {
    const saved = await Api.updatePlanItem(state.planId, item.id, patch);
    if (!saved.ok) { fail(saved); return reload(); }
    Object.assign(item, saved.data);
    return true;
}
async function addItem(kindKey, point = null, extra = {}) {
    const kind = ITEM_KINDS[kindKey] || ITEM_KINDS.other;
    const w = Math.round(kind.w * unit()); const h = Math.round(kind.h * unit());
    const center = point || { x: state.plan.width / 2, y: state.plan.height / 2 };
    const saved = await Api.createPlanItem(state.planId, { kind: kindKey, x: Math.max(0, center.x - w / 2), y: Math.max(0, center.y - h / 2), w, h, ...extra });
    if (!saved.ok) return fail(saved);
    reload();
}

function bindItems(body, stage, startDrag) {
    stage.querySelectorAll('.fp-item').forEach(el => {
        const item = itemById(el.dataset.item);
        el.addEventListener('pointerdown', event => {
            if (event.button !== 0) return;
            event.stopPropagation();
            const resizing = !!event.target.closest('[data-item-resize]');
            const origin = planPoint(stage, event);
            const start = { ...item.rect };
            let rect = { ...start };
            const angle = (item.rotation || 0) * Math.PI / 180;
            startDrag(event, e => {
                const point = planPoint(stage, e);
                const dx = point.x - origin.x; const dy = point.y - origin.y;
                if (resizing) {
                    // Groesse entlang der eigenen (gedrehten) Achsen
                    const lx = dx * Math.cos(angle) + dy * Math.sin(angle); const ly = -dx * Math.sin(angle) + dy * Math.cos(angle);
                    rect = { ...start, w: Math.max(4, start.w + lx), h: Math.max(4, start.h + ly) };
                } else rect = { ...start, x: start.x + dx, y: start.y + dy };
                rect.x = Math.min(Math.max(rect.x, 0), state.plan.width - rect.w);
                rect.y = Math.min(Math.max(rect.y, 0), state.plan.height - rect.h);
                placeItem(el, item, rect);
            }, async (e, moved) => {
                if (!moved) return openItemDialog(item);
                if (await saveItem(item, rect) === true) placeItem(el, item);
            });
        });
        el.addEventListener('keydown', async event => {
            const step = event.shiftKey ? 20 : 4;
            const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); return openItemDialog(item); }
            if (event.key === 'r' || event.key === 'R') {
                event.preventDefault();
                if (await saveItem(item, { rotation: ((item.rotation || 0) + (event.shiftKey ? 345 : 15)) % 360 }) === true) placeItem(el, item);
                return;
            }
            if (!moves[event.key]) return;
            event.preventDefault();
            const [dx, dy] = moves[event.key];
            if (await saveItem(item, { x: Math.max(0, item.rect.x + dx), y: Math.max(0, item.rect.y + dy) }) === true) placeItem(el, item);
        });
    });
    // Palette: anklicken = in die Mitte setzen, in den Plan ziehen = dort absetzen.
    body.querySelectorAll('[data-add-item]').forEach(button => button.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        const kind = ITEM_KINDS[button.dataset.addItem];
        const ghost = document.createElement('div');
        ghost.className = 'fp-device fp-ghost';
        ghost.innerHTML = kind.icon ? Icon(kind.icon, 15) : '';
        document.body.appendChild(ghost);
        icons();
        const follow = e => { ghost.style.left = `${e.clientX}px`; ghost.style.top = `${e.clientY}px`; };
        follow(event);
        startDrag(event, follow, (e, moved) => {
            ghost.remove();
            const rect = stage.getBoundingClientRect();
            const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
            if (!moved) addItem(button.dataset.addItem);
            else if (inside) addItem(button.dataset.addItem, planPoint(stage, e));
        });
    }));
    // Tastatur (Enter/Leertaste loesen "click" ohne Zeiger aus): in die Mitte setzen.
    body.querySelectorAll('[data-add-item]').forEach(button => button.addEventListener('click', event => { if (event.detail === 0) addItem(button.dataset.addItem); }));
}

function openItemDialog(item) {
    const kind = kindOf(item);
    const options = ITEM_GROUPS.map(group => `<optgroup label="${esc(Lang.t(`assetPlanItemGroup_${group}`))}">${Object.entries(ITEM_KINDS).filter(([, entry]) => entry.group === group)
        .map(([key]) => `<option value="${esc(key)}"${key === item.kind ? ' selected' : ''}>${esc(Lang.t(`assetPlanItem_${key}`))}</option>`).join('')}</optgroup>`).join('');
    const round = value => Math.round(value * 10) / 10;
    const modal = dialog({
        id: 'fp-item', icon: kind.icon || 'square', size: 'sm', title: itemName(item),
        body: `<form class="asset-form" id="fi-form" novalidate>
            <div class="field"><label for="fi-kind">${esc(Lang.t('assetKind'))}</label><select id="fi-kind">${options}</select></div>
            <div class="field"><label for="fi-label">${esc(Lang.t('assetPlanItemLabel'))}</label><input id="fi-label" maxlength="64" value="${esc(item.label || '')}" placeholder="${esc(Lang.t('assetPlanItemLabelPlaceholder'))}"></div>
            <div class="field"><label for="fi-icon">${esc(Lang.t('assetIcon'))}</label>${iconFieldHtml('fi-icon', item.icon || '', kind.icon || 'square')}</div>
            <div class="asset-grid-2">
                <div class="field"><label for="fi-w">${esc(Lang.t('assetPlanItemWidth'))}</label><input type="number" id="fi-w" min="4" max="${Number(state.plan.width)}" step="1" value="${round(item.rect.w)}"></div>
                <div class="field"><label for="fi-h">${esc(Lang.t('assetPlanItemHeight'))}</label><input type="number" id="fi-h" min="4" max="${Number(state.plan.height)}" step="1" value="${round(item.rect.h)}"></div>
            </div>
            <div class="field"><label for="fi-rotation">${esc(Lang.t('assetPlanItemRotation'))}</label>
                <div class="asset-inline"><input type="number" id="fi-rotation" min="0" max="359" step="15" value="${Number(item.rotation) || 0}">
                <button type="button" class="btn-ghost btn-icon btn-sm" id="fi-rot-left" title="${esc(Lang.t('assetPlanRotateLeft'))}" aria-label="${esc(Lang.t('assetPlanRotateLeft'))}">${Icon('rotate-ccw', 15)}</button>
                <button type="button" class="btn-ghost btn-icon btn-sm" id="fi-rot-right" title="${esc(Lang.t('assetPlanRotateRight'))}" aria-label="${esc(Lang.t('assetPlanRotateRight'))}">${Icon('rotate-cw', 15)}</button></div>
                <small class="hint">${esc(Lang.t('assetPlanItemKeysHint'))}</small></div>
            <div class="modal-footer modal-footer-visible">
                <button type="button" class="btn-ghost is-danger" id="fi-delete">${Icon('trash-2', 15)}<span>${esc(Lang.t('delete'))}</span></button>
                <button type="button" class="btn-secondary" id="fi-copy">${Icon('copy', 15)}<span>${esc(Lang.t('assetPlanItemDuplicate'))}</span></button>
                <button type="submit" class="btn-primary">${Icon('check', 15)}<span>${esc(Lang.t('save'))}</span></button></div></form>`
    });
    const form = modal.querySelector('#fi-form');
    const rotation = form.querySelector('#fi-rotation');
    const turn = delta => { rotation.value = String((((Number(rotation.value) || 0) + delta) % 360 + 360) % 360); };
    form.querySelector('#fi-rot-left').onclick = () => turn(-90);
    form.querySelector('#fi-rot-right').onclick = () => turn(90);
    const drawIcon = bindIconField(form.querySelector('#fi-icon'), () => ITEM_KINDS[form.querySelector('#fi-kind').value]?.icon || 'square', Lang.t('assetIconDefault'));
    form.querySelector('#fi-kind').onchange = drawIcon;
    form.querySelector('#fi-delete').onclick = async () => {
        const removed = await Api.removePlanItem(state.planId, item.id);
        if (!removed.ok) return fail(removed);
        modal.remove();
        reload();
    };
    form.querySelector('#fi-copy').onclick = async () => {
        const offset = 10 * unit();
        const saved = await Api.createPlanItem(state.planId, { kind: item.kind, label: item.label || null, icon: item.icon || null, rotation: item.rotation || 0,
            x: Math.min(item.rect.x + offset, state.plan.width - item.rect.w), y: Math.min(item.rect.y + offset, state.plan.height - item.rect.h), w: item.rect.w, h: item.rect.h });
        if (!saved.ok) return fail(saved);
        modal.remove();
        reload();
    };
    form.onsubmit = async event => {
        event.preventDefault();
        const w = Number(form.querySelector('#fi-w').value); const h = Number(form.querySelector('#fi-h').value);
        const angle = Number(rotation.value);
        if (!(w >= 4) || !(h >= 4) || !Number.isFinite(angle)) return UI.toast(Lang.t('assetPlanItemInvalid'));
        const saved = await Api.updatePlanItem(state.planId, item.id, {
            kind: form.querySelector('#fi-kind').value, label: val(form, '#fi-label') || null, icon: form.querySelector('#fi-icon').dataset.value || null,
            w, h, rotation: ((Math.round(angle) % 360) + 360) % 360
        });
        if (!saved.ok) return fail(saved);
        modal.remove();
        reload();
    };
    icons();
}

function openNewRoom(defaultRect) {
    const modal = dialog({
        id: 'fp-room', icon: 'door-open', size: 'sm', title: Lang.t('assetPlanNewRoom'),
        body: `<form class="asset-form" id="fr-form" novalidate>
            <div class="field"><label for="fr-name">${esc(Lang.t('name'))}</label><input id="fr-name" maxlength="128" required placeholder="${esc(Lang.t('assetPlanRoomPlaceholder'))}"></div>
            <div class="asset-grid-2"><div class="field"><label for="fr-kind">${esc(Lang.t('assetKind'))}</label><select id="fr-kind">${enumOptions(AREA_KINDS, 'assetLocationKind_', 'room')}</select></div>
            <div class="field"><label for="fr-code">${esc(Lang.t('assetLocationCode'))}</label><input id="fr-code" maxlength="64" class="asset-mono"></div></div>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('check', 15)}<span>${esc(Lang.t('assetPlanCreateRoom'))}</span></button></div></form>`
    });
    modal.querySelector('#fr-form').onsubmit = async event => {
        event.preventDefault();
        const name = val(modal, '#fr-name');
        if (!name) return UI.toast(Lang.t('assetNameRequired'));
        const created = await Store.createLocation({ name, kind: modal.querySelector('#fr-kind').value, code: val(modal, '#fr-code'), parent_id: state.planId });
        if (!created.ok) return fail(created);
        const saved = await Api.saveArea(state.planId, created.data.id, defaultRect());
        if (!saved.ok) return fail(saved);
        await reloadLocations();
        modal.remove();
        UI.toast(Lang.format('assetPlanRoomCreated', { name }));
        reload();
    };
    modal.querySelector('#fr-name').focus();
}

// Neuer Standort direkt aus dem Gebaeudeplan (Gelaende, Gebaeude, Etage, Raum); danach wird sein Plan geoeffnet.
function openNewLocation(parentId) {
    const parents = A.locations.filter(location => !location.archived);
    const parentKind = A.locations.find(location => location.id === parentId)?.kind;
    const kind = !parentId ? 'building' : parentKind === 'site' ? 'building' : parentKind === 'building' ? 'floor' : 'room';
    const modal = dialog({
        id: 'fp-location', icon: 'map-pin-plus', size: 'sm', title: Lang.t('assetPlanNewLocation'),
        body: `<form class="asset-form" id="fl-form" novalidate>
            <div class="field"><label for="fl-name">${esc(Lang.t('name'))} *</label><input id="fl-name" maxlength="128" required></div>
            <div class="asset-grid-2"><div class="field"><label for="fl-kind">${esc(Lang.t('assetKind'))}</label><select id="fl-kind">${enumOptions(PLAN_LOCATION_KINDS, 'assetLocationKind_', kind)}</select></div>
            <div class="field"><label for="fl-code">${esc(Lang.t('assetLocationCode'))}</label><input id="fl-code" maxlength="64" class="asset-mono"></div></div>
            ${parents.length ? `<div class="field"><label for="fl-parent">${esc(Lang.t('assetParent'))}</label><select id="fl-parent">${treeOptions(parents, parentId || '', { empty: Lang.t('none') })}</select></div>` : ''}
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('check', 15)}<span>${esc(Lang.t('assetPlanCreateLocation'))}</span></button></div></form>`
    });
    modal.querySelector('#fl-form').onsubmit = async event => {
        event.preventDefault();
        const name = val(modal, '#fl-name');
        if (!name) return UI.toast(Lang.t('assetNameRequired'));
        const created = await Store.createLocation({ name, kind: modal.querySelector('#fl-kind').value, code: val(modal, '#fl-code'),
            parent_id: modal.querySelector('#fl-parent')?.value || null });
        if (!created.ok) return fail(created);
        await reloadLocations();
        modal.remove();
        UI.toast(Lang.format('assetPlanLocationCreated', { name }));
        location.hash = `plan/${created.data.id}`;
    };
    modal.querySelector('#fl-name').focus();
}

// Fuer andere Bereiche: Plan, in dem ein Standort liegt (naechster uebergeordneter Standort mit Plan).
export function planFor(locationId) {
    let current = A.locations.find(location => location.id === locationId);
    for (let depth = 0; current && depth < 30; depth++) {
        const parent = A.locations.find(location => location.id === current.parent_id);
        if (parent?.has_plan) return parent.id;
        if (current.has_plan) return current.id;
        current = parent;
    }
    return null;
}
