/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ticket anlegen und bearbeiten
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store, Notifications } from '../store.js';
import { UI } from '../ui.js';
import { TicketExtras } from '../ticket-extras.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Admin legt ein Ticket im Namen einer anderen Person an (Telefonanruf, am Schalter, etc.)
    openCreateTicketModal: async () => {
        let modal = q('#admin-create-ticket-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'admin-create-ticket-modal';
            modal.className = 'modal-overlay';
            modal.innerHTML = `
                <div class="modal modal-md">
                    <div class="modal-header">
                        <h3>${Icon('plus', 18)}${Lang.t('createNewTicketTitle')}</h3>
                        <div class="modal-actions">
                            <button class="btn-ghost btn-icon close-m" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="modal-body form-grid">
                        <div class="field field-wide is-required">
                            <label for="act-on-behalf-search">${Lang.t('onBehalfOf')}</label>
                            <input type="text" id="act-on-behalf-search" placeholder="${Lang.t('searchByNameOrUsername')}">
                            <div id="act-on-behalf-list" class="user-picker-list"></div>
                            <p class="hint">${Lang.t('personNotListedHint')}</p>
                        </div>
                        <div class="field field-wide is-required">
                            <label for="act-title">${Lang.t('subject')}</label>
                            <input id="act-title" type="text" maxlength="255" placeholder="${Lang.t('titlePlaceholder')}">
                        </div>
                        <div class="field field-wide is-required">
                            <label for="act-desc">${Lang.t('description')}</label>
                            <textarea id="act-desc" rows="6" placeholder="${Lang.t('whatIsThisAboutPlaceholder')}"></textarea>
                        </div>
                        <div class="field">
                            <label for="act-prio">${Lang.t('priority')}</label>
                            <select id="act-prio">
                                <option value="Niedrig">${Lang.t('low')}</option>
                                <option value="Normal">${Lang.t('normal')}</option>
                                <option value="Hoch">${Lang.t('high')}</option>
                                <option value="Kritisch">${Lang.t('critical')}</option>
                            </select>
                        </div>
                        <div class="field field-wide">
                            <label>${Lang.t('attachments')}</label>
                            <label for="act-files" class="dropzone" id="act-files-dropzone">
                                <i data-lucide="upload-cloud"></i>
                                <span class="dropzone-text"><strong>${Lang.t('dragFilesHere')}</strong> ${Lang.t('orClickToSelect')}</span>
                                <input id="act-files" type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.pptx,.odt,.ods,.odp,.txt,.csv,.log">
                            </label>
                            <div id="act-files-preview" class="file-preview"></div>
                        </div>
                        <div class="field field-wide is-required">
                            <label id="act-cat-label">${Lang.t('category')}</label>
                            <div id="act-cat-container"></div>
                        </div>
                        <div class="field" id="act-location-field" hidden>
                            <label for="act-location">${Lang.t('location')}</label>
                            <select id="act-location"></select>
                        </div>
                        <div id="act-custom-fields" class="field-wide custom-fields-fill"></div>
                    </div>
                    <div class="modal-footer modal-footer-visible">
                        <button class="btn-secondary" id="act-cancel">${Lang.t('cancel')}</button>
                        <button class="btn-primary" id="act-submit">${Icon('plus', 16)}${Lang.t('createTicketButton')}</button>
                    </div>
                </div>`;
            document.body.appendChild(modal);
            modal.querySelectorAll('.close-m').forEach(b => b.onclick = () => modal.classList.remove('open'));
            modal.querySelector('#act-cancel').onclick = () => modal.classList.remove('open');
        }
        const users = (await Store.getUsers()).slice().sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username));
        let selectedBehalfUsername = '';
        const activeLocations = (await Store.getLocations(true)).filter(location => !location.archived);
        // Standorte der gewaehlten Person; ohne eigenen Standort optional einer der aktiven.
        const refreshLocation = () => {
            const person = users.find(u => u.username === selectedBehalfUsername);
            const own = activeLocations.filter(location => (person?.locationIds || []).includes(location.id));
            const field = q('#act-location-field');
            const select = q('#act-location');
            if (own.length || !person) return TicketExtras.fillLocationField(field, select, own);
            select.disabled = false;
            select.innerHTML = `<option value="">${Utils.esc(Lang.t('noLocation'))}</option>${activeLocations.map(location => `<option value="${Utils.esc(location.id)}">${Utils.esc(location.name)}</option>`).join('')}`;
            field.classList.remove('is-required', 'is-invalid');
            field.hidden = !activeLocations.length;
        };
        const listEl = q('#act-on-behalf-list');
        const searchInput = q('#act-on-behalf-search');
        const renderUserPicker = (filter = '') => {
            const term = filter.toLowerCase().trim();
            const filtered = term ? users.filter(u => (u.name || '').toLowerCase().includes(term) || u.username.toLowerCase().includes(term)) : users;
            listEl.innerHTML = filtered.length ? filtered.map(u => `
                <div class="user-picker-row${u.username === selectedBehalfUsername ? ' selected' : ''}" data-username="${Utils.esc(u.username)}">
                    <span class="user-picker-name">${Utils.esc(u.name || u.username)}</span>
                    <span class="user-picker-meta">${Utils.esc(u.username)} · ${u.role === 'user' ? Lang.t('roleUserLabel') : Lang.t('roleAdminLabel')}</span>
                </div>`).join('') : `<div class="empty-state compact">${Lang.t('noMatches')}</div>`;
            listEl.querySelectorAll('.user-picker-row').forEach(row => {
                row.onclick = () => {
                    selectedBehalfUsername = row.dataset.username;
                    renderUserPicker(searchInput.value);
                    refreshLocation();
                };
            });
        };
        renderUserPicker();
        refreshLocation();
        searchInput.value = '';
        searchInput.oninput = () => renderUserPicker(searchInput.value);
        q('#act-title').value = '';
        q('#act-desc').value = '';
        q('#act-prio').value = 'Normal';
        AdminBoard.createTicketFiles = [];
        q('#act-files-preview').innerHTML = '';
        q('#act-files-preview').style.display = 'none';
        const renderActFilePreview = () => {
            const preview = q('#act-files-preview');
            preview.innerHTML = '';
            preview.style.display = AdminBoard.createTicketFiles.length ? 'flex' : 'none';
            AdminBoard.createTicketFiles.forEach((file, index) => {
                const chip = document.createElement('div');
                chip.className = 'file-chip';
                chip.innerHTML = `${Icon('paperclip', 13)}<span>${Utils.esc(file.name)}</span><button type="button" class="btn-ghost btn-icon btn-xs btn-danger" title="${Lang.t('removeFile')}" aria-label="${Utils.esc(Lang.format('removeFileAriaLabel', { name: file.name }))}">${Icon('x', 13)}</button>`;
                chip.querySelector('button').onclick = () => {
                    AdminBoard.createTicketFiles.splice(index, 1);
                    renderActFilePreview();
                };
                preview.appendChild(chip);
            });
            if (window.lucide) lucide.createIcons();
        };
        const actFileInput = q('#act-files');
        actFileInput.value = '';
        actFileInput.onchange = () => {
            AdminBoard.createTicketFiles.push(...Array.from(actFileInput.files || []));
            actFileInput.value = '';
            renderActFilePreview();
        };
        const actDropzone = q('#act-files-dropzone');
        ['dragenter', 'dragover'].forEach(evt => actDropzone.addEventListener(evt, (e) => { e.preventDefault(); actDropzone.classList.add('drag-over'); }));
        ['dragleave', 'dragend'].forEach(evt => actDropzone.addEventListener(evt, (e) => { e.preventDefault(); actDropzone.classList.remove('drag-over'); }));
        actDropzone.addEventListener('drop', (e) => {
            e.preventDefault();
            actDropzone.classList.remove('drag-over');
            AdminBoard.createTicketFiles.push(...Array.from(e.dataTransfer?.files || []));
            renderActFilePreview();
        });
        const addActFiles = files => {
            AdminBoard.createTicketFiles.push(...files);
            renderActFilePreview();
        };
        UI.bindFileDrop(q('#admin-create-ticket-modal .modal'), addActFiles);
        UI.bindPasteFiles(q('#act-desc'), addActFiles);
        const settings = await Store.getSettings();
        // Kategorie ist Pflicht und bewusst nicht vorausgewaehlt (wie im Benutzer-Dashboard).
        const categories = settings.categories || [];
        const refreshActCustomFields = (selected) => {
            UI.renderCustomFieldsForm(q('#act-custom-fields'), Store.getCustomFieldsForCategories(selected ? [selected] : [], settings));
        };
        AdminBoard.createTicketCategoryInstance = UI.createMultiSelect(q('#act-cat-container'), categories, '', refreshActCustomFields, { single: true, emptyLabel: Lang.t('pleaseChoose') });
        q('#act-cat-container .multi-select-header')?.setAttribute('aria-labelledby', 'act-cat-label');
        refreshActCustomFields('');
        modal.querySelectorAll('.field.is-invalid').forEach(field => field.classList.remove('is-invalid'));
        q('#act-submit').onclick = async () => {
            const title = q('#act-title').value.trim();
            const desc = q('#act-desc').value.trim();
            const missing = [[q('#act-title'), title, 'subject'], [q('#act-desc'), desc, 'description'], [q('#act-cat-container'), AdminBoard.createTicketCategoryInstance.getValue(), 'category']]
                .filter(([el, value]) => { el.closest('.field').classList.toggle('is-invalid', !value); return !value; });
            if (missing.length) {
                (missing[0][0].querySelector?.('.multi-select-header') || missing[0][0]).focus();
                return UI.toast(Lang.format('requiredFieldsMissing', { fields: missing.map(([, , label]) => Lang.t(label)).join(', ') }));
            }
            const { values: customFieldValues, missing: missingFields } = UI.readCustomFieldsForm(q('#act-custom-fields'));
            if (missingFields.length) return UI.toast(Lang.format('requiredFieldsMissing', { fields: missingFields.join(', ') }));
            const onBehalfUser = users.find(u => u.username === selectedBehalfUsername);
            if (!onBehalfUser) return UI.toast(Lang.t('selectAPerson'));
            const extras = TicketExtras.readForm(q('#act-location-field'), q('#act-location'), null);
            if (!extras) return;
            const invalidFiles = [];
            AdminBoard.createTicketFiles.forEach(file => { try { Store.assertUploadAllowed(file); } catch (error) { invalidFiles.push(Store.uploadErrorMessage(error)); } });
            if (invalidFiles.length) return UI.toast(invalidFiles.join(' '));
            const activeIncidents = await Store.getActiveIncidents();
            let linkedIncidentId = null;
            if (activeIncidents.length) {
                const choice = await UI.askIncidentLink(activeIncidents);
                if (choice === undefined) return;
                linkedIncidentId = choice;
            }
            const category = [AdminBoard.createTicketCategoryInstance.getValue()];
            const newTicket = await Store.createTicket({
                title, desc, prio: q('#act-prio').value, category,
                onBehalfOfUserId: onBehalfUser.id, customFieldValues, locationId: extras.locationId
            });
            if (!newTicket) {
                UI.toast(Store.lastError || Lang.t('ticketCreateFailed'));
                return;
            }
            if (AdminBoard.createTicketFiles.length) {
                const { errors } = await Store.uploadFiles(AdminBoard.createTicketFiles, file => Store.saveAttachment(file, { ticketId: newTicket.id }));
                if (errors.length) UI.toast(`${Lang.t('ticketCreatedAttachmentsFailed')} ${errors.join(' ')}`);
            }
            Store._ticketsCache = null;
            if (linkedIncidentId) await AdminBoard.linkTicketToIncident(newTicket.id, linkedIncidentId);
            modal.classList.remove('open');
            UI.toast(Lang.t('ticketCreatedPlain'));
            await AdminBoard.render();
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    editTicket: async (id) => {
        const tickets = await Store.getTickets();
        const ticket = await Store.getTicketDetails(id, tickets);
        if (!ticket || ticket.archived) return;
        const modal = AdminBoard.genericModal();
        modal.querySelector('.modal').classList.replace('modal-sm', 'modal-md');
        modal.querySelector('.modal-header h3').textContent = Lang.format('editTicketTitle', { ticket: ticket.ticketNumber || ticket.id });
        modal.querySelector('.modal-body').innerHTML = `
            <div class="field"><label for="edit-ticket-title">${Utils.esc(Lang.t('titleLabel'))}</label><input id="edit-ticket-title" type="text" value="${Utils.esc(ticket.title)}"></div>
            <div class="field"><label for="edit-ticket-desc">${Utils.esc(Lang.t('description'))}</label><textarea id="edit-ticket-desc" rows="8">${Utils.esc(ticket.desc || '')}</textarea></div>`;
        modal.querySelector('.modal-footer .btn-primary').onclick = async () => {
            const title = q('#edit-ticket-title').value.trim();
            const desc = q('#edit-ticket-desc').value.trim();
            if (!title) return UI.toast(Lang.t('enterATitle'));
            if (title === ticket.title && desc === (ticket.desc || '')) return modal.classList.remove('open');
            const before = `${ticket.title}\n${ticket.desc || ''}`;
            ticket.title = title;
            ticket.desc = desc;
            await Store.addLog(ticket, 'Ticketdaten bearbeitet', `Vorher: ${before}\nNachher: ${title}\n${desc}`);
            await Store.saveTickets(tickets);
            await Store.addGlobalLog('Ticketdaten bearbeitet', `Ticket ${ticket.ticketNumber || ticket.id}: ${title}`);
            modal.classList.remove('open');
            q('#m-title').textContent = `${ticket.ticketNumber || ticket.id} - ${ticket.title}`;
            q('#m-desc').textContent = ticket.desc || Lang.t('noDescription');
            await AdminBoard.render();
            await Notifications.refresh();
        };
        modal.classList.add('open');
        q('#edit-ticket-title').focus();
    }
});
