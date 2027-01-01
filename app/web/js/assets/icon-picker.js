/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Symbol waehlen: aus der Symbolbibliothek oder ein eigenes Bild. Eigene Bilder werden im Browser auf 128 x 128
// Pixel als PNG umgerechnet (entfernt Metadaten, auch SVG wird so zu einem harmlosen Rasterbild); hochladen und
// loeschen duerfen nur Konten mit dem Recht "Geraete-Grundeinstellungen".
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, confirmAction, dialog, esc, fail, iconHtml, icons } from './core.js';

export const ICON_CHOICES = [
    'laptop', 'monitor', 'monitor-smartphone', 'tablet', 'smartphone', 'phone', 'keyboard', 'mouse', 'headphones', 'webcam', 'camera', 'cctv',
    'printer', 'scan-line', 'projector', 'tv', 'speaker', 'radio', 'server', 'server-cog', 'database', 'hard-drive', 'cpu', 'memory-stick',
    'usb', 'cable', 'ethernet-port', 'router', 'wifi', 'network', 'satellite-dish', 'plug', 'plug-zap', 'battery', 'zap', 'lightbulb',
    'lamp', 'lamp-desk', 'armchair', 'sofa', 'bed', 'table-2', 'archive', 'box', 'package', 'warehouse', 'building', 'door-open', 'door-closed',
    'key-round', 'lock', 'shield', 'fire-extinguisher', 'alarm-smoke', 'siren', 'briefcase-medical', 'heater', 'fan', 'air-vent', 'thermometer',
    'refrigerator', 'microwave', 'coffee', 'cooking-pot', 'washing-machine', 'toilet', 'shower-head', 'bath', 'droplet', 'flame', 'sprout',
    'flower-2', 'presentation', 'clipboard', 'folder', 'book-open', 'gamepad-2', 'watch', 'car', 'truck', 'bike', 'wrench', 'hammer',
    'toolbox', 'trash-2', 'accessibility', 'traffic-cone', 'circle-dot', 'square'
];
const ICON_PIXELS = 128;

let customIcons = null;
export async function loadCustomIcons(force = false) {
    if (customIcons && !force) return customIcons;
    const result = await Api.assetIcons();
    customIcons = result.ok ? result.data.icons || [] : [];
    return customIcons;
}

// Eigenes Bild auf ICON_PIXELS x ICON_PIXELS (Seitenverhaeltnis bleibt, Rand transparent) als PNG.
async function normalizeIcon(file) {
    if (!file || file.size > 5 * 1024 * 1024) throw new Error('too_large');
    const url = URL.createObjectURL(file);
    try {
        const image = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => (img.naturalWidth && img.naturalHeight ? resolve(img) : reject(new Error('invalid')));
            img.onerror = () => reject(new Error('invalid'));
            img.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = ICON_PIXELS; canvas.height = ICON_PIXELS;
        const scale = Math.min(ICON_PIXELS / image.naturalWidth, ICON_PIXELS / image.naturalHeight);
        const w = image.naturalWidth * scale; const h = image.naturalHeight * scale;
        canvas.getContext('2d').drawImage(image, (ICON_PIXELS - w) / 2, (ICON_PIXELS - h) / 2, w, h);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('invalid');
        const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => { const value = String(reader.result); resolve(value.slice(value.indexOf(',') + 1)); };
            reader.onerror = () => reject(new Error('invalid'));
            reader.readAsDataURL(blob);
        });
        return data;
    } finally {
        URL.revokeObjectURL(url);
    }
}

// onPick(ref): ref = Symbolname, "img:<id>" oder "" (Standard, falls defaultLabel gesetzt).
export async function openIconPicker({ current = '', defaultLabel = '', onPick }) {
    const modal = dialog({
        id: 'asset-icon-picker', icon: 'shapes', size: 'md', title: Lang.t('assetChooseIcon'),
        body: `<div class="icon-picker">
            <input type="search" id="ip-search" placeholder="${esc(Lang.t('assetIconSearch'))}" aria-label="${esc(Lang.t('assetIconSearch'))}">
            ${defaultLabel ? `<button type="button" class="btn-ghost btn-sm" data-ref="">${Icon('rotate-ccw', 14)}<span>${esc(defaultLabel)}</span></button>` : ''}
            <h3 class="asset-form-title">${esc(Lang.t('assetCustomIcons'))}</h3>
            <div class="icon-grid" id="ip-custom"></div>
            ${A.can.settings ? `<label class="btn-secondary btn-sm">${Icon('image-up', 14)}<span>${esc(Lang.t('assetUploadIcon'))}</span>
                <input type="file" id="ip-upload" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden></label>
                <p class="hint">${esc(Lang.t('assetUploadIconHint'))}</p>` : ''}
            <h3 class="asset-form-title">${esc(Lang.t('assetIconLibrary'))}</h3>
            <div class="icon-grid" id="ip-library">${ICON_CHOICES.map(name => `<button type="button" class="icon-choice${name === current ? ' is-selected' : ''}" data-ref="${esc(name)}" data-name="${esc(name)}" title="${esc(name)}" aria-label="${esc(name)}">${Icon(name, 20)}</button>`).join('')}</div>
        </div>`
    });
    const pick = ref => { modal.remove(); onPick(ref); };
    const drawCustom = async (force = false) => {
        const list = await loadCustomIcons(force);
        const host = modal.querySelector('#ip-custom');
        host.innerHTML = list.length ? list.map(entry => `<span class="icon-choice-wrap">
                <button type="button" class="icon-choice${`img:${entry.id}` === current ? ' is-selected' : ''}" data-ref="img:${esc(entry.id)}" data-name="${esc(entry.name.toLowerCase())}" title="${esc(entry.name)}" aria-label="${esc(entry.name)}">${iconHtml(`img:${entry.id}`, 24)}</button>
                ${A.can.settings ? `<button type="button" class="icon-choice-remove" data-remove="${esc(entry.id)}" title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.format('assetDeleteIcon', { name: entry.name }))}">${Icon('x', 11)}</button>` : ''}</span>`).join('')
            : `<p class="hint">${esc(Lang.t('assetNoCustomIcons'))}</p>`;
        host.querySelectorAll('[data-remove]').forEach(button => button.onclick = async () => {
            const entry = list.find(item => item.id === button.dataset.remove);
            if (!await confirmAction(Lang.format('assetDeleteIconConfirm', { name: entry?.name || '' }), Lang.t('assetDeleteIconHint'))) return;
            const removed = await Api.removeAssetIcon(button.dataset.remove);
            if (!removed.ok) return fail(removed);
            await drawCustom(true);
        });
        icons();
    };
    modal.addEventListener('click', event => {
        const button = event.target.closest('[data-ref]');
        if (button) pick(button.dataset.ref);
    });
    modal.querySelector('#ip-search').oninput = event => {
        const needle = event.target.value.trim().toLowerCase();
        modal.querySelectorAll('.icon-choice').forEach(button => { button.hidden = !!needle && !String(button.dataset.name || '').includes(needle); });
    };
    const upload = modal.querySelector('#ip-upload');
    if (upload) upload.onchange = async () => {
        const file = upload.files?.[0];
        upload.value = '';
        if (!file) return;
        let data;
        try { data = await normalizeIcon(file); } catch (error) { return UI.toast(Lang.t(error.message === 'too_large' ? 'assetIconTooLarge' : 'assetIconImageInvalid')); }
        const name = file.name.replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) || Lang.t('assetCustomIcon');
        const saved = await Api.uploadAssetIcon({ name, data });
        if (!saved.ok) return fail(saved);
        UI.toast(Lang.t('assetIconUploaded'));
        await drawCustom(true);
    };
    await drawCustom();
    icons();
}

// Feld fuer Formulare: Knopf mit aktuellem Symbol, data-value traegt die Auswahl ("" = Standard).
const fieldInner = (ref, fallback) => `${iconHtml(ref || fallback, 16)}<span>${esc(ref ? (ref.startsWith('img:') ? Lang.t('assetCustomIcon') : ref) : Lang.t('assetIconDefault'))}</span>`;
export const iconFieldHtml = (id, ref, fallback) => `<button type="button" class="btn-secondary icon-field" id="${esc(id)}" data-value="${esc(ref || '')}">${fieldInner(ref, fallback)}</button>`;
export function bindIconField(button, fallback, defaultLabel) {
    const value = () => (typeof fallback === 'function' ? fallback() : fallback);
    const draw = () => { button.innerHTML = fieldInner(button.dataset.value, value()); icons(); };
    button.onclick = () => openIconPicker({ current: button.dataset.value, defaultLabel, onPick: ref => { button.dataset.value = ref; draw(); } });
    return draw;
}
