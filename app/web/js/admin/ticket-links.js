/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Verwandte Tickets, Zusammenfuehren, Folgen beim Archivieren
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Die 500 zuletzt archivierten Tickets, je Dialog einmal geladen.
    archivedCandidates: async (modal) => {
        modal.archivedTickets ??= (await Store.getTicketPage({ limit: 500 }, { archived: true }))?.tickets || [];
        return modal.archivedTickets;
    },

    linkRelatedTicket: async (t) => {
        const all = await Store.getTickets();
        const existingRelatedIds = await Store.getRelatedTicketIds(t.id);
        const modal = AdminBoard.openDialog({
            id: 'related-modal',
            title: Lang.t('linkRelatedTicketTitle'),
            icon: 'link',
            size: 'md',
            body: `<input type="search" id="rel-search" class="section-search" placeholder="${Lang.t('searchTicketNoTitle')}">
                   <label class="check-row compact mt-2"><input type="checkbox" id="rel-show-archived"><span>${Lang.t('showClosedArchivedAlso')}</span></label>
                   <div class="checkbox-list mt-3" id="rel-list"></div>`,
            onSave: async (m) => {
                const ids = [...m.querySelectorAll('input[type="checkbox"].rel-pick:checked')].map(cb => cb.value);
                if (!ids.length) return UI.toast(Lang.t('selectAtLeastOneTicket'));
                const results = await Promise.all(ids.map(id => Store.linkRelatedTicketIds(t.id, id)));
                m.remove();
                UI.toast(results.every(Boolean) ? Lang.t('linkedToast') : Lang.t('linkPartiallyFailedToast'));
                await AdminBoard.openModal(t.id);
            }
        });
        const list = modal.querySelector('#rel-list');
        const renderList = async () => {
            const showArchived = modal.querySelector('#rel-show-archived').checked;
            const archived = showArchived ? await AdminBoard.archivedCandidates(modal) : [];
            const candidates = [...all, ...archived].filter(x => x.id !== t.id && !existingRelatedIds.includes(x.id));
            list.innerHTML = candidates.map(x => `
                <label class="check-row" data-search="${Utils.esc(`${x.ticketNumber || ''} ${x.title}`.toLowerCase())}"><input type="checkbox" class="rel-pick" value="${Utils.esc(x.id)}">
                    <span class="check-text"><strong>${Utils.esc(x.ticketNumber || x.id)} · ${Utils.esc(x.title)}</strong>${x.archived ? ` <span class="hint">(${Utils.esc(Lang.t('archived'))})</span>` : ''}</span></label>`).join('')
                || `<div class="empty-state compact">${Utils.esc(Lang.t('noTicketsFound'))}</div>`;
            const term = modal.querySelector('#rel-search').value.toLowerCase().trim();
            list.querySelectorAll('.check-row').forEach(row => { row.hidden = !!term && !row.dataset.search.includes(term); });
        };
        modal.querySelector('#rel-search').oninput = renderList;
        modal.querySelector('#rel-show-archived').onchange = renderList;
        renderList();
    },

    mergeTicketInto: async (t) => {
        const all = await Store.getTickets();
        const modal = AdminBoard.openDialog({
            id: 'merge-modal',
            title: Lang.t('mergeTicketsTitle'),
            icon: 'git-merge',
            size: 'md',
            body: `<p class="hint">${Lang.format('mergeTicketsHint', { number: Utils.esc(t.ticketNumber || t.id) })}</p>
                   <label class="check-row compact"><input type="checkbox" id="merge-show-archived"><span>${Lang.t('showClosedArchivedAlso')}</span></label>
                   <div class="field"><label>${Lang.t('targetTicket')}</label><div id="merge-target"></div></div>`,
            onSave: async (m) => {
                const targetId = mergeTargetPicker.getValue();
                if (!targetId) return UI.toast(Lang.t('selectTargetTicket'));
                if (!(await Store.mergeTickets(t.id, targetId))) return UI.toast(Lang.t('mergeFailed'));
                m.remove();
                UI.toast(Lang.t('ticketsMergedToast'));
                await AdminBoard.render();
            }
        });
        let mergeTargetPicker;
        const renderTargetPicker = async () => {
            const showArchived = modal.querySelector('#merge-show-archived').checked;
            const archived = showArchived ? await AdminBoard.archivedCandidates(modal) : [];
            const candidates = [...all, ...archived].filter(x => x.id !== t.id);
            const current = mergeTargetPicker?.getValue();
            mergeTargetPicker = UI.createMultiSelect(modal.querySelector('#merge-target'), candidates.map(x => ({ value: x.id, label: `${x.ticketNumber || x.id} · ${x.title}${x.archived ? Lang.t('archivedParenthetical') : ''}` })), current && candidates.some(c => c.id === current) ? current : '', null, { single: true, emptyLabel: Lang.t('pleaseChoose') });
        };
        modal.querySelector('#merge-show-archived').onchange = renderTargetPicker;
        await renderTargetPicker();
        return modal;
    },

    applyArchiveConsequences: async (target, restoring) => {
        const tickets = await Store.getTickets();
        let changed = 0;
        if (target.role === 'user') {
            const ownTickets = tickets.filter(t => t.author === target.username && !t.archived && t.status !== 'Geschlossen');
            if (!restoring) {
                await Store.addGlobalLog('Ticket-Ersteller archiviert', `Benutzer: ${target.username}, offene Tickets: ${ownTickets.length}`);
            } else {
                // Bei Reaktivierung die "Weiter bearbeiten"-Bestaetigung zuruecksetzen, damit ein
                // spaeterer erneuter Archivierungs-Zyklus den Hinweis-Dialog wieder zeigt.
                ownTickets.filter(t => t.archivedAuthorAck).forEach(t => { t.archivedAuthorAck = false; changed++; });
            }
        } else if (!restoring) {
            tickets.filter(t => t.owner === target.username && !t.archived && t.status !== 'Geschlossen').forEach(t => {
                t.owner = '';
                t.ownerUserId = null;
                changed++;
            });
            if (changed) await Store.addGlobalLog('Admin archiviert – Tickets zurück ins Team', `Benutzer: ${target.username}, Tickets: ${changed}`);
        }
        if (changed) await Store.saveTickets(tickets);
    },

    // Offene Tickets eines archivierten Benutzers: Hauptverantwortliche entscheidet pro Ticket.
    openArchivedAuthorDecisions: async (user) => {
        if (!user || !(user.role === 'admin' || user.role === 'superadmin')) return;
        const tickets = await Store.getTickets();
        const open = tickets.filter(t => t.owner === user.username && t.authorArchived && !t.archivedAuthorAck && !t.archived && t.status !== 'Geschlossen');
        q('#archived-author-modal')?.remove();
        if (!open.length) return;
        const users = await Store.getUsers();
        const admins = users.filter(u => (u.role === 'admin' || u.role === 'superadmin') && !u.accountArchived && u.username !== user.username);
        const modal = document.createElement('div');
        modal.id = 'archived-author-modal';
        modal.className = 'modal-overlay modal-top';
        modal.innerHTML = `
            <div class="modal modal-md">
                <div class="modal-header">
                    <h3>${Icon('archive', 18)}${Lang.t('ticketAuthorArchivedTitle')}</h3>
                </div>
                <div class="modal-body" id="aa-body"></div>
            </div>`;
        document.body.appendChild(modal);
        const body = modal.querySelector('#aa-body');
        body.innerHTML = `<p class="hint">${Lang.t('authorArchivedDecideHint')}</p>` + open.map(t => {
            const author = users.find(u => u.username === t.author);
            return `
                <div class="absence-overview-row aa-row" data-id="${Utils.esc(t.id)}">
                    <div><strong>${Utils.esc(t.ticketNumber || t.id)} · ${Utils.esc(t.title)}</strong><span class="hint">${Lang.format('creatorLabel', { name: Utils.esc(author?.name || t.author) })}</span></div>
                    <div class="aa-actions">
                        <select class="aa-assign"><option value="">${Lang.t('assignToEllipsis')}</option>${admins.map(a => `<option value="${Utils.esc(a.username)}">${Utils.esc(a.name || a.username)}</option>`).join('')}</select>
                        <button class="btn-secondary btn-sm aa-assign-btn" type="button">${Lang.t('assign')}</button>
                        <button class="btn-secondary btn-sm aa-keep" type="button">${Lang.t('keepWorking')}</button>
                        <button class="btn-secondary btn-sm aa-archive" type="button">${Lang.t('archiveAction')}</button>
                    </div>
                </div>`;
        }).join('');
        const close = () => { modal.remove(); };
        let updateQueue = Promise.resolve();
        const updateTicket = (id, mutate, logText) => {
            updateQueue = updateQueue.then(async () => {
                const all = await Store.getTickets();
                const t = all.find(x => x.id === id);
                if (!t) return;
                mutate(t);
                await Store.addLog(t, logText);
                await Store.saveTickets(all);
                modal.querySelector(`.aa-row[data-id="${id}"]`)?.remove();
                if (!modal.querySelector('.aa-row')) close();
                await AdminBoard.render();
            });
            return updateQueue;
        };
        modal.classList.add('open');
        body.querySelectorAll('.aa-row').forEach(row => {
            const id = row.dataset.id;
            row.querySelector('.aa-assign-btn').onclick = () => {
                const newOwner = row.querySelector('.aa-assign').value;
                if (!newOwner) return UI.toast(Lang.t('selectAUser'));
                updateTicket(id, t => {
                    t.owner = newOwner;
                    t.ownerUserId = admins.find(a => a.username === newOwner)?.id || null;
                }, `Ticket nach Archivierung des Erstellers neu zugeordnet an ${newOwner}`);
            };
            row.querySelector('.aa-keep').onclick = () => updateTicket(id, t => { t.archivedAuthorAck = true; }, 'Ticket nach Archivierung des Erstellers weiter bearbeitet (Ersteller kann nicht antworten)');
            row.querySelector('.aa-archive').onclick = () => UI.confirm(Lang.t('confirmArchiveTicketSimple'), () => updateTicket(id, t => { t.archived = true; }, 'Ticket nach Archivierung des Erstellers archiviert'));
        });
        if (window.lucide) lucide.createIcons();
    }
});
