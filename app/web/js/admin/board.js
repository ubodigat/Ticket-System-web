/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Board: Spalten, Arbeitsansichten, Statuswechsel, Kopfleiste
import { q, qa, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store, Notifications } from '../store.js';
import { UI } from '../ui.js';
import { UserDash } from '../user-dash.js';
import { compareTicketUrgency, insertMarkdownLink, insertMarkdownTable, insertMarkdownList } from '../ticket-helpers.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    slaRefreshTimer: null,

    orderTopbar: () => {
        const nav = q('.topbar-right');
        if (!nav) return;
        ['btn-to-dash', 'btn-archive', 'btn-inventory', 'btn-global-logs', 'btn-manage-users', 'btn-sys-settings', 'btn-todos', 'btn-notifications', 'theme-toggle', 'btn-settings', 'logout'].forEach(id => {
            const el = q(`#${id}`);
            if (el && el.parentElement === nav) nav.appendChild(el);
        });
    },

    // Gleiche Regeln wie der Server (domain/ticketAccess.ts) -- dort wird verbindlich geprueft, die
    // Ticketlisten kommen bereits gefiltert. Hier nur fuer Vorschlaege (z.B. @-Erwaehnungen anderer
    // Personen): eigene, zugewiesene oder beteiligte Tickets, Tickets der eigenen Gruppe (mit Ober-
    // und Untergruppen); ohne Gruppe zusaetzlich nicht zugewiesene und allgemeine Tickets.
    canAccessTicket: (user, ticket) => {
        if (!user || !ticket || !['admin', 'superadmin'].includes(user.role)) return false;
        if (user.role === 'superadmin') return true;
        if ((ticket.authorUserId && ticket.authorUserId === user.id) || (!ticket.authorUserId && ticket.author === user.username)) return true;
        const involved = [ticket.owner, ticket.assignee, ...(ticket.assignees || []), ...(ticket.participants || [])];
        if (involved.includes(user.username)) return true;
        if (ticket.team) return AdminBoard.inTicketGroup(user, ticket.team);
        const categories = Array.isArray(ticket.category) ? ticket.category : [ticket.category].filter(Boolean);
        return (!ticket.owner && !(ticket.assignees || []).length) || !categories.length || categories.includes('Allgemein');
    },
    // Mitglieder der zustaendigen Gruppe sehen das Ticket -- ebenso Mitglieder einer uebergeordneten
    // Gruppe ("IT" umfasst "IT › Netzwerk") und, wie bei den Server-Benachrichtigungen, Mitglieder
    // ihrer Untergruppen. Vorher zaehlten nur Abteilung/Kategorie und die zustaendige Person.
    inTicketGroup: (user, teamId) => {
        const own = user?.groupIds || [];
        if (!own.length || !teamId) return false;
        if (own.includes(teamId)) return true;
        const tree = Store._groupTree || [];
        const team = tree.find(g => g.id === teamId);
        return tree.some(g => own.includes(g.id) && (g.descendantIds || []).includes(teamId))
            || (team?.descendantIds || []).some(id => own.includes(id));
    },

    refreshOverdueIndicator: async (tickets, user, settings) => {
        const button = q('#btn-overdue-tickets');
        if (!button) return;
        // Die Liste kommt vom Server bereits nach Sichtbarkeit gefiltert.
        const visibleTickets = tickets.filter(ticket => !ticket.archived);
        const count = visibleTickets.filter(ticket => Store.isTicketOverdue(ticket, settings)).length;
        const section = q('#overdue-board');
        if (section) section.hidden = count === 0;
        const badge = q('#overdue-ticket-count');
        if (badge) badge.textContent = String(count);
        button.onclick = AdminBoard.openOverdueTickets;
        if (count) button.title = `${count} ${Lang.t('overdue')} ${Lang.t('tickets')}`;
    },

    openOverdueTickets: async () => {
        let modal = q('#sla-overdue-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'sla-overdue-modal';
            modal.className = 'modal-overlay';
            modal.innerHTML = `
                <div class="modal modal-md">
                    <div class="modal-header">
                        <h3>${Icon('alarm-clock', 18)} ${Lang.t('overdue')} ${Lang.t('tickets')}</h3>
                        <button class="btn-ghost btn-icon" data-close-sla title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                    </div>
                    <div class="modal-body sla-overdue-list" id="sla-overdue-list"></div>
                </div>`;
            document.body.appendChild(modal);
            modal.querySelector('[data-close-sla]').onclick = () => modal.classList.remove('open');
            modal.onclick = event => {
                if (event.target === modal) modal.classList.remove('open');
            };
        }
        const user = await Store.currentUser();
        const settings = await Store.getSettings();
        const tickets = (await Store.getTickets()).filter(ticket =>
            !ticket.archived && Store.isTicketOverdue(ticket, settings)
        ).sort((a, b) => Store.ticketSlaDueAt(a, settings) - Store.ticketSlaDueAt(b, settings));
        const list = q('#sla-overdue-list');
        const users = await Store.getUsers();
        list.innerHTML = tickets.length ? tickets.map(ticket => {
            const deadline = Store.ticketSlaDueAt(ticket, settings);
            const owner = ticket.owner ? users.find(u => u.username === ticket.owner) : null;
            const ownerLabel = owner ? (owner.name || owner.username) : (ticket.owner || Lang.t('unassigned'));
            const overdueMinutes = Math.max(1, Math.floor((Date.now() - deadline) / 60000));
            const overdueDuration = overdueMinutes >= 1440 ? `${Math.floor(overdueMinutes / 1440)} ${Lang.t('dayShort')}` :
                overdueMinutes >= 60 ? `${Math.floor(overdueMinutes / 60)} ${Lang.t('hourShort')}` : `${overdueMinutes} ${Lang.t('minuteShort')}`;
            const overdueText = Lang.format('overdueSince', { time: overdueDuration });
            return `
                <button class="sla-overdue-item" type="button" data-ticket-id="${Utils.esc(ticket.id)}">
                    <span class="sla-overdue-icon">${Icon('triangle-alert', 16)}</span>
                    <span class="sla-overdue-copy">
                        <strong>${Utils.esc(ticket.ticketNumber || ticket.id)} · ${Utils.esc(ticket.title)}</strong>
                        <span>${Utils.esc(Lang.prio(ticket.prio))} · ${Lang.t('deadline')} ${Utils.fmtDate(new Date(deadline).toISOString())}</span>
                        <span>${Lang.t('mainResponsible')}: ${Utils.esc(ownerLabel)}</span>
                        <time>${overdueText}</time>
                    </span>
                </button>`;
        }).join('') : `<div class="empty-state">${Lang.t('noOverdueTickets')}</div>`;
        list.querySelectorAll('.sla-overdue-item').forEach(item => {
            item.onclick = async () => {
                modal.classList.remove('open');
                await AdminBoard.openModal(item.dataset.ticketId);
            };
        });
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    init: async () => {
        if (!q('.kanban-board')) return;

        // Superadmin UI Injection
        // Admin UI Visibility
        const user = await Store.currentUser();
        const isSuper = user && user.role === 'superadmin';
        const canManageUsers = isSuper || !!user?.canManageUsers;
        const canManage2FA = isSuper || !!user?.canManage2FA;
        const canUsers = canManageUsers || canManage2FA;
        const canReqs = isSuper || (user && user.canManageRequests);

        if (isSuper) AdminBoard.showOperatorHints().catch(() => {});
        const linkedTicket = new URLSearchParams(location.search).get('ticket');
        if (linkedTicket && /^[0-9a-f-]{36}$/i.test(linkedTicket)) {
            history.replaceState(null, '', location.pathname);
            setTimeout(() => AdminBoard.openModal(linkedTicket), 0);
        }

        const actionsForAbsence = q('.topbar-right');
        if (actionsForAbsence && !q('#btn-absence-overview')) {
            const btn = document.createElement('button');
            btn.id = 'btn-absence-overview';
            btn.type = 'button';
            btn.className = 'btn-ghost btn-icon notification-button';
            btn.hidden = true;
            btn.innerHTML = `${Icon('plane', 18)}<span class="notification-count is-neutral"></span>`;
            btn.onclick = () => AdminBoard.openAbsenceOverview();
            actionsForAbsence.insertBefore(btn, q('#theme-toggle') || q('#btn-settings') || q('#logout'));
        }
        await AdminBoard.processAbsences();
        await AdminBoard.refreshAbsenceBadge();
        // Erinnerung/Auto-Schließen bei "Warten auf Benutzer" und wiederkehrende Tickets laufen
        // serverseitig per Timer (jobs/maintenance.ts), kein Client-Trigger mehr noetig.
        AdminBoard.renderAbsenceBanner(user);
        await AdminBoard.openAbsenceReturnPopup(user);
        AdminBoard.openArchivedAuthorDecisions(user);
        AdminBoard.openSubstituteNoticePopups(user);

        if (canUsers) {
            const actions = q('.topbar-right');
            if (actions) {
                if (!q('#btn-manage-users')) {
                    const btn = document.createElement('button');
                    btn.id = 'btn-manage-users';
                    btn.className = 'btn-ghost';
                    btn.innerHTML = `${Icon(canManageUsers ? 'users' : 'shield-check', 16)}${Utils.esc(canManageUsers ? Lang.t('userMgmt') : Lang.t('mfaAdminOnly'))}`;
                    btn.onclick = AdminBoard.openUserManager;
                    actions.insertBefore(btn, q('#theme-toggle') || q('#btn-settings') || q('#logout'));
                }
                AdminBoard.orderTopbar();
            }
        }
        // Systemeinstellungen: Superadmins sowie Admins mit mindestens einem Einstellungsbereich.
        if (AdminBoard.settingsTabs(user).length && !q('#btn-sys-settings') && q('.topbar-right')) {
            const btn = document.createElement('button');
            btn.id = 'btn-sys-settings';
            btn.className = 'btn-ghost';
            btn.innerHTML = `${Icon('sliders', 16)}${Lang.t('system')}`;
            btn.onclick = () => AdminBoard.openSystemSettings();
            q('.topbar-right').insertBefore(btn, q('#theme-toggle') || q('#btn-settings') || q('#logout'));
            AdminBoard.orderTopbar();
        }
        if (isSuper || user?.canViewLogs) {
            const btnLogs = q('#btn-global-logs');
            if (btnLogs) {
                btnLogs.hidden = false;
                btnLogs.onclick = AdminBoard.openGlobalLogsModal;
            }
        }
        AdminBoard.applyModuleNavigation();
        AdminBoard.orderTopbar();
        AdminBoard.renderAnnouncementBanners().catch(error => console.error(error));
        if (window.lucide) lucide.createIcons();

        const reqBoard = q('#requests-board');
        if (reqBoard) {
            reqBoard.style.display = canReqs ? '' : 'none';
        }

        if (q('#btn-open-requests')) q('#btn-open-requests').onclick = async () => {
            await AdminBoard.renderRequests();
            q('#requests-modal').classList.add('open');
        };
        if (q('#requests-modal-close')) q('#requests-modal-close').onclick = () => q('#requests-modal').classList.remove('open');
        if (q('#requests-modal')) q('#requests-modal').onclick = event => {
            if (event.target === q('#requests-modal')) q('#requests-modal').classList.remove('open');
        };

        AdminBoard.groupTopbarMenu(user);
        await UserDash.refreshApprovalBadge();
        await AdminBoard.render();
        AdminBoard.setupDrag();
        if (!AdminBoard.slaRefreshTimer) AdminBoard.slaRefreshTimer = window.setInterval(() => AdminBoard.render(), 60000);

        q('#btn-to-dash')?.addEventListener('click', () => { window.location.href = 'dashboard.html'; });

        // Archive View Toggle
        const btnArch = q('#btn-archive');
        const btnBack = q('#btn-back-kanban');
        const viewKanban = q('#kanban-view');
        const viewArchive = q('#archive-view');

        if (btnArch && viewKanban && viewArchive) {
            btnArch.onclick = () => {
                viewKanban.style.display = 'none';
                viewArchive.style.display = 'block';
                q('#list-view').hidden = true;
                q('.board-banners').hidden = true;
                setListViewButtonState(false);
                AdminBoard.renderArchive();
            };
            btnBack.onclick = () => {
                viewArchive.style.display = 'none';
                viewKanban.style.display = 'block';
                q('#list-view').hidden = true;
                q('.board-banners').hidden = false;
                AdminBoard.render();
            };
        }

        const btnListView = q('#btn-list-view');
        const setListViewButtonState = (active) => {
            if (!btnListView) return;
            btnListView.innerHTML = active ? `${Icon('layout-grid', 16)}${Lang.t('board')}` : `${Icon('table-properties', 16)}${Lang.t('list')}`;
            btnListView.title = active ? Lang.t('switchToBoard') : Lang.t('switchToList');
        };
        if (btnListView) {
            setListViewButtonState(false);
            btnListView.onclick = async () => {
                // Bugfix: style.css [hidden] { display: none !important; } sticht eine per JS
                // gesetzte inline style.display -- #list-view muss deshalb ueber die hidden-
                // Eigenschaft sichtbar/unsichtbar geschaltet werden, nicht ueber style.display.
                const isListActive = !q('#list-view').hidden;
                viewArchive.style.display = 'none';
                q('.board-banners').hidden = false;
                if (isListActive) {
                    q('#list-view').hidden = true;
                    viewKanban.style.display = 'block';
                    setListViewButtonState(false);
                    await AdminBoard.render();
                } else {
                    viewKanban.style.display = 'none';
                    q('#list-view').hidden = false;
                    setListViewButtonState(true);
                    await AdminBoard.openListView();
                }
            };
        }

        const archSearch = q('#archive-search');
        if (archSearch) {
            archSearch.oninput = Utils.debounce(() => AdminBoard.renderArchive());
        }
        const ticketSearch = q('#admin-ticket-search');
        if (ticketSearch) ticketSearch.oninput = Utils.debounce(() => AdminBoard.render());
        const btnCreateTicket = q('#btn-admin-create-ticket');
        if (btnCreateTicket) btnCreateTicket.onclick = () => AdminBoard.openCreateTicketModal();
        const btnCreateIncident = q('#btn-admin-create-incident');
        if (btnCreateIncident) btnCreateIncident.onclick = () => AdminBoard.openIncidentCreateModal();

        // Setup Modal
        if (q('#m-close')) q('#m-close').onclick = AdminBoard.closeModal;
        if (q('#ticket-modal')) {
            q('#ticket-modal').onclick = (e) => {
                if (e.target.id === 'ticket-modal' || e.target.classList.contains('modal-container')) {
                    AdminBoard.closeModal();
                }
            };
        }
        // Chat Send (Admin)
        if (q('#btn-chat-send')) {
            q('#btn-chat-send').onclick = () => AdminBoard.postChat('admin');
            q('#m-chat-input').onkeydown = (e) => {
                if (e.ctrlKey && e.key === 'Enter') AdminBoard.postChat('admin');
            };
        }

        const noteChannels = [{
                channel: 'admin-chat',
                prefix: 'm-admin-note',
                input: '#m-admin-new-comment',
                send: '#btn-add-admin-comment'
            },
            {
                channel: 'solution',
                prefix: 'm-note',
                input: '#m-new-comment',
                send: '#btn-add-comment'
            }
        ];
        noteChannels.forEach(({
            channel,
            prefix,
            input: inputSelector,
            send
        }) => {
            const noteInput = q(inputSelector);
            const fileInput = q(`#${prefix}-file-input`);
            if (q(send)) q(send).onclick = () => AdminBoard.postInternalComment(channel);
            // Formatierungsleiste nur bei Bedarf einblenden.
            const formatToggle = q(`#${prefix}-format`);
            const toolbar = q(`#${prefix}-toolbar`);
            if (formatToggle && toolbar) formatToggle.onclick = () => {
                toolbar.hidden = !toolbar.hidden;
                formatToggle.setAttribute('aria-expanded', String(!toolbar.hidden));
                formatToggle.classList.toggle('active', !toolbar.hidden);
            };
            const cancelEdit = q(`#${prefix}-cancel`);
            if (cancelEdit) cancelEdit.onclick = () => AdminBoard.resetNoteComposer(channel);
            // Strg/Cmd + Enter sendet; eine offene @-Auswahl verarbeitet Enter vorher selbst.
            if (noteInput) noteInput.addEventListener('keydown', event => {
                if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return;
                event.preventDefault();
                AdminBoard.postInternalComment(channel);
            });
            if (fileInput) fileInput.onchange = () => {
                Array.from(fileInput.files).forEach(file => AdminBoard.noteFiles[channel].push(file));
                AdminBoard.renderNoteFilePreview(channel);
                fileInput.value = '';
            };
            if (noteInput) {
                q(`#${prefix}-bold`).onclick = () => insertMarkdown(noteInput, '**');
                q(`#${prefix}-italic`).onclick = () => insertMarkdown(noteInput, '*');
                q(`#${prefix}-list`).onclick = () => insertMarkdownList(noteInput);
                const numberedListButton = q(`#${prefix}-numbered`);
                if (numberedListButton) numberedListButton.onclick = () => insertMarkdownList(noteInput, true);
                const tableButton = q(`#${prefix}-table`);
                if (tableButton) tableButton.onclick = () => insertMarkdownTable(noteInput);
                UI.bindListContinuation(noteInput);
                UI.bindPasteFiles(noteInput, files => {
                    files.forEach(file => AdminBoard.noteFiles[channel].push(file));
                    AdminBoard.renderNoteFilePreview(channel);
                });
            }
            const composer = noteInput?.closest('.internal-note-composer');
            if (composer) UI.bindFileDrop(composer, files => {
                files.forEach(file => AdminBoard.noteFiles[channel].push(file));
                AdminBoard.renderNoteFilePreview(channel);
            });
            const search = q(`#${prefix}-search`);
            if (search) search.oninput = async () => {
                const tickets = await Store.getTickets();
                const ticket = tickets.find(item => item.id === AdminBoard.currentTicketId);
                if (ticket) AdminBoard.renderInternalComments(ticket, channel);
            };
        });

        qa('#m-note-type input').forEach(radio => radio.addEventListener('change', AdminBoard.syncSolutionType));
        AdminBoard.syncSolutionType();

        // Date input (Admin) + Formatting
        const fileAdmin = q('#m-chat-file-input');
        if (fileAdmin) {
            fileAdmin.style.display = 'none'; // Ensure hidden
            fileAdmin.onchange = () => {
                Array.from(fileAdmin.files).forEach(f => AdminBoard.selectedFiles.push(f));
                AdminBoard.renderFilePreview();
                fileAdmin.value = '';
            };
        const addAdminChatFiles = files => {
            AdminBoard.selectedFiles.push(...files);
            AdminBoard.renderFilePreview();
        };
        UI.bindPasteFiles(q('#m-chat-input'), addAdminChatFiles);
        UI.bindFileDrop(q('#m-chat-input')?.closest('.chat-composer') || q('#m-chat-input')?.parentElement, addAdminChatFiles);
        }

        // Formatting Buttons
        const boldBtn = q('#m-chat-bold');
        const italicBtn = q('#m-chat-italic');
        const inputArea = q('#m-chat-input');

        if (boldBtn && inputArea) {
            boldBtn.onclick = () => insertMarkdown(inputArea, '**');
        }
        if (italicBtn && inputArea) {
            italicBtn.onclick = () => insertMarkdown(inputArea, '*');
        }
        if (q('#m-chat-link') && inputArea) q('#m-chat-link').onclick = () => insertMarkdownLink(inputArea);

        function insertMarkdown(area, char) {
            const start = area.selectionStart;
            const end = area.selectionEnd;
            const val = area.value;
            const sel = val.substring(start, end);
            const replace = char + sel + char;
            area.value = val.substring(0, start) + replace + val.substring(end);
            area.focus();
            area.selectionStart = start + char.length;
            area.selectionEnd = end + char.length;
        }

        // Archive Action
        if (q('#btn-archive-ticket')) {
            q('#btn-archive-ticket').onclick = AdminBoard.archiveCurrent;
        }

        // Tabs
        qa('.tab-btn').forEach(btn => {
            btn.onclick = () => {
                const parent = btn.parentElement;
                parent.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                const targetId = btn.getAttribute('data-tab');
                const modalBody = parent.parentElement;
                modalBody.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));

                const target = modalBody.querySelector(`#tab-${targetId}`) || modalBody.querySelector(`#${targetId}`);
                if (target) target.classList.add('active');

                if (targetId.includes('chat')) {
                    const box = modalBody.querySelector('.chat-messages');
                    if (box) box.scrollTop = box.scrollHeight;
                }
            };
        });
        if (q('#um-close')) q('#um-close').onclick = () => q('#user-man-modal').classList.remove('open');
    },

    // ... render methods ...
    // Eigene laufende Zeiterfassung ({ ticketId, stopped }), gesetzt von WorkTimer.
    activeTimer: null,

    // Rot pulsierendes Symbol an dem Ticket in Board und Liste, fuer das die Zeiterfassung laeuft.
    syncTimerBadges: () => {
        qa('.work-timer-badge').forEach(el => el.remove());
        const timer = AdminBoard.activeTimer;
        if (!timer?.ticketId) return;
        const label = Lang.t(timer.stopped ? 'workTimerPendingBadge' : 'workTimerRunningBadge');
        const badge = () => {
            const el = document.createElement('span');
            el.className = `work-timer-badge${timer.stopped ? ' is-pending' : ''}`;
            el.title = label;
            el.setAttribute('role', 'img');
            el.setAttribute('aria-label', label);
            return el;
        };
        const id = CSS.escape(timer.ticketId);
        qa(`.ticket-card[data-id="${id}"] .card-meta-line`).forEach(line => line.prepend(badge()));
        qa(`#lv-body tr.lv-row[data-id="${id}"] td:nth-child(2)`).forEach(cell => cell.prepend(badge()));
    },

    render: async () => {
        const user = await Store.currentUser();
        // currentUser() liefert null sowohl bei 401 (Sitzung abgelaufen, das behandelt bereits
        // Auth.checkGuard() beim Laden der Seite) als auch bei einem vorübergehenden
        // Serverfehler (z.B. 502 während eines Updates/Neustarts) -- ein harter Abbruch hier
        // ("if (!user) return;") verhinderte zwar den alten Absturz, ließ das Board aber bei
        // JEDEM einzelnen fehlgeschlagenen /users/me-Abruf (z.B. kurzzeitig unter Last, da
        // render() bei jeder Ticket-Aktion erneut aufgerufen wird) komplett unberührt -- eine
        // gerade erfolgreich per Drag&Drop geänderte Spalte oder ein frisch angelegtes Ticket
        // blieb dadurch unsichtbar, obwohl die Änderung auf dem Server längst da war. Jetzt wird
        // nur noch der abteilungsbezogene Filter übersprungen (sicherer Fallback: alles zeigen),
        // das eigentliche Board wird unabhängig davon immer neu aufgebaut.
        const rawTickets = await Store.getTickets();
        let tickets = rawTickets.filter(t => !t.archived);

        // Sichtbarkeit (Gruppe, Zuweisung, Beteiligung) prueft der Server; die Liste ist bereits gefiltert.
        const slaSettings = await Store.getSettings();
        await AdminBoard.refreshOverdueIndicator(tickets, user, slaSettings);
        AdminBoard.refreshAbsenceBadge().catch(() => {});
        const query = q('#admin-ticket-search')?.value || '';
        tickets = await Store.filterTickets(tickets, query);
        // Superadmin sees all (no filter)

        const deadlines = new Map(tickets.map(t => [t.id, Store.ticketSlaDueAt(t, slaSettings)]));
        tickets.sort((a, b) => compareTicketUrgency(a, b, t => deadlines.get(t.id)));
        // Arbeitsansichten: jede Person sieht sofort ihre naechsten Aufgaben (Bewertung 11/2026, Abschnitt 4).
        const queues = AdminBoard.boardQueues(user, deadlines, Date.now());
        AdminBoard.renderQueueBar(tickets, queues);
        const activeQueue = queues[AdminBoard.boardQueue] || queues.open;
        const showClosed = AdminBoard.showClosed && AdminBoard.boardQueue === 'open';
        tickets = tickets.filter(t => t.status === 'Geschlossen' ? showClosed : activeQueue.match(t));
        if (q('#col-done')) q('#col-done').hidden = !showClosed;

        const cols = {
            'Neu': q('#list-new'),
            'In Bearbeitung': q('#list-doing'),
            'Warten': q('#list-waiting'),
            'Geschlossen': q('#list-done')
        };
        const counts = {
            'Neu': 0,
            'In Bearbeitung': 0,
            'Warten': 0,
            'Geschlossen': 0
        };

        Object.values(cols).forEach(c => {
            if (c) c.innerHTML = '';
        });

        // Loop tickets but await createCard since it calls Store.getUsers()?
        // createCard uses Store.getUsers() to show assignees properly.
        const allUsers = await Store.getUsers();
        const allGroups = await Store.getGroups();

        let boardTickets = tickets.filter(t => !t.linkedIncidentId);
        if (query.trim()) {
            const incidentIds = new Set(tickets.filter(t => t.linkedIncidentId).map(t => t.linkedIncidentId));
            const incidentsWithHits = rawTickets.filter(t => incidentIds.has(t.id) && !t.archived && !boardTickets.some(b => b.id === t.id));
            boardTickets = boardTickets.concat(incidentsWithHits);
        }
        boardTickets.forEach(t => {
            const boardStatus = String(t.status).startsWith('Warten auf') ? 'Warten' : t.status;
            if (!cols[boardStatus]) {
                if (cols['Neu']) cols['Neu'].appendChild(createCard(t, allUsers));
                return;
            }
            counts[boardStatus]++;
            cols[boardStatus].appendChild(createCard(t, allUsers));
        });

        if (q('#count-new')) q('#count-new').textContent = counts['Neu'];
        if (q('#count-doing')) q('#count-doing').textContent = counts['In Bearbeitung'];
        if (q('#count-waiting')) q('#count-waiting').textContent = counts['Warten'];
        if (q('#count-done')) q('#count-done').textContent = counts['Geschlossen'];
        AdminBoard.syncTimerBadges();
        if (window.lucide) lucide.createIcons();

        AdminBoard.renderRequests();

        function createCard(t, usersList) {
            const card = document.createElement('div');
            const isWaiting = String(t.status || '').startsWith('Warten auf');
            const statusClass = isWaiting ? 'ticket-status-warten' : `ticket-status-${String(t.status || 'Neu').toLowerCase().replace(/\s+/g, '-')}`;
            const isOverdue = Store.isTicketOverdue(t, slaSettings);
            card.className = `ticket-card ${statusClass}${isOverdue ? ' is-overdue' : ''}`;
            card.draggable = true;
            card.dataset.id = t.id;
            card.dataset.ctx = 'ticket';

            const ownerUsername = t.owner || (Array.isArray(t.assignees) ? t.assignees[0] : t.assignee);
            const owner = ownerUsername ? usersList.find(x => x.username === ownerUsername) : null;
            const ownerLabel = owner ? (owner.name || owner.username) : (ownerUsername || Lang.t('unassigned'));
            // Zaehlungen und "letzte Nachricht von Benutzer?" kommen direkt aus der Listen-API
            // (tickets.ts GET /api/v2/tickets) -- t.chat/t.todos/t.comments sind in der Kartenansicht
            // absichtlich leer (echte Inhalte laedt erst die Detailansicht je Ticket nach).
            const awaitingReply = !!t.awaitingReply;
            const todoTotal = t.todoTotal || 0;
            const todoDone = t.todoDone || 0;
            const waitingReason = String(t.status || '').startsWith('Warten auf') ? Lang.status(t.status) : '';

            const linkedCount = t.isMajorIncident ? rawTickets.filter(x => x.linkedIncidentId === t.id && !x.archived).length : 0;
            const catList = (Array.isArray(t.category) ? t.category : [t.category]).filter(Boolean);
            const categoryText = catList.length ? catList.slice(0, 2).join(', ') + (catList.length > 2 ? ` +${catList.length - 2}` : '') : '-';
            const sla = Store.formatSlaCountdown(t, slaSettings);
            const attachmentCount = t.attachmentCount || 0;
            const pendingApprovalEntry = (t.approvals || []).find(a => a.status === 'pending');
            const pendingApproval = !!pendingApprovalEntry;
            const tone = pendingApproval ? 'approval' : isOverdue ? 'overdue' : t.isMajorIncident ? 'incident' : t.prio === 'Kritisch' ? 'critical' : '';
            card.classList.add('card-v2');
            if (tone) card.classList.add(`card-tone-${tone}`);
            card.innerHTML = `
                <div class="card-line card-meta-line">
                    <span title="${Utils.esc(catList.join(', ') || '-')}">${Utils.esc(t.ticketNumber || t.id)} · ${Utils.esc(categoryText)} · ${Utils.esc(Utils.fmtDate(t.createdAt).split(' ')[0])}</span>
                </div>
                <div class="card-title">${Utils.esc(t.title)}</div>
                <div class="card-line card-deadline-row">
                    ${pendingApproval ? `<span class="card-deadline approval-badge" title="${Utils.esc(pendingApprovalEntry.requestedAt ? Lang.format('awaitingApprovalSince', { date: Utils.fmtDate(pendingApprovalEntry.requestedAt) }) : Lang.t('awaitingApproval'))}">${Icon('hourglass', 11)}${Utils.esc(Lang.t('approvals'))}</span>` : sla ? `<span class="card-deadline sla-text-${Utils.esc(sla.tone)}" title="${Utils.esc(Lang.format('slaDueTitle', { date: sla.dueDateLabel }))}">${Icon(sla.overdue ? 'triangle-alert' : 'timer', 11)}${Utils.esc(sla.label)}</span>` : '<span></span>'}
                    <span class="card-prio-outline prio-${t.prio}">${Utils.esc(Lang.prio(t.prio))}</span>
                </div>
                <div class="card-line card-owner-line${ownerUsername ? '' : ' is-unassigned'}">
                    ${waitingReason ? `<span class="card-icon" title="${Utils.esc(waitingReason)}">${Icon('pause-circle', 12)}</span>` : ''}
                    ${awaitingReply ? `<span class="card-icon" title="${Lang.t('replyPending')}">${Icon('message-circle', 12)}</span>` : ''}
                    ${Icon('user', 12)}<span>${Utils.esc(ownerLabel)}</span>
                    ${t.isMajorIncident ? `<span class="t-incident-badge card-incident-badge" title="${Utils.esc(t.incidentNotice || Lang.t('majorIncident'))}">${Icon('siren', 11)}${Lang.t('majorIncident')} · ${linkedCount}</span>` : ''}
                </div>
                <div class="card-hover-meta" aria-hidden="true">
                    <span title="${Lang.t('messages')}">${Icon('message-square', 12)}${Utils.esc(t.chatCount || 0)}</span>
                    <span title="${Lang.t('internalNotesShort')}">${Icon('notebook-tabs', 12)}${Utils.esc(t.noteCount || 0)}</span>
                    <span title="${Lang.t('attachments')}">${Icon('paperclip', 12)}${Utils.esc(attachmentCount)}</span>
                    <span title="${Lang.format('subtasksDoneOf', { done: Number(todoDone), total: Number(todoTotal) })}">${Icon('list-checks', 12)}${Utils.esc(todoDone)}/${Utils.esc(todoTotal)}</span>
                </div>
            `;
            card.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', t.id);
                card.classList.add('dragging');
            });
            card.addEventListener('dragend', () => card.classList.remove('dragging'));
            if (t.isMajorIncident) {
                card.addEventListener('dragover', e => {
                    const draggedId = e.dataTransfer.types.includes('text/plain');
                    if (!draggedId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    card.classList.add('incident-drop-target');
                });
                card.addEventListener('dragleave', () => card.classList.remove('incident-drop-target'));
                card.addEventListener('drop', async e => {
                    e.preventDefault();
                    e.stopPropagation();
                    card.classList.remove('incident-drop-target');
                    const draggedId = e.dataTransfer.getData('text/plain');
                    if (!draggedId || draggedId === t.id) return;
                    const linked = await AdminBoard.linkTicketToIncident(draggedId, t.id);
                    if (linked) UI.toast(Lang.t('ticketLinkedToIncident'));
                });
            }
            card.addEventListener('click', () => AdminBoard.openModal(t.id));
            if (t.status === 'Geschlossen' && !t.archived) {
                const archiveBtn = document.createElement('button');
                archiveBtn.type = 'button';
                archiveBtn.className = 'btn-ghost btn-icon btn-xs card-archive-btn';
                archiveBtn.title = Lang.t('moveToArchive');
                archiveBtn.setAttribute('aria-label', `${Lang.t('moveToArchive')}: ${t.ticketNumber || t.id}`);
                archiveBtn.draggable = false;
                archiveBtn.innerHTML = Icon('archive', 14);
                archiveBtn.addEventListener('click', event => { event.stopPropagation(); AdminBoard.archiveTicketById(t.id); });
                card.classList.add('has-archive-action');
                card.appendChild(archiveBtn);
            }
            return card;
        }
    },

    // START OF MISSING FUNCTIONS
    archiveCurrent: () => AdminBoard.archiveTicketById(AdminBoard.currentTicketId),

    // Archiviert ein Ticket nach Rueckfrage -- aus dem Ticketfenster oder direkt von Karte/Listenzeile.
    archiveTicketById: (id) => {
        UI.confirm(Lang.t('confirmArchiveTicket'), async () => {
            const tickets = await Store.getTickets();
            const t = tickets.find(x => x.id === id);
            if (!t) return;
            t.archived = true;
            t.archivedAt = Utils.nowISO(); // Save archive timestamp
            await Store.addLog(t, 'Ticket archiviert');
            await Store.saveTickets(tickets);
            await Store.addGlobalLog('Ticket archiviert', `Titel: ${t.title}`);
            if (AdminBoard.currentTicketId === id && q('#ticket-modal.open')) AdminBoard.closeModal();
            await AdminBoard.render();
            if (q('#list-view') && !q('#list-view').hidden) await AdminBoard.renderListView();
            UI.toast(Lang.t('ticketArchivedToast'));
        });
    },

    // Hinweise fuer Superadmins mit Direktlink in die passende Einstellung (je Person ausblendbar): Admin-Konten ohne
    // zweiten Faktor (Review 11/2026, Punkt 2) und fehlende Datenschutzhinweise.
    showOperatorHints: async () => {
        const settings = await Store.getSettings();
        const security = settings.securityConfig || {};
        const viaMode = ['totp', 'passkey', 'either', 'both'].includes(security.mfaMode) && ['all', 'admin', undefined].includes(security.mfaRoles);
        const viaForce = ['all', 'admin'].includes(security.force2FA);
        const prefs = await Store.getPersonalPreferences().catch(() => ({}));
        if (!settings.companyBrandingConfig?.privacyUrl && !prefs.privacyHintDismissed) {
            AdminBoard.showOperatorHint({ id: 'privacy-hint', icon: 'file-text', text: 'privacyHint', tab: 'sys-company', preference: 'privacyHintDismissed' });
        }
        if (!viaMode && !viaForce && !prefs.mfaHintDismissed) {
            AdminBoard.showOperatorHint({ id: 'mfa-policy-hint', icon: 'shield-alert', text: 'mfaHint', tab: 'sys-security', preference: 'mfaHintDismissed' });
        }
    },
    showOperatorHint: ({ id, icon, text, tab, preference }) => {
        if (q(`#${id}`)) return;
        const hint = document.createElement('div');
        hint.id = id;
        hint.className = 'callout callout-warning mfa-policy-hint';
        hint.setAttribute('role', 'status');
        hint.innerHTML = `${Icon(icon, 18)}<div><strong>${Lang.t(`${text}Title`)}</strong><p>${Lang.t(`${text}Text`)}</p></div>
            <div class="mfa-policy-hint-actions"><button type="button" class="btn-primary btn-sm" data-act="open">${Lang.t(`${text}Open`)}</button>
            <button type="button" class="btn-ghost btn-sm" data-act="dismiss">${Lang.t('mfaHintLater')}</button></div>`;
        q('main.container')?.prepend(hint);
        hint.querySelector('[data-act="open"]').onclick = async () => {
            await AdminBoard.openSystemSettings();
            q(`.sys-settings-nav [data-tab="${tab}"]`)?.click();
        };
        hint.querySelector('[data-act="dismiss"]').onclick = () => {
            hint.remove();
            Store.patchPersonalPreferences({ [preference]: true }).catch(error => UI.toast(error.message));
        };
        if (window.lucide) lucide.createIcons();
    },

    // Arbeitsansichten ueber dem Board; Auswahl und "Geschlossene anzeigen" merkt sich der Browser.
    boardQueue: (() => { try { return localStorage.getItem('board-queue') || 'open'; } catch { return 'open'; } })(),
    showClosed: (() => { try { return localStorage.getItem('board-show-closed') === '1'; } catch { return false; } })(),
    boardQueues: (user, deadlines, now) => {
        const open = t => t.status !== 'Geschlossen';
        const atRisk = t => {
            const due = deadlines.get(t.id);
            return open(t) && !String(t.status).startsWith('Warten') && due !== null && due !== undefined && due - now < 4 * 3600000;
        };
        return {
            open: { icon: 'layers', label: 'queueOpen', match: open },
            mine: { icon: 'user-check', label: 'queueMine', match: t => open(t) && t.owner === user?.username },
            unassigned: { icon: 'user-x', label: 'queueUnassigned', match: t => open(t) && !t.owner },
            reply: { icon: 'message-circle-reply', label: 'queueReply', match: t => open(t) && !!t.awaitingReply },
            sla: { icon: 'alarm-clock', label: 'queueSla', match: atRisk }
        };
    },
    renderQueueBar: (tickets, queues) => {
        const tools = q('#kanban-view .board-tools');
        if (!tools) return;
        let bar = q('#board-queues');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'board-queues';
            bar.className = 'board-queues';
            bar.setAttribute('role', 'toolbar');
            bar.setAttribute('aria-label', Lang.t('queueToolbar'));
            tools.appendChild(bar);
        }
        bar.innerHTML = Object.entries(queues).map(([key, queue]) => {
            const count = tickets.filter(queue.match).length;
            const active = AdminBoard.boardQueue === key;
            return `<button type="button" class="queue-chip${active ? ' is-active' : ''}${key === 'sla' && count ? ' is-alert' : ''}" data-queue="${Utils.esc(key)}" aria-pressed="${active}">${Icon(queue.icon, 15)}<span>${Utils.esc(Lang.t(queue.label))}</span><span class="queue-count">${count}</span></button>`;
        }).join('') + `<label class="check-row compact queue-closed"><input type="checkbox" id="board-show-closed"${AdminBoard.showClosed ? ' checked' : ''}${AdminBoard.boardQueue === 'open' ? '' : ' disabled'}><span>${Utils.esc(Lang.t('queueShowClosed'))}</span></label>`;
        bar.querySelectorAll('[data-queue]').forEach(btn => btn.onclick = () => {
            AdminBoard.boardQueue = btn.dataset.queue;
            try { localStorage.setItem('board-queue', AdminBoard.boardQueue); } catch { /* nur Komfort */ }
            AdminBoard.render();
        });
        bar.querySelector('#board-show-closed').onchange = event => {
            AdminBoard.showClosed = event.target.checked;
            try { localStorage.setItem('board-show-closed', AdminBoard.showClosed ? '1' : '0'); } catch { /* nur Komfort */ }
            AdminBoard.render();
        };
        if (window.lucide) lucide.createIcons();
    },

    renderRequests: async () => {
        const list = q('#request-list');
        if (!list) return;
        const reqs = await Store.getRequests();
        const banner = q('#requests-board');
        const count = q('#request-count');
        if (banner) banner.hidden = reqs.length === 0;
        if (count) count.textContent = String(reqs.length);
        list.innerHTML = '';
        if (reqs.length === 0) {
            list.innerHTML = `<div class="empty-state compact">${Lang.t('noOpenRequests')}</div>`;
            return;
        }
        const existingUsers = await Store.getUsers();
        reqs.forEach(r => {
            const el = document.createElement('div');
            el.className = 'ticket-card request-card';
            const match = existingUsers.find(u => u.email && u.email.toLowerCase() === String(r.email || '').toLowerCase());
            const restoreLabel = match?.accountArchived ? Lang.t('reactivate') : Lang.t('unlock');
            const showRestore = !!match && (match.accountLocked || match.accountArchived);
            el.innerHTML = `
                <div class="req-name">${Utils.esc(r.name)}</div>
                <div class="req-mail">${Utils.esc(r.email)}</div>
                <div class="req-actions">
                    <button class="btn-primary btn-sm req-accept">${Icon('check', 15)}${Lang.t('accept')}</button>
                    ${showRestore ? `<button class="btn-secondary btn-sm req-restore">${Icon(match.accountArchived ? 'archive-restore' : 'lock-open', 15)}${restoreLabel}</button>` : ''}
                    <button class="btn-secondary btn-sm req-decline">${Icon('x', 15)}${Lang.t('decline')}</button>
                </div>
            `;
            el.querySelector('.req-accept').onclick = () => AdminBoard.openApproveModal(r);
            const restoreBtn = el.querySelector('.req-restore');
            if (restoreBtn) restoreBtn.onclick = async () => {
                const users = await Store.getUsers();
                const target = users.find(x => x.id === match.id);
                if (!target) return;
                target.accountLocked = false;
                target.accountArchived = false;
                target.failedLogins = 0;
                await Store.saveUsers(users);
                await Store.addGlobalLog('Konto über Kontoanfrage reaktiviert', `Benutzer: ${target.username}`);
                UI.toast(Lang.format(restoreLabel === Lang.t('reactivate') ? 'accountReactivatedByUsername' : 'accountUnlockedByUsername', { username: target.username }));
                AdminBoard.renderRequests();
            };
            el.querySelector('.req-decline').onclick = () => {
                UI.confirm(Lang.t('confirmDeclineRequest'), async () => {
                    await Store.decideAccountRequest(r.id, 'rejected');
                    AdminBoard.renderRequests();
                });
            };
            list.appendChild(el);
        });
        if (window.lucide) lucide.createIcons();
    },

    chooseWaitingStatus: (fixedStatus = '') => new Promise(resolve => {
        const modal = q('#waiting-status-modal');
        const select = q('#waiting-status-choice');
        const reasonField = q('#waiting-status-reason-field');
        const messageField = q('#waiting-user-message-field');
        const messageInput = q('#waiting-user-message');
        const confirm = q('#waiting-status-confirm');
        const cancel = q('#waiting-status-cancel');
        if (!modal || !select || !reasonField || !messageField || !messageInput || !confirm || !cancel) return resolve(null);

        select.options[0].textContent = Lang.t('chooseReasonPlaceholder');
        select.options[1].textContent = Lang.t('onUserOption');
        select.options[2].textContent = Lang.t('onExternalProviderOption');
        select.options[3].textContent = Lang.t('onInternalFeedbackOption');
        q('#waiting-status-title').lastChild.textContent = fixedStatus ? Lang.t('whatDoYouNeedFromUser') : Lang.t('whatAreYouWaitingFor');
        reasonField.querySelector('label').textContent = Lang.t('waitingReasonLabel');
        messageField.querySelector('label').textContent = Lang.t('messageToUserLabel');
        messageInput.placeholder = Lang.t('whatDoYouNeedFromUser');
        confirm.title = confirm.ariaLabel = Lang.t('applyShort');
        cancel.title = cancel.ariaLabel = Lang.t('cancel');

        select.value = fixedStatus;
        select.disabled = !!fixedStatus;
        reasonField.hidden = !!fixedStatus;
        messageInput.value = '';
        const updateForm = () => {
            messageField.hidden = select.value !== 'Warten auf Benutzer';
            confirm.disabled = !select.value || (select.value === 'Warten auf Benutzer' && !messageInput.value.trim());
        };
        updateForm();
        modal.classList.add('open');
        if (select.value === 'Warten auf Benutzer') messageInput.focus();
        else select.focus();

        const finish = value => {
            modal.classList.remove('open');
            modal.onclick = null;
            document.removeEventListener('keydown', onKeyDown);
            select.disabled = false;
            reasonField.hidden = false;
            messageField.hidden = true;
            messageInput.value = '';
            select.onchange = null;
            messageInput.oninput = null;
            resolve(value);
        };
        const onKeyDown = event => {
            if (event.key === 'Escape') finish(null);
        };
        select.onchange = updateForm;
        messageInput.oninput = updateForm;
        confirm.onclick = () => {
            if (!select.value || (select.value === 'Warten auf Benutzer' && !messageInput.value.trim())) return;
            finish({
                status: select.value,
                message: select.value === 'Warten auf Benutzer' ? messageInput.value.trim() : ''
            });
        };
        cancel.onclick = () => finish(null);
        modal.onclick = event => {
            if (event.target === modal) finish(null);
        };
        document.addEventListener('keydown', onKeyDown);
        if (window.lucide) lucide.createIcons();
    }),

    changeStatus: async (id, newStatus, waitingMessage = '') => {
        const tickets = await Store.getTickets();
        const ticket = tickets.find(item => item.id === id);
        if (!ticket || ticket.archived || ticket.status === newStatus) return false;
        if (newStatus === 'Warten auf Benutzer' && !waitingMessage.trim()) {
            UI.toast(Lang.t('describeWhatIsNeededFromUser'));
            return false;
        }
        if (newStatus !== 'Geschlossen' && (ticket.approvals || []).some(a => a.status === 'pending')) {
            UI.toast(Lang.t('ticketAwaitingApprovalCannotChange'));
            return false;
        }
        const beforeChange = {
            status: ticket.status,
            owner: ticket.owner,
            ownerUserId: ticket.ownerUserId,
            waitingMessage: ticket.waitingMessage
        };
        const oldStatus = ticket.status;
        const actor = await Store.currentUser();
        ticket.status = newStatus;
        if (newStatus === 'In Bearbeitung' && oldStatus !== 'In Bearbeitung' && actor && !ticket.owner) {
            ticket.owner = actor.username;
            ticket.ownerUserId = actor.id;
        }

        if (newStatus === 'Warten auf Benutzer') {
            ticket.waitingMessage = waitingMessage.trim();
            // Echte, persistierte Chat-Nachricht (statt nur lokal im inzwischen nicht mehr
            // gespeicherten ticket.chat-Array) -- damit sieht die anfragende Person die Frage
            // tatsächlich im Chat.
            await fetch(`/api/v2/tickets/${encodeURIComponent(ticket.id)}/messages`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ content: ticket.waitingMessage })
            }).catch(() => {});
            await Store.addLog(ticket, 'Nachricht an Benutzer gesendet', ticket.waitingMessage);
        } else {
            delete ticket.waitingMessage;
        }
        await Store.addLog(ticket, `Status geändert von ${oldStatus} zu ${newStatus}`);

        // Großstörung: verknüpfte Tickets übernehmen automatisch denselben Status.
        let linkedForNotify = [];
        if (ticket.isMajorIncident) {
            linkedForNotify = tickets.filter(t => t.linkedIncidentId === ticket.id && !t.archived && t.status !== newStatus);
            for (const lt of linkedForNotify) {
                lt.status = newStatus;
                if (newStatus === 'Warten auf Benutzer') lt.waitingMessage = ticket.waitingMessage;
                else delete lt.waitingMessage;
                await Store.addLog(lt, `Status automatisch von Großstörung übernommen: ${newStatus}`);
            }
        }

        const saved = await Store.saveTickets(tickets);
        if (!saved) {
            Object.assign(ticket, beforeChange);
            linkedForNotify.forEach(lt => {
                // Der Status der verknuepften Tickets wurde nur optimistisch gesetzt. Bei einem
                // fehlgeschlagenen Speichern laden wir direkt neu, damit keine falsche Anzeige bleibt.
                delete lt.waitingMessage;
            });
            await AdminBoard.render();
            console.error('Status speichern fehlgeschlagen:', Store.lastError);
            UI.toast(Lang.t('statusSaveFailed'));
            return false;
        }
        if (newStatus === 'Geschlossen' && ticket.isMajorIncident) {
            await AdminBoard.notifyLinkedIncidentTickets(ticket, (await Store.getTicketById(ticket.id))?.desc);
        }
        // Benachrichtigungen (Ersteller + Beteiligte, App und E-Mail nach Einstellung) und der
        // Protokolleintrag entstehen serverseitig in PATCH /api/v2/tickets/:id.
        await AdminBoard.render();
        if (AdminBoard.currentTicketId === ticket.id && q('#ticket-modal.open')) await AdminBoard.renderChat(ticket, '#m-chat-msgs');
        if (q('#user-tickets')) await UserDash.renderList();
        await Notifications.refresh();
        return true;
    },

    setupDrag: () => {
        qa('.ticket-list').forEach(zone => {
            zone.addEventListener('dragover', e => {
                e.preventDefault();
                zone.classList.add('drag-over');
            });
            zone.addEventListener('dragleave', () => {
                zone.classList.remove('drag-over');
            });
            zone.addEventListener('drop', async e => {
                e.preventDefault();
                zone.classList.remove('drag-over');
                const id = e.dataTransfer.getData('text/plain');
                const newStatus = zone.dataset.status;
                const tickets = await Store.getTickets();
                const t = tickets.find(x => x.id === id);
                if (t && t.status !== newStatus) {
                    if (newStatus === 'Warten auf Benutzer') {
                        if (String(t.status).startsWith('Warten auf')) {
                            await AdminBoard.render();
                            return;
                        }
                        const waitingChoice = await AdminBoard.chooseWaitingStatus();
                        if (!waitingChoice) {
                            await AdminBoard.render();
                            return;
                        }
                        const changed = await AdminBoard.changeStatus(id, waitingChoice.status, waitingChoice.message);
                        if (changed) UI.toast(Lang.format('statusChangedTo', { status: Lang.status(waitingChoice.status) }));
                    } else {
                        const changed = await AdminBoard.changeStatus(id, newStatus);
                        if (changed) UI.toast(Lang.format('statusChangedTo', { status: Lang.status(newStatus) }));
                    }
                }
            });
        });
    },

    groupTopbarMenu: (user) => {
        const right = q('.topbar-right');
        if (!right || q('#topbar-admin-menu')) return;
        const items = ['btn-archive', 'btn-global-logs', 'btn-manage-users', 'btn-sys-settings'].map(id => q(`#${id}`)).filter(Boolean);
        if (!items.length) return;
        const menu = document.createElement('details');
        menu.id = 'topbar-admin-menu';
        menu.className = 'topbar-menu';
        menu.innerHTML = `<summary class="btn-ghost">${Icon('layout-grid', 16)}${Utils.esc(Lang.t('adminMenu'))}</summary><div class="topbar-menu-body"></div>`;
        right.insertBefore(menu, items[0]);
        const body = menu.querySelector('.topbar-menu-body');
        items.forEach(item => body.appendChild(item));
        const extras = [
            ['btn-textblocks', 'message-square-plus', Lang.t('textBlocks'), 'textBlocks', () => AdminBoard.openTextBlocks()],
            ['btn-reports', 'chart-column', Lang.t('reportsTitle'), 'reports', () => AdminBoard.openReports()],
            ['btn-monitoring', 'activity', Lang.t('monitoringTitle'), 'reports', () => { window.location.href = 'monitoring.html'; }],
            ['btn-kb', 'book-open', Lang.t('knowledgeBase'), 'kb', () => AdminBoard.openKnowledgeBase()],
            ['btn-recurring', 'repeat', Lang.t('recurringTickets'), 'recurring', () => AdminBoard.openRecurring()]
        ];
        // Modul-Eintraege blendet die Klasse module-off-<modul> aus (auch beim Umschalten ohne Neuladen).
        extras.filter(([, , , perm]) => AdminBoard.can(user, perm)).forEach(([id, icon, label, perm, handler]) => {
            const btn = document.createElement('button');
            btn.id = id;
            btn.type = 'button';
            btn.className = 'btn-ghost';
            if (perm === 'approvals') btn.dataset.module = perm;
            if (id === 'btn-monitoring') btn.dataset.module = 'monitoring';
            btn.innerHTML = `${Icon(icon, 16)}${Utils.esc(label)}`;
            btn.onclick = handler;
            body.appendChild(btn);
        });
        body.addEventListener('click', e => { if (e.target.closest('button')) menu.open = false; });
        // PassLink: eigenes Symbol in der Kopfzeile; ist das Modul aus, blendet es module-off-secrets aus.
        if (AdminBoard.can(user, 'secrets')) {
            const btn = document.createElement('button');
            btn.id = 'btn-secrets';
            btn.type = 'button';
            btn.className = 'btn-ghost btn-icon';
            btn.dataset.module = 'secrets';
            btn.title = Lang.t('secretsOpen');
            btn.setAttribute('aria-label', Lang.t('secretsOpen'));
            btn.innerHTML = Icon('lock', 16);
            btn.onclick = () => AdminBoard.openSecretManager();
            right.insertBefore(btn, q('#btn-notifications'));
        }
        AdminBoard.bindTextBlockButton();
        AdminBoard.bindSecretButton();
        if (window.lucide) lucide.createIcons();
    },

    // Entscheidet eine ausstehende Genehmigung (freigeben/ablehnen) - genutzt von der Genehmigungs-Übersicht
    // und direkt aus dem Ticket heraus, falls die aktuell angemeldete Person selbst genehmigen darf.
    // Öffnet ein Ticket unabhängig davon, ob gerade das Admin-Board oder das Benutzer-Dashboard
    // geladen ist (z. B. aus der Genehmigungsansicht, die beide Seiten erreichen können).
    openTicketForCurrentPage: async (id) => {
        if (q('#ticket-modal')) await AdminBoard.openModal(id);
        else if (q('#u-ticket-modal')) await UserDash.openModal(id);
    },

    openApproveModal: async (req) => AdminBoard.openUserWizard({ request: req, viewContext: 'users' })
});
