/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ticketfenster: Kopfdaten, Personenmenue, Verlauf
import { q, qa, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { KbSearch } from '../kb-search.js';
import { isPendingApprover } from '../ticket-helpers.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Modal Logic
    currentTicketId: null,

    renderSubstituteNotice: n => {
        const [lead, ...rest] = String(n.message || '').split('\n');
        const sectionList = n.sections || AdminBoard.sectionsFromMessage(n.message);
        const sections = sectionList.map(section => `
            <section class="substitute-section">
                <h4>${Utils.esc(section.title)}</h4>
                <ul class="substitute-list">
                    ${section.items.map(item => `
                        <li${section.checklist ? ' class="is-check"' : ''}>
                            ${section.checklist ? Icon('square', 14) : ''}
                            <span class="substitute-ticket">${Utils.esc(item.ticket)}</span>
                            <span>${Utils.esc(item.text)}</span>
                        </li>`).join('')}
                </ul>
            </section>`).join('');
        return `
            <div class="substitute-notice">
                <p class="substitute-lead">${Utils.esc(lead)}</p>
                ${sections || rest.map(line => `<p class="substitute-line">${Utils.esc(line)}</p>`).join('')}
            </div>`;
    },

    openModal: async (id) => {
        try {
            AdminBoard.currentTicketId = id;
            const tickets = await Store.getTickets();
            const t = await Store.getTicketDetails(id, tickets);
            // Kein Zugriff (serverseitig gefiltert) oder Ticket geloescht.
            if (!t) return UI.toast(Lang.t('ticketNotAccessible'));

            const user = await Store.currentUser();
            const isSuper = user && user.role === 'superadmin';

            q('#m-title').textContent = `${t.ticketNumber || t.id} · ${t.title}${t.archived ? ' [ARCHIVIERT]' : ''}`;
            AdminBoard.ensureTicketLinkButton(t);
            q('#m-desc').textContent = t.desc || Lang.t('noDescription');
            {
                const fieldsSettings = await Store.getSettings();
                UI.renderCustomFieldsDisplay(q('#m-custom-fields-display'), Store.getCustomFieldsForCategories(t.category, fieldsSettings), t.customFieldValues || {});
            }
            await AdminBoard.renderTicketAttachments(t, '#m-ticket-attachments', { manage: true });
            AdminBoard.renderTicketOrganisation(t).catch(error => console.error(error));
            AdminBoard.renderIncidentLinkedTickets(t, tickets);

            const pendingApproval = (t.approvals || []).find(a => a.status === 'pending');
            const approvalHistory = await AdminBoard.renderApprovalHistory(t, '#m-approval-history');
            const approvalPendingBox = q('#m-approval-pending');
            if (approvalPendingBox) {
                approvalPendingBox.hidden = !pendingApproval;
                const approvalActions = q('#m-approval-actions');
                if (pendingApproval) {
                    const approverName = await Store.describeApprover(pendingApproval);
                    const openRequest = approvalHistory.find(entry => entry.status === 'pending');
                    q('#m-approval-pending-text').textContent = Lang.format('awaitingApprovalBy', { name: approverName, date: Utils.fmtDate(openRequest?.requested_at || pendingApproval.requestedAt) });
                    // Darf die aktuell angemeldete Person selbst entscheiden, direkt hier Freigeben/Ablehnen anbieten
                    const canDecideHere = user.role === 'superadmin' || isPendingApprover(pendingApproval, user.id);
                    if (approvalActions) approvalActions.hidden = !canDecideHere;
                    if (canDecideHere) {
                        q('#m-approval-yes').onclick = async () => {
                            const comment = await UI.promptText({ title: Lang.t('approvalGrantTitle'), label: Lang.t('approvalCommentOptional'), multiline: true, saveLabel: Lang.t('approve') });
                            if (comment === null) return;
                            if (await AdminBoard.decideApproval(t.id, 'approved', comment.trim())) {
                                UI.toast(Lang.t('approvalGrantedToast'));
                                await AdminBoard.openModal(t.id);
                                await AdminBoard.render();
                            }
                        };
                        q('#m-approval-no').onclick = async () => {
                            const reason = await UI.promptText({ title: Lang.t('declineApprovalTitle'), label: Lang.t('declineApprovalLabel'), saveLabel: Lang.t('decline') });
                            if (!reason || !reason.trim()) return UI.toast(Lang.t('enterAReason'));
                            if (await AdminBoard.decideApproval(t.id, 'rejected', reason.trim())) {
                                UI.toast(Lang.t('approvalDeclinedToast'));
                                await AdminBoard.openModal(t.id);
                                await AdminBoard.render();
                            }
                        };
                    }
                } else if (approvalActions) {
                    approvalActions.hidden = true;
                }
            }

            // Elements
            const prioSel = q('#m-prio-edit');
            const statusSel = q('#m-status-edit');
            const commentInput = q('#m-new-comment');
            const commentBtn = q('#btn-add-comment');
            const chatInput = q('#m-chat-input');
            const chatSend = q('#btn-chat-send');
            const btnArch = q('#btn-archive-ticket');
            const btnLogs = q('#m-logs');
            const btnKb = q('#m-kb-search');
            if (btnKb) btnKb.onclick = () => KbSearch.open({ ticket: t });
            AdminBoard.renderKbLinks(t.id);
            const btnEditTicket = q('#m-edit-ticket');
            if (btnEditTicket) {
                btnEditTicket.style.display = t.archived ? 'none' : '';
                btnEditTicket.onclick = () => AdminBoard.editTicket(t.id);
            }
            const btnPrint = q('#m-print');
            if (btnPrint) btnPrint.onclick = () => AdminBoard.openPrintOptions(t.id);

            const btnIncident = q('#btn-mark-incident');
            if (btnIncident) {
                btnIncident.style.display = (t.archived || t.linkedIncidentId) ? 'none' : '';
                btnIncident.innerHTML = t.isMajorIncident ? `${Icon('siren', 16)}${Lang.t('liftMajorIncidentButton')}` : `${Icon('siren', 16)}${Lang.t('markAsMajorIncidentButton')}`;
                btnIncident.classList.toggle('btn-danger', !!t.isMajorIncident);
                btnIncident.onclick = () => AdminBoard.toggleMajorIncident(t.id);
            }
            AdminBoard.renderRetentionHold(t, isSuper, btnIncident);

            const actionsRow = q('#ticket-modal .actions-row');
            if (actionsRow) {
                // #m-extra-actions sitzt als <span style="display:contents"> IN derselben
                // .actions-row wie die statischen Buttons (admin.html) -- vorher war es ein
                // eigener, separater .actions-row-Container direkt darunter, wodurch die
                // Buttons in zwei unabhängig rechtsbündigen Zeilen mit unterschiedlicher
                // Breite/Lücke auseinanderfielen, statt als eine zusammenhängende Gruppe mit
                // einheitlichem Abstand zu wirken.
                const extra = q('#m-extra-actions');
                let related = q('#m-related');
                if (!related) {
                    related = document.createElement('div');
                    related.id = 'm-related';
                    related.className = 'incident-linked-list';
                    actionsRow.after(related);
                }
                extra.innerHTML = t.archived ? '' : `
                    <button class="btn-secondary" id="m-link-related" type="button">${Icon('link', 16)}${Lang.t('linkRelatedButton')}</button>
                    <button class="btn-secondary" id="m-merge" type="button">${Icon('git-merge', 16)}${Lang.t('mergeButton')}</button>
                    ${AdminBoard.can(await Store.currentUser(), 'approvals') && Store.modules.approvals !== false ? `<button class="btn-secondary" id="m-request-approval" type="button" data-module="approvals">${Icon('badge-check', 16)}${Utils.esc(Lang.t('requestApprovalTitle'))}</button>` : ''}
                    <button class="btn-secondary" id="m-kb-add" type="button">${Icon('book-open', 16)}${Lang.t('takeOverAsKnowledgeArticle')}</button>`;
                const bindAction = (sel, fn) => { const el = q(sel); if (el) el.onclick = () => fn(t); };
                bindAction('#m-link-related', AdminBoard.linkRelatedTicket);
                bindAction('#m-merge', AdminBoard.mergeTicketInto);
                bindAction('#m-request-approval', AdminBoard.requestApproval);
                bindAction('#m-kb-add', AdminBoard.addSolutionToKnowledgeBase);
                const relatedIds = await Store.getRelatedTicketIds(t.id);
                const relatedTickets = relatedIds.map(id => tickets.find(x => x.id === id)).filter(Boolean);
                related.hidden = !relatedTickets.length;
                related.innerHTML = relatedTickets.length ? `
                    <h4 class="section-title">${Icon('link', 15)} Verwandte Tickets</h4>
                    <div class="incident-linked-table">${relatedTickets.map(x => `
                        <div class="incident-linked-row" data-ticket-id="${Utils.esc(x.id)}">
                            <button type="button" class="incident-linked-open">
                                <span><strong>${Utils.esc(x.ticketNumber || x.id)}</strong>${Utils.esc(x.title)}</span>
                                <span>${Utils.esc(x.authorName || x.author || '-')}</span>
                                <span>${Utils.esc(Lang.status(x.status))}</span>
                            </button>
                            <button type="button" class="btn-ghost btn-icon btn-xs btn-danger incident-linked-unlink" title="${Lang.t('unlinkIncident')}" aria-label="${Lang.t('unlinkIncident')}">${Icon('link-2-off', 14)}</button>
                        </div>`).join('')}</div>` : '';
                related.querySelectorAll('.incident-linked-open').forEach(btn => { btn.onclick = () => AdminBoard.openModal(btn.closest('[data-ticket-id]').dataset.ticketId); });
                related.querySelectorAll('.incident-linked-unlink').forEach(btn => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const otherId = btn.closest('[data-ticket-id]').dataset.ticketId;
                        const other = tickets.find(x => x.id === otherId);
                        UI.confirm(Lang.format('confirmUnlinkIncident', { other: `${other?.ticketNumber || otherId} · ${other?.title || ''}` }), async () => {
                            const ok = await Store.unlinkRelatedTicketIds(t.id, otherId);
                            UI.toast(ok ? Lang.t('unlinkedToast') : Lang.t('unlinkFailedToast'));
                            await AdminBoard.openModal(t.id);
                        });
                    };
                });
            }

            const btnAssignIncident = q('#btn-assign-incident');
            if (btnAssignIncident) {
                const activeIncidents = tickets.filter(x => x.isMajorIncident && !x.archived && x.status !== 'Geschlossen' && x.id !== t.id);
                btnAssignIncident.hidden = t.archived || t.isMajorIncident || t.linkedIncidentId || !activeIncidents.length;
                btnAssignIncident.onclick = async () => {
                    const choice = await UI.askIncidentLink(activeIncidents, { title: Lang.t('assignToIncidentTitle'), confirmLabel: Lang.t('assignButton') });
                    if (choice) {
                        await AdminBoard.linkTicketToIncident(t.id, choice);
                        await AdminBoard.openModal(t.id);
                    }
                };
            }

            // Archive/Re-activate logic integration
            let btnReact = q('#btn-reactivate-ticket');
            if (!btnReact && btnArch) {
                btnReact = document.createElement('button');
                btnReact.id = 'btn-reactivate-ticket';
                btnReact.className = 'btn-primary';
                btnReact.innerHTML = `${Icon('rotate-ccw', 16)}Reaktivieren`;
                btnArch.parentElement.appendChild(btnReact);
            }

            if (t.archived) {
                if (btnArch) btnArch.hidden = true;
                if (btnReact) {
                    btnReact.style.display = isSuper && !t.anonymizedAt ? 'inline-flex' : 'none';
                    btnReact.onclick = () => AdminBoard.reactivateTicket(t.id);
                }
            } else {
                if (btnReact) btnReact.style.display = 'none';
                if (btnArch) {
                    btnArch.hidden = t.status !== 'Geschlossen';
                    btnArch.onclick = () => AdminBoard.archiveCurrent();
                }
            }

            // Disable edits if archived
            if (prioSel) prioSel.disabled = t.archived;
            if (statusSel) {
                statusSel.value = t.status;
                statusSel.disabled = t.archived;
                statusSel.onchange = async () => {
                    const newStatus = statusSel.value;
                    let waitingMessage = '';
                    if (newStatus === 'Warten auf Benutzer') {
                        const request = await AdminBoard.chooseWaitingStatus(newStatus);
                        if (!request) {
                            statusSel.value = t.status;
                            return;
                        }
                        waitingMessage = request.message;
                    }
                    const changed = await AdminBoard.changeStatus(t.id, newStatus, waitingMessage);
                    if (!changed) statusSel.value = t.status;
                };
            }
            if (commentInput) commentInput.disabled = t.archived;
            if (commentBtn) commentBtn.disabled = t.archived;
            qa('#m-note-type input').forEach(radio => { radio.disabled = t.archived; });
            ['#m-note-format', '#m-note-bold', '#m-note-italic', '#m-note-list', '#m-note-numbered', '#m-note-table', '#m-note-file-input', '#m-note-resolution', '#m-admin-note-format', '#m-admin-note-bold', '#m-admin-note-italic', '#m-admin-note-list', '#m-admin-note-file-input'].forEach(selector => {
                const el = q(selector);
                if (el) el.disabled = t.archived;
            });
            if (q('#m-admin-new-comment')) q('#m-admin-new-comment').disabled = t.archived;
            if (q('#btn-add-admin-comment')) q('#btn-add-admin-comment').disabled = t.archived;
            if (chatInput) chatInput.disabled = t.archived || !!t.authorArchived;
            if (chatSend) chatSend.disabled = t.archived || !!t.authorArchived;

            // Metadata: Name mit Menue (Kontaktdaten oder Ticket-Historie), Einschaetzung der Person.
            AdminBoard.renderPersonMenu(q('#m-author'), { userId: t.authorUserId, name: t.authorName || t.author, username: t.author, ticketId: t.id, ticket: t });
            AdminBoard.renderRequestAssessment(t, '#m-assessment');
            if (q('#m-date')) q('#m-date').textContent = Utils.fmtDate(t.createdAt);

            // Lösungsfrist: Badge mit verbleibender/überschrittener Zeit, dazu ein dezenter
            // roter Rahmen ums Popup, wenn die Frist schon überschritten ist.
            const slaItem = q('#m-sla-item');
            const slaBadge = q('#m-sla-badge');
            const slaSettingsForModal = await Store.getSettings();
            const slaCountdown = Store.formatSlaCountdown(t, slaSettingsForModal);
            if (slaItem && slaBadge) {
                slaItem.hidden = !slaCountdown;
                if (slaCountdown) {
                    slaBadge.className = `sla-badge sla-badge-${slaCountdown.tone}`;
                    slaBadge.title = Lang.format('slaDueTitle', { date: slaCountdown.dueDateLabel }) + (t.customDueAt ? Lang.t('slaDueManual') : '');
                    slaBadge.innerHTML = `${Icon(slaCountdown.overdue ? 'triangle-alert' : 'timer', 13)}${Utils.esc(slaCountdown.dueDateLabel)} · ${Utils.esc(slaCountdown.label)}${t.customDueAt ? ' ' + Icon('pin', 11) : ''}`;
                }
            }
            q('#ticket-modal .modal')?.classList.toggle('is-sla-overdue', !!slaCountdown?.overdue);
            const slaEditBtn = q('#m-sla-edit');
            if (slaEditBtn) slaEditBtn.onclick = () => AdminBoard.openCustomDueModal(t.id);

            // Populate Priority
            if (prioSel) {
                prioSel.value = t.prio;
                prioSel.onchange = async () => {
                    const old = t.prio;
                    t.prio = prioSel.value;
                    await Store.addLog(t, `Priorität geändert von ${old} zu ${t.prio}`);
                    await Store.saveTickets(tickets);
                    // Hinweis an den Ersteller ("Ticket bearbeitet") entsteht serverseitig.
                    await AdminBoard.render();
                };
            }

            // Populate Category with Custom Multi-Select
            const msContainer = q('#m-cat-container');
            if (msContainer) {
                const settings = await Store.getSettings();
                const categories = settings.categories || ['Allgemein', 'Technik', 'Account', 'Abrechnung'];
                const currentCats = Array.isArray(t.category) ? t.category : [t.category || 'Allgemein'];

                UI.createMultiSelect(msContainer, categories, currentCats, async (newCats) => {
                    if (t.archived) return; // Read-only check
                    const old = Array.isArray(t.category) ? t.category.join(', ') : (t.category || '-');
                    t.category = newCats.length > 0 ? newCats : ['Allgemein'];

                    await Store.addLog(t, `Kategorien geändert`, `Alt: ${old} -> Neu: ${t.category.join(', ')}`);
                    await Store.saveTickets(tickets);
                    await Store.addGlobalLog('Ticket Kategorien geändert', `Ticket: ${t.title}, Kategorien: ${t.category.join(', ')}`);
                    await AdminBoard.setupMentionAutocomplete(t);
                    await AdminBoard.render();
                    UI.toast(Lang.t('categoriesUpdated'));
                });

                msContainer.classList.toggle('is-disabled', !!t.archived);
            }

            // Reset Tabs
            q('.tab-btn[data-tab="details"]').click();

            // History Sidebar refresh if already open
            const sidebar = q('#m-history-sidebar');
            if (sidebar && sidebar.classList.contains('open')) {
                await AdminBoard.renderHistory(t.author, id);
            }

            // --- Multi-Select Assignment ---
            const allUsers = await Store.getUsers();

            await AdminBoard.ensureResponsibilitySection(t, allUsers, tickets);
            await AdminBoard.setupMentionAutocomplete(t);

            // Entwuerfe und Bearbeitungsmodus nie in ein anderes Ticket mitnehmen.
            AdminBoard.noteFiles = { 'admin-chat': [], solution: [] };
            AdminBoard.resetNoteComposer('admin-chat');
            AdminBoard.resetNoteComposer('solution');
            AdminBoard.renderInternalComments(t, 'admin-chat');
            AdminBoard.renderInternalComments(t, 'solution');
            await AdminBoard.renderChat(t, '#m-chat-msgs');

            if (btnLogs) btnLogs.onclick = () => UI.showLogs(t.id);

            q('#ticket-modal').classList.add('open');
        } catch (e) {
            console.error('Error opening modal:', e);
            UI.toast(Lang.t('errorOpeningTicket'));
        }
    },

    // Direkter PATCH statt ueber die Volllisten-Diff (Store.saveTickets): archivierte Tickets
    // stehen gar nicht in Store.getTickets(), waeren im Diff also nie
    // gefunden worden.
    // Loeschsperre (nur Superadmins): nimmt das Ticket von allen Loeschregeln aus.
    renderRetentionHold: (t, isSuper, anchor) => {
        let btn = q('#btn-retention-hold');
        if (!btn && anchor) {
            btn = document.createElement('button');
            btn.id = 'btn-retention-hold';
            btn.type = 'button';
            btn.className = 'btn-secondary';
            anchor.after(btn);
        }
        if (!btn) return;
        btn.hidden = !isSuper || !!t.anonymizedAt;
        btn.title = Lang.t('retHoldHint');
        btn.innerHTML = `${Icon(t.retentionHold ? 'lock-open' : 'lock', 16)}${Lang.t(t.retentionHold ? 'retHoldLift' : 'retHoldSet')}`;
        btn.onclick = () => UI.confirm(Lang.t(t.retentionHold ? 'retHoldLiftConfirm' : 'retHoldSetConfirm'), async () => {
            const ok = await Store.setRetentionHold(t.id, !t.retentionHold);
            UI.toast(Lang.t(ok ? (t.retentionHold ? 'retHoldLifted' : 'retHoldActive') : 'saveFailed'));
            if (ok) await AdminBoard.openModal(t.id);
        });
    },

    reactivateTicket: (id) => {
        UI.confirm(Lang.t('confirmReactivateTicket'), async () => {
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}`, {
                method: 'PATCH', credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ archived: false, status: 'In Bearbeitung' })
            }).catch(() => null);
            if (!res || !res.ok) return UI.toast(Lang.t('reactivateFailed'));
            Store._ticketsCache = null;
            await AdminBoard.openModal(id);
            await AdminBoard.render();
            UI.toast(Lang.t('ticketReactivated'));
        });
    },

    // Ungesendete Texte in Chat, interner Kommunikation oder Loesung?
    // Dauerhaft sichtbare Ticketnummer mit kopierbarem Link (oeffnet das Ticket direkt).
    ensureTicketLinkButton: (ticket) => {
        let btn = q('#m-copy-link');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'm-copy-link';
            btn.type = 'button';
            btn.className = 'btn-ghost btn-icon';
            btn.innerHTML = Icon('link', 16);
            q('#m-print')?.before(btn);
            if (window.lucide) lucide.createIcons();
        }
        btn.title = Lang.t('copyTicketLink');
        btn.setAttribute('aria-label', Lang.t('copyTicketLink'));
        btn.onclick = async () => {
            const url = new URL('/admin.html', location.origin);
            url.searchParams.set('ticket', ticket.id);
            try { await navigator.clipboard.writeText(url.toString()); UI.toast(Lang.format('ticketLinkCopied', { number: ticket.ticketNumber || ticket.id })); }
            catch { UI.toast(url.toString()); }
        };
    },
    unsentTicketInput: () => ['#m-chat-input', '#m-admin-new-comment', '#m-new-comment'].some(selector => (q(selector)?.value || '').trim()),
    closeModal: (event) => {
        if (event !== 'force' && AdminBoard.unsentTicketInput()) {
            UI.confirm(Lang.t('ticketUnsentConfirm'), () => {
                ['#m-chat-input', '#m-admin-new-comment', '#m-new-comment'].forEach(selector => { if (q(selector)) q(selector).value = ''; });
                AdminBoard.closeModal('force');
            });
            return;
        }
        q('#m-author')?._closePersonMenu?.();
        q('#ticket-modal').classList.remove('open');
        if (q('#m-admin-mention-picker')) q('#m-admin-mention-picker').hidden = true;
        const sidebar = q('#m-history-sidebar');
        if (sidebar) sidebar.classList.remove('open');
        AdminBoard.currentTicketId = null;
    },

    // "Wer ist betroffen?" und "Wie dringend?" deutlich sichtbar (Stufe 1..3 farblich abgesetzt).
    renderRequestAssessment: (ticket, selector) => {
        const box = q(selector);
        if (!box) return;
        const impactKeys = { 1: 'impactMe', 2: 'impactTeam', 3: 'impactDepartment' };
        const urgencyKeys = { 1: 'urgencyLow', 2: 'urgencyMedium', 3: 'urgencyHigh' };
        const impact = impactKeys[ticket?.impact];
        const urgency = urgencyKeys[ticket?.urgency];
        box.hidden = !impact && !urgency;
        if (box.hidden) { box.innerHTML = ''; return; }
        const chip = (icon, label, value, level) => `<div class="assessment-chip level-${Utils.esc(level)}">
            <span class="assessment-icon">${Icon(icon, 18)}</span>
            <span class="assessment-text"><small>${Utils.esc(Lang.t(label))}</small><strong>${Utils.esc(Lang.t(value))}</strong></span>
            <span class="assessment-level" aria-label="${Utils.esc(Lang.format('assessmentLevel', { level }))}">${[1, 2, 3].map(step => `<i class="${step <= level ? 'on' : ''}"></i>`).join('')}</span>
        </div>`;
        box.innerHTML = `${impact ? chip('users', 'impactQuestion', impact, ticket.impact) : ''}${urgency ? chip('gauge', 'urgencyQuestion', urgency, ticket.urgency) : ''}`;
        if (window.lucide) lucide.createIcons();
    },

    // Name einer Person mit Ausklappmenue (Hover oder Klick): Kontaktdaten oder Ticket-Historie.
    // Die Liste wird beim Oeffnen neu an <body> erzeugt (liegt so ueber jedem Dialog) und beim
    // Schliessen entfernt -- sie wird nie zwischen Containern verschoben, damit kein Klick verloren geht.
    renderPersonMenu: (el, { userId, name, username, ticketId, ticket = null }) => {
        if (!el) return;
        el._closePersonMenu?.();
        el.classList.remove('link');
        el.removeAttribute('title');
        el.onclick = null;
        el.innerHTML = `<span class="person-menu"><button type="button" class="person-menu-trigger" aria-haspopup="menu" aria-expanded="false">${Icon('user-round', 14)}<span>${Utils.esc(name || username || '-')}</span>${Icon('chevron-down', 13)}</button></span>`;
        const trigger = el.querySelector('.person-menu-trigger');
        let list = null;
        let leaveTimer = null;
        const actions = { contact: () => AdminBoard.openContactCard(userId, { username, ticketId, ticket }), history: () => AdminBoard.renderHistory(username, ticketId),
            devices: () => AdminBoard.openPersonDevices(userId, { name: name || username, ticket }) };
        const outside = event => { if (!list?.contains(event.target) && !trigger.contains(event.target)) close(); };
        const onKey = event => { if (event.key === 'Escape') { close(); trigger.focus(); } };
        const close = () => {
            clearTimeout(leaveTimer);
            if (!list) return;
            list.remove(); list = null;
            trigger.setAttribute('aria-expanded', 'false');
            el.querySelector('.person-menu')?.classList.remove('is-open');
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', close);
            window.removeEventListener('scroll', onScroll, true);
        };
        const onScroll = event => { if (!list?.contains(event.target)) close(); };
        const open = () => {
            clearTimeout(leaveTimer);
            if (list || !trigger.isConnected) return;
            list = document.createElement('div');
            list.className = 'person-menu-float';
            list.setAttribute('role', 'menu');
            list.innerHTML = `${userId ? `<button type="button" role="menuitem" data-act="contact">${Icon('contact-round', 15)}<span>${Utils.esc(Lang.t('showContactDetails'))}</span></button>` : ''}
                <button type="button" role="menuitem" data-act="history">${Icon('history', 15)}<span>${Utils.esc(Lang.t('showTicketHistory'))}</span></button>
                ${userId && Store.modules.devices ? `<button type="button" role="menuitem" data-act="devices">${Icon('monitor-smartphone', 15)}<span>${Utils.esc(Lang.t('showPersonDevices'))}</span></button>` : ''}`;
            list.querySelectorAll('[data-act]').forEach(button => button.addEventListener('click', event => {
                event.stopPropagation();
                const act = actions[button.dataset.act];
                close();
                act();
            }));
            list.addEventListener('mouseenter', () => clearTimeout(leaveTimer));
            list.addEventListener('mouseleave', scheduleClose);
            document.body.appendChild(list);
            if (window.lucide) lucide.createIcons();
            const rect = trigger.getBoundingClientRect();
            list.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - list.offsetWidth - 8))}px`;
            list.style.top = `${rect.bottom + 4 + list.offsetHeight > window.innerHeight - 8 ? Math.max(8, rect.top - list.offsetHeight - 4) : rect.bottom + 4}px`;
            trigger.setAttribute('aria-expanded', 'true');
            el.querySelector('.person-menu')?.classList.add('is-open');
            document.addEventListener('pointerdown', outside, true);
            document.addEventListener('keydown', onKey, true);
            window.addEventListener('resize', close);
            window.addEventListener('scroll', onScroll, true);
        };
        const scheduleClose = () => { clearTimeout(leaveTimer); leaveTimer = setTimeout(close, 250); };
        el._closePersonMenu = close;
        trigger.onclick = event => { event.stopPropagation(); open(); list?.querySelector('button')?.focus(); };
        trigger.onmouseenter = open;
        trigger.onmouseleave = scheduleClose;
        trigger.onkeydown = event => { if (event.key === 'ArrowDown') { event.preventDefault(); open(); list?.querySelector('button')?.focus(); } };
    },

    // Kontaktkarte: nur die Angaben, die Systemeinstellungen > Kontaktdaten fuer die eigene Person freigeben.
    openContactCard: async (userId, { username = '', ticketId = null, ticket = null } = {}) => {
        const card = await Store.getContactCard(userId);
        if (!card) return UI.toast(Lang.t('contactCardFailed'));
        const f = card.fields || {};
        const days = [1, 2, 3, 4, 5, 6, 0];
        const workTimes = f.workTimes ? days.filter(day => f.workTimes[day]).map(day => `${Lang.t(`uwDay${day}`)} ${f.workTimes[day].start}–${f.workTimes[day].end}`).join(', ') : '';
        const tel = value => String(value).replace(/[^\d+]/g, '');
        const rows = (list) => list.filter(([, value]) => value).map(([label, value, href]) => `<div><dt>${Utils.esc(Lang.t(label))}</dt><dd>${href ? `<a href="${Utils.esc(href)}">${Utils.esc(value)}</a>` : Utils.esc(value)}</dd></div>`).join('');
        const sections = [
            ['contactSectionContact', 'phone', rows([['email', f.email, f.email ? `mailto:${encodeURIComponent(f.email).replace(/%40/g, '@')}` : ''], ['phone', f.phone, f.phone ? `tel:${tel(f.phone)}` : ''], ['mobile', f.mobile, f.mobile ? `tel:${tel(f.mobile)}` : '']])],
            ['contactSectionOrg', 'building-2', rows([['uwDepartment', f.department], ['jobTitle', f.jobTitle], ['supervisor', f.supervisor], ['userGroupsLabel', (f.groups || []).join(', ')],
                ['uwOffice', f.officeLocation], ['uwBuilding', f.building], ['uwRoom', f.room], ['uwEmployeeNumber', f.employeeNumber], ['uwCostCenter', f.costCenter],
                ['uwEntryDate', f.entryDate ? f.entryDate.split('-').reverse().join('.') : '']])],
            ['contactSectionAvailability', 'clock', rows([['uwWorkDays', workTimes], ['uwAvailability', f.availability]])]
        ].filter(([, , html]) => html);
        const modal = AdminBoard.openDialog({
            id: 'contact-card-modal',
            title: card.name || card.username,
            icon: 'contact-round',
            size: 'lg',
            body: `
                <div class="contact-card-head">
                    ${(Utils.setAvatar(card, card.avatar), Utils.avatarImg(card.username, 'contact-card-avatar'))}
                    <div><strong>${Utils.esc(card.name || card.username)}</strong>
                        <span class="hint">${Utils.esc(card.username)} · ${Utils.esc({ user: 'User', admin: 'Admin', superadmin: 'Superadmin' }[card.role] || card.role)}${card.account_archived ? ` · ${Utils.esc(Lang.t('archived'))}` : ''}</span></div>
                </div>
                ${sections.length ? sections.map(([label, icon, html]) => `<div class="contact-card-section"><h4>${Icon(icon, 14)}${Utils.esc(Lang.t(label))}</h4><dl class="uw-review-list">${html}</dl></div>`).join('')
                    : `<div class="empty-state compact">${Utils.esc(Lang.t('contactCardEmpty'))}</div>`}
                <div class="contact-card-actions"><button type="button" class="btn-secondary btn-sm" id="cc-history">${Icon('history', 15)}${Utils.esc(Lang.t('showTicketHistory'))}</button></div>`
        });
        modal.querySelector('#cc-history').onclick = () => { modal.remove(); AdminBoard.renderHistory(username || card.username, ticketId); };
        if (window.lucide) lucide.createIcons();
        AdminBoard.appendPersonDevices?.(modal, userId, card.name || card.username, ticket);
    },

    renderHistory: async (username, currentId) => {
        const sidebar = q('#m-history-sidebar');
        if (!sidebar) return;

        sidebar.classList.add('open');

        // Initialize header if needed
        let searchInput = q('#m-history-search');
        if (!searchInput) {
            sidebar.innerHTML = `
                <div class="sidebar-header">
                    <div class="sidebar-title-row">
                        <span class="panel-title">${Icon('history', 16)}${Utils.esc(Lang.t('ticketHistoryTitle'))}</span>
                        <button class="btn-ghost btn-icon" id="m-history-close" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                    </div>
                    <div class="history-search-wrap">
                        <input type="text" id="m-history-search" class="history-search-input" placeholder="${Utils.esc(Lang.t('ticketHistorySearch'))}">
                        <span class="history-search-icon">${Icon('search', 14)}</span>
                    </div>
                </div>
                <div class="sidebar-content"></div>
            `;
            searchInput = q('#m-history-search');
            searchInput.oninput = () => AdminBoard.renderHistory(username, currentId);

            const closeBtn = q('#m-history-close');
            closeBtn.onclick = () => {
                sidebar.classList.remove('open');
            };
            if (window.lucide) lucide.createIcons();
        }

        const content = sidebar.querySelector('.sidebar-content');
        if (!content) return;

        const renderToken = AdminBoard.historyRenderToken = (AdminBoard.historyRenderToken || 0) + 1;
        const words = searchInput.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
        content.innerHTML = '';

        const [active, archived] = await Promise.all([
            Store.getTicketPage({ author: username, limit: 500 }),
            Store.getTicketPage({ author: username, limit: 500 }, { archived: true })
        ]);
        const tickets = [...(active?.tickets || []), ...(archived?.tickets || [])]
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        if (renderToken !== AdminBoard.historyRenderToken) return;

        const haystackOf = t => [
            t.ticketNumber, t.id, t.title, Lang.status(t.status), t.status,
            ...(Array.isArray(t.category) ? t.category : [t.category]),
            t.authorName, Utils.fmtDate(t.createdAt)
        ].filter(Boolean).join(' ').toLowerCase();
        const filtered = tickets.filter(t => words.every(word => haystackOf(t).includes(word)));

        if (filtered.length === 0) {
            content.innerHTML = `<div class="empty-state">${Utils.esc(Lang.t(words.length ? 'ticketHistoryNoHits' : 'ticketHistoryEmpty'))}</div>`;
            return;
        }

        filtered.forEach(ticket => {
            const card = document.createElement('div');
            card.className = 'history-card' + (ticket.id === currentId ? ' active' : '') + (ticket.archived ? ' archived' : '');

            const isActive = !ticket.archived && ticket.status !== 'Geschlossen';

            card.innerHTML = `
                <div class="history-title">${Utils.esc(ticket.title)}</div>
                <div class="history-meta">
                    <span>${Utils.esc(Utils.fmtDate(ticket.createdAt).split(' ')[0])}</span>
                    <span>${Utils.esc(Lang.status(ticket.status))}</span>
                </div>
                ${isActive ? `<span class="history-badge">${Utils.esc(Lang.t('active'))}</span>` : ''}
            `;

            card.onclick = () => AdminBoard.openModal(ticket.id);
            content.appendChild(card);
        });
        if (window.lucide) lucide.createIcons();
    }
});
