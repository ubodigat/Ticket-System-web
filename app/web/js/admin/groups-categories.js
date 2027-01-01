/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gruppen und Kategorien
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { CategoryFaq } from '../category-faq.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // category: Kategorie-Objekt aus Store.getCategories() (oder null für "Neu"). Die alte
    // "Admins dieser Kategorie"-Zuordnung gibt es im Backend nicht (nur auto_assign_group_id
    // für eine ganze Gruppe) und wurde entfernt, statt etwas Ungespeichertes vorzutäuschen.
    openEditCategoryModal: async (category, { onSaved = null } = {}) => {
        const modal = AdminBoard.genericModal();
        const title = modal.querySelector('h3');
        const content = modal.querySelector('.modal-body');
        const confirmBtn = modal.querySelector('.btn-primary');

        const groups = await Store.getGroups();
        const actor = await Store.currentUser();
        title.textContent = category ? Lang.t('editCategory') : Lang.t('newCategory');
        content.innerHTML = `
            <div class="field">
                <label for="g-input">${Lang.t('name')}</label>
                <input type="text" id="g-input" maxlength="128" value="${Utils.esc(category?.name || '')}" placeholder="${Lang.t('egTechnik')}">
            </div>
            <div class="field">
                <div class="label-row"><label>${Lang.t('autoAssignToGroup')}</label>
                    ${actor?.role === 'superadmin' ? `<button type="button" class="btn-ghost btn-icon btn-xs" id="cat-goto-groups" title="${Utils.esc(Lang.t('manageGroupsLink'))}" aria-label="${Utils.esc(Lang.t('manageGroupsLink'))}">${Icon('users-round', 14)}</button>` : ''}</div>
                <div id="cat-auto-group"></div>
            </div>
            <label class="check-row"><input type="checkbox" id="cat-show-portal"${category?.showInPortal === false ? '' : ' checked'}><span class="check-text"><strong>${Lang.t('showInServiceBar')}</strong><span>${Lang.t('showInServiceBarHint')}</span></span></label>
            ${category ? `<div class="setting-row cat-faq-row"><span class="hint">${Utils.esc(Lang.format((category.faq?.items?.length || 0) === 1 ? 'faqTipCountOne' : 'faqTipCount', { count: category.faq?.items?.length || 0 }))}</span>
                <button type="button" class="btn-secondary btn-sm" id="cat-edit-faq">${Icon('lightbulb', 15)}${Lang.t('faqEdit')}</button></div>` : ''}
            <div class="field field-wide">
                <label>${Lang.t('customFieldsForCategory')}</label>
                <p class="hint">${Lang.t('customFieldsHint')}</p>
                <div id="cat-custom-fields" class="custom-fields-editor"></div>
                <button type="button" class="btn-secondary btn-sm" id="cat-add-field">${Icon('plus', 15)}${Lang.t('addField')}</button>
            </div>
        `;
        const autoGroupPicker = UI.createMultiSelect(q('#cat-auto-group'), groups.map(g => ({ value: g.id, label: g.label || g.name })), category?.autoAssignGroupId || '', null, { single: true, emptyLabel: Lang.t('none') });
        q('#cat-goto-groups')?.addEventListener('click', () => { modal.classList.remove('open'); AdminBoard.openUserManager('groups'); });
        q('#cat-edit-faq')?.addEventListener('click', () => { modal.classList.remove('open'); CategoryFaq.edit(category, { onSaved: () => (onSaved ? onSaved() : AdminBoard.renderCategorySettings()) }); });

        const existingFields = category?.customFields ? category.customFields.slice() : [];
        const fieldsContainer = q('#cat-custom-fields');
        // Aktuelle Eingaben aus dem DOM zurück ins Array schreiben, bevor neu gerendert wird --
        // sonst gehen Änderungen beim Hinzufügen/Entfernen eines anderen Feldes verloren.
        const syncFieldsFromDOM = () => {
            fieldsContainer.querySelectorAll('.custom-field-row').forEach(row => {
                const idx = Number(row.dataset.index);
                if (!existingFields[idx]) return;
                existingFields[idx].label = row.querySelector('.cf-label').value;
                existingFields[idx].type = row.querySelector('.cf-type').value;
                existingFields[idx].required = row.querySelector('.cf-required').checked;
                existingFields[idx].options = [...row.querySelectorAll('.cf-option-input')].map(i => i.value);
            });
        };
        const renderOptionsList = (row, f, i) => {
            const list = row.querySelector('.cf-options-list');
            list.innerHTML = (f.options || []).map((opt, oi) => `
                <div class="cf-option-row" data-opt-index="${oi}">
                    <input type="text" class="cf-option-input" placeholder="${Lang.t('optionPlaceholder')}" value="${Utils.esc(opt)}">
                    <button type="button" class="btn-ghost btn-icon btn-xs btn-danger cf-option-remove" title="${Lang.t('removeOption')}" aria-label="${Lang.t('removeOption')}">${Icon('x', 13)}</button>
                </div>`).join('') || `<div class="hint">${Lang.t('noOptionsYet')}</div>`;
            list.querySelectorAll('.cf-option-input').forEach((input, oi) => {
                input.oninput = () => { f.options[oi] = input.value; };
            });
            list.querySelectorAll('.cf-option-remove').forEach((btn, oi) => {
                btn.onclick = () => { f.options.splice(oi, 1); renderOptionsList(row, f, i); };
            });
        };
        const renderFieldRows = () => {
            fieldsContainer.innerHTML = existingFields.length ? existingFields.map((f, i) => `
                <div class="custom-field-row" data-index="${i}">
                    <div class="custom-field-row-main">
                        <input type="text" class="cf-label" placeholder="${Lang.t('fieldNamePlaceholder')}" value="${Utils.esc(f.label || '')}">
                        <select class="cf-type">
                            <option value="text" ${f.type === 'text' ? 'selected' : ''}>${Lang.t('fieldTypeText')}</option>
                            <option value="number" ${f.type === 'number' ? 'selected' : ''}>${Lang.t('fieldTypeNumber')}</option>
                            <option value="select" ${f.type === 'select' ? 'selected' : ''}>${Lang.t('fieldTypeSelect')}</option>
                        </select>
                        <label class="check-row compact"><input type="checkbox" class="cf-required" ${f.required ? 'checked' : ''}>${Lang.t('required')}</label>
                        <button type="button" class="btn-ghost btn-icon btn-xs btn-danger cf-remove" title="${Lang.t('removeField')}" aria-label="${Lang.t('removeField')}">${Icon('x', 14)}</button>
                    </div>
                    <div class="cf-options-editor" ${f.type === 'select' ? '' : 'hidden'}>
                        <div class="cf-options-list"></div>
                        <button type="button" class="btn-ghost btn-sm cf-add-option">${Icon('plus', 13)}${Lang.t('addOption')}</button>
                    </div>
                </div>`).join('') : `<div class="empty-state compact">${Lang.t('noCustomFieldsDefined')}</div>`;
            fieldsContainer.querySelectorAll('.custom-field-row').forEach(row => {
                const i = Number(row.dataset.index);
                const f = existingFields[i];
                renderOptionsList(row, f, i);
                row.querySelector('.cf-type').onchange = (e) => {
                    row.querySelector('.cf-options-editor').hidden = e.target.value !== 'select';
                };
                row.querySelector('.cf-add-option').onclick = () => {
                    syncFieldsFromDOM();
                    f.options = [...(f.options || []), ''];
                    renderOptionsList(row, f, i);
                };
            });
            fieldsContainer.querySelectorAll('.cf-remove').forEach(btn => {
                btn.onclick = () => {
                    syncFieldsFromDOM();
                    const idx = Number(btn.closest('.custom-field-row').dataset.index);
                    existingFields.splice(idx, 1);
                    renderFieldRows();
                };
            });
            if (window.lucide) lucide.createIcons();
        };
        renderFieldRows();
        q('#cat-add-field').onclick = () => {
            syncFieldsFromDOM();
            existingFields.push({ id: Utils.uid(), label: '', type: 'text', required: false, options: [] });
            renderFieldRows();
        };

        confirmBtn.textContent = Lang.t('save');
        modal.classList.add('open');
        confirmBtn.onclick = async () => {
            const val = q('#g-input').value.trim();
            if (!val) return;

            const collectedFields = Array.from(fieldsContainer.querySelectorAll('.custom-field-row')).map(row => ({
                id: existingFields[Number(row.dataset.index)]?.id || Utils.uid(),
                label: row.querySelector('.cf-label').value.trim(),
                type: row.querySelector('.cf-type').value,
                required: row.querySelector('.cf-required').checked,
                options: row.querySelector('.cf-type').value === 'select' ? [...row.querySelectorAll('.cf-option-input')].map(i => i.value.trim()).filter(Boolean) : []
            })).filter(f => f.label);
            const autoAssignGroupId = autoGroupPicker.getValue() || null;
            const showInPortal = q('#cat-show-portal').checked;

            const ok = category
                ? await Store.updateCategory(category.id, { name: val, autoAssignGroupId, customFields: collectedFields, showInPortal })
                : await Store.createCategory({ name: val, autoAssignGroupId, customFields: collectedFields, showInPortal });
            if (!ok) return UI.toast(Lang.t('categorySaveFailed'));

            modal.classList.remove('open');
            if (onSaved) await onSaved(); else await AdminBoard.renderCategorySettings();
            UI.toast(category ? Lang.t('categoryEdited') : Lang.t('categoryCreated'));
        };
    },

    // Systemeinstellungen > Kategorien: Liste mit Suche, Gruppenfilter, Themenleiste je Kategorie,
    // F&A und Querverweis zur Gruppe. groupId filtert auf Kategorien mit automatischer Zuweisung an diese Gruppe.
    categoryFilterGroupId: null,
    renderCategorySettings: async (groupId) => {
        const panel = q('#sys-categories-list');
        if (!panel) return;
        if (groupId !== undefined) AdminBoard.categoryFilterGroupId = groupId;
        const filterGroup = AdminBoard.categoryFilterGroupId;
        const [categories, groups, actor] = await Promise.all([Store.getCategories(), Store.getGroups(), Store.currentUser()]);
        const isSuper = actor?.role === 'superadmin';
        const term = (q('#sys-cat-search')?.value || '').trim().toLocaleLowerCase();
        const groupLabel = id => { const g = groups.find(item => item.id === id); return g ? (g.label || g.name) : ''; };
        const active = categories.filter(c => !c.archived);
        const visible = active.filter(c => (!filterGroup || c.autoAssignGroupId === filterGroup)
            && (!term || `${c.name} ${groupLabel(c.autoAssignGroupId)}`.toLocaleLowerCase().includes(term)));
        const note = q('#sys-cat-filter-note');
        if (note) {
            note.hidden = !filterGroup;
            note.innerHTML = filterGroup ? `${Icon('filter', 14)}<span>${Utils.esc(Lang.format('categoryFilterGroup', { name: groupLabel(filterGroup) || '–' }))}</span>
                <button type="button" class="btn-ghost btn-sm" id="sys-cat-filter-clear">${Icon('x', 14)}${Utils.esc(Lang.t('removeFilter'))}</button>` : '';
            q('#sys-cat-filter-clear')?.addEventListener('click', () => AdminBoard.renderCategorySettings(null));
        }
        panel.innerHTML = visible.length ? visible.map(c => `
            <div class="cat-row" data-id="${Utils.esc(c.id)}">
                <span class="cat-row-icon">${Icon(CategoryFaq.iconFor(c.name), 18)}</span>
                <div class="cat-row-main">
                    <strong>${Utils.esc(c.name)}</strong>
                    <span class="cat-row-meta">
                        <span>${Icon('users-round', 12)}${Utils.esc(groupLabel(c.autoAssignGroupId) || Lang.t('noAutoAssignment'))}</span>
                        <span>${Icon('list', 12)}${Utils.esc(Lang.format('customFieldCount', { count: c.customFields.length }))}</span>
                        <span>${Icon('lightbulb', 12)}${Utils.esc(Lang.format(c.faq.items.length === 1 ? 'faqTipCountOne' : 'faqTipCount', { count: c.faq.items.length }))}</span>
                    </span>
                </div>
                <label class="cat-row-switch" title="${Utils.esc(Lang.t('showInServiceBar'))}"><input type="checkbox" data-portal${c.showInPortal ? ' checked' : ''}><span class="module-switch" aria-hidden="true"></span><span class="cat-row-switch-label">${Utils.esc(Lang.t('serviceBarShort'))}</span></label>
                <div class="cat-row-actions">
                    ${isSuper && c.autoAssignGroupId ? `<button type="button" class="btn-ghost btn-icon btn-sm" data-group title="${Utils.esc(Lang.t('manageGroupsLink'))}" aria-label="${Utils.esc(Lang.t('manageGroupsLink'))}">${Icon('users-round', 16)}</button>` : ''}
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-faq title="${Utils.esc(Lang.t('faqEdit'))}" aria-label="${Utils.esc(Lang.t('faqEdit'))}">${Icon('lightbulb', 16)}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-edit title="${Utils.esc(Lang.t('edit'))}" aria-label="${Utils.esc(Lang.t('edit'))}">${Icon('pencil', 16)}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm btn-danger" data-delete title="${Utils.esc(Lang.t('delete'))}" aria-label="${Utils.esc(Lang.t('delete'))}">${Icon('trash-2', 16)}</button>
                </div>
            </div>`).join('') : `<div class="empty-state compact">${Utils.esc(Lang.t(active.length ? 'noCategoriesFound' : 'noCategoriesCreated'))}</div>`;
        panel.querySelectorAll('.cat-row').forEach(row => {
            const category = categories.find(c => c.id === row.dataset.id);
            row.querySelector('[data-portal]').onchange = async event => {
                if (!(await Store.updateCategory(category.id, { showInPortal: event.target.checked }))) {
                    event.target.checked = !event.target.checked;
                    return UI.toast(Lang.t('categorySaveFailed'));
                }
                UI.toast(Lang.format(event.target.checked ? 'categoryShownInBar' : 'categoryHiddenFromBar', { name: category.name }));
            };
            row.querySelector('[data-group]')?.addEventListener('click', async () => {
                const group = groups.find(g => g.id === category.autoAssignGroupId);
                await AdminBoard.openUserManager('groups');
                if (group) AdminBoard.openEditGroupModal(group);
            });
            row.querySelector('[data-faq]').onclick = () => CategoryFaq.edit(category, { onSaved: () => AdminBoard.renderCategorySettings() });
            row.querySelector('[data-edit]').onclick = () => AdminBoard.openEditCategoryModal(category);
            row.querySelector('[data-delete]').onclick = () => UI.confirm(Lang.format('confirmDeleteCategory', { name: category.name }), async () => {
                if (!(await Store.updateCategory(category.id, { archived: true }))) return UI.toast(Lang.t('categoryDeleteFailed'));
                await AdminBoard.renderCategorySettings();
            });
        });
        if (window.lucide) lucide.createIcons();
    },

    openGroupMembers: async (group) => {
        const modal = AdminBoard.openDialog({
            id: 'group-members-modal',
            title: Lang.format('membersOfGroup', { name: group.name }),
            icon: 'users-round',
            size: 'sm',
            headerButtons: [
                { id: 'gm-add', icon: 'user-plus', title: Lang.t('addMember') },
                { id: 'gm-print', icon: 'printer', title: Lang.t('print') }
            ],
            body: `<input type="search" id="gm-search" class="section-search" placeholder="${Lang.t('searchMemberPlaceholder')}">
                   <div id="gm-list" class="mt-3"></div>`
        });
        const render = async () => {
            const groups = await Store.getGroups();
            const current = groups.find(g => g.id === group.id) || group;
            group.members = current.members || [];
            const users = await Store.getUsers();
            const term = modal.querySelector('#gm-search').value.toLowerCase().trim();
            const members = users.filter(u => (group.members || []).includes(u.username) && (!term || Utils.matchesSearch(term, u.name, u.username, u.email)));
            modal.querySelector('#gm-list').innerHTML = members.length ? members.map(u => `
                <div class="absence-overview-row" data-username="${Utils.esc(u.username)}">
                    <div><strong>${Utils.esc(u.name || u.username)}</strong><span class="hint">${Utils.esc(u.username)}${u.email ? ' · ' + Utils.esc(u.email) : ''} · ${Utils.esc(u.role)}</span></div>
                    <button type="button" class="btn-ghost btn-icon btn-xs btn-danger gm-remove" title="${Lang.t('removeFromGroup')}" aria-label="${Lang.t('removeFromGroup')}">${Icon('x', 14)}</button>
                </div>`).join('') : `<div class="empty-state compact">${Lang.t('noMembers')}</div>`;
            modal.querySelectorAll('.gm-remove').forEach(btn => btn.onclick = async () => {
                const username = btn.closest('[data-username]').dataset.username;
                const member = users.find(u => u.username === username);
                if (!member || !(await Store.updateGroupMembers(group.id, { remove: [member.id] }))) return UI.toast(Lang.t('groupMembersSaveFailed'));
                await render();
                AdminBoard.renderUserManager('groups');
            });
            if (window.lucide) lucide.createIcons();
        };
        modal.querySelector('#gm-search').oninput = render;
        modal.querySelector('#gm-add').onclick = async () => {
            const users = await Store.getUsers();
            const candidates = users.filter(u => !(group.members || []).includes(u.username) && !u.accountArchived);
            if (!candidates.length) return UI.toast(Lang.t('allUsersAlreadyMembers'));
            const addModal = AdminBoard.openDialog({
                id: 'group-members-add-modal',
                title: Lang.t('addMembers'),
                icon: 'user-plus',
                size: 'sm',
                body: `<div class="field"><label>${Lang.t('selectPeople')}</label><div id="gma-picker"></div></div>`,
                onSave: async (m) => {
                    const chosen = picker.getValue();
                    if (!chosen.length) return UI.toast(Lang.t('selectAtLeastOnePerson'));
                    if (!(await Store.updateGroupMembers(group.id, { add: chosen }))) return UI.toast(Lang.t('groupMembersSaveFailed'));
                    m.remove();
                    await render();
                    AdminBoard.renderUserManager('groups');
                }
            });
            const picker = UI.createMultiSelect(addModal.querySelector('#gma-picker'), candidates.map(u => ({ value: u.id, label: u.name || u.username })), []);
        };
        modal.querySelector('#gm-print').onclick = async () => {
            const settings = await Store.getSettings();
            const company = settings.companyConfig || {};
            const companyLogo = AdminBoard.companyLogoUrl(settings);
            const actor = await Store.currentUser();
            const users = await Store.getUsers();
            // Gruppe mit vollem Pfad ("IT › Netzwerk") und ihren Untergruppen jeweils als eigener Abschnitt.
            const groups = await Store.getGroups();
            const current = groups.find(g => g.id === group.id) || group;
            const sections = [current, ...groups.filter(g => (current.descendantIds || []).includes(g.id))].map(g => ({
                group: g,
                depth: Math.max(0, (g.depth || 0) - (current.depth || 0)),
                members: users.filter(u => (u.groupIds || []).includes(g.id))
            }));
            const memberCount = new Set(sections.flatMap(section => section.members.map(u => u.id))).size;
            const table = members => members.length
                ? `<table><thead><tr><th>${Lang.t('name')}</th><th>${Lang.t('username')}</th><th>${Lang.t('email')}</th><th>${Lang.t('role')}</th></tr></thead><tbody>
                    ${members.map(u => `<tr><td>${Utils.esc(u.name || '-')}</td><td>${Utils.esc(u.username)}</td><td>${Utils.esc(u.email || '-')}</td><td>${Utils.esc(u.role)}</td></tr>`).join('')}
                    </tbody></table>`
                : `<p class="meta">${Lang.t('noMembers')}</p>`;
            UI.printHTML(`<!DOCTYPE html><html lang="${Lang.current}"><head><meta charset="UTF-8"><title>${Lang.format('membersOfGroup', { name: Utils.esc(current.label || current.name) })}</title>
                <link rel="stylesheet" href="/js/print.css"></head>
                <body><div class="print-head"><div><h1>${Lang.format('companyGroupHeading', { company: Utils.esc(company.name || 'Support Portal'), group: Utils.esc(current.label || current.name) })}</h1>
                <div class="meta">${Lang.format('membersPrintedByOn', { count: memberCount, name: Utils.esc(actor?.name || actor?.username || '-'), date: Utils.esc(Utils.fmtDate(new Date().toISOString())) })}</div></div>
                ${companyLogo ? `<img src="${Utils.esc(companyLogo)}" alt="Logo">` : ''}</div>
                ${sections.map((section, index) => `<section class="print-group print-depth-${Math.min(section.depth, 8)}">
                    ${index || sections.length > 1 ? `<h2>${section.depth ? '↳ ' : ''}${Utils.esc(section.group.label || section.group.name)} <small>(${section.members.length})</small></h2>` : ''}
                    ${table(section.members)}</section>`).join('')}
                </body></html>`);
        };
        await render();
    },

    // Eine Person kann mehreren Gruppen angehoeren -- hier werden nur Mitglieder dieser Gruppe
    // hinzugefuegt oder entfernt, weitere Gruppen der Personen bleiben unveraendert.
    openEditGroupModal: async (group) => {
        const modal = AdminBoard.genericModal();
        modal.style.zIndex = String(Math.max(100, ...[...document.querySelectorAll('.modal-overlay.open')].filter(el => el !== modal).map(el => Number(getComputedStyle(el).zIndex) || 100)) + 1);
        const title = modal.querySelector('h3');
        const content = modal.querySelector('.modal-body');
        const confirmBtn = modal.querySelector('.btn-primary');
        const users = await Store.getUsers();
        const members = group?.members || [];
        // Als uebergeordnete Gruppe nicht waehlbar: die Gruppe selbst und ihre Untergruppen (keine Zyklen).
        const allGroups = await Store.getGroups();
        const current = group ? allGroups.find(item => item.id === group.id) : null;
        const blocked = new Set(current ? [current.id, ...(current.descendantIds || [])] : []);

        title.textContent = group ? Lang.format('editGroupName', { name: group.name }) : Lang.t('newGroup');
        content.innerHTML = `
            <div class="field"><label for="ge-name">${Lang.t('name')}</label><input id="ge-name" type="text" value="${Utils.esc(group?.name || '')}" placeholder="${Lang.t('egVerwaltung')}"></div>
            <div class="field"><label for="ge-parent">${Lang.t('parentGroup')}</label>
                <select id="ge-parent"><option value="">${Lang.t('noParentGroup')}</option>${allGroups.filter(item => !blocked.has(item.id)).map(item => `<option value="${Utils.esc(item.id)}"${current?.parentId === item.id ? ' selected' : ''}>${Utils.esc(item.label)}</option>`).join('')}</select>
                <p class="hint">${Lang.t('parentGroupHint')}</p>
            </div>
            <div class="field">
                <label>${Lang.t('members')}</label>
                <p class="hint">${Lang.t('onePersonOneGroupHint')}</p>
                <input type="search" id="ge-member-search" class="section-search" placeholder="${Utils.esc(Lang.t('searchMemberPlaceholder'))}" aria-label="${Utils.esc(Lang.t('searchMemberPlaceholder'))}">
                <div class="checkbox-list group-member-choices">
                    ${users.map(u => `
                        <label class="check-row">
                            <input type="checkbox" value="${Utils.esc(u.username)}" ${members.includes(u.username) ? 'checked' : ''}>
                            <span>${Utils.esc(u.name || u.username)} <small>(${Utils.esc(u.username)})</small></span>
                        </label>
                    `).join('')}
                </div>
            </div>
        `;
        content.querySelector('#ge-member-search').oninput = event => {
            const term = event.target.value.trim();
            content.querySelectorAll('.group-member-choices .check-row').forEach(row => { row.hidden = !!term && !Utils.matchesSearch(term, row.textContent); });
        };
        confirmBtn.textContent = Lang.t('save');
        confirmBtn.onclick = async () => {
            const name = q('#ge-name').value.trim();
            if (!name) {
                UI.toast(Lang.t('enterGroupName'));
                return;
            }
            const selectedMembers = [...content.querySelectorAll('.group-member-choices input:checked')].map(x => x.value);
            const parentId = q('#ge-parent').value || null;
            const groupError = error => UI.toast(Lang.t(error === 'group_too_deep' ? 'groupTooDeep' : error === 'group_cycle' || error === 'invalid_parent' ? 'groupParentInvalid' : group ? 'groupRenameFailed' : 'groupCreateFailed'));

            let groupId = group?.id;
            if (group) {
                if (name !== group.name || parentId !== (current?.parentId || null)) {
                    const error = await Store.updateGroup(group.id, { name, parent_id: parentId });
                    if (error) return groupError(error);
                }
            } else {
                const createRes = await fetch('/api/v2/groups', {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ name, parent_id: parentId })
                }).catch(() => null);
                if (!createRes || !createRes.ok) return groupError((await createRes?.json().catch(() => null))?.error);
                groupId = (await createRes.json()).id;
            }

            const idOf = username => users.find(u => u.username === username)?.id;
            const add = selectedMembers.filter(m => !members.includes(m)).map(idOf).filter(Boolean);
            const remove = members.filter(m => !selectedMembers.includes(m)).map(idOf).filter(Boolean);
            if ((add.length || remove.length) && !(await Store.updateGroupMembers(groupId, { add, remove }))) return UI.toast(Lang.t('groupMembersSaveFailed'));

            modal.classList.remove('open');
            AdminBoard.renderUserManager('groups');
            UI.toast(group ? Lang.t('groupSavedToast') : Lang.t('groupCreatedToast'));
        };
        modal.classList.add('open');
        // Querverweis: Kategorien, die automatisch an diese Gruppe gehen (Systemeinstellungen > Kategorien).
        if (group) {
            const linked = (await Store.getCategories()).filter(c => !c.archived && c.autoAssignGroupId === group.id);
            const box = document.createElement('div');
            box.className = 'setting-row group-category-link';
            box.innerHTML = `<span class="hint">${Icon('tags', 14)} ${Utils.esc(linked.length ? Lang.format('groupLinkedCategories', { list: linked.map(c => c.name).join(', ') }) : Lang.t('groupNoLinkedCategories'))}</span>
                <button type="button" class="btn-secondary btn-sm">${Icon('tags', 15)}${Utils.esc(Lang.t('manageCategoriesLink'))}</button>`;
            box.querySelector('button').onclick = () => { modal.classList.remove('open'); AdminBoard.openSystemSettings('sys-categories', { groupId: group.id }); };
            content.appendChild(box);
        }
        if (window.lucide) lucide.createIcons();
    }
});
