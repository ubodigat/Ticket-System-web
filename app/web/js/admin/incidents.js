/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Grossstoerungen
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Nutzt den dedizierten Endpunkt /link-incident statt der generischen Ticket-Diff-Speicherung,
    // da incident_id (bisher linkedIncidentId) nicht Teil der flachen Felder in Store.saveTickets ist.
    linkTicketToIncident: async (ticketId, incidentId) => {
        if (ticketId === incidentId) return false;
        const tickets = await Store.getTickets();
        const ticket = tickets.find(t => t.id === ticketId);
        const incident = tickets.find(t => t.id === incidentId);
        if (!ticket || !incident || !incident.isMajorIncident || ticket.isMajorIncident || ticket.linkedIncidentId === incidentId) return false;
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/link-incident`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ incident_id: incidentId })
        }).catch(() => null);
        if (!res || !res.ok) return false;
        Store._ticketsCache = null;
        await AdminBoard.render();
        return true;
    },

    openAddTicketsToIncident: async (incidentId) => {
        const tickets = await Store.getTickets();
        const candidates = tickets.filter(t => !t.archived && !t.isMajorIncident && !t.linkedIncidentId && t.id !== incidentId);
        const modal = document.createElement('div');
        modal.id = 'incident-add-modal';
        modal.className = 'modal-overlay modal-top';
        modal.innerHTML = `
            <div class="modal modal-md">
                <div class="modal-header">
                    <h3>${Icon('list-tree', 18)}${Lang.t('addTicketsToIncident')}</h3>
                    <div class="modal-actions">
                        <button class="btn-ghost btn-icon" id="iam-save" title="${Lang.t('add')}" aria-label="${Lang.t('add')}">${Icon('save', 16)}</button>
                        <button class="btn-ghost btn-icon" id="iam-close" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                    </div>
                </div>
                <div class="modal-body">
                    <input type="search" id="iam-search" class="section-search" placeholder="${Lang.t('searchTicketNoTitlePerson')}">
                    <div class="checkbox-list" id="iam-list">${candidates.map(t => `
                        <label class="check-row" data-search="${Utils.esc(`${t.ticketNumber || ''} ${t.title} ${t.authorName || ''} ${t.author || ''}`.toLowerCase())}"><input type="checkbox" value="${Utils.esc(t.id)}">
                            <span class="check-text"><strong>${Utils.esc(t.ticketNumber || t.id)} · ${Utils.esc(t.title)}</strong><span>${Utils.esc(t.authorName || t.author || '-')} · ${Utils.esc(Lang.status(t.status))}</span></span>
                        </label>`).join('')}</div>
                    <div class="empty-state compact" id="iam-empty" ${candidates.length ? 'hidden' : ''}>${Lang.t('noMatches')}</div>
                </div>
            </div>`;
        document.body.appendChild(modal);
        const close = () => { modal.remove(); };
        const searchInput = modal.querySelector('#iam-search');
        searchInput.oninput = () => {
            const term = searchInput.value.trim().toLowerCase();
            let visible = 0;
            modal.querySelectorAll('#iam-list .check-row').forEach(row => {
                const match = !term || row.dataset.search.includes(term);
                row.hidden = !match;
                if (match) visible++;
            });
            modal.querySelector('#iam-empty').hidden = visible > 0;
        };
        modal.querySelector('#iam-close').onclick = close;
        modal.onclick = e => { if (e.target === modal) close(); };
        modal.querySelector('#iam-save').onclick = async () => {
            const ids = [...modal.querySelectorAll('input[type="checkbox"]:checked')].map(cb => cb.value);
            if (!ids.length) return UI.toast(Lang.t('selectAtLeastOneTicket'));
            for (const ticketId of ids) await AdminBoard.linkTicketToIncident(ticketId, incidentId);
            close();
            UI.toast(Lang.format('ticketsAddedToIncident', { count: ids.length }));
            await AdminBoard.openModal(incidentId);
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    renderIncidentLinkedTickets: (ticket, allTickets) => {
        const box = q('#m-incident-linked-list');
        if (!box) return;
        if (!ticket.isMajorIncident) {
            box.hidden = true;
            box.innerHTML = '';
            return;
        }
        const linked = allTickets.filter(item => item.linkedIncidentId === ticket.id && !item.archived);
        box.hidden = false;
        box.innerHTML = `
            <h4 class="section-title">${Icon('list-tree', 15)} ${Lang.t('linkedTickets')}</h4>
            ${linked.length ? `<div class="incident-linked-table">
                ${linked.map(item => `
                    <div class="incident-linked-row" data-ticket-id="${Utils.esc(item.id)}">
                        <button type="button" class="incident-linked-open">
                            <span><strong>${Utils.esc(item.ticketNumber || item.id)}</strong>${Utils.esc(item.title)}</span>
                            <span>${Utils.esc(item.authorName || item.author || '-')}</span>
                            <span>${Utils.esc(Lang.status(item.status))}</span>
                        </button>
                    </div>
                `).join('')}
            </div>` : `<div class="empty-state compact">${Lang.t('noTicketsLinkedYet')}</div>`}
        `;
        box.querySelectorAll('.incident-linked-open').forEach(btn => {
            btn.onclick = () => AdminBoard.openModal(btn.closest('[data-ticket-id]').dataset.ticketId);
        });
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn-secondary btn-sm incident-linked-add';
        addBtn.innerHTML = `${Icon('plus', 14)}${Lang.t('addTicket')}`;
        addBtn.disabled = !!ticket.archived;
        addBtn.onclick = () => AdminBoard.openAddTicketsToIncident(ticket.id);
        box.querySelector('.section-title')?.after(addBtn);
        if (window.lucide) lucide.createIcons();
    },

    openIncidentCreateModal: async () => {
        q('#generic-modal')?.remove();
        const modal = AdminBoard.createGenericModal();
        modal.querySelector('.modal').classList.replace('modal-sm', 'modal-md');
        modal.querySelector('.modal-header h3').textContent = Lang.t('createIncident');
        const settings = await Store.getSettings();
        const categories = settings.categories && settings.categories.length ? settings.categories : ['Allgemein'];
        modal.querySelector('.modal-body').innerHTML = `
            <div class="field">
                <label>${Lang.t('incidentTitle')}</label>
                <input id="incident-title" type="text" placeholder="${Lang.t('egVpnIncident')}">
            </div>
            <div class="field">
                <label>${Lang.t('incidentNotice')}</label>
                <textarea id="incident-notice" rows="4" placeholder="${Lang.t('incidentDescriptionPlaceholder')}"></textarea>
            </div>
            <div class="form-grid">
                <div class="field">
                    <label>${Lang.t('priority')}</label>
                    <select id="incident-prio">
                        <option value="Normal">Normal</option>
                        <option value="Hoch">Hoch</option>
                        <option value="Kritisch">Kritisch</option>
                    </select>
                </div>
                <div class="field">
                    <label>${Lang.t('category')}</label>
                    <select id="incident-category">
                        ${categories.map(c => `<option value="${Utils.esc(c)}">${Utils.esc(c)}</option>`).join('')}
                    </select>
                </div>
            </div>
        `;
        const saveBtn = modal.querySelector('.modal-footer .btn-primary');
        saveBtn.textContent = Lang.t('createIncidentButton');
        saveBtn.onclick = async () => {
            const title = q('#incident-title').value.trim();
            const notice = q('#incident-notice').value.trim();
            if (!title) return UI.toast(Lang.t('enterATitle'));
            if (!notice) return UI.toast(Lang.t('enterVisibleNotice'));
            const tickets = await Store.getTickets();
            const category = [q('#incident-category').value || 'Allgemein'];
            const actor = await Store.currentUser();
            const incidentTicket = {
                id: Utils.uid(),
                title,
                desc: notice,
                prio: q('#incident-prio').value,
                category,
                status: 'Neu',
                author: actor?.username || 'admin',
                authorName: actor?.name || actor?.username || 'Administrator',
                createdAt: Utils.nowISO(),
                comments: [],
                chat: [],
                attachments: [],
                archived: false,
                assignees: [],
                participants: [],
                owner: '',
                todos: [],
                isMajorIncident: true,
                incidentNotice: notice
            };
            tickets.push(incidentTicket);
            await Store.addLog(incidentTicket, 'Störung erstellt', notice);
            await Store.saveTickets(tickets);
            await Store.addGlobalLog('Störung erstellt', `Ticket: ${title}`);
            modal.classList.remove('open');
            UI.toast(Lang.t('incidentCreatedToast'));
            await AdminBoard.render();
            await AdminBoard.openModal(incidentTicket.id);
        };
        modal.classList.add('open');
        q('#incident-title').focus();
        if (window.lucide) lucide.createIcons();
    },

    // type/incident_notice sind keine flachen Felder in Store.saveTickets -- direkter PATCH.
    toggleMajorIncident: async (id) => {
        const tickets = await Store.getTickets();
        const t = tickets.find(x => x.id === id);
        if (!t) return;
        if (t.isMajorIncident) {
            UI.confirm(Lang.t('confirmLiftMajorIncident'), async () => {
                await fetch(`/api/v2/tickets/${encodeURIComponent(id)}`, {
                    method: 'PATCH', credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ type: 'ticket', incident_notice: null })
                }).catch(() => {});
                await AdminBoard.openModal(id);
                await AdminBoard.render();
            });
            return;
        }
        q('#generic-modal')?.remove();
        const modal = AdminBoard.createGenericModal();
        modal.querySelector('.modal').classList.replace('modal-sm', 'modal-md');
        modal.querySelector('.modal-header h3').textContent = Lang.t('markAsIncidentTitle');
        modal.querySelector('.modal-body').innerHTML = `
            <div class="field">
                <label>${Lang.t('visibleNoticeForUsers')}</label>
                <textarea id="incident-existing-notice" rows="4">${Utils.esc(t.incidentNotice || t.title)}</textarea>
            </div>
            <p class="hint">${Lang.t('incidentOfferedToUsersHint')}</p>
        `;
        modal.querySelector('.modal-footer .btn-primary').onclick = async () => {
            const notice = q('#incident-existing-notice').value.trim();
            if (!notice) return UI.toast(Lang.t('enterANotice'));
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}`, {
                method: 'PATCH', credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ type: 'incident', incident_notice: notice })
            }).catch(() => null);
            if (!res || !res.ok) return UI.toast(Lang.t('markAsIncidentFailed'));
            modal.classList.remove('open');
            UI.toast(Lang.t('markedAsIncidentToast'));
            await AdminBoard.openModal(id);
            await AdminBoard.render();
        };
        modal.classList.add('open');
        q('#incident-existing-notice').focus();
    },

    // Beim Schließen eines Großstörungs-Tickets bekommen alle verknüpften Tickets die
    // Lösung automatisch als Chat-Nachricht mitgeteilt, damit niemand einzeln nachfragen muss.
    notifyLinkedIncidentTickets: async (incidentTicket, resolutionText) => {
        const tickets = await Store.getTickets();
        const linked = tickets.filter(t => t.linkedIncidentId === incidentTicket.id && !t.archived);
        if (!linked.length) return;
        const actor = await Store.currentUser();
        for (const t of linked) {
            await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/messages`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ content: Lang.format('incidentUpdateMessage', { title: incidentTicket.title, text: resolutionText || Lang.t('incidentResolvedDefault') }) })
            }).catch(() => {});
        }
        await Store.addGlobalLog('Großstörung behoben – verknüpfte Tickets informiert', `Haupt-Ticket: ${incidentTicket.title}, Betroffene Tickets: ${linked.length}`);
        UI.toast(Lang.format('linkedTicketsInformedToast', { count: linked.length }));
    }
});
