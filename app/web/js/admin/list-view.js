/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Listenansicht und Archiv
import { q, qa, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { getStatusColorClass, getPrioValue, compareTicketUrgency } from '../ticket-helpers.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Listenansicht: Tabelle mit sortierbaren Spalten, Filtern, gespeicherten Ansichten
    // und Mehrfachauswahl für Sammelaktionen -- für Admins mit vielen offenen Tickets,
    // wo ein Kanban-Board nicht mehr überschaubar ist.
    listViewState: { sortKey: 'prio', sortDir: 'desc', selected: new Set(), expandedIncidents: new Set() },

    openListView: async () => {
        const container = q('#list-view');
        if (!container.dataset.built) {
            container.dataset.built = '1';
            container.innerHTML = `
                <div class="list-view-toolbar">
                    <input type="search" id="lv-search" class="section-search" placeholder="${Lang.t('search')}">
                    <select id="lv-status"><option value="">${Lang.t('allStatuses')}</option></select>
                    <select id="lv-prio"><option value="">${Lang.t('allPriorities')}</option><option value="Niedrig">${Lang.t('low')}</option><option value="Normal">${Lang.t('normal')}</option><option value="Hoch">${Lang.t('high')}</option><option value="Kritisch">${Lang.t('critical')}</option></select>
                    <select id="lv-category"><option value="">${Lang.t('allCategories')}</option></select>
                    <select id="lv-team"><option value="">${Lang.t('allTeams')}</option></select>
                    <details class="lv-more">
                        <summary class="btn-secondary btn-sm">${Icon('sliders-horizontal', 15)}${Lang.t('filtersAndViews')}</summary>
                        <div class="lv-more-body">
                            <label class="check-row compact"><input type="checkbox" id="lv-mine">${Lang.t('onlyMine')}</label>
                            <label class="check-row compact" data-module="sla"><input type="checkbox" id="lv-sla-risk">${Lang.t('slaAtRisk')}</label>
                            <select id="lv-saved-views"><option value="">${Lang.t('savedViewPlaceholder')}</option></select>
                            <button id="lv-save-view" class="btn-secondary btn-sm">${Icon('bookmark-plus', 15)}${Lang.t('saveView')}</button>
                            <button id="lv-delete-view" class="btn-ghost btn-icon btn-danger btn-sm" title="${Lang.t('deleteSelectedView')}" aria-label="${Lang.t('deleteSelectedView')}">${Icon('trash-2', 15)}</button>
                        </div>
                    </details>
                </div>
                <div id="lv-bulk-bar" class="list-view-bulk-bar" hidden>
                    <span id="lv-selected-count"></span>
                    <select id="lv-bulk-status">
                        <option value="">${Lang.t('setStatusPlaceholder')}</option>
                        <option value="Neu">${Lang.t('statusNew')}</option>
                        <option value="In Bearbeitung">${Lang.t('statusDoing')}</option>
                        <option value="Geschlossen">${Lang.t('statusClosed')}</option>
                    </select>
                    <button id="lv-bulk-apply-status" class="btn-secondary btn-sm">${Lang.t('apply')}</button>
                    <button id="lv-bulk-archive" class="btn-secondary btn-sm">${Icon('archive', 15)}${Lang.t('archiveAction')}</button>
                </div>
                <div class="list-view-table-wrap">
                    <table class="list-view-table">
                        <thead><tr>
                            <th><input type="checkbox" id="lv-select-all"></th>
                            <th data-sort="ticketNumber">${Lang.t('colTicketNo')}</th>
                            <th data-sort="title">${Lang.t('colTitle')}</th>
                            <th data-sort="status">${Lang.t('status')}</th>
                            <th data-sort="prio">${Lang.t('prio')}</th>
                            <th data-sort="category">${Lang.t('category')}</th>
                            <th data-sort="owner">${Lang.t('colResponsible')}</th>
                            <th data-sort="createdAt">${Lang.t('colCreated')}</th>
                            <th data-sort="sla" data-module="sla">${Lang.t('colDeadline')}</th>
                        </tr></thead>
                        <tbody id="lv-body"></tbody>
                    </table>
                </div>`;

            ['lv-search'].forEach(id => q('#' + id).oninput = Utils.debounce(() => AdminBoard.renderListView()));
            ['lv-status', 'lv-prio', 'lv-category', 'lv-team'].forEach(id => q('#' + id).onchange = () => AdminBoard.renderListView());
            ['lv-mine', 'lv-sla-risk'].forEach(id => q('#' + id).onchange = () => AdminBoard.renderListView());
            q('#lv-select-all').onchange = (e) => {
                qa('#lv-body input[type="checkbox"]').forEach(cb => { cb.checked = e.target.checked; });
                const ids = qa('#lv-body input[type="checkbox"]').map(cb => cb.dataset.id);
                AdminBoard.listViewState.selected = e.target.checked ? new Set(ids) : new Set();
                AdminBoard.updateListViewBulkBar();
            };
            qa('.list-view-table th[data-sort]').forEach(th => {
                th.onclick = () => {
                    const key = th.dataset.sort;
                    if (AdminBoard.listViewState.sortKey === key) {
                        AdminBoard.listViewState.sortDir = AdminBoard.listViewState.sortDir === 'asc' ? 'desc' : 'asc';
                    } else {
                        AdminBoard.listViewState.sortKey = key;
                        AdminBoard.listViewState.sortDir = key === 'prio' ? 'desc' : 'asc';
                    }
                    AdminBoard.renderListView();
                };
            });
            q('#lv-saved-views').onchange = async (e) => {
                if (!e.target.value) return;
                const views = await Store.getListViews();
                const view = views.find(v => v.id === e.target.value);
                if (!view) return;
                q('#lv-search').value = view.filters.search || '';
                q('#lv-status').value = view.filters.status || '';
                q('#lv-prio').value = view.filters.prio || '';
                q('#lv-category').value = view.filters.category || '';
                q('#lv-team').value = view.filters.team || '';
                q('#lv-mine').checked = !!view.filters.mine;
                q('#lv-sla-risk').checked = !!view.filters.slaRisk;
                AdminBoard.renderListView();
            };
            q('#lv-save-view').onclick = async () => {
                const name = await UI.promptText({
                    title: Lang.t('saveView'),
                    label: Lang.t('viewName'),
                    placeholder: Lang.t('viewNamePlaceholderExample'),
                    saveLabel: Lang.t('saveView')
                });
                if (!name || !name.trim()) return;
                const ok = await Store.createListView(name.trim(), {
                    search: q('#lv-search').value,
                    status: q('#lv-status').value,
                    prio: q('#lv-prio').value,
                    category: q('#lv-category').value,
                    team: q('#lv-team').value,
                    mine: q('#lv-mine').checked,
                    slaRisk: q('#lv-sla-risk').checked
                });
                UI.toast(ok ? Lang.t('viewSavedToast') : Lang.t('viewSaveFailedToast'));
                await AdminBoard.populateListViewFilters();
            };
            q('#lv-delete-view').onclick = async () => {
                const id = q('#lv-saved-views').value;
                if (!id) return UI.toast(Lang.t('selectSavedViewFirst'));
                UI.confirm(Lang.t('confirmDeleteSavedView'), async () => {
                    const ok = await Store.deleteListView(id);
                    UI.toast(ok ? Lang.t('viewDeletedToast') : Lang.t('deleteFailedToast'));
                    await AdminBoard.populateListViewFilters();
                });
            };
            q('#lv-bulk-apply-status').onclick = async () => {
                const status = q('#lv-bulk-status').value;
                if (!status || !AdminBoard.listViewState.selected.size) return;
                const tickets = await Store.getTickets();
                let changed = 0;
                tickets.forEach(t => {
                    if (AdminBoard.listViewState.selected.has(t.id) && t.status !== status && !t.archived) {
                        t.status = status;
                        changed++;
                    }
                });
                await Store.saveTickets(tickets);
                await Store.addGlobalLog('Sammelaktion: Status geändert', `${changed} Ticket(s) auf "${status}" gesetzt`);
                UI.toast(Lang.format('ticketsUpdatedCount', { count: changed }));
                AdminBoard.listViewState.selected = new Set();
                await AdminBoard.renderListView();
            };
            q('#lv-bulk-archive').onclick = async () => {
                if (!AdminBoard.listViewState.selected.size) return;
                UI.confirm(Lang.format('confirmArchiveSelectedTickets', { count: AdminBoard.listViewState.selected.size }), async () => {
                    const tickets = await Store.getTickets();
                    let changed = 0;
                    tickets.forEach(t => {
                        if (AdminBoard.listViewState.selected.has(t.id) && t.status === 'Geschlossen' && !t.archived) {
                            t.archived = true;
                            t.archivedAt = Utils.nowISO();
                            changed++;
                        }
                    });
                    await Store.saveTickets(tickets);
                    await Store.addGlobalLog('Sammelaktion: Archiviert', `${changed} Ticket(s) archiviert`);
                    UI.toast(changed ? Lang.format('ticketsArchivedCount', { count: changed }) : Lang.t('onlyClosedTicketsCanBeArchived'));
                    AdminBoard.listViewState.selected = new Set();
                    await AdminBoard.renderListView();
                });
            };
        }
        await AdminBoard.populateListViewFilters();
        await AdminBoard.renderListView();
    },

    populateListViewFilters: async () => {
        const settings = await Store.getSettings();
        const groups = await Store.getGroups();
        const views = (await Store.getListViews());
        const actor = await Store.currentUser();
        const statusSel = q('#lv-status');
        const curStatus = statusSel.value;
        statusSel.innerHTML = `<option value="">${Lang.t('allStatuses')}</option>` + ['Neu', 'In Bearbeitung', 'Warten auf Benutzer', 'Warten auf externen Dienstleister', 'Warten auf interne Rückmeldung', 'Geschlossen'].map(s => `<option value="${Utils.esc(s)}" ${s === curStatus ? 'selected' : ''}>${Utils.esc(Lang.status(s))}</option>`).join('');
        const catSel = q('#lv-category');
        const curCat = catSel.value;
        catSel.innerHTML = `<option value="">${Lang.t('allCategories')}</option>` + (settings.categories || []).map(c => `<option ${c === curCat ? 'selected' : ''}>${Utils.esc(c)}</option>`).join('');
        const teamSel = q('#lv-team');
        const curTeam = teamSel.value;
        teamSel.innerHTML = `<option value="">${Lang.t('allTeams')}</option>` + groups.map(g => `<option value="${Utils.esc(g.id)}" ${g.id === curTeam ? 'selected' : ''}>${Utils.esc(g.label || g.name)}</option>`).join('');
        const viewsSel = q('#lv-saved-views');
        viewsSel.innerHTML = `<option value="">${Lang.t('savedViewPlaceholder')}</option>` + views.filter(v => v.ownerUserId === actor?.id || v.isShared).map(v => `<option value="${Utils.esc(v.id)}">${Utils.esc(v.name)}${v.isShared ? ` (${Lang.t('shared')})` : ''}</option>`).join('');
    },

    updateListViewBulkBar: () => {
        const bar = q('#lv-bulk-bar');
        const count = AdminBoard.listViewState.selected.size;
        bar.hidden = count === 0;
        q('#lv-selected-count').textContent = Lang.format('selectedCount', { count });
    },

    renderListView: async () => {
        const [tickets, users, groups, settings, actor] = await Promise.all([
            Store.getTickets(), Store.getUsers(), Store.getGroups(), Store.getSettings(), Store.currentUser()
        ]);
        const nameFor = (username) => {
            if (!username) return '-';
            const u = users.find(x => x.username === username);
            return u ? (u.name || u.username) : username;
        };
        const search = q('#lv-search').value;
        const statusFilter = q('#lv-status').value;
        const prioFilter = q('#lv-prio').value;
        const catFilter = q('#lv-category').value;
        const teamFilter = q('#lv-team').value;
        const mineOnly = q('#lv-mine').checked;
        const slaRiskOnly = Store.modules.sla !== false && q('#lv-sla-risk').checked;

        let visible = tickets.filter(t => !t.archived);
        visible = await Store.filterTickets(visible, search);
        if (statusFilter) visible = visible.filter(t => t.status === statusFilter);
        if (prioFilter) visible = visible.filter(t => t.prio === prioFilter);
        if (catFilter) visible = visible.filter(t => (Array.isArray(t.category) ? t.category : [t.category]).includes(catFilter));
        if (teamFilter) {
            // Ein Team umfasst auch seine Untergruppen.
            const teamIds = new Set([teamFilter, ...(groups.find(g => g.id === teamFilter)?.descendantIds || [])]);
            visible = visible.filter(t => teamIds.has(t.team));
        }
        if (mineOnly) visible = visible.filter(t => t.owner === actor?.username || (t.assignees || []).includes(actor?.username));
        if (slaRiskOnly) visible = visible.filter(t => { const c = Store.formatSlaCountdown(t, settings); return c && (c.tone === 'warning' || c.tone === 'danger'); });

        const { sortKey, sortDir } = AdminBoard.listViewState;
        const deadlines = new Map(visible.map(t => [t.id, Store.ticketSlaDueAt(t, settings)]));
        const urgency = (a, b) => compareTicketUrgency(a, b, t => deadlines.get(t.id));
        const sortValue = (t) => {
            if (sortKey === 'prio') return getPrioValue(t.prio);
            if (sortKey === 'category') return (Array.isArray(t.category) ? t.category[0] : t.category) || '';
            if (sortKey === 'owner') return nameFor(t.owner);
            if (sortKey === 'sla') { const d = deadlines.get(t.id); return d ?? Infinity; }
            if (sortKey === 'createdAt') return new Date(t.createdAt).getTime();
            return t[sortKey] || '';
        };
        visible.sort((a, b) => {
            const va = sortValue(a), vb = sortValue(b);
            const cmp = va === vb ? 0 : typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
            return (sortDir === 'asc' ? cmp : -cmp) || urgency(a, b);
        });

        qa('.list-view-table th[data-sort]').forEach(th => {
            th.classList.toggle('sorted-asc', th.dataset.sort === sortKey && sortDir === 'asc');
            th.classList.toggle('sorted-desc', th.dataset.sort === sortKey && sortDir === 'desc');
        });

        const validIds = new Set(visible.map(t => t.id));
        AdminBoard.listViewState.selected.forEach(id => { if (!validIds.has(id)) AdminBoard.listViewState.selected.delete(id); });

        // Tickets einer sichtbaren Grossstoerung stehen nicht mehr einzeln in der Liste, sondern als
        // aufklappbare Unterpunkte unter der Stoerung. Ist die Stoerung selbst ausgefiltert, bleiben
        // ihre Tickets normal sichtbar -- es verschwindet nichts.
        const incidentIds = new Set(visible.filter(t => t.isMajorIncident).map(t => t.id));
        const childrenOf = new Map();
        visible.forEach(t => {
            if (!t.linkedIncidentId || !incidentIds.has(t.linkedIncidentId) || t.id === t.linkedIncidentId) return;
            if (!childrenOf.has(t.linkedIncidentId)) childrenOf.set(t.linkedIncidentId, []);
            childrenOf.get(t.linkedIncidentId).push(t);
        });
        const expanded = AdminBoard.listViewState.expandedIncidents;
        expanded.forEach(id => { if (!childrenOf.has(id)) expanded.delete(id); });
        const rowHtml = (t, { parentId = null } = {}) => {
            const team = t.team ? groups.find(g => g.id === t.team) : null;
            const countdown = Store.formatSlaCountdown(t, settings);
            const checked = AdminBoard.listViewState.selected.has(t.id) ? 'checked' : '';
            const pendingApproval = (t.approvals || []).some(a => a.status === 'pending');
            const children = childrenOf.get(t.id) || [];
            const isOpen = expanded.has(t.id);
            const toggle = children.length
                ? `<button type="button" class="btn-ghost btn-icon btn-xs lv-expand" data-expand="${Utils.esc(t.id)}" aria-expanded="${isOpen}" title="${Utils.esc(Lang.format(isOpen ? 'lvHideIncidentTickets' : 'lvShowIncidentTickets', { count: children.length }))}" aria-label="${Utils.esc(Lang.format(isOpen ? 'lvHideIncidentTickets' : 'lvShowIncidentTickets', { count: children.length }))}">${Icon('chevron-right', 14)}</button>`
                : '';
            return `<tr data-id="${Utils.esc(t.id)}" data-ctx="ticket" class="lv-row${children.length ? ' lv-incident-row' : ''}${parentId ? ' lv-child-row' : ''}"${parentId ? ` data-parent="${Utils.esc(parentId)}"${expanded.has(parentId) ? '' : ' hidden'}` : ''}>
                <td><input type="checkbox" data-id="${Utils.esc(t.id)}" ${checked}></td>
                <td>${Utils.esc(t.ticketNumber || t.id)}</td>
                <td class="lv-title" title="${Utils.esc(t.title)}">${toggle}${parentId ? `<span class="lv-child-marker" aria-hidden="true">${Icon('corner-down-right', 12)}</span>` : ''}${t.isMajorIncident ? `<span class="t-incident-badge lv-incident-icon" title="${Lang.t('majorIncident')}">${Icon('siren', 12)}</span> ` : ''}${Utils.esc(t.title)}${children.length ? ` <span class="badge lv-incident-count" title="${Utils.esc(Lang.format('lvIncidentTicketCount', { count: children.length }))}">${children.length}</span>` : ''}</td>
                <td>${pendingApproval ? `<span class="approval-badge" title="${Lang.t('awaitingApproval')}">${Icon('hourglass', 12)}${Lang.t('approvals')}</span>` : `<span class="status-badge">${Utils.esc(Lang.status(t.status))}</span>`}${t.status === 'Geschlossen' && !t.archived ? `<button type="button" class="btn-ghost btn-icon btn-xs lv-archive-btn" data-archive="${Utils.esc(t.id)}" title="${Utils.esc(Lang.t('moveToArchive'))}" aria-label="${Utils.esc(Lang.t('moveToArchive'))}: ${Utils.esc(t.ticketNumber || t.id)}">${Icon('archive', 13)}</button>` : ''}</td>
                <td><span class="t-tag prio-${t.prio}">${Utils.esc(Lang.prio(t.prio))}</span></td>
                <td>${Utils.esc((Array.isArray(t.category) ? t.category : [t.category]).filter(Boolean).join(', ') || '-')}${team ? ` <span class="t-team">${Icon('route', 10)}${Utils.esc(team.name)}</span>` : ''}</td>
                <td>${Utils.esc(nameFor(t.owner))}</td>
                <td>${Utils.esc(Utils.fmtDate(t.createdAt))}</td>
                <td data-module="sla">${countdown ? `<span class="sla-mini-badge sla-badge-${Utils.esc(countdown.tone)}" title="${Lang.t('deadline')}: ${Utils.esc(countdown.dueDateLabel)}">${Utils.esc(countdown.dueDateLabel)} · ${Utils.esc(countdown.label)}</span>` : '-'}</td>
            </tr>${children.map(child => rowHtml(child, { parentId: t.id })).join('')}`;
        };
        const topLevel = visible.filter(t => !(t.linkedIncidentId && incidentIds.has(t.linkedIncidentId) && t.id !== t.linkedIncidentId));
        const body = q('#lv-body');
        body.innerHTML = topLevel.length ? topLevel.map(t => rowHtml(t)).join('') : `<tr><td colspan="9"><div class="empty-state">${Lang.t('noTickets')}</div></td></tr>`;
        qa('#lv-body .lv-expand').forEach(btn => btn.addEventListener('click', event => {
            event.stopPropagation();
            const id = btn.dataset.expand;
            const open = !expanded.has(id);
            if (open) expanded.add(id); else expanded.delete(id);
            qa(`#lv-body tr[data-parent="${CSS.escape(id)}"]`).forEach(row => { row.hidden = !open; });
            const count = (childrenOf.get(id) || []).length;
            const label = Lang.format(open ? 'lvHideIncidentTickets' : 'lvShowIncidentTickets', { count });
            btn.setAttribute('aria-expanded', String(open));
            btn.title = label;
            btn.setAttribute('aria-label', label);
        }));
        AdminBoard.syncTimerBadges();
        qa('#lv-body .lv-archive-btn').forEach(btn => btn.addEventListener('click', event => {
            event.stopPropagation();
            AdminBoard.archiveTicketById(btn.dataset.archive);
        }));

        qa('#lv-body tr.lv-row').forEach(row => {
            row.querySelector('td:not(:first-child)').parentElement.onclick = null;
            row.querySelectorAll('td:not(:first-child)').forEach(td => {
                td.onclick = () => AdminBoard.openModal(row.dataset.id);
                td.style.cursor = 'pointer';
            });
            const cb = row.querySelector('input[type="checkbox"]');
            cb.onclick = (e) => e.stopPropagation();
            cb.onchange = () => {
                if (cb.checked) AdminBoard.listViewState.selected.add(cb.dataset.id);
                else AdminBoard.listViewState.selected.delete(cb.dataset.id);
                AdminBoard.updateListViewBulkBar();
            };
        });
        q('#lv-select-all').checked = visible.length > 0 && visible.every(t => AdminBoard.listViewState.selected.has(t.id));
        AdminBoard.updateListViewBulkBar();
        if (window.lucide) lucide.createIcons();
    },

    // ... existing openApproveModal ...
    // Archiv: Filter und Suche laufen auf dem Server, angezeigt wird seitenweise ("Weitere laden").
    archiveRequest: 0,
    renderArchive: async () => {
        const list = q('#archive-list');
        if (!list) return;
        const request = ++AdminBoard.archiveRequest;
        const query = (q('#archive-search')?.value || '').trim();
        const filterBox = q('#archive-filters');
        if (filterBox && !q('#archive-filter-author')) {
            filterBox.innerHTML = `
                <select id="archive-filter-author" aria-label="${Utils.esc(Lang.t('archiveFilterUser'))}"></select>
                <span class="archive-filter-label">${Lang.t('archiveFrom')}</span>
                ${UI.dateFieldMarkup('archive-from', '', 'archive-from-dtp')}
                <span class="archive-filter-label">${Lang.t('archiveUntil')}</span>
                ${UI.dateFieldMarkup('archive-until', '', 'archive-until-dtp')}`;
            UI.bindDateField('archive-from', { onChange: () => AdminBoard.renderArchive() });
            UI.bindDateField('archive-until', { onChange: () => AdminBoard.renderArchive() });
            q('#archive-from').addEventListener('change', () => AdminBoard.renderArchive());
            q('#archive-until').addEventListener('change', () => AdminBoard.renderArchive());
            q('#archive-filter-author').onchange = () => AdminBoard.renderArchive();
        }
        const users = await Store.getUsers();
        if (request !== AdminBoard.archiveRequest) return;
        const nameOf = username => users.find(user => user.username === username)?.name || username || '-';
        const authorSel = q('#archive-filter-author');
        if (authorSel) {
            const current = authorSel.value;
            authorSel.innerHTML = `<option value="">${Utils.esc(Lang.t('allUsers'))}</option>` + [...users]
                .sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username))
                .map(user => `<option value="${Utils.esc(user.username)}">${Utils.esc(user.name || user.username)}</option>`).join('');
            authorSel.value = current;
        }
        const instant = (value, time) => {
            const ms = Utils.parseGermanDateTime(value?.trim() || '', time);
            return ms ? new Date(ms).toISOString() : '';
        };
        const params = {
            limit: 100,
            author: authorSel?.value,
            from: instant(q('#archive-from')?.value, '00:00'),
            until: instant(q('#archive-until')?.value, '23:59'),
            q: query.length > 1 ? query.slice(0, 200) : ''
        };

        list.innerHTML = `
            <div class="table-head archive-grid">
                <div></div><div>${Lang.t('colTitle')}</div><div>${Lang.t('status')}</div><div>${Lang.t('archiveCreated')}</div><div>${Lang.t('archiveArchived')}</div><div>${Lang.t('user')}</div>
            </div>`;
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'btn-secondary archive-more';
        more.textContent = Lang.t('loadMore');
        let shown = 0;
        const loadPage = async cursor => {
            more.disabled = true;
            let page;
            // Eine Suche kann Seiten ohne Treffer liefern -- dann gleich weitersuchen.
            do {
                page = await Store.getTicketPage({ ...params, cursor }, { archived: true });
                if (request !== AdminBoard.archiveRequest) return;
                cursor = page?.nextCursor;
            } while (page && !page.tickets.length && cursor);
            if (!page) {
                more.disabled = false;
                if (!shown) list.innerHTML = `<div class="empty-state">${Lang.t('archiveLoadFailed')}</div>`;
                return UI.toast(Lang.t('archiveLoadFailed'));
            }
            shown += page.tickets.length;
            more.remove();
            page.tickets.forEach(ticket => list.appendChild(row(ticket)));
            if (!shown) list.innerHTML = `<div class="empty-state">${Lang.t(query ? 'archiveNoHits' : 'archiveEmpty')}</div>`;
            if (!cursor) return;
            more.disabled = false;
            more.onclick = () => loadPage(cursor);
            list.appendChild(more);
        };
        const row = t => {
            const el = document.createElement('div');
            el.className = 'table-row archive-grid archive-ticket-row';
            const cats = (t.category.length ? t.category : ['-']).map(c => `<span class="t-category">${Utils.esc(c)}</span>`).join('');
            el.innerHTML = `
                <span class="status-dot ${getStatusColorClass(t.status)}"></span>
                <div class="ticket-row-main">
                    <div class="row-title" title="${Utils.esc(t.title)}">${Utils.esc(t.ticketNumber || t.id)} · ${Utils.esc(t.title)}</div>
                    <div class="ticket-row-cats">${cats}</div>
                </div>
                <div><span class="status-badge">${Utils.esc(Lang.status(t.status))}</span></div>
                <div class="date">${Utils.fmtDate(t.createdAt)}</div>
                <div class="date">${t.archivedAt ? Utils.fmtDate(t.archivedAt) : '-'}</div>
                <div class="row-sub">${Utils.esc(nameOf(t.author))}</div>`;
            el.onclick = () => AdminBoard.openModal(t.id);
            return el;
        };
        await loadPage(null);
    }
});
