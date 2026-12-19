/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Chat und interne Kommunikation
import { q, qa, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { UserDash } from '../user-dash.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    selectedFiles: [],
    noteFiles: {
        'admin-chat': [],
        solution: []
    },

    mentionCandidates: [],
    mentionStart: 0,
    mentionEnd: 0,
    mentionActiveIndex: 0,

    setupMentionAutocomplete: async (ticket) => {
        const menu = q('#m-admin-mention-picker');
        const input = q('#m-admin-new-comment');
        if (!menu || !input) return;
        if (menu.parentElement !== document.body) document.body.appendChild(menu);
        const currentUser = await Store.currentUser();
        if (!Store._groupTree.length) await Store.getGroups().catch(() => []);
        AdminBoard.mentionCandidates = (await Store.getUsers()).filter(user =>
            user.username !== currentUser?.username && AdminBoard.canAccessTicket(user, ticket)
        );
        menu.hidden = true;
        input.oninput = () => AdminBoard.renderMentionSuggestions(input, menu);
        input.onkeydown = event => {
            if (menu.hidden) return;
            const options = [...menu.querySelectorAll('[role="option"]')];
            if (event.key === 'Escape') {
                menu.hidden = true;
            } else if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault();
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                AdminBoard.mentionActiveIndex = (AdminBoard.mentionActiveIndex + direction + options.length) % options.length;
                options.forEach((option, index) => {
                    option.classList.toggle('is-active', index === AdminBoard.mentionActiveIndex);
                    option.setAttribute('aria-selected', String(index === AdminBoard.mentionActiveIndex));
                });
            } else if (event.key === 'Enter' && options.length) {
                event.preventDefault();
                options[AdminBoard.mentionActiveIndex]?.click();
            }
        };
        menu.onmousedown = event => event.preventDefault();
    },

    renderMentionSuggestions: (input, menu) => {
        const beforeCursor = input.value.slice(0, input.selectionStart);
        const match = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_.-]*)$/);
        if (!match) {
            menu.hidden = true;
            return;
        }
        const query = match[1].toLowerCase();
        const matches = AdminBoard.mentionCandidates.filter(user =>
            user.username.toLowerCase().includes(query) || String(user.name || '').toLowerCase().includes(query)
        );
        AdminBoard.mentionStart = input.selectionStart - match[1].length - 1;
        AdminBoard.mentionEnd = input.selectionStart;
        AdminBoard.mentionActiveIndex = 0;
        menu.replaceChildren();
        matches.forEach((user, index) => {
            const option = document.createElement('button');
            option.type = 'button';
            option.role = 'option';
            option.className = `mention-suggestion${index === 0 ? ' is-active' : ''}`;
            option.textContent = `${user.name || user.username} (@${user.username})`;
            option.setAttribute('aria-selected', String(index === 0));
            option.onclick = () => {
                // Direkt den Namen einsetzen statt des Benutzernamens, damit es im Textfeld schon so
                // aussieht wie später in der Anzeige (Hervorhebung erfolgt dann beim Rendern).
                input.setRangeText(`@${user.name || user.username} `, AdminBoard.mentionStart, AdminBoard.mentionEnd, 'end');
                menu.hidden = true;
                input.focus();
                input.dispatchEvent(new Event('input', {
                    bubbles: true
                }));
            };
            menu.appendChild(option);
        });
        if (!matches.length) {
            const empty = document.createElement('span');
            empty.className = 'mention-suggestion-empty';
            empty.textContent = Lang.t('noAdminsWithAccess');
            menu.appendChild(empty);
        }
        const rect = input.getBoundingClientRect();
        menu.style.left = `${Math.max(8, rect.left)}px`;
        menu.style.width = `${Math.min(rect.width, window.innerWidth - 16)}px`;
        menu.style.top = `${rect.bottom + 4}px`;
        menu.hidden = false;
        if (rect.bottom + 4 + menu.offsetHeight > window.innerHeight - 8) menu.style.top = `${Math.max(8, rect.top - menu.offsetHeight - 4)}px`;
    },

    // Interne Kommunikation als ruhiger, chronologischer Verlauf (neueste unten, direkt ueber dem
    // Eingabefeld); die Loesungsdokumentation gegliedert nach endgueltiger Loesung, Ursache, Massnahmen.
    renderInternalComments: async (t, channel = 'solution') => {
        const isChat = channel === 'admin-chat';
        const prefix = isChat ? 'm-admin-note' : 'm-note';
        const box = q(isChat ? '#m-admin-comments' : '#m-comments');
        if (!box || !t) return;
        const mentionUsers = await Store.getUsers();
        const mentionRegex = Utils.buildMentionRegex(mentionUsers);
        const markMentions = (text) => text.replace(mentionRegex, (full, matched) => {
            const found = mentionUsers.find(u => u.username === matched || u.name === matched);
            return found ? `<span class="mention">@${Utils.esc(found.name || found.username)}</span>` : full;
        });
        // Nur im Text zwischen den Elementen, nie innerhalb eines Elements (z. B. in der Adresse eines Links).
        const highlightMentions = (html) => mentionRegex ? html.split(/(<[^>]*>)/).map((part, index) => index % 2 ? part : markMentions(part)).join('') : html;
        const searchWrap = q(`#${prefix}-search-wrap`);
        const searchInput = q(`#${prefix}-search`);

        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/notes`, { credentials: 'same-origin' }).catch(() => null);
        const allNotes = res && res.ok ? (await res.json()).notes || [] : [];
        AdminBoard._currentNotes = allNotes;
        const commentsRaw = allNotes.filter(n => n.stream === channel);

        const countSelector = isChat ? '#m-admin-note-count' : '#m-solution-note-count';
        if (q(countSelector)) q(countSelector).textContent = String(commentsRaw.length);
        // Suche erst ab mehr als 6 Eintraegen (oder solange noch ein Suchbegriff eingegeben ist).
        if (commentsRaw.length === 0 && searchInput) searchInput.value = '';
        if (searchWrap) searchWrap.style.display = commentsRaw.length > 6 || searchInput?.value ? 'flex' : 'none';
        box.innerHTML = '';
        if (commentsRaw.length === 0) {
            box.innerHTML = isChat
                ? `<div class="empty-state compact">${Utils.esc(Lang.t('noInternalMessagesYet'))}</div>`
                : `<div class="solution-empty">${Icon('clipboard-list', 28)}<strong>${Utils.esc(Lang.t('noSolutionAttemptsYet'))}</strong><span>${Utils.esc(Lang.t('solutionEmptyHint'))}</span></div>`;
            if (window.lucide) lucide.createIcons();
            return;
        }
        const renderText = (value = '') => highlightMentions(Utils.renderMarkdown(value));
        const query = (searchInput?.value || '').toLowerCase().trim();
        const comments = commentsRaw
            .filter(c => !query || [c.content, c.author_name, c.author_username, c.note_type, Utils.fmtDate(c.created_at)].join(' ').toLowerCase().includes(query))
            .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        if (comments.length === 0) {
            box.innerHTML = `<div class="empty-state compact">${Utils.esc(Lang.t('noMatchingInternalComments'))}</div>`;
            return;
        }
        const nameOf = c => c.author_name || c.author_username || '–';
        const avatar = (c, cls) => Utils.avatarImg(c.author_user_id || c.author_username, cls);
        const edited = c => c.edited_at
            ? `<span class="note-edited" title="${Utils.esc(Lang.format('editedAt', { date: Utils.fmtDate(c.edited_at) }))}">${Utils.esc(Lang.t('edited'))}</span>`
            : '';
        const files = c => (c.attachments || []).length
            ? `<div class="note-files">${c.attachments.map(file => `<button type="button" class="file-chip note-att" data-id="${Utils.esc(file.id)}" data-name="${Utils.esc(file.name)}" data-size="${Number(file.size) || 0}">${Icon('paperclip', 13)}<span>${Utils.esc(file.name)}</span></button>`).join('')}</div>`
            : '';
        const editButton = `<button type="button" class="btn-ghost btn-icon btn-xs note-edit" title="${Utils.esc(Lang.t('editComment'))}" aria-label="${Utils.esc(Lang.t('editComment'))}">${Icon('pencil', 13)}</button>`;
        const bind = (item, c) => {
            item.querySelector('.note-edit').addEventListener('click', () => AdminBoard.editInternalComment(c.id, channel));
            item.querySelectorAll('.note-att').forEach(btn => btn.addEventListener('click', () =>
                AdminBoard.openAttachmentPreview({ attachmentId: btn.dataset.id, name: btn.dataset.name, size: Number(btn.dataset.size) || 0 })));
        };
        if (isChat) {
            let previous = null;
            comments.forEach(c => {
                // Folgenachrichten derselben Person innerhalb von 5 Minuten ohne erneuten Kopf.
                const continued = !!previous && previous.author_username === c.author_username && !query
                    && new Date(c.created_at) - new Date(previous.created_at) < 5 * 60 * 1000;
                const item = document.createElement('div');
                item.dataset.id = c.id;
                item.className = `tl-item${continued ? ' is-continued' : ''}${c.is_pinned ? ' is-pinned' : ''}`;
                item.innerHTML = `
                    <div class="tl-avatar-slot">${continued ? '' : avatar(c, 'tl-avatar')}</div>
                    <div class="tl-main">
                        <div class="tl-head"${continued ? ' hidden' : ''}><strong>${Utils.esc(nameOf(c))}</strong><time datetime="${Utils.esc(c.created_at)}">${Utils.esc(Utils.fmtDate(c.created_at))}</time>${edited(c)}${c.is_pinned ? `<span class="tl-pin" title="${Utils.esc(Lang.t('pin'))}">${Icon('pin', 12)}</span>` : ''}</div>
                        <div class="tl-body note-body">${renderText(c.content)}</div>
                        ${continued && c.edited_at ? `<div class="tl-edited">${edited(c)}</div>` : ''}
                        ${files(c)}
                    </div>
                    <div class="tl-actions">${editButton}</div>`;
                bind(item, c);
                box.appendChild(item);
                previous = c;
            });
        } else {
            const groups = [
                { key: 'Ursache', label: Lang.t('noteTypeCause'), icon: 'search', tone: 'cause' },
                { key: 'Maßnahme', label: Lang.t('solutionGroupMeasures'), icon: 'wrench', tone: 'measure', numbered: true },
                { key: 'Lösung', label: Lang.t('noteTypeSolution'), icon: 'lightbulb', tone: 'solution' },
                { key: null, label: Lang.t('solutionGroupOther'), icon: 'notebook-pen', tone: 'other' }
            ];
            const known = new Set(groups.map(group => group.key).filter(Boolean));
            const entry = (c, step = 0) => {
                const item = document.createElement('article');
                item.className = 'solution-entry';
                item.dataset.id = c.id;
                // Aeltere Eintragsarten (z.B. "Analyse") bleiben als Kennzeichnung sichtbar.
                const legacyType = c.note_type && !known.has(c.note_type) && !['note', 'Notiz'].includes(c.note_type)
                    ? `<span class="note-type">${Utils.esc(c.note_type)}</span>` : '';
                item.innerHTML = `
                    ${step ? `<span class="solution-step" aria-hidden="true">${step}</span>` : ''}
                    <div class="solution-entry-main">
                        <header class="solution-entry-head">
                            ${legacyType}
                            <span class="solution-entry-meta">${avatar(c, 'solution-avatar')}<strong>${Utils.esc(nameOf(c))}</strong><time datetime="${Utils.esc(c.created_at)}">${Utils.esc(Utils.fmtDate(c.created_at))}</time>${edited(c)}</span>
                            ${editButton}
                        </header>
                        <div class="note-body">${renderText(c.content)}</div>
                        ${files(c)}
                    </div>`;
                bind(item, c);
                return item;
            };
            const section = (cls, title) => {
                const el = document.createElement('section');
                el.className = cls;
                el.innerHTML = title;
                box.appendChild(el);
                return el;
            };
            const finals = comments.filter(c => c.is_resolution);
            if (finals.length) {
                const panel = section('solution-final', `<h5 class="solution-group-title">${Icon('circle-check-big', 16)}<span>${Utils.esc(Lang.t('finalSolution'))}</span></h5>`);
                finals.forEach(c => panel.appendChild(entry(c)));
            }
            const rest = comments.filter(c => !c.is_resolution);
            groups.forEach(group => {
                const items = rest.filter(c => group.key ? c.note_type === group.key : !known.has(c.note_type));
                if (!items.length) return;
                const el = section(`solution-group tone-${group.tone}`,
                    `<h5 class="solution-group-title">${Icon(group.icon, 15)}<span>${Utils.esc(group.label)}</span><span class="solution-group-count">${items.length}</span></h5>`);
                items.forEach((c, index) => el.appendChild(entry(c, group.numbered ? index + 1 : 0)));
            });
        }
        box.scrollTop = isChat ? box.scrollHeight : 0;
        if (window.lucide) lucide.createIcons();
    },

    // "Als endgueltige Loesung markieren" gibt es nur fuer Eintraege der Art Loesung.
    syncSolutionType: () => {
        const isSolution = q('#m-note-type input:checked')?.value === 'Lösung';
        const option = q('#m-note-resolution-option');
        if (option) option.hidden = !isSolution;
        if (!isSolution && q('#m-note-resolution')) q('#m-note-resolution').checked = false;
    },

    renderNoteFilePreview: (channel = 'solution') => {
        const prefix = channel === 'admin-chat' ? 'm-admin-note' : 'm-note';
        const files = AdminBoard.noteFiles[channel];
        const pan = q(`#${prefix}-file-preview`);
        if (!pan) return;
        pan.innerHTML = '';
        pan.style.display = files.length ? 'flex' : 'none';
        files.forEach((f, idx) => pan.appendChild(AdminBoard.stagedFileChip(f, () => {
            files.splice(idx, 1);
            AdminBoard.renderNoteFilePreview(channel);
        })));
        if (window.lucide) lucide.createIcons();
    },

    // Beschriftung des Speichern-Knopfs je Bereich und Modus (neu / Bearbeitung).
    setNoteComposerMode: (channel, editId = null) => {
        const isChat = channel === 'admin-chat';
        const saveBtn = q(isChat ? '#btn-add-admin-comment' : '#btn-add-comment');
        if (saveBtn) {
            if (editId) saveBtn.dataset.editId = editId; else delete saveBtn.dataset.editId;
            const icon = editId ? 'save' : (isChat ? 'send' : 'plus');
            const label = editId ? Lang.t('saveChanges') : (isChat ? Lang.t('send') : Lang.t('addSolutionEntry'));
            saveBtn.innerHTML = `${Icon(icon, 16)}<span>${Utils.esc(label)}</span>`;
        }
        const cancel = q(`#${isChat ? 'm-admin-note' : 'm-note'}-cancel`);
        if (cancel) cancel.hidden = !editId;
        if (window.lucide) lucide.createIcons();
    },

    resetNoteComposer: (channel) => {
        const isChat = channel === 'admin-chat';
        const input = q(isChat ? '#m-admin-new-comment' : '#m-new-comment');
        if (input) input.value = '';
        if (!isChat && q('#m-note-resolution')) q('#m-note-resolution').checked = false;
        if (!isChat) {
            if (!q('#m-note-type input:checked')) { const fallback = q('#m-note-type input[value="Maßnahme"]'); if (fallback) fallback.checked = true; }
            AdminBoard.syncSolutionType();
        }
        if (isChat && q('#m-admin-mention-picker')) q('#m-admin-mention-picker').hidden = true;
        AdminBoard.noteFiles[channel] = [];
        AdminBoard.renderNoteFilePreview(channel);
        AdminBoard.setNoteComposerMode(channel, null);
    },

    editInternalComment: async (noteId, channel = 'solution') => {
        const note = (AdminBoard._currentNotes || []).find(n => n.id === noteId);
        if (!note) return;
        const isChat = channel === 'admin-chat';
        const input = q(isChat ? '#m-admin-new-comment' : '#m-new-comment');
        input.value = note.content || '';
        if (!isChat) {
            // Aeltere Eintragsarten (z.B. "Analyse") haben keine Auswahl und bleiben beim Speichern erhalten.
            qa('#m-note-type input').forEach(radio => { radio.checked = radio.value === note.note_type; });
            AdminBoard.syncSolutionType();
            if (q('#m-note-resolution')) q('#m-note-resolution').checked = !!note.is_resolution && note.note_type === 'Lösung';
        }
        AdminBoard.setNoteComposerMode(channel, noteId);
        input.focus();
    },

    // Speichert ueber /api/v2/tickets/:id/notes (bzw. PATCH beim Bearbeiten) und laedt danach die
    // ausgewaehlten Dateien als Anhang genau dieser Notiz hoch.
    postInternalComment: async (channel = 'solution') => {
        const isChat = channel === 'admin-chat';
        const input = q(isChat ? '#m-admin-new-comment' : '#m-new-comment');
        const saveBtn = q(isChat ? '#btn-add-admin-comment' : '#btn-add-comment');
        const txt = input?.value.trim();
        if (!txt) return input?.focus();
        const editId = saveBtn?.dataset.editId || null;
        const existing = editId ? (AdminBoard._currentNotes || []).find(n => n.id === editId) : null;
        const id = AdminBoard.currentTicketId;
        // Interne Nachrichten ohne Kategorie; Loesungseintraege mit strukturierter Art. Bestehende
        // Markierungen (z.B. frueher angepinnte Eintraege) bleiben beim Bearbeiten erhalten.
        const pickedType = isChat ? null : q('#m-note-type input:checked')?.value;
        const body = {
            content: txt,
            note_type: isChat ? (existing?.note_type || 'Notiz') : (pickedType || existing?.note_type || 'Maßnahme'),
            is_pinned: !!existing?.is_pinned,
            is_resolution: !isChat && (pickedType ? pickedType === 'Lösung' && !!q('#m-note-resolution')?.checked : !!existing?.is_resolution)
        };
        if (!editId) body.stream = channel;
        if (saveBtn) saveBtn.disabled = true;
        try {
            const res = await fetch(
                editId ? `/api/v2/tickets/${encodeURIComponent(id)}/notes/${encodeURIComponent(editId)}` : `/api/v2/tickets/${encodeURIComponent(id)}/notes`,
                { method: editId ? 'PATCH' : 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
            ).catch(() => null);
            if (!res || !res.ok) return UI.toast(Lang.t('saveFailed'));
            const noteId = editId || (await res.json().catch(() => ({}))).note?.id;
            const { errors } = await Store.uploadFiles([...(AdminBoard.noteFiles[channel] || [])], file => Store.saveAttachment(file, { ticketId: id, noteId }));
            if (errors.length) UI.toast(Lang.format('noteSavedAttachmentsFailed', { details: errors.join(' ') }));
            AdminBoard.resetNoteComposer(channel);
            const t = (await Store.getTickets()).find(x => x.id === id) || await Store.getTicketById(id);
            await AdminBoard.renderInternalComments(t, channel);
        } finally {
            if (saveBtn) saveBtn.disabled = false;
        }
    },

    editChatMessage: async (ticketId, messageId, containerSelector) => {
        const message = (AdminBoard._currentChatMessages || []).find(m => m.id === messageId);
        const user = await Store.currentUser();
        if (!message || !user) return;
        if (message.sender_user_id !== user.id) return UI.toast('Du kannst nur eigene Nachrichten bearbeiten.');
        const modal = AdminBoard.genericModal();
        modal.querySelector('.modal').classList.replace('modal-sm', 'modal-md');
        modal.querySelector('.modal-header h3').textContent = 'Chatnachricht bearbeiten';
        modal.querySelector('.modal-body').innerHTML = '<div class="field"><label for="edit-chat-message">Nachricht</label><textarea id="edit-chat-message" rows="7"></textarea></div>';
        q('#edit-chat-message').value = message.content || '';
        const saveButton = modal.querySelector('.modal-footer .btn-primary');
        saveButton.textContent = 'Speichern';
        saveButton.onclick = async () => {
            const nextText = q('#edit-chat-message').value.trim();
            if (!nextText) return UI.toast('Die Nachricht darf nicht leer sein.');
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/messages/${encodeURIComponent(messageId)}`, {
                method: 'PATCH',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ content: nextText })
            }).catch(() => null);
            if (!res || !res.ok) return UI.toast('Bearbeiten fehlgeschlagen.');
            modal.classList.remove('open');
            const ticket = (await Store.getTickets()).find(x => x.id === ticketId);
            await AdminBoard.renderChat(ticket, containerSelector);
        };
        modal.classList.add('open');
        q('#edit-chat-message').focus();
    },

    // Lädt die Nachrichten direkt von der v2-API, statt aus einem lokal gehaltenen Array --
    // ticket.chat existiert nicht mehr. Dateianhänge im Chat sind in dieser Umstellung noch
    // nicht angebunden (eigener, noch offener Schritt), Text/Bearbeiten funktioniert.
    renderChat: async (ticket, containerSelector) => {
        const box = q(containerSelector);
        if (!box) return;
        box.innerHTML = '';

        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticket.id)}/messages`, { credentials: 'same-origin' }).catch(() => null);
        const msgs = res && res.ok ? (await res.json()).messages || [] : [];
        AdminBoard._currentChatMessages = msgs;

        if (msgs.length === 0) {
            box.innerHTML = `<div class="empty-state">${Utils.esc(Lang.t('noChatMessages'))}</div>`;
            return;
        }

        const currentUser = await Store.currentUser();

        msgs.forEach(m => {
            const el = document.createElement('div');
            const isMe = m.sender_user_id === currentUser.id;
            const roleClass = ['admin', 'superadmin'].includes(m.sender_role) ? 'from-admin' : m.sender_role === 'user' ? 'from-user' : '';
            el.className = `chat-bubble ${isMe ? 'me' : 'other'} ${roleClass}`.trim();

            const htmlText = m.content ? Utils.formatRichText(m.content) : '';
            const files = (m.attachments || []).length
                ? `<div class="note-files chat-files">${m.attachments.map(file => `<button type="button" class="file-chip chat-att" data-id="${Utils.esc(file.id)}" data-name="${Utils.esc(file.name)}" data-size="${Number(file.size) || 0}">${Icon('paperclip', 13)}<span>${Utils.esc(file.name)}</span></button>`).join('')}</div>`
                : '';

            el.innerHTML = `
                <div class="msg-meta">
                    <span class="msg-author">${Utils.avatarImg(m.sender_user_id || m.sender_username, 'msg-avatar')}${Utils.esc(m.sender_name || m.sender_username)}</span>
                    <span class="msg-meta-actions">${Utils.fmtDate(m.created_at)}${m.edited_at ? `<span class="msg-edited" title="${Utils.esc(Lang.format('editedAt', { date: Utils.fmtDate(m.edited_at) }))}">${Utils.esc(Lang.t('edited'))}</span>` : ''}${isMe && !ticket.archived && m.content ? `<button type="button" class="btn-ghost btn-icon btn-xs chat-message-edit" data-message-id="${Utils.esc(m.id)}" title="${Utils.esc(Lang.t('editOwnMessage'))}" aria-label="${Utils.esc(Lang.t('editOwnMessage'))}">${Icon('pencil', 12)}</button>` : ''}</span>
                </div>
                ${htmlText}
                ${files}
            `;
            box.appendChild(el);
            el.querySelector('.chat-message-edit')?.addEventListener('click', () => AdminBoard.editChatMessage(ticket.id, m.id, containerSelector));
            el.querySelectorAll('.chat-att').forEach(btn => btn.addEventListener('click', () =>
                AdminBoard.openAttachmentPreview({ attachmentId: btn.dataset.id, name: btn.dataset.name, size: Number(btn.dataset.size) || 0 })));
        });
        box.scrollTop = box.scrollHeight;
        if (window.lucide) lucide.createIcons();
    },

    // Sendet direkt über /api/v2/tickets/:id/messages -- Benachrichtigung an die jeweils andere
    // Seite erzeugt der Server dabei automatisch (siehe tickets.ts). Ausgewählte Dateien werden
    // danach mit der message_id hochgeladen; eine Nachricht darf auch nur aus Anhängen bestehen.
    postChat: async (role) => {
        const id = AdminBoard.currentTicketId || UserDash.currentTicketId;
        const prefix = (role === 'admin') ? '#m' : '#u';
        const txtInput = q(`${prefix}-chat-input`);
        const txt = txtInput.value.trim();
        const files = [...(role === 'admin' ? AdminBoard.selectedFiles : UserDash.selectedFiles)];
        if (!txt && !files.length) return txtInput.focus();
        // Unpassende Dateien sofort mit Grund melden, bevor eine Nachricht entsteht.
        const invalid = [];
        files.forEach(file => { try { Store.assertUploadAllowed(file); } catch (error) { invalid.push(Store.uploadErrorMessage(error)); } });
        if (invalid.length) return UI.toast(invalid.join(' '));

        const sendButton = q(role === 'admin' ? '#btn-chat-send' : '#u-chat-send');
        if (sendButton?.disabled) return;
        if (sendButton) sendButton.disabled = true;
        let errors = [];
        try {
            const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/messages`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ content: txt, ...(files.length ? { has_attachments: true } : {}) })
            }).catch(() => null);
            if (!res || !res.ok) {
                UI.toast(Lang.t('chatSendFailed'));
                return;
            }
            const messageId = (await res.json().catch(() => ({}))).message?.id;
            ({ errors } = await Store.uploadFiles(files, file => Store.saveAttachment(file, { ticketId: id, messageId })));
            if (role === 'admin') { AdminBoard.selectedFiles = []; AdminBoard.renderFilePreview(); }
            else { UserDash.selectedFiles = []; UserDash.renderFilePreview(); }
        } finally {
            if (sendButton) sendButton.disabled = false;
        }

        // Statuswechsel nach einer Benutzerantwort erfolgt zusammen mit der Nachricht auf dem Server.
        if (role === 'user') {
            Store._ticketsCache = null;
            Store._ticketsSnapshot = null;
            await UserDash.renderList();
        }

        txtInput.value = '';
        const t = (await Store.getTickets()).find(x => x.id === id);
        if (role === 'admin') {
            await AdminBoard.renderChat(t, '#m-chat-msgs');
            await AdminBoard.render();
        } else {
            await UserDash.openModal(id);
        }
        UI.toast(errors.length ? Lang.format('chatAttachmentsPartlyFailed', { details: errors.join(' ') }) : Lang.t('chatSent'));
    }
});
