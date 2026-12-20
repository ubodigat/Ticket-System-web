/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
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
    A, Api, confirmAction, dialog, emptyState, enumOptions, errorText, esc, fail, head, icons, pathOf, reloadLocations, statusBadge,
    statusOf, treeOptions, userName, val
} from './core.js';
import { openAssignDialog } from './assign.js';

const AREA_KINDS = ['room', 'storage', 'floor', 'building', 'shelf', 'site'];
const MARKER = 0.022; // Abstand der automatisch angeordneten Symbole als Anteil der Planbreite
let state = null;

const planCandidates = () => A.locations.filter(location => !location.archived && (location.has_plan || A.locations.some(child => child.parent_id === location.id && !child.archived)));
const toneOf = device => (device.asset_condition === 'defective' ? 'bad' : statusOf(device.status)?.tone || 'neutral');
const initials = id => (userName(id) || '').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase();

// Plan zum Oeffnen: gewaehlter, sonst der erste mit Plan, sonst der erste Standort mit Unterstandorten.
function defaultPlan() {
    const candidates = planCandidates();
    return (candidates.find(location => location.has_plan) || candidates.find(location => location.kind === 'floor') || candidates[0])?.id || '';
}

export async function renderFloorPlan(root, id, params = new URLSearchParams()) {
    const planId = id || defaultPlan();
    const candidates = planCandidates();
    root.innerHTML = `${head(Lang.t('assetNavPlan'), Lang.t('assetPlanHint'), `
        <select id="fp-select" aria-label="${esc(Lang.t('assetPlanChoose'))}">${candidates.length ? treeOptions(candidates, planId) : `<option value="">${esc(Lang.t('assetNoLocations'))}</option>`}</select>`)}
        <div id="fp-body"></div>`;
    root.querySelector('#fp-select').onchange = event => { location.hash = `plan/${event.target.value}`; };
    const body = root.querySelector('#fp-body');
    if (!planId) { body.innerHTML = emptyState('map', Lang.t('assetPlanNoLocations')); return; }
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
            <label class="btn-secondary">${Icon('image-up', 15)}<span>${esc(Lang.t('assetPlanUpload'))}</span><input type="file" id="fp-upload" accept="image/png,image/jpeg,image/webp" hidden></label></div>` : ''}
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
        if (file.size > 4 * 1024 * 1024) return UI.toast(Lang.t('assetPlanImageTooLarge'));
        const url = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => resolve(''); reader.readAsDataURL(file); });
        const size = await new Promise(resolve => { const img = new Image(); img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight }); img.onerror = () => resolve(null); img.src = url; });
        if (!url || !size) return UI.toast(Lang.t('assetPlanImageInvalid'));
        const saved = await Api.uploadPlanImage(state.planId, { data: url.slice(url.indexOf(',') + 1), width: size.width, height: size.height });
        if (!saved.ok) return fail(saved);
        await reloadLocations();
        UI.toast(Lang.t('assetPlanImageSaved'));
        location.hash = `plan/${state.planId}?edit=1&v=${Date.now()}`;
    };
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
                    ${state.devices.filter(device => positions.has(device.id)).map(device => markerHtml(device)).join('')}
                </div>
            </div>
            <aside class="fp-side">
                <section class="card asset-card" id="fp-detail">${detailHtml(null)}</section>
                ${loose.length ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanLoose'))}</h2>
                    <p class="hint">${esc(Lang.t(can.edit ? 'assetPlanLooseHint' : 'assetPlanLooseReadOnly'))}</p>
                    <ul class="fp-list">${loose.map(device => `<li><button type="button" class="fp-chip" data-chip="${esc(device.id)}">${Icon(device.icon || 'box', 14)}<span>${esc(device.inventory_number)} · ${esc(device.name)}</span></button></li>`).join('')}</ul></section>` : ''}
                ${can.edit ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanAddDevice'))}</h2>
                    <input type="search" id="fp-find" placeholder="${esc(Lang.t('assetPlanFindDevice'))}" aria-label="${esc(Lang.t('assetPlanFindDevice'))}">
                    <ul class="fp-list" id="fp-found"></ul></section>` : ''}
                ${editing ? `<section class="card asset-card"><h2 class="asset-card-title">${esc(Lang.t('assetPlanRooms'))}</h2>
                    ${unplacedAreas.length ? `<ul class="fp-list">${unplacedAreas.map(area => `<li class="fp-row"><span>${Icon('square-dashed', 14)} ${esc(area.name)}</span>
                        <button type="button" class="btn-ghost btn-sm" data-draw="${esc(area.id)}">${esc(Lang.t('assetPlanDraw'))}</button></li>`).join('')}</ul>` : `<p class="hint">${esc(Lang.t('assetPlanAllDrawn'))}</p>`}
                    <button type="button" class="btn-secondary btn-sm" id="fp-new-room">${Icon('plus', 14)}<span>${esc(Lang.t('assetPlanNewRoom'))}</span></button>
                    <div class="fp-side-actions">
                        <label class="btn-ghost btn-sm">${Icon('image-up', 14)}<span>${esc(Lang.t(plan.image ? 'assetPlanReplaceImage' : 'assetPlanUpload'))}</span><input type="file" id="fp-upload" accept="image/png,image/jpeg,image/webp" hidden></label>
                        ${plan.image ? `<button type="button" class="btn-ghost btn-sm" id="fp-image-remove">${Icon('image-off', 14)}<span>${esc(Lang.t('assetPlanRemoveImage'))}</span></button>` : ''}
                        <button type="button" class="btn-ghost btn-sm is-danger" id="fp-remove">${Icon('trash-2', 14)}<span>${esc(Lang.t('assetPlanRemove'))}</span></button>
                    </div>
                    <p class="hint">${esc(Lang.t('assetPlanEditHint'))}</p></section>` : ''}
            </aside>
        </div>`;
    const stage = body.querySelector('#fp-stage');
    stage.style.aspectRatio = `${plan.width} / ${plan.height}`;
    stage.querySelectorAll('[data-area]').forEach(el => place(el, areaById(el.dataset.area).rect));
    stage.querySelectorAll('[data-device]').forEach(el => { const p = positions.get(el.dataset.device); place(el, p); });
    bindPlan(body, stage);
    icons();
    if (state.focus) select(state.focus, true);
}

function markerHtml(device) {
    const person = device.assigned_user_id ? userName(device.assigned_user_id) : '';
    return `<button type="button" class="fp-device tone-${esc(toneOf(device))}" data-device="${esc(device.id)}"
        title="${esc([`${device.inventory_number} · ${device.name}`, person, device.location_detail].filter(Boolean).join('\n'))}" aria-label="${esc(`${device.inventory_number} ${device.name}`)}">
        ${Icon(device.icon || 'box', 15)}${person ? `<span class="fp-initials">${esc(initials(device.assigned_user_id))}</span>` : ''}</button>`;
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
        <h2 class="asset-card-title">${Icon(device.icon || 'box', 16)} ${esc(device.name)}</h2>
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
        ghost.innerHTML = Icon(device.icon || 'box', 15);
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
                list.innerHTML = devices.length ? devices.map(device => `<li><button type="button" class="fp-chip" data-found="${esc(device.id)}">${Icon(A.categories.find(c => c.id === device.category_id)?.icon || 'box', 14)}
                    <span>${esc(device.inventory_number)} · ${esc(device.name)}</span><small>${esc(device.location_id ? pathOf(A.locations, device.location_id) : Lang.t('assetNoLocation'))}</small></button></li>`).join('')
                    : `<li class="hint">${esc(Lang.t('assetPlanNothingFound'))}</li>`;
                list.querySelectorAll('[data-found]').forEach(chip => {
                    const device = devices.find(entry => entry.id === chip.dataset.found);
                    dragIn(chip, { ...device, icon: A.categories.find(c => c.id === device.category_id)?.icon || 'box', area_id: null, plan_x: null, plan_y: null });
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
