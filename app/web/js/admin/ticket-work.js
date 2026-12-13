/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Zustaendigkeit, Zeiterfassung, Teilaufgaben, Frist
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { WorkTimer } from '../work-timer.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    getTodoAssigneeOptions: (ticket, users, currentUsername) => {
        // Wer eine Teilaufgabe anlegt, muss sie sich auch selbst zuweisen können, auch wenn er
        // (noch) nicht Hauptverantwortlicher oder Beteiligte Person dieses Tickets ist.
        const allowed = new Set([ticket.owner, ...(ticket.participants || []), currentUsername].filter(Boolean));
        return users.filter(user => allowed.has(user.username));
    },

    // ticket.todos existiert nicht mehr lokal (siehe renderTicketTodos) -- vorher iterierte diese
    // Funktion über das immer leere ticket.todos-Array und löste dadurch NIE tatsächlich eine
    // PATCH-Anfrage aus: eine Teilaufgabe blieb einer aus dem Ticket entfernten Beteiligten
    // Person weiterhin zugewiesen, sowohl auf dem Server als auch in der Anzeige. Lädt die
    // echten Teilaufgaben jetzt frisch von der API und löscht betroffene Zuweisungen dort.
    syncTodoAssignees: async (ticket) => {
        const allowed = new Set([ticket.owner, ...(ticket.participants || [])].filter(Boolean));
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticket.id)}/todos`, { credentials: 'same-origin' }).catch(() => null);
        const todos = res && res.ok ? (await res.json()).todos || [] : [];
        const cleared = [];
        for (const todo of todos) {
            if (todo.assignee_username && !allowed.has(todo.assignee_username)) {
                cleared.push(todo.content);
                await fetch(`/api/v2/tickets/${encodeURIComponent(ticket.id)}/todos/${encodeURIComponent(todo.id)}`, {
                    method: 'PATCH', credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ assignee_user_id: null, assignee_username: null })
                }).catch(() => {});
            }
        }
        if (cleared.length) await Store.addLog(ticket, 'Teilaufgaben-Zuweisung entfernt', cleared.join(', '));
    },

    ensureResponsibilitySection: async (t, users, tickets) => {
        const details = q('#tab-details');
        if (!details) return;

        const staff = users.filter(u => (u.role === 'admin' || u.role === 'superadmin') && !u.accountArchived);
        const actor = await Store.currentUser();
        if (!Array.isArray(t.todos)) t.todos = [];
        // Beteiligte Personen kommen aus der echten /participants-API, nicht aus einem (nie
        // persistierten) ticket.participants-Feld -- einmal je Öffnen des Tickets geladen.
        const participantRows = await Store.getTicketParticipants(t.id);
        t.participants = participantRows.map(p => p.username);
        if (!t.owner && t.participants.length) t.owner = t.participants[0];

        q('#ticket-responsibility')?.remove();
        const section = document.createElement('div');
        section.id = 'ticket-responsibility';
        section.className = 'responsibility-section';
        section.innerHTML = `
            <div class="section-title">${Icon('user-check', 15)} ${Lang.t('responsibilities')}</div>
            <div class="responsibility-grid">
                <div class="field">
                    <label>${Lang.t('mainResponsible')}</label>
                    <select id="m-owner-select">
                        <option value="">${Lang.t('notAssigned')}</option>
                        ${staff.map(u => `<option value="${Utils.esc(u.username)}">${Utils.esc(u.name || u.username)}</option>`).join('')}
                    </select>
                </div>
                <div class="field">
                    <label>${Lang.t('involvedPersons')}</label>
                    <div id="participants-multi" class="multi-select-container"></div>
                </div>
            </div>
            <div class="ticket-todo-panel">
                <div class="section-title todo-section-title"><span class="todo-title-group">${Icon('list-checks', 15)}${Lang.t('subtasks')}</span><span id="todo-progress-count" class="todo-progress-count"></span></div>
                <div id="todo-progress-bar" class="todo-progress-bar" hidden><div id="todo-progress-fill" class="todo-progress-fill"></div></div>
                <div id="ticket-todos" class="ticket-todos"></div>
                <div class="todo-create-row">
                    <input id="todo-title" type="text" placeholder="${Lang.t('newSubtaskPlaceholder')}">
                    <select id="todo-assignee">
                        <option value="">${Lang.t('withoutAssignment')}</option>
                        ${AdminBoard.getTodoAssigneeOptions(t, staff, actor?.username).map(u => `<option value="${Utils.esc(u.username)}"${u.username === actor?.username ? ' selected' : ''}>${Utils.esc(u.name || u.username)}</option>`).join('')}
                    </select>
                    <button class="btn-primary" id="todo-add" type="button">${Icon('plus', 16)}${Lang.t('add')}</button>
                </div>
            </div>
            <div class="time-tracking-panel">
                <div class="section-title todo-section-title"><span class="todo-title-group">${Icon('clock', 15)}${Lang.t('timeTracking')}</span><span id="time-total-label" class="todo-progress-count"></span></div>
                <div id="time-entry-list" class="time-entry-list"></div>
                <div class="todo-create-row time-create-row">
                    <input id="time-minutes" type="number" min="1" step="5" placeholder="${Lang.t('minutesPlaceholder')}" aria-label="${Lang.t('minutesPlaceholder')}">
                    <input id="time-start-date" type="text" inputmode="numeric" placeholder="dd.mm.jjjj" value="${Utils.esc(Utils.fmtDateOnly(new Date()))}" title="${Lang.t('timeEntryStartDate')}" aria-label="${Lang.t('timeEntryStartDate')}">
                    <input id="time-start-time" type="text" inputmode="numeric" placeholder="${Lang.t('timeEntryStartTime')}" title="${Lang.t('timeEntryStartTimeHint')}" aria-label="${Lang.t('timeEntryStartTime')}">
                    <input id="time-note" type="text" placeholder="${Lang.t('notePlaceholderOptional')}">
                    <button class="btn-primary" id="time-add" type="button">${Icon('plus', 16)}${Lang.t('add')}</button>
                </div>
            </div>
        `;
        const actionsRow = details.querySelector(':scope > .actions-row');
        if (actionsRow) actionsRow.before(section);
        else details.appendChild(section);

        const ownerSelect = q('#m-owner-select');
        ownerSelect.value = t.owner || '';
        ownerSelect.disabled = !!t.archived;
        ownerSelect.onchange = async () => {
            const old = t.owner || 'Nicht zugewiesen';
            t.owner = ownerSelect.value;
            t.ownerUserId = users.find(u => u.username === t.owner)?.id || null;
            await Store.addLog(t, 'Hauptverantwortlicher geändert', `Alt: ${old} -> Neu: ${t.owner || 'Nicht zugewiesen'}`);
            await Store.saveTickets(tickets);
            await AdminBoard.notifyIfAbsentAssignee(t, t.owner, (await Store.currentUser())?.username);
            await AdminBoard.ensureResponsibilitySection(t, users, tickets);
            await AdminBoard.setupMentionAutocomplete(t);
            await AdminBoard.render();
        };

        const participantsMulti = q('#participants-multi');
        const participantOptions = staff
            .filter(u => u.username !== t.owner)
            .map(u => ({
                value: u.username,
                label: u.name || u.username
            }));
        const participantValues = (t.participants || []).filter(username => username !== t.owner);
        t.participants = participantValues;
        UI.createMultiSelect(participantsMulti, participantOptions, participantValues, async (newParticipants) => {
            const previouslyIn = new Set(t.participants || []);
            const filtered = newParticipants.filter(username => username !== t.owner);
            const userIds = filtered.map(username => users.find(u => u.username === username)?.id).filter(Boolean);
            if (!(await Store.setTicketParticipants(t.id, userIds))) {
                UI.toast(Lang.t('participantsSaveFailed'));
                return;
            }
            t.participants = filtered;
            await AdminBoard.syncTodoAssignees(t);
            AdminBoard.renderTicketTodos(t, staff, tickets);
            const actorUsername = (await Store.currentUser())?.username;
            for (const username of t.participants) {
                if (!previouslyIn.has(username)) await AdminBoard.notifyIfAbsentAssignee(t, username, actorUsername);
            }
            await AdminBoard.setupMentionAutocomplete(t);
            await AdminBoard.render();
        });
        participantsMulti.classList.toggle('is-disabled', !!t.archived);

        AdminBoard.renderTicketTodos(t, staff, tickets);
        AdminBoard.renderTimeEntries(t, users, tickets);
        if (window.lucide) lucide.createIcons();
    },

    // Zeiterfassung: aufgewendete Zeit pro Ticket, für interne Verrechnung oder Dienstleister-Abrechnung.
    // Lädt/speichert über /api/v2/tickets/:id/time-entries -- t.timeEntries existiert nicht mehr lokal.
    renderTimeEntries: async (t, users, tickets) => {
        WorkTimer.renderButton(t.id);
        const list = q('#time-entry-list');
        const addBtn = q('#time-add');
        if (!list || !addBtn) return;
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/time-entries`, { credentials: 'same-origin' }).catch(() => null);
        const entries = res && res.ok ? (await res.json()).entries || [] : [];
        const fmtMinutes = (mins) => mins >= 60 ? `${(mins / 60).toFixed(mins % 60 === 0 ? 0 : 1)} ${Lang.t('hoursAbbr')}` : `${mins} ${Lang.t('minutesAbbr')}`;
        const totalMinutes = entries.reduce((sum, e) => sum + (e.minutes || 0), 0);
        const totalLabel = q('#time-total-label');
        if (totalLabel) totalLabel.textContent = totalMinutes ? Lang.format('recordedTime', { label: fmtMinutes(totalMinutes) }) : '';
        list.innerHTML = entries.length ? entries.slice().reverse().map(e => `
            <div class="time-entry-row" data-id="${Utils.esc(e.id)}">
                <span class="time-entry-duration">${fmtMinutes(e.minutes)}</span>
                <span class="time-entry-meta"><span class="time-entry-period">${Utils.esc(Utils.fmtEntryPeriod(e))}</span> · ${Utils.esc(e.username)}${e.note ? ' · ' + Utils.esc(e.note) : ''}</span>
                <button type="button" class="btn-ghost btn-icon btn-xs btn-danger time-entry-remove" title="${Lang.t('removeEntry')}" aria-label="${Lang.t('removeEntry')}">${Icon('x', 13)}</button>
            </div>`).join('') : `<div class="empty-state compact">${Lang.t('noTimeRecordedYet')}</div>`;
        list.querySelectorAll('.time-entry-remove').forEach(btn => {
            btn.onclick = async () => {
                const id = btn.closest('.time-entry-row').dataset.id;
                await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/time-entries/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
                AdminBoard.renderTimeEntries(t, users, tickets);
            };
        });
        addBtn.disabled = !!t.archived;
        const startDateInput = q('#time-start-date');
        const startTimeInput = q('#time-start-time');
        if (startDateInput && !startDateInput.dataset.bound) {
            startDateInput.dataset.bound = '1';
            UI.bindDateInput(startDateInput);
            UI.bindTimeInput(startTimeInput);
        }
        addBtn.onclick = async () => {
            const minutesInput = q('#time-minutes');
            const noteInput = q('#time-note');
            const minutes = parseInt(minutesInput.value, 10);
            if (!Number.isFinite(minutes) || minutes <= 0) {
                UI.toast(Lang.t('enterValidDurationMinutes'));
                return;
            }
            // Ohne Beginn endet der Eintrag jetzt (Server rechnet den Beginn aus der Dauer zurueck).
            let startedAt;
            if (startTimeInput.value.trim()) {
                const ms = Utils.parseGermanDateTime(startDateInput.value.trim() || Utils.fmtDateOnly(new Date()), startTimeInput.value.trim());
                if (!ms) { UI.toast(Lang.t('timeEntryStartInvalid')); startTimeInput.focus(); return; }
                startedAt = new Date(ms).toISOString();
            }
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/time-entries`, {
                method: 'POST', credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ minutes, note: noteInput.value.trim() || undefined, started_at: startedAt })
            }).catch(() => null);
            if (!res?.ok) {
                const error = res ? (await res.json().catch(() => ({}))).error : null;
                UI.toast(Lang.t(error === 'invalid_period' ? 'timeEntryPeriodInvalid' : 'saveFailed'));
                return;
            }
            minutesInput.value = '';
            noteInput.value = '';
            startTimeInput.value = '';
            startDateInput.value = Utils.fmtDateOnly(new Date());
            AdminBoard.renderTimeEntries(t, users, tickets);
        };
    },

    // Lädt/speichert über /api/v2/tickets/:id/todos -- t.todos existiert nicht mehr lokal.
    renderTicketTodos: async (t, users, tickets) => {
        const list = q('#ticket-todos');
        const addBtn = q('#todo-add');
        const titleInput = q('#todo-title');
        const assigneeSelect = q('#todo-assignee');
        if (!list || !addBtn || !titleInput || !assigneeSelect) return;

        const getName = (username) => {
            const found = users.find(u => u.username === username);
            return found ? (found.name || found.username) : username;
        };
        const currentActor = await Store.currentUser();
        const assigneeOptions = AdminBoard.getTodoAssigneeOptions(t, users, currentActor?.username);
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/todos`, { credentials: 'same-origin' }).catch(() => null);
        const todos = res && res.ok ? (await res.json()).todos || [] : [];

        const todoTotal = todos.length;
        const todoDone = todos.filter(todo => todo.done).length;
        const progressCount = q('#todo-progress-count');
        if (progressCount) progressCount.textContent = todoTotal ? `${todoDone} von ${todoTotal} erledigt` : '';
        const progressBar = q('#todo-progress-bar');
        const progressFill = q('#todo-progress-fill');
        if (progressBar) progressBar.hidden = !todoTotal;
        if (progressFill) progressFill.style.width = `${todoTotal ? Math.round((todoDone / todoTotal) * 100) : 0}%`;
        const esc = (value = '') => String(value).replace(/[&<>"']/g, c => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        } [c]));

        list.innerHTML = todos.length ? todos.map(todo => `
            <div class="ticket-todo ${todo.done ? 'done' : ''}" data-id="${todo.id}">
                <label>
                    <input type="checkbox" ${todo.done ? 'checked' : ''} ${t.archived ? 'disabled' : ''}>
                    <span>${esc(todo.content)}</span>
                    ${todo.done && todo.done_at ? `<span class="todo-done-at" title="${Lang.t('doneOn')}">${Icon('check', 11)}${Utils.esc(Utils.fmtDate(todo.done_at))}</span>` : ''}
                </label>
                <div class="todo-meta">
                    ${todo.assignee_username ? `<span class="badge">${Icon('user-round', 12)}${esc(getName(todo.assignee_username))}</span>` : `<span class="badge">${Lang.t('notAssigned')}</span>`}
                    <button class="btn-ghost btn-icon btn-sm todo-edit" title="${Lang.t('editSubtask')}" aria-label="${Lang.t('editSubtask')}" ${t.archived ? 'disabled' : ''}>${Icon('pencil', 14)}</button>
                    <button class="btn-ghost btn-icon btn-sm btn-danger todo-delete" title="${Lang.t('deleteSubtask')}" aria-label="${Lang.t('deleteSubtask')}" ${t.archived ? 'disabled' : ''}>${Icon('trash-2', 15)}</button>
                </div>
            </div>
        `).join('') : `<div class="empty-state compact">${Lang.t('noSubtasksYet')}</div>`;

        list.querySelectorAll('input[type="checkbox"]').forEach(chk => {
            chk.onchange = async () => {
                const row = chk.closest('.ticket-todo');
                await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/todos/${encodeURIComponent(row.dataset.id)}`, {
                    method: 'PATCH', credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ done: chk.checked })
                }).catch(() => {});
                AdminBoard.renderTicketTodos(t, users, tickets);
            };
        });

        list.querySelectorAll('.todo-edit').forEach(btn => {
            btn.onclick = () => {
                const row = btn.closest('.ticket-todo');
                const todo = todos.find(item => item.id === row.dataset.id);
                if (!todo) return;
                row.innerHTML = `
                    <div class="todo-edit-fields">
                        <input class="todo-title-edit" type="text" value="${esc(todo.content)}" aria-label="${Lang.t('subtaskLabel')}">
                        <select class="todo-assignee-edit" aria-label="${Lang.t('responsiblePerson')}">
                            <option value="">${Lang.t('withoutAssignment')}</option>
                            ${assigneeOptions.map(user => `<option value="${esc(user.username)}">${esc(user.name || user.username)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="todo-meta">
                        <button class="btn-ghost btn-icon btn-sm todo-save" title="${Lang.t('save')}" aria-label="${Lang.t('save')}">${Icon('check', 14)}</button>
                        <button class="btn-ghost btn-icon btn-sm todo-cancel" title="${Lang.t('cancel')}" aria-label="${Lang.t('cancel')}">${Icon('x', 14)}</button>
                    </div>`;
                const select = row.querySelector('.todo-assignee-edit');
                if (assigneeOptions.some(user => user.username === todo.assignee_username)) select.value = todo.assignee_username;
                row.querySelector('.todo-save').onclick = async () => {
                    const title = row.querySelector('.todo-title-edit').value.trim();
                    if (!title) return UI.toast(Lang.t('enterATitle'));
                    const assigneeUser = users.find(u => u.username === select.value);
                    await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/todos/${encodeURIComponent(todo.id)}`, {
                        method: 'PATCH', credentials: 'same-origin',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ content: title, assignee_user_id: assigneeUser?.id || null, assignee_username: select.value || null })
                    }).catch(() => {});
                    AdminBoard.renderTicketTodos(t, users, tickets);
                };
                row.querySelector('.todo-cancel').onclick = () => AdminBoard.renderTicketTodos(t, users, tickets);
                row.querySelector('.todo-title-edit').focus();
                if (window.lucide) lucide.createIcons();
            };
        });

        list.querySelectorAll('.todo-delete').forEach(btn => {
            btn.onclick = async () => {
                const row = btn.closest('.ticket-todo');
                await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/todos/${encodeURIComponent(row.dataset.id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
                AdminBoard.renderTicketTodos(t, users, tickets);
            };
        });

        titleInput.disabled = !!t.archived;
        assigneeSelect.disabled = !!t.archived;
        addBtn.disabled = !!t.archived;
        addBtn.onclick = async () => {
            const title = titleInput.value.trim();
            if (!title) return;
            const assigneeUser = users.find(u => u.username === assigneeSelect.value);
            addBtn.disabled = true;
            const response = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/todos`, {
                method: 'POST', credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ content: title, assignee_user_id: assigneeUser?.id || null, assignee_username: assigneeSelect.value || null })
            }).catch(() => null);
            addBtn.disabled = false;
            if (!response?.ok) return UI.toast(Lang.t('subtaskSaveFailed'));
            titleInput.value = '';
            const actor = await Store.currentUser();
            assigneeSelect.value = assigneeOptions.some(user => user.username === actor?.username) ? actor.username : '';
            await AdminBoard.renderTicketTodos(t, users, tickets);
            titleInput.focus();
        };
        titleInput.onkeydown = event => {
            if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); if (!addBtn.disabled) addBtn.click(); }
        };
        if (window.lucide) lucide.createIcons();
    },

    // Großstörung: ein Agent markiert eine bekannte Störung. Benutzer sehen beim Erstellen
    // eines neuen Tickets einen Hinweis und können sich verknüpfen, statt ein Dubletten-Ticket
    // anzulegen. Wird das Haupt-Ticket geschlossen, bekommen alle verknüpften Tickets die
    // Lösung automatisch als Chat-Nachricht mitgeteilt.
    // Manuell gesetzte Frist für einzelne Tickets (überschreibt die berechnete Lösungsfrist vollständig).
    openCustomDueModal: async (id) => {
        const tickets = await Store.getTickets();
        const t = tickets.find(x => x.id === id);
        if (!t) return;
        q('#custom-due-modal')?.remove();
        const modal = AdminBoard.createGenericModal();
        modal.id = 'custom-due-modal';
        modal.querySelector('.modal-header h3').textContent = Lang.t('dueDate');
        const currentDue = Store.ticketSlaDueAt(t, await Store.getSettings());
        const initialMs = t.customDueAt ? new Date(t.customDueAt).getTime() : currentDue;
        const initialDate = initialMs ? new Date(initialMs) : null;
        modal.querySelector('.modal-body').innerHTML = `
            <div class="form-grid">
                <div class="field">
                    <label>${Lang.t('dateFormatLabel')}</label>
                    <div class="date-input-row">
                        <input id="custom-due-date" type="text" inputmode="numeric" placeholder="31.12.2026" value="${initialDate ? Utils.fmtDateOnly(initialDate) : ''}">
                        <button type="button" class="btn-ghost btn-icon" id="custom-due-calendar-btn" title="${Lang.t('openCalendar')}" aria-label="${Lang.t('openCalendar')}">${Icon('calendar', 16)}</button>
                    </div>
                </div>
                <div class="field">
                    <label>${Lang.t('time')}</label>
                    <input id="custom-due-time" type="text" inputmode="numeric" placeholder="17:00" value="${initialDate ? Utils.fmtTimeOnly(initialDate) : '17:00'}">
                </div>
            </div>
            <div id="custom-due-dtp-host" hidden>${UI.dateTimePickerMarkup('custom-due-dtp')}</div>
            <p class="hint">${t.customDueAt ? Lang.t('customDueManualHint') : Lang.t('customDueAutoHint')}</p>
            ${t.customDueAt ? `<button type="button" class="btn-secondary btn-sm" id="custom-due-reset">${Icon('rotate-ccw', 15)}${Lang.t('recalculateAutomatically')}</button>` : ''}
        `;
        const dtpPicker = UI.createDateTimePicker(q('#custom-due-dtp'), {
            value: initialMs,
            anchor: q('#custom-due-calendar-btn'),
            onChange: (ms) => {
                if (!ms) return;
                const d = new Date(ms);
                q('#custom-due-date').value = Utils.fmtDateOnly(d);
                q('#custom-due-time').value = Utils.fmtTimeOnly(d);
            }
        });
        q('#custom-due-calendar-btn').onclick = () => dtpPicker.open();
        UI.bindDateInput(q('#custom-due-date'));
        UI.bindTimeInput(q('#custom-due-time'));
        q('#custom-due-date').addEventListener('change', () => {
            const dateMs = Utils.parseGermanDateTime(q('#custom-due-date').value.trim(), '00:00');
            if (dateMs) dtpPicker.setValue(Utils.parseGermanDateTime(q('#custom-due-date').value.trim(), q('#custom-due-time').value.trim() || '00:00') || dateMs);
        });
        modal.querySelector('.modal-footer .btn-primary').textContent = Lang.t('save');
        const resetBtn = q('#custom-due-reset');
        if (resetBtn) resetBtn.onclick = async () => {
            delete t.customDueAt;
            await Store.addLog(t, 'Manuelle Frist zurückgesetzt');
            await Store.saveTickets(tickets);
            modal.classList.remove('open');
            await AdminBoard.openModal(id);
            await AdminBoard.render();
        };
        modal.querySelector('.modal-footer .btn-primary').onclick = async () => {
            const pickedMs = Utils.parseGermanDateTime(q('#custom-due-date').value, q('#custom-due-time').value);
            if (!pickedMs) { UI.toast(Lang.t('selectDateTime')); return; }
            t.customDueAt = new Date(pickedMs).toISOString();
            await Store.addLog(t, 'Eigene Frist gesetzt', Utils.fmtDate(t.customDueAt));
            await Store.saveTickets(tickets);
            modal.classList.remove('open');
            UI.toast(Lang.t('deadlineSavedToast'));
            await AdminBoard.openModal(id);
            await AdminBoard.render();
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    }
});
