/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Geraet zuweisen: an eine Person (persoenliches Geraet) oder an ein Buero bzw. einen Raum (gemeinsam genutzt, z. B.
// Drucker, Besprechungsraum-Bildschirm) -- oder beides (Notebook von Frau X, steht in Buero 1.14).
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, dialog, esc, fail, statusOf, treeOptions, userOptions, val } from './core.js';

export function openAssignDialog(device, onDone) {
    const mode = device.assigned_user_id ? 'person' : (device.location_id ? 'office' : 'person');
    const rooms = A.locations.filter(location => !location.archived);
    const modal = dialog({
        id: 'asset-assign', icon: 'user-round-cog', size: 'md', title: Lang.format('assetAssignTitle', { name: `${device.inventory_number} · ${device.name}` }),
        body: `
            <form class="asset-form" id="as-form" novalidate>
                <div class="asset-choice" role="radiogroup" aria-label="${esc(Lang.t('assetAssignTo'))}">
                    <label class="asset-choice-item"><input type="radio" name="as-mode" value="person"${mode === 'person' ? ' checked' : ''}>
                        <span>${Icon('user-round', 18)}<strong>${esc(Lang.t('assetAssignPerson'))}</strong><small>${esc(Lang.t('assetAssignPersonHint'))}</small></span></label>
                    <label class="asset-choice-item"><input type="radio" name="as-mode" value="office"${mode === 'office' ? ' checked' : ''}>
                        <span>${Icon('door-open', 18)}<strong>${esc(Lang.t('assetAssignOffice'))}</strong><small>${esc(Lang.t('assetAssignOfficeHint'))}</small></span></label>
                </div>
                <div class="field" data-for="person"><label for="as-user">${esc(Lang.t('assignedPerson'))}</label><select id="as-user">${userOptions(device.assigned_user_id || '', Lang.t('assetUnassigned'))}</select></div>
                <div class="field"><label for="as-location">${esc(Lang.t('assetOfficeOrRoom'))}</label>
                    <select id="as-location">${treeOptions(rooms, device.location_id || '', { empty: Lang.t('none') })}</select>
                    <p class="hint" data-for="person">${esc(Lang.t('assetAssignLocationHint'))}</p></div>
                <div class="field"><label for="as-detail">${esc(Lang.t('assetLocationDetail'))}</label><input id="as-detail" maxlength="128" value="${esc(device.location_detail || '')}" placeholder="${esc(Lang.t('assetLocationDetailPlaceholder'))}"></div>
                <div class="modal-footer modal-footer-visible">
                    ${device.assigned_user_id ? `<button type="button" class="btn-secondary" id="as-return">${Icon('undo-2', 15)}<span>${esc(Lang.t('assetTakeBack'))}</span></button>` : ''}
                    <button type="submit" class="btn-primary">${Icon('check', 15)}<span>${esc(Lang.t('assetAssignSave'))}</span></button>
                </div>
            </form>`
    });
    const form = modal.querySelector('#as-form');
    const sync = () => {
        const current = form.querySelector('input[name="as-mode"]:checked')?.value || 'person';
        form.querySelectorAll('[data-for="person"]').forEach(el => { el.hidden = current !== 'person'; });
    };
    form.querySelectorAll('input[name="as-mode"]').forEach(input => { input.onchange = sync; });
    sync();
    const save = async body => {
        // Persoenliche Zuweisung braucht einen zuweisbaren Status ("Im Einsatz"); aus dem Lager heraus wird er gesetzt.
        if (body.assigned_user_id && !statusOf(device.status)?.assignable) {
            const next = A.config.statuses.find(status => status.assignable && !status.locked);
            if (next) body.status = next.key;
        }
        const result = await Api.updateDevice(device.id, body);
        if (!result.ok) return fail(result);
        modal.remove();
        UI.toast(Lang.t('assetAssignSaved'));
        onDone?.();
        return true;
    };
    form.onsubmit = async event => {
        event.preventDefault();
        const current = form.querySelector('input[name="as-mode"]:checked')?.value || 'person';
        const locationId = val(form, '#as-location');
        const userId = current === 'person' ? val(form, '#as-user') : null;
        if (current === 'office' && !locationId) return UI.toast(Lang.t('assetChooseOffice'));
        if (current === 'person' && !userId) return UI.toast(Lang.t('assetChoosePerson'));
        await save({ assigned_user_id: userId, location_id: locationId, location_detail: val(form, '#as-detail') });
    };
    modal.querySelector('#as-return')?.addEventListener('click', () => save({ assigned_user_id: null }));
}
