/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Standort, betroffenes Geraet und Bewertung -- gemeinsam fuer das Benutzer-Dashboard und das Admin-Board.
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { UI } from './ui.js';

const stars = (rating) => `<span class="stars" aria-label="${Utils.esc(Lang.format('starsOf', { count: rating }))}">${Utils.esc('★'.repeat(rating))}<span class="stars-off">${Utils.esc('★'.repeat(5 - rating))}</span></span>`;
const deviceLabel = device => [device.inventory_number, device.name, device.model].filter(Boolean).join(' · ');

export const TicketExtras = {
    stars,
    deviceLabel,

    // Standortauswahl im Ticketformular: bei einem Standort fest gesetzt, bei mehreren Pflichtauswahl, sonst verborgen.
    // own: Standorte der Person, fuer die das Ticket gilt.
    fillLocationField: (field, select, own) => {
        if (!field || !select) return;
        const previous = select.value;
        select.innerHTML = own.length > 1
            ? `<option value="" hidden>${Utils.esc(Lang.t('pleaseChoose'))}</option>${own.map(location => `<option value="${Utils.esc(location.id)}">${Utils.esc(location.name)}</option>`).join('')}`
            : own.map(location => `<option value="${Utils.esc(location.id)}">${Utils.esc(location.name)}</option>`).join('');
        if (own.some(location => location.id === previous)) select.value = previous;
        select.disabled = own.length === 1;
        field.hidden = !own.length;
        field.classList.toggle('is-required', own.length > 1);
        select.toggleAttribute('required', own.length > 1);
        field.classList.remove('is-invalid');
    },
    fillDeviceField: (field, select, devices) => {
        if (!field || !select) return;
        select.innerHTML = `<option value="">${Utils.esc(Lang.t('noDeviceSelected'))}</option>${devices.map(device => `<option value="${Utils.esc(device.id)}">${Utils.esc(deviceLabel(device))}</option>`).join('')}`;
        field.hidden = !devices.length;
    },
    // Formular des Benutzer-Dashboards vorbereiten.
    prepareUserForm: async () => {
        const [locations, devices] = await Promise.all([Store.getLocations(true), Store.getMyDevices()]);
        TicketExtras.fillLocationField(q('#t-location-field'), q('#t-location'), locations.filter(location => location.assigned && !location.archived));
        TicketExtras.fillDeviceField(q('#t-device-field'), q('#t-device'), devices);
    },
    // Defektmeldung nach dem Scannen eines Etiketts (dashboard.html?device=<id>): Geraet waehlen (auch ein gemeinsam
    // genutztes, das nicht in der eigenen Liste steht), Betreff vorschlagen und ggf. die Defekt-Kategorie setzen.
    applyDeviceLink: async (chooseCategory) => {
        const params = new URLSearchParams(location.search);
        const id = params.get('device');
        if (!id || !/^[0-9a-f-]{36}$/i.test(id) || !q('#t-device')) return;
        params.delete('device');
        history.replaceState(null, '', `${location.pathname}${params.toString() ? `?${params}` : ''}${location.hash}`);
        const result = await Store.apiResult(fetch(`/api/v2/devices/${encodeURIComponent(id)}/summary`, { credentials: 'same-origin' }));
        if (!result.ok) return UI.toast(Lang.t('assetScanNotAvailable'));
        const device = result.data.device;
        const select = q('#t-device');
        if (![...select.options].some(option => option.value === device.id)) select.add(new Option(deviceLabel(device), device.id));
        select.value = device.id;
        q('#t-device-field').hidden = false;
        if (!q('#t-title').value.trim()) q('#t-title').value = Lang.format('assetDefectTitle', { name: device.name, number: device.inventory_number });
        if (result.data.defect_category) chooseCategory(result.data.defect_category);
        else q('#ticket-create-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        UI.toast(Lang.format('assetDefectPrepared', { name: device.name }));
    },
    // { locationId, deviceId } oder null, wenn der Standort fehlt (Feld ist dann markiert).
    readForm: (field, select, deviceSelect) => {
        const needsChoice = field && !field.hidden && field.classList.contains('is-required');
        if (needsChoice && !select.value) {
            field.classList.add('is-invalid');
            select.focus();
            UI.toast(Lang.t('locationRequired'));
            return null;
        }
        return { locationId: field && !field.hidden ? select.value || null : null, deviceId: deviceSelect?.value || null };
    },

    // Standort, Geraete und Bewertung in der Ticketansicht der anfragenden Person.
    renderUserTicket: async (ticket) => {
        const [locations, devices, feedback] = await Promise.all([
            ticket.locationId ? Store.getLocations() : Promise.resolve([]),
            Store.getTicketDevices(ticket.id),
            Store.getTicketFeedback(ticket.id)
        ]);
        const locationItem = q('#u-m-location-item');
        if (locationItem) {
            locationItem.hidden = !ticket.locationId;
            q('#u-m-location').textContent = Store.locationName(locations, ticket.locationId) || '-';
        }
        TicketExtras.renderDeviceList(q('#u-m-devices'), devices);
        TicketExtras.renderFeedback(q('#u-m-feedback'), ticket, feedback, { canRateHere: true });
    },
    renderDeviceList: (box, devices, { onEdit = null } = {}) => {
        if (!box) return;
        box.hidden = !devices.length && !onEdit;
        box.innerHTML = `
            <div class="ticket-devices-head"><h4 class="section-title">${Icon('monitor-smartphone', 15)}${Utils.esc(Lang.t('affectedDevices'))}</h4>
                ${onEdit ? `<button type="button" class="btn-ghost btn-sm" data-edit-devices>${Icon('pencil', 14)}${Utils.esc(Lang.t('edit'))}</button>` : ''}</div>
            ${devices.length ? `<ul class="device-chips">${devices.map(device => `<li class="device-chip">${Icon('hard-drive', 13)}<span>${Utils.esc(deviceLabel(device))}</span></li>`).join('')}</ul>`
                : `<p class="hint">${Utils.esc(Lang.t('noDevicesLinked'))}</p>`}`;
        if (onEdit) box.querySelector('[data-edit-devices]').onclick = onEdit;
        if (window.lucide) lucide.createIcons();
    },
    renderFeedback: (box, ticket, feedback, { canRateHere = false } = {}) => {
        if (!box) return;
        if (!feedback || (!feedback.feedback && !(canRateHere && feedback.can_rate))) { box.hidden = true; box.innerHTML = ''; return; }
        box.hidden = false;
        if (feedback.feedback) {
            box.innerHTML = `
                <h4 class="section-title">${Icon('smile-plus', 15)}${Utils.esc(Lang.t('feedbackTitle'))}</h4>
                <div class="feedback-result">${stars(feedback.feedback.rating)}<span class="hint">${Utils.esc(Utils.fmtDate(feedback.feedback.created_at))}</span></div>
                ${feedback.feedback.comment ? `<p class="feedback-comment">${Utils.esc(feedback.feedback.comment)}</p>` : ''}`;
            if (window.lucide) lucide.createIcons();
            return;
        }
        box.innerHTML = `
            <h4 class="section-title">${Icon('smile-plus', 15)}${Utils.esc(feedback.question || Lang.t('satisfactionDefaultQuestion'))}</h4>
            <div class="rating-input" role="radiogroup" aria-label="${Utils.esc(Lang.t('feedbackTitle'))}">${[1, 2, 3, 4, 5].map(value => `
                <button type="button" class="rating-star" role="radio" aria-checked="false" data-rating="${value}" aria-label="${Utils.esc(Lang.format('starsOf', { count: value }))}">★</button>`).join('')}
            </div>
            ${feedback.allow_comment ? `<textarea id="feedback-comment" rows="2" maxlength="2000" placeholder="${Utils.esc(Lang.t('feedbackCommentPlaceholder'))}" aria-label="${Utils.esc(Lang.t('feedbackCommentPlaceholder'))}"></textarea>` : ''}
            <button type="button" class="btn-primary btn-sm" id="feedback-send" disabled>${Icon('send', 14)}${Utils.esc(Lang.t('feedbackSend'))}</button>`;
        let rating = 0;
        const buttons = [...box.querySelectorAll('.rating-star')];
        const paint = value => buttons.forEach(btn => { const on = Number(btn.dataset.rating) <= value; btn.classList.toggle('is-on', on); btn.setAttribute('aria-checked', String(Number(btn.dataset.rating) === rating)); });
        buttons.forEach(btn => {
            btn.onclick = () => { rating = Number(btn.dataset.rating); paint(rating); box.querySelector('#feedback-send').disabled = false; };
            btn.onmouseenter = () => paint(Number(btn.dataset.rating));
            btn.onmouseleave = () => paint(rating);
        });
        box.querySelector('#feedback-send').onclick = async () => {
            if (!rating) return;
            const result = await Store.sendTicketFeedback(ticket.id, rating, box.querySelector('#feedback-comment')?.value.trim() || '');
            if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
            UI.toast(Lang.t('feedbackThanks'));
            TicketExtras.renderFeedback(box, ticket, await Store.getTicketFeedback(ticket.id), { canRateHere });
        };
        if (window.lucide) lucide.createIcons();
    }
};
