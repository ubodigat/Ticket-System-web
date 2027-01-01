/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Benutzerverwaltung
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { Settings } from '../settings.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Einmaliger Einrichtungscode fuer die Zwei-Faktor-Anmeldung (Schluessel-Symbol in der Benutzerliste und direkt
    // nach dem Anlegen eines Kontos). Der Server prueft die Berechtigung; der Code wird nur hier einmal angezeigt.
    offerMfaEnrollCode: (u) => UI.confirm(Lang.format('mfaEnrollCodeConfirm', { username: u.username }), async () => {
        const res = await fetch(`/api/v2/users/${encodeURIComponent(u.id)}/mfa-enroll-code`, { method: 'POST', credentials: 'same-origin' }).catch(() => null);
        const payload = await res?.json().catch(() => ({})) || {};
        if (!res || !res.ok || !payload.code) return UI.toast(Lang.t('mfaEnrollCodeFailed'));
        const modal = AdminBoard.openDialog({
            id: 'mfa-enroll-code-modal',
            title: Lang.t('mfaEnrollCodeTitle'),
            icon: 'key-round',
            size: 'sm',
            body: `<p>${Utils.esc(Lang.format('mfaEnrollCodeIntro', { username: u.username, date: Utils.fmtDate(payload.expires_at) }))}</p>
                <div class="code-copy"><pre class="update-guide-code backup-hash"><code>${Utils.esc(payload.code)}</code></pre>${AdminBoard.copyButton()}</div>
                <p class="hint">${Lang.t('mfaEnrollCodeHint')}</p>`
        });
        modal.addEventListener('click', AdminBoard.handleCopyClick);
    }),

    // User Manager Logic
    // view: 'users' | 'admins' | 'groups'. Kategorien liegen in den Systemeinstellungen (Querverweis per Symbol).
    openUserManager: async (view = 'users') => {
        const modal = q('#user-man-modal');
        modal.classList.add('open');
        modal.style.zIndex = String(Math.max(100, ...[...document.querySelectorAll('.modal-overlay.open')].filter(el => el !== modal).map(el => Number(getComputedStyle(el).zIndex) || 100)) + 1);

        // Setup UM Tabs
        const user = await Store.currentUser();
        const isSuper = user && user.role === 'superadmin';
        if (!isSuper || typeof view !== 'string') view = 'users';
        await AdminBoard.renderUserManager(view);

        let tabs = modal.querySelector('.um-tabs');
        if (tabs) tabs.remove();

        tabs = document.createElement('div');
        tabs.className = 'um-tabs tabs';

        tabs.innerHTML = `
            <div class="tab-btn${view === 'users' ? ' active' : ''}" data-view="users">${Utils.esc(Lang.t('usersTab'))}</div>
            ${isSuper ? `<div class="tab-btn${view === 'admins' ? ' active' : ''}" data-view="admins">${Utils.esc(Lang.t('adminsTab'))}</div>` : ''}
            ${isSuper ? `<div class="tab-btn${view === 'groups' ? ' active' : ''}" data-view="groups">${Utils.esc(Lang.t('groupsTab'))}</div>` : ''}
        `;

        const header = modal.querySelector('.modal-header');
        header.insertAdjacentElement('afterend', tabs);

        tabs.querySelectorAll('.tab-btn').forEach(b => {
            b.onclick = () => {
                tabs.querySelectorAll('.tab-btn').forEach(x => x.classList.remove('active'));
                b.classList.add('active');
                AdminBoard.renderUserManager(b.dataset.view);
            };
        });
    },

    renderUserManager: async (view) => {
        const currentUser = await Store.currentUser();
        const isSuper = currentUser && currentUser.role === 'superadmin';
        const canManageUsers = isSuper || !!currentUser?.canManageUsers;
        const canManage2FA = isSuper || !!currentUser?.canManage2FA;
        // Non-supers can ONLY see 'users'
        if (!isSuper) view = 'users';

        const listContainer = q('#um-list');
        listContainer.className = 'user-list-container';

        // Skeleton for search and actions
        if (!q('#um-search')) {
            listContainer.innerHTML = `
                <div class="um-controls">
                    <input type="text" id="um-search" class="um-search" placeholder="Durchsuchen...">
                    <div id="um-actions" class="um-actions"></div>
                </div>
                <div id="um-results"></div>
            `;
            q('#um-search').focus();
            q('#um-search').oninput = () => AdminBoard.renderUserManager(view);
        } else {
            q('#um-search').oninput = () => AdminBoard.renderUserManager(view);
        }

        const searchTerm = q('#um-search').value.toLowerCase();
        const actions = q('#um-actions');
        const list = q('#um-results');
        list.className = 'user-list';
        list.innerHTML = '';

        if (view === 'users' || view === 'admins') {
            actions.innerHTML = `
                ${canManageUsers ? `<button class="btn-secondary btn-icon" id="btn-csv-export" title="CSV-Export" aria-label="CSV-Export">${Icon('download', 16)}</button>` : ''}
                ${isSuper ? `<button class="btn-secondary btn-icon" id="btn-csv-import" title="${Utils.esc(Lang.t('csvImport'))}" aria-label="${Utils.esc(Lang.t('csvImport'))}">${Icon('upload', 16)}</button>` : ''}
                ${canManageUsers ? `<button class="btn-primary" id="btn-add-user">${Icon('plus', 16)}${Utils.esc(Lang.t('newUserButton'))}</button>` : ''}
            `;
            if (actions.querySelector('#btn-add-user')) actions.querySelector('#btn-add-user').onclick = () => AdminBoard.openEditUserModal(null, view);
            if (actions.querySelector('#btn-csv-export')) actions.querySelector('#btn-csv-export').onclick = () => AdminBoard.exportUsersCSV();
            if (isSuper) {
                actions.querySelector('#btn-csv-import').onclick = () => AdminBoard.importUsersCSV();
            }
        } else if (view === 'groups') {
            actions.innerHTML = `<button class="btn-secondary" id="btn-goto-cats" title="${Utils.esc(Lang.t('manageCategoriesLink'))}">${Icon('tags', 16)}${Utils.esc(Lang.t('categoriesLabel'))}</button>
                <button class="btn-primary" id="btn-add-group">${Icon('plus', 16)}${Utils.esc(Lang.t('newGroup'))}</button>`;
            actions.querySelector('#btn-add-group').onclick = () => AdminBoard.openEditGroupModal(null);
            actions.querySelector('#btn-goto-cats').onclick = () => AdminBoard.openSystemSettings('sys-categories');
        }

        if (view === 'groups') {
            const groups = await Store.getGroups();
            const expanded = AdminBoard.expandedGroups ||= new Set();
            const ancestorsOpen = group => {
                const visited = new Set([group.id]);
                while (group.parentId) {
                    if (visited.has(group.parentId) || !expanded.has(group.parentId)) return false;
                    visited.add(group.parentId);
                    group = groups.find(item => item.id === group.parentId);
                    if (!group) break;
                }
                return true;
            };
            const filteredGroups = groups.filter(g => Utils.matchesSearch(searchTerm, g) && (searchTerm || ancestorsOpen(g)));

            const parentLabel = id => groups.find(item => item.id === id)?.label || '';
            filteredGroups.forEach(g => {
                const el = document.createElement('div');
                el.className = 'table-row user-manager-row group-row';
                // Bei einer Suche flach anzeigen, sonst nach Ebene eingerueckt.
                el.style.setProperty('--group-depth', searchTerm ? 0 : g.depth || 0);
                el.innerHTML = `
                    <div class="user-manager-text">
                        <span class="user-manager-name">${g.depth && !searchTerm ? '<span class="group-branch" aria-hidden="true">↳</span>' : ''}${Icon(g.depth ? 'users' : 'users-round', 15)}${Utils.esc(g.name)}</span>
                        <span class="row-sub">${g.parentId ? Utils.esc(Lang.format('subgroupOf', { name: parentLabel(g.parentId) })) : Utils.esc(g.description || '-')}</span>
                        <span class="badge">${(g.members || []).length} ${(g.members || []).length === 1 ? Lang.t('member') : Lang.t('members')}</span>
                    </div>
                    <div class="user-manager-actions">
                        <button class="btn-ghost btn-icon cats-g" title="${Utils.esc(Lang.t('categoriesOfGroup'))}" aria-label="${Utils.esc(Lang.t('categoriesOfGroup'))}">${Icon('tags', 16)}</button>
                        <button class="btn-ghost btn-icon members-g" title="${Lang.t('viewMembers')}" aria-label="${Lang.t('viewMembers')}">${Icon('list', 16)}</button>
                        <button class="btn-ghost btn-icon edit-g" title="${Lang.t('edit')}" aria-label="${Lang.t('edit')}">${Icon('pencil', 16)}</button>
                        <button class="btn-ghost btn-icon btn-danger del-g" title="${Lang.t('delete')}" aria-label="${Lang.t('delete')}">${Icon('trash-2', 16)}</button>
                    </div>
                `;
                if (groups.some(child => child.parentId === g.id) && !searchTerm) {
                    const toggle = document.createElement('button');
                    toggle.type = 'button'; toggle.className = 'btn-ghost btn-icon group-expand';
                    toggle.setAttribute('aria-expanded', String(expanded.has(g.id)));
                    toggle.setAttribute('aria-label', `${g.name}: ${Lang.t('userGroupsLabel')}`);
                    toggle.innerHTML = Icon(expanded.has(g.id) ? 'chevron-down' : 'chevron-right', 16);
                    toggle.onclick = () => { expanded.has(g.id) ? expanded.delete(g.id) : expanded.add(g.id); AdminBoard.renderUserManager('groups'); };
                    el.querySelector('.user-manager-name').prepend(toggle);
                }
                el.querySelector('.members-g').onclick = () => AdminBoard.openGroupMembers(g);
                el.querySelector('.cats-g').onclick = () => AdminBoard.openSystemSettings('sys-categories', { groupId: g.id });
                el.querySelector('.edit-g').onclick = () => AdminBoard.openEditGroupModal(g);
                el.querySelector('.del-g').onclick = () => {
                    UI.confirm(Lang.format('confirmDeleteGroup', { name: g.name }), async () => {
                        if (!(await Store.deleteGroup(g.id))) return UI.toast(Lang.t('groupDeleteFailed'));
                        Store._usersCache = null;
                        AdminBoard.renderUserManager('groups');
                    });
                };
                list.appendChild(el);
            });
            if (window.lucide) lucide.createIcons();
            return;
        }


        const users = await Store.getUsers();
        const groups = await Store.getGroups();
        const filtered = users.filter(u => {
            const matchesView = (view === 'users' && u.role === 'user') ||
                (view === 'admins' && (u.role === 'admin' || u.role === 'superadmin'));
            if (!matchesView) return false;
            if (u.accountArchived && !AdminBoard.showArchivedUsers) return false;
            if (!canManageUsers && (!canManage2FA || !u.twoFactorEnabled)) return false;

            return Utils.matchesSearch(searchTerm, u, groups.filter(g => (g.members || []).includes(u.username) || (u.groups || []).includes(g.id)));
        });

        const archivedToggle = document.createElement('label');
        archivedToggle.className = 'check-row compact';
        archivedToggle.innerHTML = `<input type="checkbox" ${AdminBoard.showArchivedUsers ? 'checked' : ''}><span>${Lang.t('showArchivedUsers')}</span>`;
        archivedToggle.querySelector('input').onchange = e => {
            AdminBoard.showArchivedUsers = e.target.checked;
            AdminBoard.renderUserManager(view);
        };
        list.appendChild(archivedToggle);

        filtered.forEach(u => {
            const el = document.createElement('div');
            el.className = 'table-row user-manager-row';

            const roleInfo = u.role.toUpperCase();
            const validityExpired = u.accountValidUntil && u.accountValidUntil < new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
            const userGroups = groups
                .filter(g => (g.members || []).includes(u.username) || (u.groups || []).includes(g.id))
                .map(g => g.name);

            el.innerHTML = `
                <div class="user-manager-text">
                    <span class="user-manager-name">${Utils.esc(u.username)}${u.twoFactorEnabled ? `<span class="badge badge-accent" title="${Lang.t('twoFaActive')}">${Icon('shield-check', 12)}2FA</span>` : ''}${u.accountLocked ? `<span class="badge badge-danger" title="${Lang.t('lockedAfterFailedAttempts')}">${Icon('lock', 12)}${Lang.t('locked')}</span>` : ''}${u.lockedUntil && u.lockedUntil > Date.now() ? `<span class="badge badge-danger" title="${Lang.t('temporarilyLockedAfterFailedAttempts')}">${Icon('lock', 12)}${Lang.format('lockedUntilTime', { time: new Date(u.lockedUntil).toLocaleTimeString(Lang.current === 'en' ? 'en-US' : 'de-DE', { hour: '2-digit', minute: '2-digit' }) })}</span>` : ''}${u.accountArchived ? `<span class="badge" title="${Lang.t('archived')}">${Icon('archive', 12)}${Lang.t('archived')}</span>` : ''}</span>
                    <span class="row-sub">${Utils.esc(u.name || '-')} · ${Utils.esc(u.email || Lang.t('noEmail'))}</span>
                    ${u.accountValidUntil ? `<span class="badge ${validityExpired ? 'badge-danger' : ''}">${Icon(validityExpired ? 'lock' : 'calendar', 12)}${validityExpired ? Lang.t('expired') : Lang.t('validUntil')} ${Utils.esc(u.accountValidUntil.split('-').reverse().join('.'))}</span>` : ''}
                    <div class="group-chip-row">
                        <span class="badge">${Utils.esc(roleInfo)}</span>
                        ${u.mobileSessions?.length ? `<span class="badge badge-accent" title="${Utils.esc(Lang.t('mobileSessionActive'))}: ${Utils.esc([...new Set(u.mobileSessions.map(s => s.platform))].join(', '))}">${Icon('smartphone', 12)}${Lang.t('mobileApp')} · ${u.mobileSessions.length}</span>` : ''}
                        ${userGroups.slice(0, 2).map(name => `<span class="group-chip">${Icon('users-round', 12)}${Utils.esc(name)}</span>`).join('')}
                        ${userGroups.length > 2 ? `<details class="group-chip-more"><summary>+${userGroups.length - 2} ${Utils.esc(Lang.t('userGroupsLabel'))}</summary><div>${userGroups.slice(2).map(name => `<span class="group-chip">${Utils.esc(name)}</span>`).join('')}</div></details>` : ''}
                        ${u.absence?.active ? `<span class="badge badge-accent" title="${Utils.esc(AdminBoard.absenceInfoText(u.absence))}">${Icon('plane', 12)}${Lang.t('absent')}${u.absence.substitute ? ' → ' + Utils.esc((users.find(x => x.username === u.absence.substitute)?.name) || u.absence.substitute) : ' → ' + Lang.t('backToTeam')} · ${Utils.esc(AdminBoard.absenceInfoText(u.absence).split(' · ')[0])}</span>` : ''}
                        ${u.absence?.pending ? `<span class="badge" title="${Utils.esc(AdminBoard.absenceInfoText(u.absence))}">${Icon('plane', 12)}${Lang.t('planned')} · ${Utils.esc(AdminBoard.absenceInfoText(u.absence))}</span>` : ''}
                    </div>
                </div>
                <div class="user-manager-actions">
                    ${(isSuper || canManage2FA) && u.twoFactorEnabled ? `<button class="btn-ghost btn-sm reset-2fa" title="${Lang.t('reset2FA')}">${Icon('unlock-keyhole', 15)}2FA</button>` : ''}
                    ${isSuper && u.id !== currentUser?.id ? `<button class="btn-ghost btn-icon export-u" title="${Lang.t('dataExportForUser')}" aria-label="${Lang.t('dataExportForUser')}">${Icon('file-down', 16)}</button>` : ''}
                    ${(isSuper || (canManage2FA && u.role === 'user')) && !u.twoFactorEnabled && !u.accountArchived && u.id !== currentUser?.id ? `<button class="btn-ghost btn-icon enroll-2fa" title="${Lang.t('mfaEnrollCodeCreate')}" aria-label="${Lang.t('mfaEnrollCodeCreate')}">${Icon('key-round', 16)}</button>` : ''}
                    ${canManageUsers && u.username !== 'admin' && !u.accountArchived ? `<button class="btn-ghost btn-icon lock-u" title="${u.accountLocked ? Lang.t('unlock') : Lang.t('lock')}" aria-label="${u.accountLocked ? Lang.t('unlock') : Lang.t('lock')}">${Icon(u.accountLocked ? 'lock-open' : 'lock', 16)}</button>` : ''}
                    ${canManageUsers && u.username !== 'admin' ? `<button class="btn-ghost btn-icon archive-u" title="${u.accountArchived ? Lang.t('reactivate') : Lang.t('archiveAction')}" aria-label="${u.accountArchived ? Lang.t('reactivate') : Lang.t('archiveAction')}">${Icon(u.accountArchived ? 'archive-restore' : 'archive', 16)}</button>` : ''}
                    ${view === 'admins' && canManageUsers ? `<button class="btn-ghost btn-icon absence-btn" title="${Lang.t('absenceAndSubstitute')}" aria-label="${Lang.t('absenceAndSubstitute')}">${Icon('plane', 16)}</button>` : ''}
                    ${canManageUsers ? `<button class="btn-ghost btn-icon edit-u" title="${Lang.t('edit')}" aria-label="${Lang.t('edit')}">${Icon('pencil', 16)}</button>` : ''}
                    ${canManageUsers && u.role !== 'superadmin' && u.username !== 'admin' ? `<button class="btn-ghost btn-icon btn-danger del-u" title="${Lang.t('delete')}" aria-label="${Lang.t('delete')}">${Icon('trash-2', 16)}</button>` : ''}
                </div>
            `;

            const absenceBtn = el.querySelector('.absence-btn');
            if (absenceBtn) absenceBtn.onclick = () => AdminBoard.openAbsenceModal(u.username);

            const lockBtn = el.querySelector('.lock-u');
            if (lockBtn) lockBtn.onclick = async () => {
                const users = await Store.getUsers();
                const target = users.find(x => x.id === u.id);
                if (!target) return;
                target.accountLocked = !target.accountLocked;
                if (!target.accountLocked) target.failedLogins = 0;
                await Store.saveUsers(users);
                await Store.addGlobalLog(target.accountLocked ? 'Konto gesperrt' : 'Konto entsperrt', `Benutzer: ${u.username}`);
                UI.toast(target.accountLocked ? Lang.t('accountLockedToast') : Lang.t('accountUnlockedToast'));
                AdminBoard.renderUserManager(view);
            };

            const archiveBtn = el.querySelector('.archive-u');
            if (archiveBtn) archiveBtn.onclick = () => {
                const restoring = !!u.accountArchived;
                UI.confirm(restoring ? Lang.format('confirmReactivateAccount', { username: u.username }) : Lang.format('confirmArchiveAccount', { username: u.username }), async () => {
                    const users = await Store.getUsers();
                    const target = users.find(x => x.id === u.id);
                    if (!target) return;
                    target.accountArchived = !restoring;
                    if (restoring) target.accountLocked = false;
                    target.failedLogins = 0;
                    await Store.saveUsers(users);
                    await AdminBoard.applyArchiveConsequences(target, restoring);
                    await Store.addGlobalLog(restoring ? 'Konto reaktiviert' : 'Konto archiviert', `Benutzer: ${u.username}`);
                    UI.toast(restoring ? Lang.t('accountReactivatedToast') : Lang.t('accountArchivedToast2'));
                    AdminBoard.renderUserManager(view);
                });
            };

            el.querySelector('.export-u')?.addEventListener('click', async () => {
                const stepUp = await AdminBoard.confirmStepUp(Lang.format('dataExportForUserConfirm', { username: u.username }));
                if (stepUp) await Settings.downloadPersonalData(u.id, stepUp);
            });

            const enrollBtn = el.querySelector('.enroll-2fa');
            if (enrollBtn) enrollBtn.onclick = () => AdminBoard.offerMfaEnrollCode(u);

            if (el.querySelector('.reset-2fa')) {
                el.querySelector('.reset-2fa').onclick = () => {
                    UI.confirm(Lang.format('confirmReset2FA', { username: u.username }), async () => {
                        const res = await fetch(`/api/v2/users/${encodeURIComponent(u.id)}/mfa-reset`, {
                            method: 'POST',
                            credentials: 'same-origin'
                        }).catch(() => null);
                        if (res && res.ok) {
                            UI.toast(Lang.t('mfaResetToast'));
                            AdminBoard.renderUserManager(view);
                        } else {
                            UI.toast(Lang.t('mfaResetFailed'));
                        }
                    });
                };
            }

            const delBtn = el.querySelector('.del-u');
            if (delBtn) delBtn.onclick = () => {
                q('#user-delete-modal')?.remove();
                const confirmModal = AdminBoard.createGenericModal();
                confirmModal.id = 'user-delete-modal';
                const title = confirmModal.querySelector('h3');
                const content = confirmModal.querySelector('.modal-body');
                const footer = confirmModal.querySelector('.modal-footer');

                title.textContent = Lang.t('deleteUser');
                content.innerHTML = `
                    <p>${Lang.format('confirmDeleteUserBody', { username: Utils.esc(u.username) })}</p>
                    <div class="checkbox-list">
                        <label class="check-row"><input type="radio" name="del-opt" value="archive" checked><span>${Lang.t('archiveTicketsRecommended')}</span></label>
                        <label class="check-row"><input type="radio" name="del-opt" value="delete"><span>${Lang.t('deleteTicketsIrrevocably')}</span></label>
                    </div>
                `;

                footer.innerHTML = `
                    <button class="btn-secondary close-m">${Lang.t('cancel')}</button>
                    <button class="btn-danger" id="btn-perform-del">${Icon('trash-2', 16)}${Lang.t('delete')}</button>
                `;

                confirmModal.querySelectorAll('.close-m').forEach(b => b.onclick = () => confirmModal.classList.remove('open'));
                if (window.lucide) lucide.createIcons();

                confirmModal.querySelector('#btn-perform-del').onclick = async () => {
                    const opt = confirmModal.querySelector('input[name="del-opt"]:checked').value;
                    const res = await fetch(`/api/v2/users/${encodeURIComponent(u.id)}?tickets=${opt}`, {
                        method: 'DELETE', credentials: 'same-origin'
                    }).catch(() => null);
                    if (!res || !res.ok) return UI.toast(Lang.t('userDeleteFailed'));
                    Store._usersCache = null;
                    Store._ticketsCache = null;
                    UI.toast(Lang.format('userDeletedToast', { username: u.username }));
                    confirmModal.classList.remove('open');
                    AdminBoard.renderUserManager(view);
                };

                confirmModal.classList.add('open');
            };

            el.querySelector('.edit-u')?.addEventListener('click', () => AdminBoard.openEditUserModal(u, view));
            list.appendChild(el);
        });
        if (window.lucide) lucide.createIcons();
    },
    // Ueber den Server-Export statt im Browser: jeder Export landet im Systemprotokoll und der
    // Server neutralisiert Formel-Zellen zentral.
    exportUsersCSV: async () => {
        const res = await fetch('/api/v2/users/export.csv', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return UI.toast(Lang.t('saveFailed'));
        const url = URL.createObjectURL(await res.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = `users_export_${Utils.nowISO().split('T')[0]}.csv`;
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    },

    importUsersCSV: () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.csv';
        input.onchange = e => {
            const file = e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async (evt) => {
                const txt = evt.target.result;
                await AdminBoard.processCSVImport(txt);
            };
            reader.readAsText(file);
        };
        input.click();
    },

    processCSVImport: async (csvText) => {
        const lines = csvText.split(/\r?\n/);
        if (lines.length < 2) return;

        let addedCount = 0;
        let skippedCount = 0;

        const users = await Store.getUsers();

        // Simple CSV parse (robust enough for our export format)
        // headers: id,username,name,email,role,dept

        for (let i = 1; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;

            // Handle quotes simple regex or split
            // For simplicity assuming no commas in inner text for now or standard quote handling
            // A simple regex for CSV: /,(?=(?:(?:[^"]*"){2})*[^"]*$)/
            const cols = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(s => s.replace(/^"|"$/g, '').replace(/""/g, '"'));

            if (cols.length < 5) continue; // Min required

            const [id, username, name, email, role, deptStr] = cols;

            if (!username) continue;

            // Check duplicate by username or email
            if (users.find(u => u.username === username || (email && u.email === email))) {
                skippedCount++;
                continue;
            }

            const newUser = {
                id: Utils.uid(), // Generate new ID to avoid collisions unless ID is strictly preserved logic needed? Safe to gen new.
                username,
                name,
                email,
                role: ['user', 'admin', 'superadmin'].includes(role) ? role : 'user',
                dept: deptStr ? deptStr.split(';') : undefined,
                password: await Store.generatePassword()
            };

            users.push(newUser);
            addedCount++;
        }

        if (addedCount > 0) {
            await Store.saveUsers(users);
            AdminBoard.renderUserManager('users');
            UI.toast(Lang.format('usersImportedSkipped', { added: addedCount, skipped: skippedCount }));
            await Store.addGlobalLog('Benutzer per CSV importiert', `Hinzugefügt: ${addedCount}, Übersprungen: ${skippedCount}`);
        } else {
            UI.toast(Lang.format('noNewUsersImportedDuplicates', { count: skippedCount }));
        }
    }
});
