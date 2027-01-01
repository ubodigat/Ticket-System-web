/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Textbausteine, Auswertung, Wissensdatenbank, wiederkehrende Tickets
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { Reports } from '../reports.js';
import { KbSearch } from '../kb-search.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    bindTextBlockButton: () => {
        const link = q('#m-chat-link');
        if (!link || q('#m-chat-blocks')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'm-chat-blocks';
        btn.className = 'btn-ghost btn-icon';
        btn.title = Lang.t('insertTextBlock');
        btn.setAttribute('aria-label', Lang.t('insertTextBlock'));
        btn.innerHTML = Icon('message-square-plus', 16);
        btn.onclick = () => AdminBoard.pickTextBlock('#m-chat-input');
        link.before(btn);
        if (window.lucide) lucide.createIcons();
    },

    openTextBlocks: async () => {
        const modal = AdminBoard.openDialog({
            id: 'textblocks-modal',
            title: Lang.t('textBlocks'),
            icon: 'message-square-plus',
            size: 'md',
            body: `
                <div class="field"><label for="tb-title">${Lang.t('titleLabel')}</label><input id="tb-title" type="text" placeholder="${Lang.t('egDeviceTypeQuery')}"></div>
                <div class="field"><label for="tb-text">${Lang.t('textLabel')}</label><textarea id="tb-text" rows="4" placeholder="${Lang.t('chatInsertTextPlaceholder')}"></textarea></div>
                <div class="setting-row"><span class="hint">${Lang.t('textBlocksAvailableHint')}</span>
                    <button class="btn-primary btn-sm" id="tb-add" type="button">${Icon('plus', 15)}${Lang.t('add')}</button>
                </div><button class="btn-secondary btn-sm" id="tb-cancel-edit" type="button" hidden>${Lang.t('cancel')}</button><input type="search" id="tb-search" class="section-search" placeholder="${Lang.t('search')}" aria-label="${Lang.t('search')}"><div id="tb-list"></div>`
        });
        let editingId = null;
        let blocks = [];
        const render = async () => {
            blocks = await Store.getTextBlocks();
            const list = blocks.filter(block => Utils.matchesSearch(modal.querySelector('#tb-search').value, block));
            modal.querySelector('#tb-list').innerHTML = list.length ? list.map(b => `
                <div class="absence-overview-row">
                    <div><strong>${Utils.esc(b.title)}</strong><span class="hint">${Utils.esc(b.text)}</span></div>
                    <div class="row-actions"><button class="btn-ghost btn-icon tb-edit" type="button" data-id="${Utils.esc(b.id)}" title="${Lang.t('edit')}" aria-label="${Lang.t('edit')}">${Icon('pencil', 16)}</button><button class="btn-ghost btn-icon btn-danger tb-del" type="button" data-id="${Utils.esc(b.id)}" title="${Lang.t('delete')}" aria-label="${Lang.t('delete')}">${Icon('trash-2', 16)}</button></div>
                </div>`).join('') : `<div class="empty-state compact">${Lang.t('noTextBlocksYet')}</div>`;
            UI.limitList(modal.querySelector('#tb-list'), { search: modal.querySelector('#tb-search'), total: blocks.length });
            modal.querySelectorAll('.tb-edit').forEach(button => button.onclick = () => {
                const block = blocks.find(item => item.id === button.dataset.id); editingId = block.id;
                modal.querySelector('#tb-title').value = block.title; modal.querySelector('#tb-text').value = block.text;
                modal.querySelector('#tb-add').textContent = Lang.t('save');
                modal.querySelector('#tb-cancel-edit').hidden = false; modal.querySelector('#tb-title').focus();
            });
            modal.querySelectorAll('.tb-del').forEach(btn => btn.onclick = async () => {
                await Store.deleteTextBlock(btn.dataset.id);
                await render();
            });
            if (window.lucide) lucide.createIcons();
        };
        modal.querySelector('#tb-add').onclick = async () => {
            const title = modal.querySelector('#tb-title').value.trim();
            const text = modal.querySelector('#tb-text').value.trim();
            if (!title || !text) return UI.toast(Lang.t('enterTitleAndText'));
            if (!(await (editingId ? Store.updateTextBlock(editingId, title, text) : Store.createTextBlock(title, text)))) return UI.toast(Lang.t('saveFailed'));
            modal.querySelector('#tb-title').value = '';
            modal.querySelector('#tb-text').value = '';
            editingId = null; modal.querySelector('#tb-cancel-edit').hidden = true; modal.querySelector('#tb-add').textContent = Lang.t('add');
            await render();
        };
        modal.querySelector('#tb-cancel-edit').onclick = () => { editingId = null; modal.querySelector('#tb-title').value = ''; modal.querySelector('#tb-text').value = ''; modal.querySelector('#tb-add').textContent = Lang.t('add'); modal.querySelector('#tb-cancel-edit').hidden = true; };
        modal.querySelector('#tb-search').oninput = () => render();
        await render();
    },

    pickTextBlock: async (inputSelector) => {
        const list = await Store.getTextBlocks();
        const modal = AdminBoard.openDialog({
            id: 'textblock-pick-modal',
            title: Lang.t('insertTextBlock'),
            icon: 'message-square',
            size: 'sm',
            body: list.length ? `${list.length > 5 ? `<input type="search" id="tb-pick-search" class="section-search" placeholder="${Lang.t('searchTextBlockPlaceholder')}">` : ''}<div class="checkbox-list" id="tb-pick-list">${list.map(b => `
                <button type="button" class="btn-secondary tb-pick" data-id="${Utils.esc(b.id)}" data-search="${Utils.esc(`${b.title} ${b.text}`.toLowerCase())}" class="justify-start w-full">${Utils.esc(b.title)}</button>`).join('')}</div>`
                : `<div class="empty-state compact">${Lang.t('noTextBlocksYetCreateHint')}</div>`
        });
        const search = modal.querySelector('#tb-pick-search');
        if (search) search.oninput = () => {
            const term = search.value.toLowerCase().trim();
            modal.querySelectorAll('.tb-pick').forEach(btn => { btn.hidden = !!term && !btn.dataset.search.includes(term); });
        };
        modal.querySelectorAll('.tb-pick').forEach(btn => btn.onclick = () => {
            const block = list.find(b => b.id === btn.dataset.id);
            const input = q(inputSelector);
            if (block && input) AdminBoard.insertTextAtCursor(input, block.text);
            modal.remove();
        });
    },

    openReports: () => Reports.open({ openDialog: AdminBoard.openDialog, logoUrl: AdminBoard.companyLogoUrl }),

    openKnowledgeBase: () => KbSearch.open(),

    // Zugeordnete Wissensdatenbank-Loesungen im Tab "Loesungsdokumentation" (nur mit Leserecht).
    renderKbLinks: async (ticketId) => {
        const box = q('#m-kb-links');
        if (!box) return;
        const { canRead } = await KbSearch.access();
        box.hidden = !canRead;
        if (!canRead) return;
        let tickets, links;
        try { [tickets, links] = await Promise.all([Store.getTickets(), Store.getTicketKbLinks(ticketId)]); }
        catch (error) {
            if (AdminBoard.currentTicketId === ticketId) {
                box.hidden = false;
                q('#m-kb-links-list').textContent = Lang.current === 'en' ? 'Linked solutions could not be loaded.' : 'Zugeordnete Lösungen konnten nicht geladen werden.';
            }
            return;
        }
        if (AdminBoard.currentTicketId !== ticketId) return;
        const ticket = tickets.find(t => t.id === ticketId);
        const locked = !ticket || !!ticket.archived;
        const list = q('#m-kb-links-list');
        box.classList.toggle('has-links', links.length > 0);
        // Nur den Text tauschen; das Symbol davor bleibt erhalten.
        box.querySelector('.kb-linked-head > span > span').textContent = `${Lang.t('kbLinkedSolutions')}${links.length ? ` (${links.length})` : ''}`;
        list.innerHTML = links.length ? links.map(link => `
            <span class="file-chip kb-link-chip">
                <button type="button" class="kb-link-open" data-id="${Utils.esc(link.articleId)}" title="${Utils.esc(Lang.t('kbOpenSolution'))}">${Icon('lightbulb', 13)}<span>${Utils.esc(link.title)}</span></button>
                ${locked ? '' : `<button type="button" class="btn-ghost btn-icon btn-xs btn-danger kb-link-remove" data-id="${Utils.esc(link.articleId)}" title="${Utils.esc(Lang.t('kbUnlink'))}" aria-label="${Utils.esc(Lang.t('kbUnlink'))}">${Icon('x', 13)}</button>`}
            </span>`).join('') : `<span class="hint">${Utils.esc(Lang.t('kbNoLinkedSolutions'))}</span>`;
        const add = q('#m-kb-link-add');
        add.hidden = locked;
        add.onclick = () => KbSearch.pickArticles({ ticket, linkedIds: links.map(link => link.articleId), onDone: () => AdminBoard.renderKbLinks(ticketId) });
        list.querySelectorAll('.kb-link-open').forEach(btn => btn.onclick = async () => {
            const article = (await Store.getKbArticles()).find(a => a.id === btn.dataset.id);
            if (!article) return UI.toast(Lang.t('kbArticleMissing'));
            const { canEdit } = await KbSearch.access();
            KbSearch.openArticle(article, { canEdit, ticket: locked ? null : ticket, categories: await Store.getKbCategories(), onChange: () => AdminBoard.renderKbLinks(ticketId) });
        });
        list.querySelectorAll('.kb-link-remove').forEach(btn => btn.onclick = () => UI.confirm(Lang.t('kbConfirmUnlink'), async () => {
            if (!(await Store.unlinkKbArticle(ticketId, btn.dataset.id))) return UI.toast(Lang.t('saveFailed'));
            AdminBoard.renderKbLinks(ticketId);
        }));
        if (window.lucide) lucide.createIcons();
    },

    // t.comments existiert nicht mehr lokal (immer [], siehe mapApiTicketToLegacy) -- vorher
    // fand dieser Knopf dadurch NIE einen Lösungsweg und meldete immer "gibt noch keinen
    // Lösungsweg", selbst wenn einer dokumentiert war. Lädt die echten Notizen jetzt frisch.
    // Loesungsdokumentation als Wissensartikel: oeffnet den Editor vorbefuellt und gegliedert wie im
    // Ticket (Ursache, durchgefuehrte Massnahmen, Loesung, weitere Eintraege), damit vor dem Speichern
    // bearbeitet werden kann. Vorher wurde der Rohtext aller Eintraege ohne Gliederung sofort
    // gespeichert. Der neue Artikel wird dem Ticket direkt zugeordnet.
    addSolutionToKnowledgeBase: async (t) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/notes`, { credentials: 'same-origin' }).catch(() => null);
        const notes = res && res.ok ? (await res.json()).notes || [] : [];
        const solution = notes.filter(n => n.stream === 'solution' && (n.content || '').trim())
            .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        if (!solution.length) return UI.toast(Lang.t('noSolutionYetInTicket'));
        const known = ['Ursache', 'Maßnahme', 'Lösung'];
        const sections = [
            { title: Lang.t('noteTypeCause'), entries: solution.filter(n => !n.is_resolution && n.note_type === 'Ursache') },
            { title: Lang.t('solutionGroupMeasures'), entries: solution.filter(n => !n.is_resolution && n.note_type === 'Maßnahme'), numbered: true },
            { title: Lang.t('noteTypeSolution'), entries: solution.filter(n => n.is_resolution || n.note_type === 'Lösung') },
            { title: Lang.t('solutionGroupOther'), entries: solution.filter(n => !n.is_resolution && !known.includes(n.note_type)) }
        ].filter(section => section.entries.length);
        const html = value => Utils.renderMarkdown(value || '');
        // Ueberschriften als fette Absaetze: der Editor erlaubt keine h-Elemente (sanitizeRichHtml).
        const body = sections.map(section => `<p><strong>${Utils.esc(section.title)}</strong></p>${section.numbered
            ? `<ol>${section.entries.map(n => `<li>${html(n.content)}</li>`).join('')}</ol>`
            : section.entries.map(n => `<div>${html(n.content)}</div>`).join('')}`).join('');
        const categories = (Array.isArray(t.category) ? t.category : [t.category]).filter(Boolean);
        await KbSearch.openEditor({
            draft: { title: t.title, body, categories },
            sourceTicketId: t.id,
            onSaved: () => AdminBoard.renderKbLinks(t.id)
        });
    },

    // Ausführung l&auml;uft serverseitig per Timer (jobs/maintenance.ts runRecurringTickets),
    // next_run_at wird dort nach jedem Lauf automatisch weitergerechnet -- kein Client-Trigger
    // und kein "Tag im Monat/Wochentag"-Modell mehr, sondern ein konkreter Start-Zeitpunkt.
    openRecurring: async () => {
        const settings = await Store.getSettings();
        const categories = settings.categories || ['Allgemein'];
        // Werte bleiben die deutschen Prioritaetsnamen (Server-Enum), nur die Beschriftung wird uebersetzt.
        const priorities = [['Niedrig', 'low'], ['Normal', 'normal'], ['Hoch', 'high'], ['Kritisch', 'critical']];
        const modal = AdminBoard.openDialog({
            id: 'recurring-modal',
            title: Lang.t('recurringTickets'),
            icon: 'repeat',
            size: 'md',
            body: `
                <div class="recurring-form">
                    <div class="field"><label for="rec-title">${Lang.t('subject')}</label><input id="rec-title" type="text" placeholder="${Lang.t('egCheckBackup')}"></div>
                    <div class="field"><label for="rec-desc">${Lang.t('description')}</label><textarea id="rec-desc" rows="3"></textarea></div>
                    <div class="form-grid">
                        <div class="field"><label for="rec-cat">${Lang.t('category')}</label><select id="rec-cat">${categories.map(c => `<option value="${Utils.esc(c)}">${Utils.esc(c)}</option>`).join('')}</select></div>
                        <div class="field"><label for="rec-prio">${Lang.t('priority')}</label><select id="rec-prio">${priorities.map(([value, key]) => `<option value="${value}"${value === 'Normal' ? ' selected' : ''}>${Lang.t(key)}</option>`).join('')}</select></div>
                        <div class="field"><label for="rec-interval">${Lang.t('unit')}</label><select id="rec-interval"><option value="day">${Lang.t('days')}</option><option value="week" selected>${Lang.t('weeks')}</option><option value="month">${Lang.t('months')}</option></select></div>
                        <div class="field"><label for="rec-count">${Lang.t('everyHowManyUnits')}</label><input id="rec-count" type="number" min="1" max="365" value="1"></div>
                    </div>
                    <div class="field"><label>${Lang.t('firstRun')}</label>${UI.dateTimePickerMarkup('rec-next-run')}</div>
                    <div class="setting-row"><span class="hint">${Lang.t('firstTicketAutoCreatedHint')}</span>
                        <span class="row-actions">
                            <button class="btn-secondary btn-sm" id="rec-cancel-edit" type="button" hidden>${Lang.t('cancel')}</button>
                            <button class="btn-primary btn-sm" id="rec-add" type="button">${Icon('plus', 15)}${Lang.t('add')}</button>
                        </span>
                    </div>
                </div>
                <div class="recurring-list-head">
                    <div class="settings-section-title">${Lang.t('plannedRecurringTickets')} <span class="badge" id="rec-total">0</span></div>
                    <input type="search" id="rec-search" class="section-search" placeholder="${Lang.t('search')}" aria-label="${Lang.t('search')}">
                </div>
                <div id="rec-list"></div>`
        });
        const picker = UI.createDateTimePicker(modal.querySelector('#rec-next-run'), { value: Date.now() });
        const unitLabel = { day: Lang.t('days'), week: Lang.t('weeks'), month: Lang.t('months'), year: Lang.t('years') };
        const prioLabel = Object.fromEntries(priorities.map(([value, key]) => [value, Lang.t(key)]));
        const search = modal.querySelector('#rec-search');
        const addBtn = modal.querySelector('#rec-add');
        const cancelBtn = modal.querySelector('#rec-cancel-edit');
        let rules = [];
        let editingId = null;
        const resetForm = () => {
            editingId = null;
            modal.querySelector('#rec-title').value = '';
            modal.querySelector('#rec-desc').value = '';
            modal.querySelector('#rec-prio').value = 'Normal';
            modal.querySelector('#rec-interval').value = 'week';
            modal.querySelector('#rec-count').value = '1';
            picker.setValue(Date.now());
            addBtn.innerHTML = `${Icon('plus', 15)}${Lang.t('add')}`;
            cancelBtn.hidden = true;
            modal.querySelectorAll('#rec-list .is-editing').forEach(row => row.classList.remove('is-editing'));
            if (window.lucide) lucide.createIcons();
        };
        const startEdit = (rule) => {
            editingId = rule.id;
            modal.querySelector('#rec-title').value = rule.title || '';
            modal.querySelector('#rec-desc').value = rule.desc || '';
            const cat = modal.querySelector('#rec-cat');
            if (rule.category && ![...cat.options].some(option => option.value === rule.category)) cat.add(new Option(rule.category, rule.category));
            cat.value = rule.category || cat.options[0]?.value || '';
            modal.querySelector('#rec-prio').value = rule.prio || 'Normal';
            modal.querySelector('#rec-interval').value = rule.intervalUnit || 'week';
            modal.querySelector('#rec-count').value = String(rule.intervalCount || 1);
            picker.setValue(rule.nextRunAt ? new Date(rule.nextRunAt).getTime() : Date.now());
            addBtn.innerHTML = `${Icon('save', 15)}${Lang.t('save')}`;
            cancelBtn.hidden = false;
            modal.querySelectorAll('#rec-list .absence-overview-row').forEach(row => row.classList.toggle('is-editing', row.dataset.id === rule.id));
            if (window.lucide) lucide.createIcons();
            modal.querySelector('#rec-title').focus();
        };
        const render = async () => {
            rules = await Store.getRecurringRules();
            modal.querySelector('#rec-total').textContent = String(rules.length);
            const list = rules.filter(rule => Utils.matchesSearch(search.value, rule));
            modal.querySelector('#rec-list').innerHTML = list.length ? list.map(r => `
                <div class="absence-overview-row${r.id === editingId ? ' is-editing' : ''}" data-id="${Utils.esc(r.id)}">
                    <div><strong>${Utils.esc(r.title)}</strong><span class="hint">${Lang.format('recurringRuleSummary', { count: Number(r.intervalCount), unit: Utils.esc(unitLabel[r.intervalUnit] || r.intervalUnit), date: Utils.fmtDate(r.nextRunAt), category: Utils.esc(r.category || '-'), prio: Utils.esc(prioLabel[r.prio] || r.prio) })}${r.active ? '' : ' · ' + Lang.t('paused')}</span></div>
                    <div class="row-actions">
                        <button class="btn-ghost btn-icon rec-edit" type="button" data-id="${Utils.esc(r.id)}" title="${Lang.t('edit')}" aria-label="${Lang.t('edit')}">${Icon('pencil', 16)}</button>
                        <button class="btn-ghost btn-icon btn-danger rec-del" type="button" data-id="${Utils.esc(r.id)}" title="${Lang.t('delete')}" aria-label="${Lang.t('delete')}">${Icon('trash-2', 16)}</button>
                    </div>
                </div>`).join('') : `<div class="empty-state compact">${Lang.t(search.value ? 'noMatches' : 'noRecurringTickets')}</div>`;
            UI.limitList(modal.querySelector('#rec-list'), { search, total: rules.length });
            modal.querySelectorAll('.rec-edit').forEach(btn => btn.onclick = () => startEdit(rules.find(rule => rule.id === btn.dataset.id)));
            modal.querySelectorAll('.rec-del').forEach(btn => btn.onclick = () => UI.confirm(Lang.t('confirmDeleteRecurring'), async () => {
                if (!(await Store.deleteRecurringRule(btn.dataset.id))) return UI.toast(Lang.t('saveFailed'));
                if (editingId === btn.dataset.id) resetForm();
                await render();
            }));
            if (window.lucide) lucide.createIcons();
        };
        search.oninput = () => render();
        cancelBtn.onclick = resetForm;
        addBtn.onclick = async () => {
            const title = modal.querySelector('#rec-title').value.trim();
            if (!title) return UI.toast(Lang.t('enterASubject'));
            let nextRunMs;
            try { nextRunMs = picker.getValue() || Date.now(); } catch (error) { return UI.toast(error.message); }
            const data = {
                title,
                desc: modal.querySelector('#rec-desc').value.trim(),
                category: modal.querySelector('#rec-cat').value,
                prio: modal.querySelector('#rec-prio').value,
                intervalUnit: modal.querySelector('#rec-interval').value,
                intervalCount: Math.min(365, Math.max(1, parseInt(modal.querySelector('#rec-count').value, 10) || 1)),
                nextRunAt: new Date(nextRunMs).toISOString()
            };
            const ok = editingId ? await Store.updateRecurringRule(editingId, data) : await Store.createRecurringRule(data);
            if (!ok) return UI.toast(Lang.t('saveFailed'));
            UI.toast(Lang.t(editingId ? 'recurringSaved' : 'recurringCreated'));
            resetForm();
            await render();
        };
        await render();
    }
});
