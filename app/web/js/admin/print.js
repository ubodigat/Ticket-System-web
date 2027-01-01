/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Druckansicht
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    openPrintOptions: async (id) => {
        let modal = q('#print-options-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'print-options-modal';
            modal.className = 'modal-overlay';
            modal.innerHTML = `
                <div class="modal modal-sm">
                    <div class="modal-header">
                        <h3>${Icon('printer', 18)}${Lang.t('printTicketTitle')}</h3>
                        <div class="modal-actions">
                            <button class="btn-ghost btn-icon close-m" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="modal-body">
                        <p class="hint">${Lang.t('choosePrintContentHint')}</p>
                        <div class="checkbox-list">
                            <label class="check-row"><input type="checkbox" id="pp-todos" checked>${Lang.t('subtasks')}</label>
                            <label class="check-row"><input type="checkbox" id="pp-admin-chat" checked>${Lang.t('adminChatInternal')}</label>
                            <label class="check-row"><input type="checkbox" id="pp-solution" checked>${Lang.t('solutionPathInternal')}</label>
                            <label class="check-row"><input type="checkbox" id="pp-chat" checked>${Lang.t('chatHistoryWithUser')}</label>
                            <label class="check-row"><input type="checkbox" id="pp-time" checked>${Lang.t('timeTracking')}</label>
                            <label class="check-row"><input type="checkbox" id="pp-log">${Lang.t('ticketLog')}</label>
                        </div>
                    </div>
                    <div class="modal-footer modal-footer-visible">
                        <button class="btn-secondary" id="pp-cancel">${Lang.t('cancel')}</button>
                        <button class="btn-primary" id="pp-confirm">${Icon('printer', 16)}${Lang.t('print')}</button>
                    </div>
                </div>`;
            document.body.appendChild(modal);
            modal.querySelectorAll('.close-m').forEach(b => b.onclick = () => modal.classList.remove('open'));
            modal.querySelector('#pp-cancel').onclick = () => modal.classList.remove('open');
        }
        modal.querySelector('#pp-confirm').onclick = async () => {
            modal.classList.remove('open');
            await AdminBoard.printTicket(id, {
                todos: q('#pp-todos').checked,
                adminChat: q('#pp-admin-chat').checked,
                solution: q('#pp-solution').checked,
                chat: q('#pp-chat').checked,
                time: q('#pp-time').checked,
                log: q('#pp-log').checked
            });
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    printTicket: async (id, options = {}) => {
        const opts = { todos: true, adminChat: true, solution: true, chat: true, time: true, log: false, ...options };
        const tickets = await Store.getTickets();
        const t = await Store.getTicketDetails(id, tickets);
        if (!t) return;
        const users = await Store.getUsers();
        const nameFor = (username) => {
            if (!username) return '-';
            const u = users.find(x => x.username === username);
            return u ? (u.name || u.username) : username;
        };
        const settings = await Store.getSettings();
        const company = settings.companyConfig || {};
        const companyLogo = AdminBoard.companyLogoUrl(settings);
        const actor = await Store.currentUser();
        const slaCountdown = Store.formatSlaCountdown(t, settings);
        // Die Ticket-Liste (Store.getTickets) liefert bewusst nur Zaehlungen, keine vollen
        // Inhalte (siehe mapApiTicketToLegacy) -- vorher griff der Druck direkt auf t.todos/
        // t.comments/t.chat/t.logs/t.timeEntries zu, die dadurch IMMER leer waren: der Ausdruck
        // enthielt faktisch nur noch Kopf/Metadaten/Beschreibung, egal welche Haekchen gesetzt
        // waren. Jetzt werden die tatsaechlichen Inhalte je Abschnitt frisch von der jeweiligen
        // Detail-API geladen, genau wie die Detailansicht es auch tut.
        const entryRow = (author, date, text) => `
            <div class="p-entry"><strong>${Utils.esc(author)}</strong> <span>${Utils.esc(Utils.fmtDate(date))}</span>
            <p>${Utils.esc(text || '')}</p></div>`;

        let todos = '';
        if (opts.todos) {
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/todos`, { credentials: 'same-origin' }).catch(() => null);
            const list = res && res.ok ? (await res.json()).todos || [] : [];
            todos = list.map(d => `<li>${d.done ? '☑' : '☐'} ${Utils.esc(d.content)}${d.assignee_username ? ' – ' + Utils.esc(nameFor(d.assignee_username)) : ''}${d.done && d.done_at ? ` – ${Utils.esc(Lang.t('doneOn'))} ${Utils.esc(Utils.fmtDate(d.done_at))}` : ''}</li>`).join('');
        }
        let adminChatEntries = '', solutionEntries = '';
        if (opts.adminChat || opts.solution) {
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/notes`, { credentials: 'same-origin' }).catch(() => null);
            const notes = res && res.ok ? (await res.json()).notes || [] : [];
            if (opts.adminChat) adminChatEntries = notes.filter(n => n.stream === 'admin-chat').map(n => entryRow(n.author_name || n.author_username, n.created_at, n.content)).join('');
            if (opts.solution) solutionEntries = notes.filter(n => n.stream === 'solution').map(n => entryRow(n.author_name || n.author_username, n.created_at, n.content)).join('');
        }
        let chat = '';
        if (opts.chat) {
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/messages`, { credentials: 'same-origin' }).catch(() => null);
            const messages = res && res.ok ? (await res.json()).messages || [] : [];
            chat = messages.map(m => entryRow(m.sender_name || (m.sender_role === 'user' ? nameFor(t.author) : '-'), m.created_at, m.content)).join('');
        }
        let logEntries = '';
        if (opts.log) {
            const log = await Store.getTicketAuditLog(t.id);
            logEntries = log.slice().reverse().map(l => `
                <div class="p-entry"><strong>${Utils.esc(l.user || '-')}</strong> <span>${Utils.esc(Utils.fmtDate(l.date))}</span>
                <p>${Utils.esc(l.action || '')}${l.details ? ' – ' + Utils.esc(l.details) : ''}</p></div>`).join('');
        }
        const fmtMinutesPrint = (mins) => mins >= 60 ? `${(mins / 60).toFixed(mins % 60 === 0 ? 0 : 1)} Std.` : `${mins} Min.`;
        let timeEntries = '', totalMinutes = 0;
        if (opts.time) {
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/time-entries`, { credentials: 'same-origin' }).catch(() => null);
            const entries = res && res.ok ? (await res.json()).entries || [] : [];
            totalMinutes = entries.reduce((sum, e) => sum + (e.minutes || 0), 0);
            timeEntries = entries.map(e => `
                <div class="p-entry"><strong>${Utils.esc(nameFor(e.username))}</strong> <span>${Utils.esc(Utils.fmtEntryPeriod(e))} · ${Utils.esc(fmtMinutesPrint(e.minutes))}</span>
                ${e.note ? `<p>${Utils.esc(e.note)}</p>` : ''}</div>`).join('');
        }
        // Beteiligte kommen aus der eigenen Schnittstelle (ticket_participants); das Ticket selbst enthaelt sie nicht.
        // Der Hauptverantwortliche steht bereits in seiner eigenen Zeile.
        const participantNames = (await Store.getTicketParticipants(t.id))
            .map(p => users.find(u => u.id === p.userId) || users.find(u => u.username === p.username) || { username: p.username })
            .filter(u => u.username && u.username !== t.owner)
            .map(u => u.name || u.username);
        const participants = [...new Set(participantNames)].join(', ') || '-';
        const incidentOf = t.linkedIncidentId ? tickets.find(x => x.id === t.linkedIncidentId) : null;
        const linkedToIncident = t.isMajorIncident ? tickets.filter(x => x.linkedIncidentId === t.id && !x.archived) : [];
        const incidentSection = t.isMajorIncident ? `<h2>${Lang.t('majorIncidentHeading')}</h2>
            <p class="desc">${Utils.esc(t.incidentNotice || '')}</p>
            <div class="grid"><div><strong>${Lang.t('assignedTickets')}</strong>${linkedToIncident.length}</div></div>
            ${linkedToIncident.length ? `<ul>${linkedToIncident.map(x => `<li>${Utils.esc(x.ticketNumber || x.id)} · ${Utils.esc(x.title)} – ${Utils.esc(nameFor(x.author) || x.author || '-')} – ${Utils.esc(x.status)}</li>`).join('')}</ul>` : `<p class="desc">${Lang.t('noTicketsAssigned')}</p>`}` : incidentOf ? `<h2>${Lang.t('majorIncidentHeading')}</h2><p class="desc">${Lang.format('assignedToIncident', { ticket: Utils.esc(incidentOf.ticketNumber || incidentOf.id) + ' · ' + Utils.esc(incidentOf.title) })}</p>` : '';
        const html = `<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8"><title>${Utils.esc(t.ticketNumber || t.id)}</title>
            <link rel="stylesheet" href="/js/print.css"></head><body>
            <div class="print-head">
                <div>
                    <h1>${Utils.esc(t.ticketNumber || t.id)} &middot; ${Utils.esc(t.title)}</h1>
                    <div class="meta">${Lang.format('printedByOn', { name: Utils.esc(actor?.name || actor?.username || '-'), date: Utils.esc(Utils.fmtDate(new Date().toISOString())) })}</div>
                </div>
                ${companyLogo ? `<img src="${Utils.esc(companyLogo)}" alt="Logo">` : ''}
            </div>
            <div class="grid">
                <div><strong>${Lang.t('from')}</strong>${Utils.esc(nameFor(t.author) || t.author)}</div>
                <div><strong>${Lang.t('createdOn')}</strong>${Utils.esc(Utils.fmtDate(t.createdAt))}</div>
                <div><strong>${Lang.t('status')}</strong>${Utils.esc(Lang.status(t.status))}${t.archived ? ` · ${Utils.esc(Lang.t('archivedState'))}${t.archivedAt ? ` (${Utils.esc(Utils.fmtDate(t.archivedAt))})` : ''}` : ''}</div>
                <div><strong>${Lang.t('priority')}</strong>${Utils.esc(t.prio)}</div>
                <div><strong>${Lang.t('category')}</strong>${Utils.esc((t.category || []).join(', ') || '-')}</div>
                <div><strong>${Lang.t('mainResponsible')}</strong>${Utils.esc(nameFor(t.owner))}</div>
                <div class="wide"><strong>${Lang.t('involvedPersons')}</strong>${Utils.esc(participants)}</div>
                ${slaCountdown ? `<div><strong>${Lang.t('deadline')}</strong>${Utils.esc(slaCountdown.label)} (${Utils.esc(slaCountdown.dueDateLabel)})</div>` : ''}
            </div>
            <h2>${Lang.t('description')}</h2>
            <p class="desc">${Utils.esc(t.desc || Lang.t('noDescription'))}</p>
            ${incidentSection}
            ${todos ?`<h2>${Lang.t('subtasks')}</h2><ul>${todos}</ul>` : ''}
            ${adminChatEntries ? `<h2>${Lang.t('adminChatHeading')}</h2>${adminChatEntries}` : ''}
            ${solutionEntries ? `<h2>${Lang.t('solutionPathHeading')}</h2>${solutionEntries}` : ''}
            ${chat ? `<h2>${Lang.t('chatHistoryHeading')}</h2>${chat}` : ''}
            ${timeEntries ? `<h2>${Lang.format('timeTrackingTotal', { total: Utils.esc(fmtMinutesPrint(totalMinutes)) })}</h2>${timeEntries}` : ''}
            ${logEntries ? `<h2>${Lang.t('ticketLog')}</h2>${logEntries}` : ''}
            </body></html>`;
        UI.printHTML(html);
    }
});
