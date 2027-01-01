/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Board: Standort, betroffene Geraete und Bewertung eines Tickets, Ankuendigungs-Banner und der Weg ins Inventar
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { TicketExtras } from '../ticket-extras.js';
import { Announcements } from '../announcements.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    renderAnnouncementBanners: async () => Announcements.render(q('#announcement-banners')),

    // "Inventar" in der Kopfleiste, solange das Modul Geraeteverwaltung eingeschaltet ist.
    applyModuleNavigation: () => {
        const nav = q('.topbar-right');
        if (!nav) return;
        let btn = q('#btn-inventory');
        if (Store.modules.devices && !btn) {
            btn = document.createElement('button');
            btn.id = 'btn-inventory';
            btn.type = 'button';
            btn.className = 'btn-ghost';
            btn.innerHTML = `${Icon('boxes', 16)}${Utils.esc(Lang.t('inventory'))}`;
            btn.onclick = () => { window.location.href = 'inventar.html'; };
            nav.insertBefore(btn, q('#btn-archive')?.nextSibling || nav.firstChild);
            if (window.lucide) lucide.createIcons();
        }
        if (btn) btn.hidden = !Store.modules.devices;
    },

    // Ticketansicht: Standort (aenderbar), betroffene Geraete (aenderbar) und die Bewertung der anfragenden Person.
    renderTicketOrganisation: async (ticket) => {
        const [locations, devices, feedback] = await Promise.all([Store.getLocations(), Store.getTicketDevices(ticket.id), Store.getTicketFeedback(ticket.id)]);
        const item = q('#m-location-item');
        const select = q('#m-location-edit');
        if (item && select) {
            const choices = locations.filter(location => !location.archived || location.id === ticket.locationId);
            item.hidden = !choices.length && !ticket.locationId;
            select.innerHTML = `<option value="">${Utils.esc(Lang.t('noLocation'))}</option>${choices.map(location =>
                `<option value="${Utils.esc(location.id)}">${Utils.esc(location.name)}${location.archived ? ` (${Utils.esc(Lang.t('archived'))})` : ''}</option>`).join('')}`;
            select.value = ticket.locationId || '';
            select.disabled = !!ticket.archived || !!ticket.anonymizedAt;
            select.onchange = async () => {
                const previous = ticket.locationId;
                const result = await Store.setTicketLocation(ticket.id, select.value);
                if (!result.ok) { select.value = previous || ''; return UI.toast(Store.moduleErrorMessage(result.error)); }
                ticket.locationId = select.value || null;
                Store._ticketsCache = null;
                UI.toast(Lang.t('locationSaved'));
            };
        }
        const canEditDevices = Store.modules.devices && !ticket.archived && !ticket.anonymizedAt;
        if (Store.modules.devices) {
            TicketExtras.renderDeviceList(q('#m-devices'), devices, { onEdit: canEditDevices ? () => AdminBoard.openTicketDevices(ticket, devices) : null });
        } else if (q('#m-devices')) q('#m-devices').hidden = true;
        TicketExtras.renderFeedback(q('#m-feedback'), ticket, feedback);
    },

    // Geraete einer Person (Personenmenue und Kontaktkarte im Ticket): persoenlich zugewiesene Geraete und gemeinsam
    // genutzte Geraete in ihren Bueros. Ein Klick verknuepft ein Geraet mit dem offenen Ticket.
    loadPersonDevices: async (userId) => {
        const [own, settings, users, locations] = await Promise.all([
            Store.getDevices({ user: userId, archived: '0', limit: 200 }), Store.getSettings(), Store.getUserDirectory().catch(() => []), Store.getLocations()
        ]);
        if (!own.ok) return { ok: false, error: own.error };
        const person = users.find(user => user.id === userId);
        const offices = (person?.locationIds || []).map(id => locations.find(location => location.id === id)).filter(location => location && ['room', 'storage'].includes(location.kind));
        const shared = [];
        for (const office of offices.slice(0, 5)) {
            const result = await Store.getDevices({ location: office.id, user: 'none', archived: '0', limit: 50 });
            if (result.ok) shared.push(...(result.data.devices || []).filter(device => !shared.some(entry => entry.id === device.id)));
        }
        return { ok: true, person: person || null, own: own.data.devices || [], shared, statuses: settings.deviceConfig?.statuses || [], locations };
    },
    personDeviceRows: (devices, { statuses, locations }, linkedIds = null) => devices.map(device => {
        const status = statuses.find(entry => entry.key === device.status);
        const place = [locations.find(location => location.id === device.location_id)?.name, device.location_detail].filter(Boolean).join(' · ');
        return `<li class="person-device">
            <a href="inventar.html#device/${Utils.esc(device.id)}" target="_blank" rel="noopener">${Icon('monitor-smartphone', 15)}<span><strong>${Utils.esc(device.inventory_number)}</strong> ${Utils.esc(device.name)}</span></a>
            <span class="hint">${Utils.esc([status?.label || Lang.t(`assetStatus_${device.status}`), place].filter(Boolean).join(' · '))}</span>
            ${linkedIds ? (linkedIds.includes(device.id) ? `<span class="asset-tag">${Utils.esc(Lang.t('personDeviceLinked'))}</span>`
                : `<button type="button" class="btn-ghost btn-sm" data-link-device="${Utils.esc(device.id)}">${Icon('link', 13)}${Utils.esc(Lang.t('personDeviceLink'))}</button>`) : ''}
        </li>`;
    }).join(''),

    openPersonDevices: async (userId, { name = '', ticket = null } = {}) => {
        const data = await AdminBoard.loadPersonDevices(userId);
        if (!data.ok) return UI.toast(Store.moduleErrorMessage(data.error));
        const linked = ticket ? (await Store.getTicketDevices(ticket.id)).map(device => device.id) : null;
        const canLink = !!ticket && !ticket.archived && !ticket.anonymizedAt;
        const modal = AdminBoard.openDialog({
            id: 'person-devices', icon: 'monitor-smartphone', size: 'md', title: Lang.format('personDevicesTitle', { name: data.person?.name || name }),
            body: `
                <div class="contact-card-section"><h4>${Icon('user-round', 14)}${Utils.esc(Lang.t('personDevicesOwn'))}</h4>
                    ${data.own.length ? `<ul class="person-devices">${AdminBoard.personDeviceRows(data.own, data, canLink ? linked : null)}</ul>` : `<p class="hint">${Utils.esc(Lang.t('personDevicesNone'))}</p>`}</div>
                ${data.shared.length ? `<div class="contact-card-section"><h4>${Icon('door-open', 14)}${Utils.esc(Lang.t('personDevicesShared'))}</h4>
                    <ul class="person-devices">${AdminBoard.personDeviceRows(data.shared, data, canLink ? linked : null)}</ul></div>` : ''}
                <div class="contact-card-actions"><a class="btn-secondary btn-sm" href="inventar.html#devices?user=${Utils.esc(userId)}">${Icon('boxes', 15)}${Utils.esc(Lang.t('personDevicesInventory'))}</a></div>`
        });
        modal.querySelectorAll('[data-link-device]').forEach(button => button.onclick = async () => {
            const ids = [...new Set([...(linked || []), button.dataset.linkDevice])];
            const saved = await Store.setTicketDevices(ticket.id, ids);
            if (!saved.ok) return UI.toast(Store.moduleErrorMessage(saved.error));
            linked.push(button.dataset.linkDevice);
            button.outerHTML = `<span class="asset-tag">${Utils.esc(Lang.t('personDeviceLinked'))}</span>`;
            await AdminBoard.renderTicketOrganisation(ticket);
        });
    },

    // Kontaktkarte: kurzer Abschnitt mit den Geraeten der Person.
    appendPersonDevices: async (modal, userId, name, ticket = null) => {
        if (!Store.modules.devices || !userId) return;
        const data = await AdminBoard.loadPersonDevices(userId);
        const actions = modal.querySelector('.contact-card-actions');
        if (!data.ok || !actions) return;
        const section = document.createElement('div');
        section.className = 'contact-card-section';
        const list = [...data.own, ...data.shared];
        section.innerHTML = `<h4>${Icon('monitor-smartphone', 14)}${Utils.esc(Lang.t('personDevicesHeading'))}</h4>
            ${list.length ? `<ul class="person-devices">${AdminBoard.personDeviceRows(list.slice(0, 6), data)}</ul>` : `<p class="hint">${Utils.esc(Lang.t('personDevicesNone'))}</p>`}`;
        actions.before(section);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-secondary btn-sm';
        button.innerHTML = `${Icon('monitor-smartphone', 15)}${Utils.esc(Lang.format('personDevicesShowAll', { count: list.length }))}`;
        button.onclick = () => { modal.remove(); AdminBoard.openPersonDevices(userId, { name, ticket }); };
        actions.appendChild(button);
        if (window.lucide) lucide.createIcons();
    },

    openTicketDevices: async (ticket, linked) => {
        const [result, settings] = await Promise.all([Store.getDevices({ archived: '0', limit: 5000 }), Store.getSettings()]);
        if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
        // Geraete der anfragenden Person zuerst; gesperrte Status (ausgemustert, verloren ...) nur, wenn schon verknuepft.
        const locked = (settings.deviceConfig?.statuses || []).filter(status => status.locked).map(status => status.key);
        const lockedKeys = locked.length ? locked : ['retired', 'disposed', 'lost'];
        const linkedIds = linked.map(device => device.id);
        const all = (result.data.devices || []).filter(device => !lockedKeys.includes(device.status) || linkedIds.includes(device.id));
        const own = all.filter(device => device.assigned_user_id && device.assigned_user_id === ticket.authorUserId);
        const others = all.filter(device => !own.includes(device));
        const modal = AdminBoard.openDialog({
            id: 'ticket-devices', icon: 'monitor-smartphone', size: 'md', title: Lang.t('affectedDevices'),
            body: `
                <p class="hint">${Utils.esc(Lang.t('ticketDevicesHint'))}</p>
                <div class="field"><label>${Utils.esc(Lang.t('devices'))}</label><div id="ticket-devices-picker"></div></div>
                <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="ticket-devices-save">${Icon('save', 15)}${Utils.esc(Lang.t('save'))}</button></div>`
        });
        const label = (device, mine) => `${mine ? '★ ' : ''}${TicketExtras.deviceLabel(device)}`;
        const picker = UI.createMultiSelect(modal.querySelector('#ticket-devices-picker'),
            [...own.map(device => ({ value: device.id, label: label(device, true) })), ...others.map(device => ({ value: device.id, label: label(device, false) }))],
            linkedIds, null, { emptyLabel: Lang.t('none') });
        modal.querySelector('#ticket-devices-save').onclick = async () => {
            const saved = await Store.setTicketDevices(ticket.id, picker.getValue() || []);
            if (!saved.ok) return UI.toast(Store.moduleErrorMessage(saved.error));
            modal.remove();
            await AdminBoard.renderTicketOrganisation(ticket);
        };
    }
});
