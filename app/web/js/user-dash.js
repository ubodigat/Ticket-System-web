/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store, Notifications } from './store.js';
import { UI } from './ui.js';
import { AdminBoard } from './admin-board.js';
import { CategoryFaq } from './category-faq.js';
import { getStatusColorClass, insertMarkdownText, insertMarkdownLink } from './ticket-helpers.js';
import { TicketExtras } from './ticket-extras.js';
import { Announcements } from './announcements.js';

// --- User Dashboard Logic ---
export const UserDash = {
    selectedFiles: [], // Staging for file uploads
    createFiles: [],
    activeIncident: null,

    // Zeigt/aktualisiert das Genehmigungs-Icon in der Topbar (für jede Person, nicht nur Admins).
    // Wird beim Laden der Seite UND jedes Mal nach einer Genehmigungs-Entscheidung neu aufgerufen,
    // damit die Zahl nie veraltet stehen bleibt.
    refreshApprovalBadge: async () => {
        const user = await Store.currentUser();
        if (!user) return;
        const pending = Store.modules.approvals === false ? [] : await Store.getPendingApprovals();
        const rightNav = q('.topbar-right');
        if (!rightNav) return;
        let btn = q('#btn-user-approvals');
        if (!btn && pending.length) {
            btn = document.createElement('button');
            btn.id = 'btn-user-approvals';
            btn.className = 'btn-ghost btn-icon notification-button';
            btn.title = Lang.t('approvals');
            btn.setAttribute('aria-label', Lang.t('approvals'));
            btn.innerHTML = `${Icon('badge-check', 18)}<span class="notification-count"></span>`;
            btn.onclick = () => AdminBoard.openApprovals();
            rightNav.insertBefore(btn, rightNav.firstChild);
        }
        if (btn) {
            btn.hidden = pending.length === 0;
            const countEl = btn.querySelector('.notification-count');
            if (countEl) countEl.textContent = String(pending.length);
        }
    },

    // Auswirkung x Dringlichkeit -> Prioritaet (1..3 je Achse); identisch zu domain/categoryFaq.ts (Server).
    priorityFor: (impact, urgency) => {
        const score = impact + urgency;
        return score >= 5 ? 'Hoch' : score >= 4 ? 'Normal' : 'Niedrig';
    },

    // Kategorie im Formular setzen und dorthin springen (aus Themenleiste bzw. F&A-Seite).
    chooseCategory: (name) => {
        UserDash.categoryInstance?.setValue(name);
        q('#service-tiles')?.querySelectorAll('.service-tile').forEach(tile => tile.classList.toggle('is-active', tile.dataset.category === name));
        q('#ticket-create-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        q('#t-title')?.focus({ preventScroll: true });
    },

    // Themenleiste: eine Kachel je aktiver, fuer das Portal freigegebener Kategorie. Ein Klick oeffnet
    // die F&A-Seite (schnelle Tipps); von dort geht es mit vorausgewaehlter Kategorie ins Formular.
    // Wer F&A pflegen darf, sieht an jeder Kachel einen Stift.
    renderServiceTiles: async (settings) => {
        const section = q('#service-entry');
        const box = q('#service-tiles');
        if (!section || !box) return;
        const categories = (await Store.getCategories()).filter(c => !c.archived && c.showInPortal);
        section.hidden = settings.generalConfig?.showServiceBar === false || !categories.length;
        if (section.hidden) { box.innerHTML = ''; return; }
        const canEdit = CategoryFaq.canEdit(await Store.currentUser());
        box.innerHTML = categories.map(c => `
            <div class="service-tile-wrap">
                <button type="button" class="service-tile" data-category="${Utils.esc(c.name)}">${Icon(CategoryFaq.iconFor(c.name), 22)}<span>${Utils.esc(c.name)}</span>${c.faq.items.length ? `<small class="service-tile-count">${Utils.esc(Lang.format(c.faq.items.length === 1 ? 'faqTipCountOne' : 'faqTipCount', { count: c.faq.items.length }))}</small>` : ''}</button>
                ${canEdit ? `<button type="button" class="btn-ghost btn-icon btn-xs service-tile-edit" data-edit="${Utils.esc(c.id)}" title="${Utils.esc(Lang.format('faqEditFor', { name: c.name }))}" aria-label="${Utils.esc(Lang.format('faqEditFor', { name: c.name }))}">${Icon('pencil', 13)}</button>` : ''}
            </div>`).join('');
        const refresh = () => UserDash.renderServiceTiles(settings);
        box.querySelectorAll('.service-tile').forEach(tile => tile.onclick = () => {
            const category = categories.find(c => c.name === tile.dataset.category);
            if (category) CategoryFaq.open(category, { onCreateTicket: chosen => UserDash.chooseCategory(chosen.name), onChanged: refresh });
        });
        box.querySelectorAll('[data-edit]').forEach(btn => btn.onclick = () => {
            const category = categories.find(c => c.id === btn.dataset.edit);
            if (category) CategoryFaq.edit(category, { onSaved: refresh });
        });
        if (window.lucide) lucide.createIcons();
    },

    // Variante der Prioritaetsangabe (Systemeinstellungen > Ticketformular).
    applyPriorityMode: (settings) => {
        const mode = settings.generalConfig?.priorityMode === 'priority' ? 'priority' : 'impact';
        UserDash.priorityMode = mode;
        if (q('#t-impact-fields')) q('#t-impact-fields').hidden = mode !== 'impact';
        if (q('#t-prio-fields')) q('#t-prio-fields').hidden = mode !== 'priority';
    },

    // Pflichtfelder pruefen; markiert alle fehlenden Felder und fokussiert das erste.
    validateCreateForm: () => {
        const checks = [
            [q('#u-cat-container'), !!UserDash.categoryInstance?.getValue(), 'category'],
            [q('#t-title'), !!q('#t-title').value.trim(), 'subject'],
            [q('#t-desc'), !!q('#t-desc').value.trim(), 'description'],
            ...(UserDash.priorityMode === 'priority'
                ? [[q('#t-prio'), !!q('#t-prio').value, 'priority']]
                : [[q('#t-impact'), !!q('#t-impact').value, 'impactQuestion'], [q('#t-urgency'), !!q('#t-urgency').value, 'urgencyQuestion']])
        ];
        const missing = [];
        checks.forEach(([el, ok, label]) => {
            const field = el?.closest('.field');
            field?.classList.toggle('is-invalid', !ok);
            el?.setAttribute('aria-invalid', String(!ok));
            if (!ok) missing.push({ el, label: Lang.t(label) });
        });
        if (missing.length) {
            const first = missing[0].el;
            (first.querySelector?.('.multi-select-header') || first).focus();
            UI.toast(Lang.format('requiredFieldsMissing', { fields: missing.map(m => m.label).join(', ') }));
        }
        return !missing.length;
    },

    resetCreateForm: (settings) => {
        q('#t-title').value = '';
        q('#t-desc').value = '';
        ['#t-impact', '#t-urgency', '#t-prio', '#t-device'].forEach(selector => { if (q(selector)) q(selector).value = ''; });
        if (q('#t-location') && !q('#t-location').disabled) q('#t-location').value = '';
        UserDash.createFiles = [];
        if (q('#t-files')) q('#t-files').value = '';
        UserDash.renderCreateFilePreview();
        UserDash.categoryInstance?.setValue('');
        q('#service-tiles')?.querySelectorAll('.service-tile').forEach(tile => tile.classList.remove('is-active'));
        q('#ticket-create-card')?.querySelectorAll('.field.is-invalid').forEach(field => field.classList.remove('is-invalid'));
        UI.renderCustomFieldsForm(q('#t-custom-fields'), Store.getCustomFieldsForCategories([], settings));
    },

    init: async () => {
        // Admin Button Injection if on dashboard (for superadmin/admin)
        const user = await Store.currentUser();
        if (user && (user.role === 'admin' || user.role === 'superadmin')) {
            const rightNav = q('.topbar-right');
            if (rightNav && !q('#btn-to-admin')) {
                const btn = document.createElement('button');
                btn.id = 'btn-to-admin';
                btn.className = 'btn-ghost';
                btn.innerHTML = `${Icon('shield', 16)}${Lang.t('adminPanel')}`;
                btn.onclick = () => window.location.href = 'admin.html';
                rightNav.insertBefore(btn, rightNav.firstChild);
            }
        }

        // Jede Person kann Vorgesetzte/r sein – zeige den Button, sobald offene Genehmigungen anstehen
        await UserDash.refreshApprovalBadge();

        await Announcements.render(q('#announcement-banners'));
        if (!q('#btn-create-ticket')) return;
        await TicketExtras.prepareUserForm();
        const btn = q('#btn-create-ticket');
        btn.onclick = async () => {
            const title = q('#t-title').value.trim();
            const desc = q('#t-desc').value.trim();
            const settings = await Store.getSettings();
            if (!UserDash.validateCreateForm()) return;
            // Variante "impact": Prioritaet aus Auswirkung x Dringlichkeit (der Server rechnet nach);
            // Variante "priority": direkte Auswahl Niedrig/Normal/Hoch.
            const impact = UserDash.priorityMode === 'impact' ? Number(q('#t-impact').value) : null;
            const urgency = UserDash.priorityMode === 'impact' ? Number(q('#t-urgency').value) : null;
            const prio = impact ? UserDash.priorityFor(impact, urgency) : q('#t-prio').value;
            const cat = [UserDash.categoryInstance.getValue()];

            const { values: customFieldValues, missing: missingFields } = UI.readCustomFieldsForm(q('#t-custom-fields'));
            if (missingFields.length) {
                UI.toast(Lang.format('requiredFieldsMissing', { fields: missingFields.join(', ') }));
                return;
            }

            const invalidFiles = [];
            UserDash.createFiles.forEach(file => { try { Store.assertUploadAllowed(file); } catch (error) { invalidFiles.push(Store.uploadErrorMessage(error)); } });
            if (invalidFiles.length) {
                UI.toast(invalidFiles.join(' '));
                return;
            }
            // Aktive Grossstoerungen kommen aus einem eigenen Endpunkt: normale Konten sehen in
            // getTickets() nur eigene Tickets und damit nie die Stoerung eines Admins.
            const activeIncidents = await Store.getActiveIncidents();
            let linkedIncidentId = null;
            if (activeIncidents.length) {
                const choice = await UI.askIncidentLink(activeIncidents);
                if (choice === undefined) return;
                linkedIncidentId = choice;
            }
            const extras = TicketExtras.readForm(q('#t-location-field'), q('#t-location'), q('#t-device'));
            if (!extras) return;
            const newTicket = await Store.createTicket({ title, desc, prio, impact, urgency, category: cat, customFieldValues, ...extras });
            if (!newTicket) {
                UI.toast(Store.lastError || Lang.t('ticketCreateFailed'));
                return;
            }
            if (UserDash.createFiles.length) {
                const { errors } = await Store.uploadFiles(UserDash.createFiles, file => Store.saveAttachment(file, { ticketId: newTicket.id }));
                if (errors.length) UI.toast(`${Lang.t('ticketCreatedAttachmentsFailed')} ${errors.join(' ')}`);
            }
            let incidentLinkFailed = false;
            if (linkedIncidentId) {
                const linked = await fetch(`/api/v2/tickets/${encodeURIComponent(newTicket.id)}/link-incident`, {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ incident_id: linkedIncidentId })
                }).catch(() => null);
                incidentLinkFailed = !linked?.ok;
            }
            Store._ticketsCache = null;
            // Hinweise an die zustaendigen Admins (App und E-Mail) erzeugt der Server beim Anlegen.
            await Notifications.refresh();

            UI.toast(incidentLinkFailed
                ? (Lang.current === 'en' ? 'Ticket created, but linking to the incident failed.' : 'Ticket erstellt, aber die Zuordnung zur Großstörung ist fehlgeschlagen.')
                : Lang.t('ticketCreated'));
            UserDash.resetCreateForm(settings);
            await UserDash.renderList();
        };
        // Markierung eines Pflichtfelds verschwindet, sobald es ausgefuellt ist.
        q('#ticket-create-card')?.addEventListener('input', event => event.target.closest('.field.is-invalid')?.classList.remove('is-invalid'));
        q('#ticket-create-card')?.addEventListener('change', event => event.target.closest('.field.is-invalid')?.classList.remove('is-invalid'));

        const createFileInput = q('#t-files');
        if (createFileInput) createFileInput.onchange = () => {
            UserDash.createFiles.push(...Array.from(createFileInput.files || []));
            createFileInput.value = '';
            UserDash.renderCreateFilePreview();
        };
        const createDropzone = q('#t-files-dropzone');
        if (createDropzone) {
            ['dragenter', 'dragover'].forEach(evt => createDropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                createDropzone.classList.add('drag-over');
            }));
            ['dragleave', 'dragend'].forEach(evt => createDropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                createDropzone.classList.remove('drag-over');
            }));
            createDropzone.addEventListener('drop', (e) => {
                e.preventDefault();
                createDropzone.classList.remove('drag-over');
                UserDash.createFiles.push(...Array.from(e.dataTransfer?.files || []));
                UserDash.renderCreateFilePreview();
            });
        }

        // ... Key listeners for Create Ticket ...
        q('#t-title').onkeydown = (e) => {
            if (e.key === 'Enter') { e.preventDefault(); q('#btn-create-ticket').click(); }
        };
        const addCreateFiles = files => {
            UserDash.createFiles.push(...files);
            UserDash.renderCreateFilePreview();
        };
        UI.bindFileDrop(q('#t-title')?.closest('.card'), addCreateFiles);
        UI.bindPasteFiles(q('#t-desc'), addCreateFiles);

        // Kategorie: Pflichtfeld, Einfachauswahl mit Suche, bewusst ohne Vorauswahl.
        const catContainer = q('#u-cat-container');
        if (catContainer) {
            const settings = await Store.getSettings();
            const categories = settings.categories || [];
            const refreshCustomFields = (selected) => {
                const fields = Store.getCustomFieldsForCategories(selected ? [selected] : [], settings);
                UI.renderCustomFieldsForm(q('#t-custom-fields'), fields);
                catContainer.closest('.field')?.classList.toggle('is-invalid', false);
                q('#service-tiles')?.querySelectorAll('.service-tile').forEach(tile => tile.classList.toggle('is-active', tile.dataset.category === selected));
            };
            UserDash.categoryInstance = UI.createMultiSelect(catContainer, categories, '', refreshCustomFields, { single: true, emptyLabel: Lang.t('pleaseChoose') });
            catContainer.querySelector('.multi-select-header')?.setAttribute('aria-labelledby', 't-category-label');
            catContainer.querySelector('.multi-select-header')?.setAttribute('aria-required', 'true');
            refreshCustomFields('');
            UserDash.applyPriorityMode(settings);
            await UserDash.renderServiceTiles(settings);
        }

        // Modal Events
        if (q('#u-m-close')) q('#u-m-close').onclick = UserDash.closeModal;
        if (q('#u-ticket-modal')) q('#u-ticket-modal').onclick = (e) => {
            if (e.target.id === 'u-ticket-modal') UserDash.closeModal();
        };

        // User Chat Logic
        const chatSend = q('#u-chat-send');
        if (chatSend) {
            chatSend.onclick = () => AdminBoard.postChat('user');
            q('#u-chat-input').onkeydown = (e) => {
                if (e.ctrlKey && e.key === 'Enter') AdminBoard.postChat('user');
            };

            // File Handling
            const fileIn = q('#u-chat-file');
            fileIn.accept = Store.uploadAccept();
            fileIn.onchange = () => {
                Array.from(fileIn.files).forEach(f => UserDash.selectedFiles.push(f));
                UserDash.renderFilePreview();
                fileIn.value = ''; // Reset input to allow re-selecting same file
            };
        }
        const userChatInput = q('#u-chat-input');
        if (userChatInput) {
            q('#u-chat-bold').onclick = () => insertMarkdownText(userChatInput, '**');
            q('#u-chat-italic').onclick = () => insertMarkdownText(userChatInput, '*');
            q('#u-chat-link').onclick = () => insertMarkdownLink(userChatInput);
        }

        // Tabs
        const modalBody = q('#u-ticket-modal .modal-body');
        if (modalBody) {
            const tabs = modalBody.querySelectorAll('.tab-btn');
            tabs.forEach(btn => {
                btn.onclick = () => {
                    modalBody.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    const target = btn.dataset.tab; // u-details or u-chat
                    modalBody.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
                    const pane = q(`#u-tab-${target.replace('u-', '')}`) || q(`#${target}`);
                    if (pane) {
                        pane.classList.add('active');
                        if (target.includes('chat')) {
                            const box = q('#u-chat-msgs');
                            if (box) box.scrollTop = box.scrollHeight;
                        }
                    }
                };
            });
        }

        // Suche in der Ticketliste
        const search = q('#u-search');
        if (search) {
            search.placeholder = Lang.t('search');
            search.oninput = Utils.debounce(() => UserDash.renderList());
        }

        const archiveFilter = q('#dash-filter-archive');
        if (archiveFilter) {
            const label = archiveFilter.closest('label')?.querySelector('[data-i18n]');
            if (label) {
                label.dataset.i18n = 'showClosedArchived';
                label.textContent = Lang.t('showClosedArchived');
            }
            archiveFilter.onchange = () => UserDash.renderList();
        }

        await UserDash.renderList();
        await UserDash.showReplyReminder();
        // Aufruf ueber den QR-Code eines Geraets (/a/<id>): Defektmeldung mit vorausgewaehltem Geraet.
        await TicketExtras.applyDeviceLink(name => UserDash.chooseCategory(name));
    },

    showReplyReminder: async () => {
        const user = await Store.currentUser();
        if (!user || user.role !== 'user') return;
        const tickets = (await Store.getTickets()).filter(t => t.author === user.username && !t.archived && t.status === 'Warten auf Benutzer');
        if (!tickets.length) return;
        const signature = `${user.id}:${tickets.map(t => `${t.id}:${t.slaPausedSince || ''}`).sort().join('|')}`;
        try { if (sessionStorage.getItem('reply-reminder') === signature) return; } catch { /* Storage may be disabled. */ }
        let modal = q('#reply-reminder');
        if (modal) modal.remove();
        modal = document.createElement('div'); modal.id = 'reply-reminder'; modal.className = 'modal-overlay open';
        modal.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="reply-reminder-title">
            <div class="modal-header"><h3 id="reply-reminder-title">${Icon('message-circle-warning', 18)}${Lang.format('replyNeededTitle', { count: tickets.length })}</h3>
            <button class="btn-ghost btn-icon" data-close title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 18)}</button></div>
            <div class="modal-body">${tickets.map(t => `<button class="reply-reminder-item" data-ticket="${Utils.esc(t.id)}"><strong>${Utils.esc(t.ticketNumber || t.id)} · ${Utils.esc(t.title)}</strong><span>${Utils.esc(t.waitingMessage || Lang.t('replyReminderDefault'))}</span></button>`).join('')}</div></div>`;
        document.body.appendChild(modal);
        modal.querySelector('[data-close]').onclick = () => modal.remove();
        modal.addEventListener('keydown', e => { if (e.key === 'Escape') modal.remove(); });
        modal.querySelectorAll('[data-ticket]').forEach(b => b.onclick = async () => {
            modal.remove(); await UserDash.openModal(b.dataset.ticket);
            q('#u-ticket-modal [data-tab="u-chat"]')?.click();
            q('#u-chat-input')?.focus();
        });
        try { sessionStorage.setItem('reply-reminder', signature); } catch { /* No persistent storage required. */ }
        modal.querySelector('[data-close]').focus();
        if (window.lucide) lucide.createIcons();
    },

    renderFilePreview: () => {
        const pan = q('#u-chat-file-preview');
        pan.innerHTML = '';
        if (UserDash.selectedFiles.length > 0) {
            pan.style.display = 'flex';
            UserDash.selectedFiles.forEach((f, idx) => pan.appendChild(AdminBoard.stagedFileChip(f, () => {
                UserDash.selectedFiles.splice(idx, 1);
                UserDash.renderFilePreview();
            })));
            if (window.lucide) lucide.createIcons();
        } else {
            pan.style.display = 'none';
        }
    },

    renderCreateFilePreview: () => {
        const preview = q('#t-files-preview');
        if (!preview) return;
        preview.innerHTML = '';
        preview.style.display = UserDash.createFiles.length ? 'flex' : 'none';
        UserDash.createFiles.forEach((file, index) => {
            const chip = document.createElement('div');
            chip.className = 'file-chip file-chip-clickable';
            chip.title = Lang.t('showPreview');
            chip.innerHTML = `${Icon('paperclip', 13)}<span>${Utils.esc(file.name)}</span><button type="button" class="btn-ghost btn-icon btn-xs btn-danger" title="${Lang.t('removeFile')}" aria-label="${Utils.esc(Lang.format('removeFileAriaLabel', { name: file.name }))}">${Icon('x', 13)}</button>`;
            chip.querySelector('span').onclick = async () => {
                if (file.size > 15 * 1024 * 1024) return UI.toast(Lang.t('largeLocalFileNoPreview'));
                const data = await Store.readFile(file);
                AdminBoard.openAttachmentPreview({ name: file.name, type: file.type, data });
            };
            chip.querySelector('button').onclick = () => {
                UserDash.createFiles.splice(index, 1);
                UserDash.renderCreateFilePreview();
            };
            preview.appendChild(chip);
        });
        if (window.lucide) lucide.createIcons();
    },

    // ... renderList, openModal, closeModal ...
    currentTicketId: null,

    openModal: async (id) => {
        UserDash.currentTicketId = id;
        const tickets = await Store.getTickets();
        const t = await Store.getTicketDetails(id, tickets);
        if (!t) return;
        const viewer = await Store.currentUser();
        const isOwnTicket = viewer && t.author === viewer.username;

        if (q('#u-m-title')) q('#u-m-title').textContent = `${t.ticketNumber || t.id} · ${t.title}${t.archived ? ` (${Lang.t('archived')})` : ''}`;
        if (q('#u-m-desc')) q('#u-m-desc').textContent = t.desc || Lang.t('noDescription');
        {
            const incidentBox = q('#u-m-incident');
            if (incidentBox) {
                const incident = t.linkedIncidentId ? (await Store.getTickets()).find(x => x.id === t.linkedIncidentId) : null;
                incidentBox.hidden = !incident;
                incidentBox.innerHTML = incident ? `<div class="incident-notice-text"><strong>${Icon('siren', 14)}${Lang.t('linkedIncident')}</strong><span>${Utils.esc(incident.ticketNumber || incident.id)} · ${Utils.esc(incident.title)}</span></div>` : '';
            }
        }
        {
            const fieldsSettings = await Store.getSettings();
            UI.renderCustomFieldsDisplay(q('#u-m-custom-fields-display'), Store.getCustomFieldsForCategories(t.category, fieldsSettings), t.customFieldValues || {});
        }
        await AdminBoard.renderTicketAttachments(t, '#u-m-ticket-attachments', { manage: true });

        // Read-only check for archived
        const uChatInput = q('#u-chat-input');
        const uChatSend = q('#u-chat-send');
        if (uChatInput) uChatInput.disabled = t.archived;
        if (uChatSend) uChatSend.disabled = t.archived;

        const resolveBtn = q('#u-m-resolve');
        if (resolveBtn) {
            // Wer ein Ticket nur zur Genehmigung einsieht (nicht der/die Erstellende), darf es nicht
            // selbst als gelöst schließen können.
            resolveBtn.hidden = t.archived || t.status === 'Geschlossen' || !isOwnTicket;
            resolveBtn.onclick = () => UI.confirm(Lang.t('confirmMarkResolved'), async () => {
                const all = await Store.getTickets();
                const ticket = all.find(x => x.id === t.id);
                if (!ticket || ticket.status === 'Geschlossen') return;
                ticket.status = 'Geschlossen';
                ticket.slaPausedSince = null;
                await Store.addLog(ticket, Lang.t('closedByUserLog'));
                const saved = await Store.saveTickets(all);
                if (!saved) return UI.toast(Lang.t('ticketCloseFailed'));
                await Notifications.refresh();
                UI.toast(Lang.t('ticketClosed'));
                await UserDash.openModal(t.id);
                await UserDash.renderList();
            });
        }

        // Metadata
        if (q('#u-m-status')) {
            q('#u-m-status').innerHTML = `<span class="status-badge"><span class="status-dot ${getStatusColorClass(t.status)}"></span>${Utils.esc(Lang.status(t.status))}</span>`;
        }
        const waitingRequest = q('#u-waiting-request');
        if (waitingRequest) {
            const showRequest = t.status === 'Warten auf Benutzer' && !!t.waitingMessage;
            waitingRequest.hidden = !showRequest;
            q('#u-waiting-message').textContent = showRequest ? t.waitingMessage : '';
        }
        const pendingApproval = (t.approvals || []).find(a => a.status === 'pending');
        const approvalHistory = await AdminBoard.renderApprovalHistory(t, '#u-approval-history');
        const latestApproval = approvalHistory[0];
        t.rejectedApproval = latestApproval?.status === 'rejected' && !pendingApproval
            ? { byName: latestApproval.decided_by || latestApproval.approver, reason: latestApproval.decision_text }
            : null;
        const pendingBox = q('#u-approval-pending');
        if (pendingBox) {
            pendingBox.hidden = !pendingApproval;
            if (pendingApproval) {
                const approverName = latestApproval?.status === 'pending' ? latestApproval.approver : await Store.describeApprover(pendingApproval);
                q('#u-approval-pending-text').textContent = Lang.format('awaitingApprovalBy', { name: approverName, date: Utils.fmtDate(latestApproval?.requested_at || pendingApproval.requestedAt) });
            }
        }
        const rejectedBox = q('#u-approval-rejected');
        if (rejectedBox) {
            rejectedBox.hidden = !t.rejectedApproval;
            if (t.rejectedApproval) {
                q('#u-approval-rejected-text').textContent = Lang.format('requestRejectedBy', { name: t.rejectedApproval.byName || t.rejectedApproval.by, reason: t.rejectedApproval.reason || '-' });
                q('#u-approval-reuse').onclick = () => {
                    q('#u-ticket-modal').classList.remove('open');
                    q('#t-title').value = t.title || '';
                    q('#t-desc').value = t.desc || '';
                    if (q('#t-prio')) q('#t-prio').value = ['Niedrig', 'Normal', 'Hoch'].includes(t.prio) ? t.prio : '';
                    if (q('#t-impact')) q('#t-impact').value = t.impact ? String(t.impact) : '';
                    if (q('#t-urgency')) q('#t-urgency').value = t.urgency ? String(t.urgency) : '';
                    if (UserDash.categoryInstance) UserDash.categoryInstance.setValue((t.category || [])[0] || '');
                    UI.toast(Lang.t('detailsTakenOver'));
                    q('#t-title')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                };
            }
        }
        if (q('#u-m-date')) q('#u-m-date').textContent = Utils.fmtDate(t.createdAt);

        // Lösungsfrist für Benutzer: nur wenn in den Systemeinstellungen aktiviert, und
        // immer dezent (neutrale Farbe) – nie als Alarm, auch nicht bei Überschreitung.
        const slaItemUser = q('#u-m-sla-item');
        if (slaItemUser) {
            const slaSettingsForUser = await Store.getSettings();
            const slaCountdownUser = slaSettingsForUser.generalConfig?.showSlaToUsers
                ? Store.formatSlaCountdown(t, slaSettingsForUser)
                : null;
            slaItemUser.hidden = !slaCountdownUser;
            if (slaCountdownUser) {
                q('#u-m-sla-badge').innerHTML = `${Icon('timer', 13)}${Utils.esc(slaCountdownUser.label)}`;
            }
        }

        // Handle Archived Date Visibility
        if (q('#u-m-archived')) {
            const archEl = q('#u-m-archived');
            if (t.archived && t.archivedAt) {
                archEl.textContent = Utils.fmtDate(t.archivedAt);
                archEl.parentElement.style.display = '';
            } else {
                archEl.parentElement.style.display = 'none';
            }
        }

        if (q('#u-m-prio')) q('#u-m-prio').innerHTML = `<span class="prio-pill prio-${t.prio}">${Utils.esc(Lang.prio(t.prio))}</span>`;
        AdminBoard.renderRequestAssessment(t, '#u-m-assessment');
        if (q('#u-m-cat')) q('#u-m-cat').textContent = (Array.isArray(t.category) ? t.category.join(', ') : t.category) || '-';
        TicketExtras.renderUserTicket(t).catch(error => console.error(error));

        // Bearbeiter = Hauptverantwortlicher + Beteiligte Personen (der Hauptverantwortliche fehlte hier bisher)
        if (q('#u-m-assignee')) {
            const allUsers = await Store.getUserDirectory();
            const handlers = [...new Set([t.owner, ...(t.assignees || [])].filter(Boolean))];
            if (handlers.length > 0) {
                const names = handlers.map(u => {
                    const found = allUsers.find(x => x.username === u);
                    return found ? (found.name || found.username) : u;
                });
                q('#u-m-assignee').textContent = names.join(', ');
            } else {
                q('#u-m-assignee').textContent = t.assigneeName || Lang.t('nobody');
            }
        }

        // Reset Tabs
        const btnDetails = q('.tab-btn[data-tab="u-details"]');
        if (btnDetails) btnDetails.click();

        // Reset Files
        UserDash.selectedFiles = [];
        UserDash.renderFilePreview();

        AdminBoard.renderChat(t, '#u-chat-msgs');

        // Handle Archived State
        const isArchived = t.archived === true;
        const chatInput = q('#u-chat-input');
        const chatSend = q('#u-chat-send');
        const chatFile = q('#u-chat-file');

        if (isArchived) {
            if (chatInput) {
                chatInput.disabled = true;
                chatInput.placeholder = Lang.t('archivedReadonly');
            }
            if (chatSend) chatSend.disabled = true;
            if (chatFile) chatFile.disabled = true;
        } else {
            if (chatInput) {
                chatInput.disabled = false;
                chatInput.placeholder = Lang.t('writeMessage');
            }
            if (chatSend) chatSend.disabled = false;
            if (chatFile) chatFile.disabled = false;
        }

        q('#u-ticket-modal').classList.add('open');
    },

    closeModal: () => {
        q('#u-ticket-modal').classList.remove('open');
        UserDash.currentTicketId = null;
    },

    listRequest: 0,
    archiveLimit: 100,

    renderList: async () => {
        const list = q('#user-tickets');
        if (!list) return;
        const user = await Store.currentUser();
        const userKeys = [
            user.username,
            user.name,
            user.email,
            user.id
        ].filter(Boolean).map(v => String(v).toLowerCase());

        const belongsToCurrentUser = (t) => {
            const ticketKeys = [
                t.author,
                t.authorName,
                t.requester,
                t.requesterName,
                t.createdBy,
                t.user,
                t.username,
                t.email,
                t.authorEmail
            ].filter(Boolean).map(v => String(v).toLowerCase());
            return ticketKeys.some(v => userKeys.includes(v));
        };

        const request = ++UserDash.listRequest;
        const query = (q('#u-search')?.value || '').trim();
        const slaSettings = await Store.getSettings();
        let tickets = await Store.filterTickets((await Store.getTickets()).filter(belongsToCurrentUser), query);

        // Default: show every still-open ticket this user created. Toggle adds closed and archived history.
        const showClosedArchived = q('#dash-filter-archive') && q('#dash-filter-archive').checked;
        tickets = tickets.filter(t => {
            const isOpen = t.status !== 'Geschlossen' && !t.archived;
            if (showClosedArchived) return true;
            return isOpen;
        });

        // Archivierte Tickets seitenweise vom Server, nur eigene.
        let moreArchived = false;
        if (showClosedArchived) {
            const page = await Store.getTicketPage({ author: user.username, limit: UserDash.archiveLimit, q: query.length > 1 ? query.slice(0, 200) : '' }, { archived: true });
            tickets = tickets.concat(page?.tickets || []);
            moreArchived = !!page?.nextCursor && UserDash.archiveLimit < 500;
        }
        if (request !== UserDash.listRequest) return;

        // Sorting
        tickets.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

        const toDisplay = tickets;

        list.innerHTML = '';
        if (toDisplay.length === 0) {
            list.innerHTML = `<div class="empty-state">${Lang.t('noTickets')}</div>`;
        } else {
            toDisplay.forEach(t => {
                const isOverdue = !!slaSettings.generalConfig?.showSlaToUsers && Store.isTicketOverdue(t, slaSettings);
                const el = document.createElement('div');
                const needsReply = t.status === 'Warten auf Benutzer' && !t.archived;
                el.className = `table-row user-ticket-row${needsReply ? ' needs-reply' : ''}${t.archived ? ' is-archived' : ''}${isOverdue ? ' is-overdue-dezent' : ''}`;

                const cats = Array.isArray(t.category) ? t.category : [t.category || '-'];
                const catBadges = cats.map(c => `<span class="t-category">${Utils.esc(c)}</span>`).join('');
                const archivedBadge = t.archived ? `<span class="archive-badge">${Icon('archive', 12)}${Lang.t('archived')}</span>` : '';
                const overdueBadge = isOverdue ? `<span class="sla-overdue-icon sla-badge-muted" title="${Lang.t('deadlineExceeded')}">${Icon('timer', 11)}</span>` : '';
                const pendingApproval = (t.approvals || []).some(a => a.status === 'pending');
                const approvalBadge = pendingApproval ? `<span class="approval-badge" title="${Lang.t('awaitingApproval')}">${Icon('hourglass', 12)}${Lang.t('approvals')}</span>` : '';

                el.innerHTML = `
                    <span class="status-dot ${getStatusColorClass(t.status)}" title="${Utils.esc(Lang.status(t.status))}"></span>
                    <div class="ticket-row-main">
                        <div class="row-title" title="${Utils.esc(t.title)}">${Utils.esc(t.title)}</div>
                        <div class="ticket-row-cats"><span class="ticket-number">${Utils.esc(t.ticketNumber || t.id)}</span>${catBadges}${archivedBadge}${overdueBadge}${approvalBadge}</div>
                        ${needsReply ? `<div class="reply-required">${Icon('message-circle-warning', 15)}<span>${Lang.t('replyMissing')}${t.waitingMessage ? ': ' + Utils.esc(t.waitingMessage) : ''}</span></div>` : ''}
                    </div>
                    <div class="ticket-row-status${String(t.status).startsWith('Warten auf') ? ' is-waiting' : ''}"><span class="status-badge">${Utils.esc(pendingApproval ? Lang.t('awaitingApproval') : Lang.status(t.status))}</span></div>
                    <div class="ticket-row-date date">${Utils.fmtDate(t.createdAt)}</div>
                    <div class="ticket-row-prio"><span class="prio-pill prio-${t.prio}">${Utils.esc(Lang.prio(t.prio))}</span></div>
                `;
                el.addEventListener('click', async () => {
                    try {
                        await UserDash.openModal(t.id);
                    } catch (err) {
                        console.error(err);
                        UI.toast(Lang.t('ticketOpenFailed'));
                    }
                });
                list.appendChild(el);
            });
            if (window.lucide) lucide.createIcons();
        }

        if (moreArchived) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'btn-secondary archive-more';
            more.textContent = Lang.t('loadMore');
            more.onclick = () => { UserDash.archiveLimit = Math.min(500, UserDash.archiveLimit + 100); UserDash.renderList(); };
            list.appendChild(more);
        }
    }
};
