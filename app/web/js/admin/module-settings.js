/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Standorte und die Module Geraeteverwaltung, Zufriedenheitsumfrage, Ankuendigungen.
// Standorte und Ankuendigungen speichern sofort (wie Kategorien); die Grundeinstellungen der Module gehen mit
// "Speichern" der Systemeinstellungen an den Server.
import { q, qa, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

// Neuere Module: Schluessel, Symbol, Beschriftung und Hinweis (Server: domain/modules.ts).
export const NEW_MODULES = [
    ['devices', 'monitor-smartphone', 'moduleDevices', 'moduleDevicesHint'],
    ['satisfaction', 'smile-plus', 'moduleSatisfaction', 'moduleSatisfactionHint'],
    ['announcements', 'megaphone', 'moduleAnnouncements', 'moduleAnnouncementsHint'],
    ['secrets', 'lock', 'moduleSecrets', 'moduleSecretsHint']
];
const ANNOUNCEMENT_LEVELS = ['info', 'success', 'warning', 'maintenance'];
const LEVEL_ICONS = { info: 'info', success: 'circle-check', warning: 'triangle-alert', maintenance: 'wrench' };

const button = (attr, icon, label, extra = '') => `<button type="button" class="btn-ghost btn-icon btn-sm${extra}" ${attr} title="${Utils.esc(Lang.t(label))}" aria-label="${Utils.esc(Lang.t(label))}">${Icon(icon, 16)}</button>`;

export const locationsNavMarkup = () => `
                        <button class="tab-btn" data-tab="sys-locations">
                            <i data-lucide="map-pin"></i><span>${Lang.t('locationsTab')}</span>
                        </button>`;

export const moduleNavMarkup = () => NEW_MODULES.map(([key, icon, label]) => `
                        <button class="tab-btn is-module" data-tab="sys-${key}" data-module="${key}">
                            <i data-lucide="${icon}"></i><span>${Lang.t(label)}</span>
                        </button>`).join('');

export const moduleCardsMarkup = () => NEW_MODULES.map(([key, icon, label, hint]) => `
                                <label class="module-card"><input type="checkbox" id="sys-module-${key}"><span class="module-icon">${Icon(icon, 20)}</span><span class="module-text"><strong>${Lang.t(label)}</strong><span>${Lang.t(hint)}</span></span><span class="module-switch" aria-hidden="true"></span></label>`).join('');

export const modulePanelsMarkup = () => `
                        <div id="sys-locations" class="tab-content">
                            <div class="settings-section-title">${Lang.t('locationsTab')}</div>
                            <p class="hint">${Lang.t('locationsHint')}</p>
                            <div class="cat-settings-toolbar">
                                <div class="module-search">${Icon('search', 16)}<input type="search" id="sys-location-search" class="section-search" placeholder="${Utils.esc(Lang.t('locationSearchPlaceholder'))}" aria-label="${Utils.esc(Lang.t('locationSearchPlaceholder'))}"></div>
                                <label class="filter-toggle compact"><input type="checkbox" id="sys-location-archived"><span>${Lang.t('showArchived')}</span></label>
                                <button type="button" class="btn-primary btn-sm" id="sys-location-add">${Icon('plus', 15)}${Lang.t('newLocation')}</button>
                            </div>
                            <div id="sys-location-list" class="cat-settings-list"></div>
                        </div>
                        <div id="sys-devices" class="tab-content">
                            <div class="settings-section-title" data-permission="settingsDevices">${Lang.t('deviceBasics')}</div>
                            <p class="hint">${Lang.t('deviceBasicsHint')}</p>
                            <div class="form-grid">
                                <div class="field"><label for="sys-device-prefix">${Lang.t('inventoryPrefix')}</label><input type="text" id="sys-device-prefix" maxlength="16" placeholder="IT-"></div>
                                <div class="field"><label for="sys-device-padding">${Lang.t('inventoryPadding')}</label><input type="number" id="sys-device-padding" min="1" max="10" step="1"></div>
                                <div class="field"><label for="sys-device-warranty">${Lang.t('warrantyWarningDays')}</label><input type="number" id="sys-device-warranty" min="0" max="365" step="1"></div>
                                <div class="field"><label for="sys-device-currency">${Lang.t('assetCurrency')}</label><input type="text" id="sys-device-currency" maxlength="3" placeholder="EUR" autocapitalize="characters"></div>
                            </div>
                            <p class="hint" id="sys-device-number-preview"></p>
                            <div class="field"><label for="sys-device-defect-category">${Lang.t('assetDefectCategory')}</label><select id="sys-device-defect-category"></select>
                                <p class="hint">${Lang.t('assetDefectCategoryHint')}</p></div>
                            <label class="check-row"><input type="checkbox" id="sys-device-show-users"><span class="check-text"><strong>${Lang.t('deviceShowToUsers')}</strong><span>${Lang.t('deviceShowToUsersHint')}</span></span></label>
                            <label class="check-row"><input type="checkbox" id="sys-device-shared-defects"><span class="check-text"><strong>${Lang.t('assetSharedDefects')}</strong><span>${Lang.t('assetSharedDefectsHint')}</span></span></label>
                            <div class="setting-row"><span class="hint">${Lang.t('deviceOpenInventoryHint')}</span>
                                <a class="btn btn-secondary btn-sm" href="inventar.html">${Icon('boxes', 15)}${Lang.t('openInventory')}</a></div>
                        </div>
                        <div id="sys-satisfaction" class="tab-content">
                            <div class="settings-section-title" data-permission="satisfactionReports">${Lang.t('satisfactionSurvey')}</div>
                            <p class="hint">${Lang.t('satisfactionHint')}</p>
                            <div class="field"><label for="sys-sat-question">${Lang.t('satisfactionQuestion')}</label><input type="text" id="sys-sat-question" maxlength="200" placeholder="${Utils.esc(Lang.t('satisfactionDefaultQuestion'))}"></div>
                            <div class="form-grid">
                                <div class="field"><label for="sys-sat-days">${Lang.t('satisfactionDays')}</label><input type="number" id="sys-sat-days" min="1" max="90" step="1"></div>
                            </div>
                            <label class="check-row"><input type="checkbox" id="sys-sat-comment"><span class="check-text"><strong>${Lang.t('satisfactionAllowComment')}</strong><span>${Lang.t('satisfactionAllowCommentHint')}</span></span></label>
                            <div class="settings-section-title" data-permission="satisfactionReports">${Lang.t('satisfactionResults')}</div>
                            <div class="cat-settings-toolbar">
                                <label for="sys-sat-period" class="hint">${Lang.t('period')}</label>
                                <select id="sys-sat-period" class="select-compact">
                                    <option value="30">${Lang.format('lastDays', { days: 30 })}</option>
                                    <option value="90" selected>${Lang.format('lastDays', { days: 90 })}</option>
                                    <option value="365">${Lang.format('lastDays', { days: 365 })}</option>
                                </select>
                            </div>
                            <div id="sys-sat-summary"></div>
                        </div>
                        <div id="sys-announcements" class="tab-content">
                            <div class="settings-section-title">${Lang.t('moduleAnnouncements')}</div>
                            <p class="hint">${Lang.t('announcementsHint')}</p>
                            <div class="cat-settings-toolbar">
                                <span class="toolbar-spacer"></span>
                                <button type="button" class="btn-primary btn-sm" id="sys-ann-add">${Icon('plus', 15)}${Lang.t('newAnnouncement')}</button>
                            </div>
                            <div id="sys-ann-list" class="cat-settings-list"></div>
                        </div>
                        <div id="sys-secrets" class="tab-content">
                            <div class="settings-section-title">${Lang.t('moduleSecrets')}</div>
                            <div id="sys-secrets-body"></div>
                        </div>`;

function renderNumberPreview() {
    const prefix = q('#sys-device-prefix').value.trim();
    const padding = Math.max(1, Math.min(10, parseInt(q('#sys-device-padding').value, 10) || 6));
    const valid = /^[A-Za-z0-9_.-]*$/.test(prefix);
    q('#sys-device-prefix').classList.toggle('is-invalid', !valid);
    q('#sys-device-number-preview').textContent = valid ? Lang.format('inventoryNumberPreview', { example: `${prefix}${'1'.padStart(padding, '0')}` }) : Lang.t('inventoryPrefixInvalid');
}

export function fillModuleSettings(modal, settings) {
    NEW_MODULES.forEach(([key]) => { q(`#sys-module-${key}`).checked = settings.modules?.[key] === true; });
    const devices = settings.deviceConfig || {};
    q('#sys-device-prefix').value = typeof devices.inventoryPrefix === 'string' ? devices.inventoryPrefix : 'IT-';
    q('#sys-device-padding').value = devices.numberPadding || 6;
    q('#sys-device-warranty').value = devices.warrantyWarningDays ?? 30;
    q('#sys-device-currency').value = devices.currency || 'EUR';
    q('#sys-device-show-users').checked = devices.showToUsers !== false;
    q('#sys-device-shared-defects').checked = devices.sharedDefectReports !== false;
    // Kategorie fuer Defektmeldungen ueber den QR-Code (leer: die Person waehlt selbst).
    const categories = (settings.categories || []).map(category => (typeof category === 'string' ? category : category?.name)).filter(Boolean);
    const current = typeof devices.defectCategory === 'string' ? devices.defectCategory : '';
    if (current && !categories.includes(current)) categories.push(current);
    q('#sys-device-defect-category').innerHTML = `<option value="">${Utils.esc(Lang.t('assetDefectCategoryNone'))}</option>`
        + categories.map(name => `<option value="${Utils.esc(name)}"${name === current ? ' selected' : ''}>${Utils.esc(name)}</option>`).join('');
    renderNumberPreview();
    q('#sys-device-prefix').oninput = renderNumberPreview;
    q('#sys-device-padding').oninput = renderNumberPreview;
    const survey = settings.satisfactionConfig || {};
    q('#sys-sat-question').value = survey.question || '';
    q('#sys-sat-days').value = survey.daysToRespond || 14;
    q('#sys-sat-comment').checked = survey.allowComment !== false;
    q('#sys-sat-period').onchange = () => AdminBoard.renderSatisfactionSummary();
    q('#sys-location-search').oninput = () => AdminBoard.renderLocationSettings();
    q('#sys-location-archived').onchange = () => AdminBoard.renderLocationSettings();
    q('#sys-location-add').onclick = () => AdminBoard.openLocationEditor(null);
    q('#sys-ann-add').onclick = () => AdminBoard.openAnnouncementEditor(null);
}

export const moduleToggles = () => Object.fromEntries(NEW_MODULES.map(([key]) => [key, q(`#sys-module-${key}`).checked]));

// Prueft die Grundeinstellungen; liefert { input, message } beim ersten Fehler.
export function moduleSettingsIssue() {
    if (!/^[A-Za-z0-9_.-]*$/.test(q('#sys-device-prefix').value.trim())) return { tab: 'sys-devices', input: q('#sys-device-prefix'), message: Lang.t('inventoryPrefixInvalid') };
    if (!/^[A-Z]{3}$/.test(q('#sys-device-currency').value.trim().toUpperCase())) return { tab: 'sys-devices', input: q('#sys-device-currency'), message: Lang.t('assetCurrencyInvalid') };
    return null;
}

export function readModuleSettings(modal) {
    const clamp = (value, min, max, fallback) => { const n = parseInt(value, 10); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback; };
    return {
        deviceConfig: {
            inventoryPrefix: q('#sys-device-prefix').value.trim(),
            numberPadding: clamp(q('#sys-device-padding').value, 1, 10, 6),
            warrantyWarningDays: clamp(q('#sys-device-warranty').value, 0, 365, 30),
            currency: q('#sys-device-currency').value.trim().toUpperCase(),
            defectCategory: q('#sys-device-defect-category').value || null,
            showToUsers: q('#sys-device-show-users').checked,
            sharedDefectReports: q('#sys-device-shared-defects').checked
        },
        satisfactionConfig: {
            question: q('#sys-sat-question').value.trim(),
            daysToRespond: clamp(q('#sys-sat-days').value, 1, 90, 14),
            allowComment: q('#sys-sat-comment').checked
        }
    };
}

// Lokale Datumsangabe <-> ISO (fuer datetime-local-Felder).
const toLocalInput = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const fromLocalInput = (value) => (value ? new Date(value).toISOString() : null);

Object.assign(AdminBoard, {
    // --- Standorte ---
    renderLocationSettings: async () => {
        const list = q('#sys-location-list');
        if (!list) return;
        const locations = await Store.getLocations(true);
        const term = (q('#sys-location-search')?.value || '').trim().toLocaleLowerCase();
        const showArchived = !!q('#sys-location-archived')?.checked;
        const visible = locations.filter(location => (showArchived || !location.archived)
            && (!term || `${location.name} ${location.address || ''}`.toLocaleLowerCase().includes(term)));
        list.innerHTML = visible.length ? visible.map(location => `
            <div class="cat-row${location.archived ? ' is-archived' : ''}" data-id="${Utils.esc(location.id)}">
                <span class="cat-row-icon">${Icon('map-pin', 18)}</span>
                <div class="cat-row-main">
                    <strong>${Utils.esc(location.name)}${location.archived ? ` <span class="badge">${Utils.esc(Lang.t('archived'))}</span>` : ''}</strong>
                    <span class="cat-row-meta">
                        ${location.address ? `<span>${Icon('building-2', 12)}${Utils.esc(location.address)}</span>` : ''}
                        <span>${Icon('users-round', 12)}${Utils.esc(Lang.format('locationMemberCount', { count: location.member_count || 0 }))}</span>
                    </span>
                </div>
                <div class="cat-row-actions">
                    ${button('data-people', 'list', 'locationPeopleList')}
                    ${button('data-members', 'user-plus', 'locationAssignPeople')}
                    ${button('data-edit', 'pencil', 'edit')}
                    ${button('data-archive', location.archived ? 'archive-restore' : 'archive', location.archived ? 'restore' : 'archive')}
                    ${button('data-delete', 'trash-2', 'delete', ' btn-danger')}
                </div>
            </div>`).join('') : `<div class="empty-state compact">${Utils.esc(Lang.t(locations.length ? 'noLocationsFound' : 'noLocationsCreated'))}</div>`;
        list.querySelectorAll('.cat-row').forEach(row => {
            const location = locations.find(item => item.id === row.dataset.id);
            row.querySelector('[data-people]').onclick = () => AdminBoard.openLocationPeople(location);
            row.querySelector('[data-members]').onclick = () => AdminBoard.openLocationMembers(location);
            row.querySelector('[data-edit]').onclick = () => AdminBoard.openLocationEditor(location);
            row.querySelector('[data-archive]').onclick = async () => {
                const result = await Store.updateLocation(location.id, { archived: !location.archived });
                if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
                await AdminBoard.renderLocationSettings();
            };
            row.querySelector('[data-delete]').onclick = () => UI.confirm(Lang.format('locationDeleteConfirm', { name: location.name }), async () => {
                const result = await Store.deleteLocation(location.id);
                if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
                UI.toast(Lang.t('locationDeleted'));
                await AdminBoard.renderLocationSettings();
            });
        });
        if (window.lucide) lucide.createIcons();
    },
    openLocationEditor: (location) => {
        const modal = AdminBoard.openDialog({
            id: 'location-editor', icon: 'map-pin', size: 'sm', title: Lang.t(location ? 'editLocation' : 'newLocation'),
            body: `
                <div class="field is-required"><label for="loc-name">${Utils.esc(Lang.t('name'))}</label><input type="text" id="loc-name" maxlength="128" value="${Utils.esc(location?.name || '')}"></div>
                <div class="field"><label for="loc-address">${Utils.esc(Lang.t('address'))}</label><input type="text" id="loc-address" maxlength="255" value="${Utils.esc(location?.address || '')}" placeholder="${Utils.esc(Lang.t('locationAddressPlaceholder'))}"></div>
                <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="loc-save">${Icon('save', 15)}${Utils.esc(Lang.t('save'))}</button></div>`,
            onSave: () => q('#loc-save').click()
        });
        modal.querySelector('#loc-name').focus();
        modal.querySelector('#loc-save').onclick = async () => {
            const name = modal.querySelector('#loc-name').value.trim();
            if (!name) { modal.querySelector('#loc-name').closest('.field').classList.add('is-invalid'); return UI.toast(Lang.t('locationNameMissing')); }
            const data = { name, address: modal.querySelector('#loc-address').value.trim() || null };
            const result = location ? await Store.updateLocation(location.id, data) : await Store.createLocation(data);
            if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
            modal.remove();
            UI.toast(Lang.t('locationSaved'));
            await AdminBoard.renderLocationSettings();
        };
    },
    // Wer gehoert zu diesem Standort? Nur lesen; zuordnen geht ueber den Button daneben bzw. hier unten.
    openLocationPeople: async (location) => {
        const people = (await Store.getUsers())
            .filter(user => !user.accountArchived && (user.locationIds || []).includes(location.id))
            .sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username));
        const rows = people.map(user => `<tr data-search="${Utils.esc([user.name, user.username, user.email, user.department].filter(Boolean).join(' ').toLocaleLowerCase())}">
                <td>${Utils.esc(user.name || user.username)}</td><td class="asset-mono">${Utils.esc(user.username)}</td>
                <td>${user.email ? `<a href="mailto:${Utils.esc(user.email)}">${Utils.esc(user.email)}</a>` : '–'}</td><td>${Utils.esc(user.department || '–')}</td></tr>`).join('');
        const modal = AdminBoard.openDialog({
            id: 'location-people', icon: 'users-round', size: 'lg', title: Lang.format('locationPeopleListTitle', { name: location.name }),
            body: `
                <p class="hint">${Utils.esc(Lang.format(people.length === 1 ? 'locationPeopleCountOne' : 'locationPeopleCount', { count: people.length }))}</p>
                ${people.length ? `
                <div class="module-search location-people-search">${Icon('search', 16)}<input type="search" id="loc-people-q" placeholder="${Utils.esc(Lang.t('locationPeopleSearch'))}" aria-label="${Utils.esc(Lang.t('locationPeopleSearch'))}"></div>
                <div class="asset-table-wrap location-people-table"><table class="asset-table"><thead><tr><th>${Utils.esc(Lang.t('name'))}</th><th>${Utils.esc(Lang.t('username'))}</th><th>${Utils.esc(Lang.t('email'))}</th><th>${Utils.esc(Lang.t('department'))}</th></tr></thead>
                    <tbody>${rows}</tbody></table></div>
                <p class="hint" id="loc-people-none" hidden>${Utils.esc(Lang.t('noMatches'))}</p>`
                : `<div class="empty-state compact">${Utils.esc(Lang.t('locationPeopleEmpty'))}</div>`}
                <div class="modal-footer modal-footer-visible"><button type="button" class="btn-secondary" id="loc-people-assign">${Icon('user-plus', 15)}${Utils.esc(Lang.t('locationAssignPeople'))}</button></div>`
        });
        const search = modal.querySelector('#loc-people-q');
        if (search) {
            search.oninput = () => {
                const term = search.value.trim().toLocaleLowerCase();
                let shown = 0;
                modal.querySelectorAll('tr[data-search]').forEach(row => { row.hidden = !!term && !row.dataset.search.includes(term); if (!row.hidden) shown += 1; });
                modal.querySelector('#loc-people-none').hidden = shown > 0;
            };
            search.focus();
        }
        modal.querySelector('#loc-people-assign').onclick = () => { modal.remove(); AdminBoard.openLocationMembers(location); };
    },
    openLocationMembers: async (location) => {
        const users = (await Store.getUsers()).filter(user => !user.accountArchived);
        const before = users.filter(user => (user.locationIds || []).includes(location.id)).map(user => user.id);
        const modal = AdminBoard.openDialog({
            id: 'location-members', icon: 'user-plus', size: 'md', title: Lang.format('locationPeopleTitle', { name: location.name }),
            body: `
                <p class="hint">${Utils.esc(Lang.t('locationPeopleHint'))}</p>
                <div class="field"><label>${Utils.esc(Lang.t('people'))}</label><div id="loc-members"></div></div>
                <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="loc-members-save">${Icon('save', 15)}${Utils.esc(Lang.t('save'))}</button></div>`,
            onSave: modal => modal.querySelector('#loc-members-save').click()
        });
        const picker = UI.createMultiSelect(modal.querySelector('#loc-members'),
            users.map(user => ({ value: user.id, label: `${user.name || user.username} (${user.username})` })), before, null, { emptyLabel: Lang.t('none') });
        modal.querySelector('#loc-members-save').onclick = async () => {
            const after = picker.getValue() || [];
            const result = await Store.setLocationMembers(location.id, after.filter(id => !before.includes(id)), before.filter(id => !after.includes(id)));
            if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
            modal.remove();
            UI.toast(Lang.t('locationSaved'));
            await AdminBoard.renderLocationSettings();
        };
    },

    // --- Ankuendigungen ---
    announcementState: (item, now = Date.now()) => {
        if (item.starts_at && new Date(item.starts_at).getTime() > now) return 'planned';
        if (item.ends_at && new Date(item.ends_at).getTime() <= now) return 'expired';
        return 'active';
    },
    renderAnnouncementSettings: async () => {
        const list = q('#sys-ann-list');
        if (!list) return;
        const [items, locations] = await Promise.all([Store.getAnnouncements(), Store.getLocations()]);
        const when = value => (value ? Utils.fmtDate(value) : '');
        list.innerHTML = items.length ? items.map(item => {
            const state = AdminBoard.announcementState(item);
            const period = [item.starts_at ? when(item.starts_at) : Lang.t('immediately'), item.ends_at ? when(item.ends_at) : Lang.t('untilRemoved')].join(' – ');
            return `
            <div class="cat-row ann-row is-${Utils.esc(item.level)}" data-id="${Utils.esc(item.id)}">
                <span class="cat-row-icon">${Icon(LEVEL_ICONS[item.level] || 'info', 18)}</span>
                <div class="cat-row-main">
                    <strong>${Utils.esc(item.title)} <span class="badge ann-state is-${state}">${Utils.esc(Lang.t(`announcementState_${state}`))}</span></strong>
                    <span class="cat-row-meta">
                        <span>${Icon('calendar-range', 12)}${Utils.esc(period)}</span>
                        <span>${Icon('users-round', 12)}${Utils.esc(Lang.t(`announcementAudience_${item.audience}`))}</span>
                        <span>${Icon('map-pin', 12)}${Utils.esc(Store.locationName(locations, item.location_id) || Lang.t('allLocations'))}</span>
                    </span>
                </div>
                <div class="cat-row-actions">
                    ${state === 'active' ? button('data-end', 'square', 'announcementEndNow') : ''}
                    ${button('data-edit', 'pencil', 'edit')}
                    ${button('data-delete', 'trash-2', 'delete', ' btn-danger')}
                </div>
            </div>`;
        }).join('') : `<div class="empty-state compact">${Utils.esc(Lang.t('noAnnouncements'))}</div>`;
        list.querySelectorAll('.cat-row').forEach(row => {
            const item = items.find(entry => entry.id === row.dataset.id);
            row.querySelector('[data-edit]').onclick = () => AdminBoard.openAnnouncementEditor(item);
            row.querySelector('[data-end]')?.addEventListener('click', async () => {
                const result = await Store.updateAnnouncement(item.id, { ends_at: new Date().toISOString(), ...(item.starts_at && new Date(item.starts_at) > new Date() ? { starts_at: null } : {}) });
                if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
                await AdminBoard.renderAnnouncementSettings();
                await AdminBoard.renderAnnouncementBanners?.();
            });
            row.querySelector('[data-delete]').onclick = () => UI.confirm(Lang.format('announcementDeleteConfirm', { title: item.title }), async () => {
                const result = await Store.deleteAnnouncement(item.id);
                if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
                await AdminBoard.renderAnnouncementSettings();
                await AdminBoard.renderAnnouncementBanners?.();
            });
        });
        if (window.lucide) lucide.createIcons();
    },
    openAnnouncementEditor: async (item) => {
        const locations = (await Store.getLocations()).filter(location => !location.archived || location.id === item?.location_id);
        const modal = AdminBoard.openDialog({
            id: 'announcement-editor', icon: 'megaphone', size: 'md', title: Lang.t(item ? 'editAnnouncement' : 'newAnnouncement'),
            body: `
                <div class="field is-required"><label for="ann-title">${Utils.esc(Lang.t('titleLabel'))}</label><input type="text" id="ann-title" maxlength="200" value="${Utils.esc(item?.title || '')}"></div>
                <div class="field is-required"><label for="ann-body">${Utils.esc(Lang.t('announcementText'))}</label><textarea id="ann-body" rows="4" maxlength="5000">${Utils.esc(item?.body || '')}</textarea></div>
                <div class="form-grid">
                    <div class="field"><label for="ann-level">${Utils.esc(Lang.t('announcementLevel'))}</label><select id="ann-level">${ANNOUNCEMENT_LEVELS.map(level => `<option value="${level}">${Utils.esc(Lang.t(`announcementLevel_${level}`))}</option>`).join('')}</select></div>
                    <div class="field"><label for="ann-audience">${Utils.esc(Lang.t('announcementAudience'))}</label><select id="ann-audience">${['all', 'users', 'admins'].map(value => `<option value="${value}">${Utils.esc(Lang.t(`announcementAudience_${value}`))}</option>`).join('')}</select></div>
                    <div class="field"><label for="ann-location">${Utils.esc(Lang.t('location'))}</label><select id="ann-location"><option value="">${Utils.esc(Lang.t('allLocations'))}</option>${locations.map(location => `<option value="${Utils.esc(location.id)}">${Utils.esc(location.name)}</option>`).join('')}</select></div>
                    <div class="field"><label for="ann-start">${Utils.esc(Lang.t('announcementStart'))}</label><input type="datetime-local" id="ann-start" value="${Utils.esc(toLocalInput(item?.starts_at))}"></div>
                    <div class="field"><label for="ann-end">${Utils.esc(Lang.t('announcementEnd'))}</label><input type="datetime-local" id="ann-end" value="${Utils.esc(toLocalInput(item?.ends_at))}"></div>
                </div>
                <p class="hint">${Utils.esc(Lang.t('announcementPeriodHint'))}</p>
                <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="ann-save">${Icon('save', 15)}${Utils.esc(Lang.t('save'))}</button></div>`,
            onSave: () => q('#ann-save').click()
        });
        modal.querySelector('#ann-level').value = item?.level || 'info';
        modal.querySelector('#ann-audience').value = item?.audience || 'all';
        modal.querySelector('#ann-location').value = item?.location_id || '';
        modal.querySelector('#ann-save').onclick = async () => {
            const title = modal.querySelector('#ann-title').value.trim();
            const body = modal.querySelector('#ann-body').value.trim();
            const missing = [[modal.querySelector('#ann-title'), title], [modal.querySelector('#ann-body'), body]].filter(([input, value]) => { input.closest('.field').classList.toggle('is-invalid', !value); return !value; });
            if (missing.length) return UI.toast(Lang.t('announcementMissing'));
            const data = {
                title, body, level: modal.querySelector('#ann-level').value, audience: modal.querySelector('#ann-audience').value,
                location_id: modal.querySelector('#ann-location').value || null,
                starts_at: fromLocalInput(modal.querySelector('#ann-start').value), ends_at: fromLocalInput(modal.querySelector('#ann-end').value)
            };
            const result = item ? await Store.updateAnnouncement(item.id, data) : await Store.createAnnouncement(data);
            if (!result.ok) return UI.toast(Store.moduleErrorMessage(result.error));
            modal.remove();
            UI.toast(Lang.t('announcementSaved'));
            await AdminBoard.renderAnnouncementSettings();
            await AdminBoard.renderAnnouncementBanners?.();
        };
    },

    // --- Zufriedenheitsumfrage: Auswertung ---
    renderSatisfactionSummary: async () => {
        const box = q('#sys-sat-summary');
        if (!box || box.closest('details')?.dataset.locked) return;
        box.innerHTML = `<div class="empty-state compact">${Utils.esc(Lang.t('loading'))}</div>`;
        const [result, locations] = await Promise.all([Store.getFeedbackSummary(q('#sys-sat-period')?.value || 90), Store.getLocations()]);
        if (!result.ok) { box.innerHTML = `<div class="empty-state compact">${Utils.esc(Store.moduleErrorMessage(result.error))}</div>`; return; }
        const data = result.data;
        const most = Math.max(1, ...data.distribution);
        const stars = rating => `<span class="stars" aria-label="${Utils.esc(Lang.format('starsOf', { count: rating }))}">${Utils.esc('★'.repeat(rating))}<span class="stars-off">${Utils.esc('★'.repeat(5 - rating))}</span></span>`;
        box.innerHTML = `
            <div class="sat-stats">
                <div class="sat-stat"><strong>${Utils.esc(data.average === null ? '–' : data.average.toLocaleString(Lang.current, { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}</strong><span>${Utils.esc(Lang.t('satisfactionAverage'))}</span></div>
                <div class="sat-stat"><strong>${Utils.esc(data.count)}</strong><span>${Utils.esc(Lang.t('satisfactionCount'))}</span></div>
                <div class="sat-stat"><strong>${data.response_rate === null ? '–' : `${Math.round(data.response_rate * 100)} %`}</strong><span>${Utils.esc(Lang.t('satisfactionResponseRate'))}</span></div>
            </div>
            <div class="sat-bars">${[5, 4, 3, 2, 1].map(rating => `
                <div class="sat-bar"><span>${rating} ★</span><span class="sat-bar-track"><span class="sat-bar-fill sat-w-${Math.round(data.distribution[rating - 1] / most * 20) * 5}"></span></span><span>${Utils.esc(data.distribution[rating - 1])}</span></div>`).join('')}
            </div>
            <h4 class="section-title">${Utils.esc(Lang.t('satisfactionRecent'))}</h4>
            <div class="sat-recent">${data.recent.length ? data.recent.map(entry => `
                <div class="sat-entry">
                    <div class="sat-entry-head">${stars(entry.rating)}<strong>${Utils.esc(entry.ticket_number)}</strong>
                        <span class="hint">${Utils.esc([entry.assignee, Store.locationName(locations, entry.location_id), Utils.fmtDateOnly(entry.created_at)].filter(Boolean).join(' · '))}</span></div>
                    ${entry.comment ? `<p>${Utils.esc(entry.comment)}</p>` : ''}
                </div>`).join('') : `<div class="empty-state compact">${Utils.esc(Lang.t('satisfactionNoRatings'))}</div>`}</div>`;
    }
});
