/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Konto anlegen und bearbeiten, Rechte
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    openEditUserModal: async (user, viewContext) => AdminBoard.openUserWizard({ user, viewContext }),

    // Rechte fuer Admin-Konten mit Oberbegriffen (Server: domain/adminPermissions.ts PERMISSION_GROUPS).
    // [Schluessel, Beschriftung, Hinweis, Modul]; die vier Verwaltungsrechte stehen am Benutzerobjekt selbst.
    ADMIN_FLAGS: ['canManageRequests', 'canManageUsers', 'canManage2FA', 'canViewLogs'],
    PERMISSION_GROUPS: [
        { key: 'administration', icon: 'shield', label: 'permGroupAdministration', items: [
            ['canManageRequests', 'manageAccountRequests'], ['canManageUsers', 'userManagementUsersOnly'],
            ['canManage2FA', 'resetUsersMfaPermission'], ['canViewLogs', 'viewSystemLogs']] },
        { key: 'features', icon: 'sparkles', label: 'permGroupFeatures', items: [
            ['textBlocks', 'manageTextBlocks'], ['reports', 'viewReports'], ['recurring', 'manageRecurringTickets'],
            ['categoryFaq', 'permCategoryFaq', 'permCategoryFaqHint']] },
        { key: 'modules', icon: 'blocks', label: 'permGroupModules', items: [
            ['approvals', 'decideApprovals', null, 'approvals'], ['settingsApprovals', 'permSettingsApprovals', 'permSettingsApprovalsHint', 'approvals'],
            ['settingsSla', 'permSettingsSla', 'permSettingsSlaHint', 'sla'],
            ['devices', 'permDevices', 'permDevicesHint', 'devices'],
            ['devicesLifecycle', 'permDevicesLifecycle', 'permDevicesLifecycleHint', 'devices'], ['deviceLabels', 'permDeviceLabels', 'permDeviceLabelsHint', 'devices'],
            ['deviceAudits', 'permDeviceAudits', 'permDeviceAuditsHint', 'devices'], ['deviceMaintenance', 'permDeviceMaintenance', 'permDeviceMaintenanceHint', 'devices'],
            ['deviceContracts', 'permDeviceContracts', 'permDeviceContractsHint', 'devices'], ['settingsDevices', 'permSettingsDevices', 'permSettingsDevicesHint', 'devices'],
            ['announcements', 'permAnnouncements', 'permAnnouncementsHint', 'announcements'],
            ['secrets', 'permSecrets', 'permSecretsHint', 'secrets'],
            ['satisfactionReports', 'permSatisfaction', 'permSatisfactionHint', 'satisfaction']] },
        { key: 'settings', icon: 'sliders', label: 'permGroupSettings', items: [
            ['settingsGeneral', 'permSettingsGeneral', 'permSettingsGeneralHint'], ['settingsTicketForm', 'permSettingsTicketForm', 'permSettingsTicketFormHint'],
            ['settingsCategories', 'permSettingsCategories', 'permSettingsCategoriesHint'], ['settingsCompany', 'permSettingsCompany', 'permSettingsCompanyHint'],
            ['settingsTicketNumbers', 'permSettingsTicketNumbers', 'permSettingsTicketNumbersHint'], ['settingsNotifications', 'permSettingsNotifications', 'permSettingsNotificationsHint']] }
    ],
    permissionsMarkup: (user) => {
        const isOn = key => AdminBoard.ADMIN_FLAGS.includes(key) ? !!user?.[key] : !!user?.permissions?.[key];
        return `
            <div class="perm-toolbar">
                <button type="button" class="btn-ghost btn-sm" data-perm-all>${Icon('check-check', 14)}${Utils.esc(Lang.t('permSelectAll'))}</button>
                <button type="button" class="btn-ghost btn-sm" data-perm-none>${Icon('x', 14)}${Utils.esc(Lang.t('permSelectNone'))}</button>
            </div>
            <div class="perm-groups">${AdminBoard.PERMISSION_GROUPS.map(group => `
                <fieldset class="perm-group" data-group="${group.key}">
                    <legend><label class="perm-group-head"><input type="checkbox" data-perm-group="${group.key}"><span>${Icon(group.icon, 15)}${Utils.esc(Lang.t(group.label))}</span><small class="perm-group-count"></small></label></legend>
                    <div class="perm-list">${group.items.map(([key, label, hint, module]) => `
                        <label class="check-row"${module ? ` data-module="${module}"` : ''}><input type="checkbox" data-perm="${key}"${isOn(key) ? ' checked' : ''}>
                            <span class="check-text"><strong>${Utils.esc(Lang.t(label))}</strong>${hint ? `<span>${Utils.esc(Lang.t(hint))}</span>` : ''}</span></label>`).join('')}
                    </div>
                    ${group.key === 'features' ? `<div class="field perm-kb"><label for="uw-kb">${Lang.t('knowledgeBase')}</label><select id="uw-kb">
                        <option value="none">${Lang.t('noAccess')}</option><option value="read">${Lang.t('readOnly')}</option><option value="edit">${Lang.t('readAndEdit')}</option></select></div>` : ''}
                </fieldset>`).join('')}
            </div>`;
    },
    // Sammel-Haekchen je Oberbegriff (alle / einige / keine) und "Alle"/"Keine".
    bindPermissionGroups: (root) => {
        const sync = () => root.querySelectorAll('.perm-group').forEach(fieldset => {
            const boxes = [...fieldset.querySelectorAll('[data-perm]')].filter(box => !box.closest('[data-module]') || Store.modules[box.closest('[data-module]').dataset.module] !== false);
            const on = boxes.filter(box => box.checked).length;
            const head = fieldset.querySelector('[data-perm-group]');
            head.checked = !!boxes.length && on === boxes.length;
            head.indeterminate = on > 0 && on < boxes.length;
            fieldset.querySelector('.perm-group-count').textContent = `${on}/${boxes.length}`;
        });
        root.querySelectorAll('[data-perm-group]').forEach(head => head.onchange = () => {
            head.closest('.perm-group').querySelectorAll('[data-perm]').forEach(box => { box.checked = head.checked; });
            sync();
        });
        root.querySelectorAll('[data-perm]').forEach(box => box.addEventListener('change', sync));
        root.querySelector('[data-perm-all]')?.addEventListener('click', () => { root.querySelectorAll('[data-perm]').forEach(box => { box.checked = true; }); sync(); });
        root.querySelector('[data-perm-none]')?.addEventListener('click', () => { root.querySelectorAll('[data-perm]').forEach(box => { box.checked = false; }); sync(); });
        sync();
    },

    // Vorschlag fuer einen freien Benutzernamen aus dem Namen ("Max Muster" -> "max.muster").
    suggestUsername: (name, users) => {
        const base = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
            .replace(/ß/g, 'ss').trim().replace(/\s+/g, '.').replace(/[^a-z0-9_.-]/g, '').slice(0, 56) || 'benutzer';
        const taken = new Set(users.map(u => String(u.username || '').toLowerCase()));
        let candidate = base;
        for (let n = 2; taken.has(candidate); n++) candidate = `${base}${n}`;
        return candidate;
    },

    // Benutzer anlegen oder bearbeiten als Assistent: Konto -> Organisation -> Kontakt & Arbeitszeiten
    // -> (Rechte, nur fuer Admin-Konten) -> Uebersicht. Dieselbe Oberflaeche fuer neue Konten, fuer das
    // Bearbeiten (Schritte frei anwaehlbar, jederzeit speicherbar) und fuer das Annehmen einer
    // Kontoanfrage (vorbefuellt; die Anfrage gilt erst nach erfolgreichem Anlegen als genehmigt).
    openUserWizard: async ({ user = null, viewContext = 'users', request = null } = {}) => {
        const isNew = !user;
        const currentUser = await Store.currentUser();
        const isSuper = currentUser?.role === 'superadmin';
        const canSetValidity = isSuper || !!currentUser?.canManageUsers;
        const [allUsers, groups, allLocations] = await Promise.all([Store.getUsers(), Store.getGroups(), Store.getLocations(true)]);
        // Archivierte Standorte nur, wenn die Person ihnen noch angehoert.
        const locations = allLocations.filter(location => !location.archived || (user?.locationIds || []).includes(location.id));
        const profile = user?.profile || {};
        const workDays = profile.work_days || {};
        const DAYS = [1, 2, 3, 4, 5, 6, 0];
        const dayName = day => Lang.t(`uwDay${day}`);
        const field = (id, labelKey, value = '', attrs = '') => `<div class="field"><label for="${id}">${Utils.esc(Lang.t(labelKey))}</label><input id="${id}" type="text" value="${Utils.esc(value)}" ${attrs}></div>`;
        const steps = [
            { key: 'account', icon: 'user-round', label: 'uwStepAccount' },
            { key: 'org', icon: 'building-2', label: 'uwStepOrg' },
            { key: 'contact', icon: 'clock', label: 'uwStepContact' },
            { key: 'rights', icon: 'shield-check', label: 'uwStepRights' },
            { key: 'review', icon: 'list-checks', label: 'uwStepReview' }
        ];
        const title = request ? Lang.format('uwTitleRequest', { name: request.name }) : isNew ? Lang.t('createNewUser') : Lang.format('editUserName', { username: user.username });
        const modal = AdminBoard.openDialog({
            id: 'user-wizard',
            title,
            icon: isNew ? 'user-plus' : 'user-cog',
            size: 'lg',
            body: `
                <ol class="wizard-steps" role="tablist">${steps.map((step, index) => `
                    <li><button type="button" class="wizard-step" data-step="${step.key}" role="tab">
                        <span class="wizard-step-no">${index + 1}</span>${Icon(step.icon, 15)}<span class="wizard-step-label">${Utils.esc(Lang.t(step.label))}</span>
                    </button></li>`).join('')}</ol>
                <section class="wizard-page" data-page="account">
                    ${request ? `<div class="callout callout-info uw-request-info">
                        <strong>${Utils.esc(Lang.t('uwFromRequest'))}</strong>
                        <dl class="uw-review-list">
                            <div><dt>${Utils.esc(Lang.t('name'))}</dt><dd>${Utils.esc(request.name)}</dd></div>
                            <div><dt>${Utils.esc(Lang.t('email'))}</dt><dd>${Utils.esc(request.email)}</dd></div>
                            ${request.company ? `<div><dt>${Utils.esc(Lang.t('uwRequestCompany'))}</dt><dd>${Utils.esc(request.company)}</dd></div>` : ''}
                            ${request.reason ? `<div><dt>${Utils.esc(Lang.t('uwRequestReason'))}</dt><dd>${Utils.esc(request.reason)}</dd></div>` : ''}
                        </dl></div>` : ''}
                    <div class="form-grid">
                        ${field('uw-name', 'uwFullName', user?.name || request?.name || '', 'maxlength="255" autocomplete="off"')}
                        <div class="field"><label for="uw-email">${Utils.esc(Lang.t('email'))}</label><input id="uw-email" type="email" maxlength="255" value="${Utils.esc(user?.email || request?.email || '')}"></div>
                        ${field('uw-user', 'username', user?.username || (request ? AdminBoard.suggestUsername(request.name, allUsers) : ''), `maxlength="64" autocomplete="off"${isNew ? '' : ' disabled'}`)}
                        <div class="field">
                            <label for="uw-pass">${Utils.esc(Lang.t(isNew ? 'uwPassword' : 'passwordLeaveEmptyUnchanged'))}</label>
                            <div class="uw-password-row">
                                <input id="uw-pass" type="password" autocomplete="new-password">
                                <button type="button" class="btn-ghost btn-icon btn-sm" id="uw-pass-toggle" title="${Utils.esc(Lang.t('uwShowPassword'))}" aria-label="${Utils.esc(Lang.t('uwShowPassword'))}">${Icon('eye', 15)}</button>
                                <button type="button" class="btn-secondary btn-sm" id="uw-pass-generate">${Icon('wand-sparkles', 15)}${Utils.esc(Lang.t('uwGeneratePassword'))}</button>
                            </div>
                        </div>
                    </div>
                    <div id="uw-similar" class="callout" hidden></div>
                    <div class="form-grid">
                        ${isSuper ? `<div class="field"><label for="uw-role">${Utils.esc(Lang.t('role'))}</label><select id="uw-role">
                            <option value="user">User</option><option value="admin">Admin</option><option value="superadmin">Superadmin</option></select></div>` : ''}
                        ${canSetValidity ? `<div class="field"><label for="uw-valid-until">${Utils.esc(Lang.t('validUntilInclusiveOptional'))}</label>${UI.dateFieldMarkup('uw-valid-until')}</div>` : ''}
                    </div>
                    ${isSuper ? `<div class="field" id="uw-ldap-box">
                        <label class="check-row"><input type="checkbox" id="uw-ldap"${user?.ldapLoginEnabled ? ' checked' : ''}><span>${Lang.t('allowLdapLoginForAccount')}</span></label>
                        <div class="hint">${Lang.t('ldapHintText')}</div>
                    </div>` : ''}
                </section>
                <section class="wizard-page" data-page="org" hidden>
                    <div class="form-grid">
                        ${field('uw-department', 'uwDepartment', user?.department || '', 'maxlength="255"')}
                        ${field('uw-job-title', 'jobTitle', user?.jobTitle || '', 'maxlength="255"')}
                        ${field('uw-office', 'uwOffice', user?.officeLocation || '', 'maxlength="255"')}
                        ${field('uw-building', 'uwBuilding', profile.building || '', 'maxlength="128"')}
                        ${field('uw-room', 'uwRoom', profile.room || '', 'maxlength="64"')}
                        ${field('uw-employee-no', 'uwEmployeeNumber', profile.employee_number || '', 'maxlength="64"')}
                        ${field('uw-cost-center', 'uwCostCenter', profile.cost_center || '', 'maxlength="64"')}
                        <div class="field"><label for="uw-entry-date">${Utils.esc(Lang.t('uwEntryDate'))}</label>${UI.dateFieldMarkup('uw-entry-date')}</div>
                    </div>
                    <div class="field"><label>${Utils.esc(Lang.t('supervisor'))}</label><div id="uw-supervisor"></div><p class="hint">${Utils.esc(Lang.t('uwSupervisorHint'))}</p></div>
                    <div class="field"><label>${Utils.esc(Lang.t('userGroupsLabel'))}</label><div id="uw-groups"></div></div>
                    <div class="field"><label>${Utils.esc(Lang.t('locationsTab'))}</label><div id="uw-locations"></div><p class="hint">${Utils.esc(Lang.t(locations.length ? 'uwLocationsHint' : 'uwLocationsNone'))}</p></div>
                </section>
                <section class="wizard-page" data-page="contact" hidden>
                    <div class="form-grid">
                        ${field('uw-phone', 'phone', user?.phone || '', 'maxlength="64" inputmode="tel"')}
                        ${field('uw-mobile', 'mobile', user?.mobile || '', 'maxlength="64" inputmode="tel"')}
                    </div>
                    <div class="field">
                        <div class="uw-schedule-head">
                            <label>${Utils.esc(Lang.t('uwWorkDays'))}</label>
                            <span class="uw-schedule-presets">
                                <button type="button" class="btn-ghost btn-sm" data-preset="week">${Utils.esc(Lang.t('uwPresetWeek'))}</button>
                                <button type="button" class="btn-ghost btn-sm" data-preset="clear">${Utils.esc(Lang.t('uwPresetClear'))}</button>
                            </span>
                        </div>
                        <p class="hint">${Utils.esc(Lang.t('uwWorkDaysHint'))}</p>
                        <div class="uw-schedule">${DAYS.map(day => {
                            const entry = workDays[day];
                            return `<div class="uw-day${entry ? ' is-on' : ''}" data-day="${day}">
                                <label class="check-row"><input type="checkbox" class="uw-day-on"${entry ? ' checked' : ''}><span>${Utils.esc(dayName(day))}</span></label>
                                <input type="time" class="uw-day-start" value="${Utils.esc(entry?.start || '08:00')}" aria-label="${Utils.esc(Lang.format('uwStartOf', { day: dayName(day) }))}"${entry ? '' : ' disabled'}>
                                <span aria-hidden="true">–</span>
                                <input type="time" class="uw-day-end" value="${Utils.esc(entry?.end || '17:00')}" aria-label="${Utils.esc(Lang.format('uwEndOf', { day: dayName(day) }))}"${entry ? '' : ' disabled'}>
                            </div>`;
                        }).join('')}</div>
                    </div>
                    <div class="field"><label for="uw-availability">${Utils.esc(Lang.t('uwAvailability'))}</label><textarea id="uw-availability" rows="2" maxlength="500" placeholder="${Utils.esc(Lang.t('uwAvailabilityPlaceholder'))}">${Utils.esc(profile.availability_note || '')}</textarea></div>
                </section>
                <section class="wizard-page" data-page="rights" hidden>
                    <p class="hint">${Utils.esc(Lang.t('uwRightsHint'))}</p>
                    ${AdminBoard.permissionsMarkup(user)}
                </section>
                <section class="wizard-page" data-page="review" hidden><div id="uw-review"></div></section>
                <div class="wizard-footer">
                    <button type="button" class="btn-secondary" id="uw-back">${Icon('arrow-left', 15)}${Utils.esc(Lang.t('uwBack'))}</button>
                    <span class="wizard-footer-spacer"></span>
                    ${isNew ? '' : `<button type="button" class="btn-secondary" id="uw-save-now">${Icon('save', 15)}${Utils.esc(Lang.t('save'))}</button>`}
                    <button type="button" class="btn-primary" id="uw-next">${Utils.esc(Lang.t('uwNext'))}${Icon('arrow-right', 15)}</button>
                </div>`
        });
        const $ = selector => modal.querySelector(selector);
        if ($('#uw-role')) $('#uw-role').value = user?.role || (viewContext === 'admins' ? 'admin' : 'user');
        if ($('#uw-kb')) $('#uw-kb').value = user?.permissions?.kb || 'none';
        AdminBoard.bindPermissionGroups(modal.querySelector('[data-page="rights"]'));
        UI.bindPasswordRequirements($('#uw-pass'));
        const validityPicker = canSetValidity ? UI.bindDateField('uw-valid-until', { initialMs: user?.accountValidUntil ? new Date(`${user.accountValidUntil}T12:00:00`).getTime() : null }) : null;
        if (canSetValidity && user?.accountValidUntil) $('#uw-valid-until').value = user.accountValidUntil.split('-').reverse().join('.');
        UI.bindDateField('uw-entry-date', { initialMs: profile.entry_date ? new Date(`${profile.entry_date}T12:00:00`).getTime() : null });
        if (profile.entry_date) $('#uw-entry-date').value = profile.entry_date.split('-').reverse().join('.');
        void validityPicker;
        const supervisorPicker = UI.createMultiSelect($('#uw-supervisor'),
            allUsers.filter(u => u.id !== user?.id && !u.accountArchived).map(u => ({ value: u.id, label: u.name || u.username })),
            user?.supervisorUserId || '', null, { single: true, emptyLabel: Lang.t('none') });
        const groupPicker = UI.createMultiSelect($('#uw-groups'), groups.map(g => ({ value: g.id, label: g.label || g.name })), user?.groupIds || [], null, { emptyLabel: Lang.t('none') });
        const locationPicker = UI.createMultiSelect($('#uw-locations'), locations.map(location => ({ value: location.id, label: location.archived ? `${location.name} (${Lang.t('archived')})` : location.name })),
            user?.locationIds || [], null, { emptyLabel: Lang.t('none') });

        // Passwort: erzeugen (sichtbar, damit es weitergegeben werden kann) und ein-/ausblenden.
        $('#uw-pass-generate').onclick = async () => {
            $('#uw-pass').value = await Store.generatePassword();
            $('#uw-pass').type = 'text';
            $('#uw-pass').dispatchEvent(new Event('input'));
        };
        $('#uw-pass-toggle').onclick = () => { $('#uw-pass').type = $('#uw-pass').type === 'password' ? 'text' : 'password'; };
        if (isNew) $('#uw-pass-generate').click();
        if (isNew && !request) $('#uw-name').addEventListener('input', () => {
            if (!$('#uw-user').dataset.touched) $('#uw-user').value = $('#uw-name').value.trim() ? AdminBoard.suggestUsername($('#uw-name').value, allUsers) : '';
        });
        $('#uw-user').addEventListener('input', () => { $('#uw-user').dataset.touched = '1'; });

        // Arbeitstage
        const syncDay = row => {
            const on = row.querySelector('.uw-day-on').checked;
            row.classList.toggle('is-on', on);
            row.querySelectorAll('input[type="time"]').forEach(input => { input.disabled = !on; });
        };
        modal.querySelectorAll('.uw-day').forEach(row => { row.querySelector('.uw-day-on').onchange = () => syncDay(row); });
        modal.querySelectorAll('[data-preset]').forEach(btn => btn.onclick = () => {
            modal.querySelectorAll('.uw-day').forEach(row => {
                const day = Number(row.dataset.day);
                row.querySelector('.uw-day-on').checked = btn.dataset.preset === 'week' && day >= 1 && day <= 5;
                if (btn.dataset.preset === 'week') { row.querySelector('.uw-day-start').value = '08:00'; row.querySelector('.uw-day-end').value = '17:00'; }
                syncDay(row);
            });
        });

        // Bestehende oder aehnliche Konten (nur beim Anlegen): exakte Treffer blockieren.
        let hasExactDuplicate = false;
        if (isNew) {
            let timer = null;
            const check = () => {
                clearTimeout(timer);
                timer = setTimeout(async () => {
                    const name = $('#uw-name').value.trim();
                    const email = $('#uw-email').value.trim();
                    const box = $('#uw-similar');
                    if (!name && !email) { box.hidden = true; hasExactDuplicate = false; return; }
                    const result = await Store.checkSimilarUser(name, email);
                    hasExactDuplicate = !!result.exact;
                    if (!result.similar?.length) { box.hidden = true; return; }
                    const describe = s => `${Utils.esc(s.name)} (${Utils.esc(s.username)}, ${Utils.esc(s.email)})`;
                    box.hidden = false;
                    box.className = `callout ${result.exact ? 'callout-danger' : ''}`;
                    box.innerHTML = Lang.format(result.exact ? 'userAlreadyExistsBlocked' : 'similarUsersFound', { list: result.similar.map(describe).join(', ') });
                }, 350);
            };
            $('#uw-name').addEventListener('input', check);
            $('#uw-email').addEventListener('input', check);
            check();
        }

        const parseDate = value => {
            const match = String(value || '').trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
            return match && Number.isFinite(Utils.parseGermanDateTime(value.trim(), '12:00')) ? `${match[3]}-${match[2]}-${match[1]}` : null;
        };
        const role = () => isSuper ? $('#uw-role').value : (user?.role || 'user');
        const activeSteps = () => steps.filter(step => step.key !== 'rights' || (isSuper && role() === 'admin'));
        const collect = () => {
            const days = {};
            modal.querySelectorAll('.uw-day').forEach(row => {
                if (row.querySelector('.uw-day-on').checked) days[row.dataset.day] = { start: row.querySelector('.uw-day-start').value, end: row.querySelector('.uw-day-end').value };
            });
            const permBoxes = [...modal.querySelectorAll('[data-page="rights"] [data-perm]')];
            const permOn = key => role() === 'admin' && !!permBoxes.find(box => box.dataset.perm === key)?.checked;
            const permissions = role() === 'admin' && isSuper ? {
                ...Object.fromEntries(permBoxes.filter(box => !AdminBoard.ADMIN_FLAGS.includes(box.dataset.perm)).map(box => [box.dataset.perm, box.checked])),
                kb: $('#uw-kb').value
            } : {};
            return {
                username: $('#uw-user').value.trim(), name: $('#uw-name').value.trim(), email: $('#uw-email').value.trim(), password: $('#uw-pass').value.trim(),
                role: role(), validityText: canSetValidity ? $('#uw-valid-until').value.trim() : '', ldap: isSuper && role() !== 'superadmin' ? !!$('#uw-ldap')?.checked : !!user?.ldapLoginEnabled,
                department: $('#uw-department').value.trim(), jobTitle: $('#uw-job-title').value.trim(), officeLocation: $('#uw-office').value.trim(),
                phone: $('#uw-phone').value.trim(), mobile: $('#uw-mobile').value.trim(),
                supervisorUserId: supervisorPicker.getValue() || null, groupIds: groupPicker.getValue() || [], locationIds: locationPicker.getValue() || [],
                entryDateText: $('#uw-entry-date').value.trim(),
                profile: {
                    building: $('#uw-building').value.trim(), room: $('#uw-room').value.trim(),
                    employee_number: $('#uw-employee-no').value.trim(), cost_center: $('#uw-cost-center').value.trim(),
                    entry_date: parseDate($('#uw-entry-date').value) || undefined,
                    work_days: days, availability_note: $('#uw-availability').value.trim()
                },
                permissions,
                canManageRequests: permOn('canManageRequests'),
                canManageUsers: permOn('canManageUsers'),
                canViewLogs: permOn('canViewLogs'),
                canManage2FA: permOn('canManage2FA')
            };
        };
        // Prueft einen Schritt; liefert eine Meldung samt Feld oder null.
        const validate = stepKey => {
            const data = collect();
            if (stepKey === 'account') {
                if (!data.name) return { message: Lang.t('uwNameMissing'), input: $('#uw-name') };
                if (!data.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) return { message: Lang.t('validEmailMissing'), input: $('#uw-email') };
                if (isNew && !/^[\p{L}\p{N}_.-]{1,64}$/u.test(data.username)) return { message: Lang.t('uwUsernameInvalid'), input: $('#uw-user') };
                if (isNew && allUsers.some(u => String(u.username).toLowerCase() === data.username.toLowerCase())) return { message: Lang.t('userAlreadyExists'), input: $('#uw-user') };
                if (isNew && hasExactDuplicate) return { message: Lang.t('userExistsCreateAborted'), input: $('#uw-email') };
                if ((isNew || data.password) && data.password.length < 14) return { message: Lang.t('passwordMinLength'), input: $('#uw-pass') };
                if (data.validityText && !parseDate(data.validityText)) return { message: Lang.t('validityDateFormatHint'), input: $('#uw-valid-until') };
            }
            if (stepKey === 'org' && data.entryDateText && !parseDate(data.entryDateText)) return { message: Lang.t('validityDateFormatHint'), input: $('#uw-entry-date') };
            if (stepKey === 'contact') {
                const invalid = [...modal.querySelectorAll('.uw-day')].find(row => row.querySelector('.uw-day-on').checked
                    && !(row.querySelector('.uw-day-start').value && row.querySelector('.uw-day-end').value && row.querySelector('.uw-day-start').value < row.querySelector('.uw-day-end').value));
                if (invalid) return { message: Lang.t('uwWorkTimeInvalid'), input: invalid.querySelector('.uw-day-start') };
            }
            return null;
        };

        const valueOrDash = value => value ? Utils.esc(value) : '<span class="hint">–</span>';
        const renderReview = () => {
            const data = collect();
            const nameOf = id => { const u = allUsers.find(x => x.id === id); return u ? (u.name || u.username) : ''; };
            const groupNames = data.groupIds.map(id => groups.find(g => g.id === id)).filter(Boolean).map(g => g.label || g.name).join(', ');
            const locationNames = data.locationIds.map(id => Store.locationName(locations, id)).filter(Boolean).join(', ');
            const schedule = DAYS.filter(day => data.profile.work_days[day]).map(day => `${dayName(day)} ${data.profile.work_days[day].start}–${data.profile.work_days[day].end}`).join(', ');
            const rights = data.role === 'admin' && isSuper ? AdminBoard.PERMISSION_GROUPS.map(group => {
                const granted = group.items.filter(([key]) => AdminBoard.ADMIN_FLAGS.includes(key) ? data[key] : data.permissions[key]).map(([, label]) => Lang.t(label));
                if (group.key === 'features') granted.push(`${Lang.t('knowledgeBase')}: ${Lang.t({ none: 'noAccess', read: 'readOnly', edit: 'readAndEdit' }[data.permissions.kb] || 'noAccess')}`);
                return granted.length ? [group.label, granted.join(' · ')] : null;
            }).filter(Boolean) : [];
            const section = (stepKey, labelKey, rows) => `
                <div class="uw-review-section">
                    <div class="uw-review-head"><strong>${Utils.esc(Lang.t(labelKey))}</strong><button type="button" class="btn-ghost btn-sm" data-goto="${stepKey}">${Icon('pencil', 14)}${Utils.esc(Lang.t('edit'))}</button></div>
                    <dl class="uw-review-list">${rows.map(([label, value]) => `<div><dt>${Utils.esc(Lang.t(label))}</dt><dd>${valueOrDash(value)}</dd></div>`).join('')}</dl>
                </div>`;
            $('#uw-review').innerHTML = `
                <p class="hint">${Utils.esc(Lang.t(isNew ? 'uwReviewHintNew' : 'uwReviewHintEdit'))}</p>
                ${section('account', 'uwStepAccount', [
                    ['uwFullName', data.name], ['email', data.email], ['username', data.username],
                    ['role', { user: 'User', admin: 'Admin', superadmin: 'Superadmin' }[data.role]],
                    ['uwPasswordState', data.password ? Lang.t(isNew ? 'uwPasswordSet' : 'uwPasswordChanged') : (isNew ? '' : Lang.t('uwPasswordUnchanged'))],
                    ...(canSetValidity ? [['validUntilInclusiveOptional', data.validityText]] : []),
                    ...(isSuper && data.role !== 'superadmin' ? [['uwLdapLogin', Lang.t(data.ldap ? 'uwYes' : 'uwNo')]] : [])
                ])}
                ${section('org', 'uwStepOrg', [
                    ['uwDepartment', data.department], ['jobTitle', data.jobTitle], ['uwOffice', data.officeLocation],
                    ['uwBuilding', data.profile.building], ['uwRoom', data.profile.room], ['uwEmployeeNumber', data.profile.employee_number],
                    ['uwCostCenter', data.profile.cost_center], ['uwEntryDate', data.entryDateText], ['supervisor', nameOf(data.supervisorUserId)], ['userGroupsLabel', groupNames], ['locationsTab', locationNames]
                ])}
                ${section('contact', 'uwStepContact', [
                    ['phone', data.phone], ['mobile', data.mobile], ['uwWorkDays', schedule], ['uwAvailability', data.profile.availability_note]
                ])}
                ${rights.length ? section('rights', 'uwStepRights', rights) : ''}`;
            modal.querySelectorAll('[data-goto]').forEach(btn => btn.onclick = () => show(btn.dataset.goto));
            if (window.lucide) lucide.createIcons();
        };

        let current = 'account';
        const visited = new Set(['account']);
        const show = stepKey => {
            const list = activeSteps();
            if (!list.some(step => step.key === stepKey)) stepKey = 'review';
            current = stepKey;
            visited.add(stepKey);
            const index = list.findIndex(step => step.key === stepKey);
            modal.querySelectorAll('.wizard-page').forEach(page => { page.hidden = page.dataset.page !== stepKey; });
            modal.querySelectorAll('.wizard-step').forEach(btn => {
                const position = list.findIndex(step => step.key === btn.dataset.step);
                btn.closest('li').hidden = position < 0;
                btn.classList.toggle('is-active', btn.dataset.step === stepKey);
                btn.classList.toggle('is-done', position >= 0 && position < index);
                btn.disabled = isNew && !visited.has(btn.dataset.step);
                btn.setAttribute('aria-selected', String(btn.dataset.step === stepKey));
                const no = btn.querySelector('.wizard-step-no');
                if (no && position >= 0) no.textContent = String(position + 1);
            });
            if (stepKey === 'review') renderReview();
            $('#uw-back').disabled = index === 0;
            $('#uw-next').innerHTML = stepKey === 'review'
                ? `${Icon(isNew ? 'user-plus' : 'save', 15)}${Utils.esc(Lang.t(isNew ? (request ? 'uwCreateAndApprove' : 'createButton') : 'save'))}`
                : `${Utils.esc(Lang.t('uwNext'))}${Icon('arrow-right', 15)}`;
            if (window.lucide) lucide.createIcons();
        };
        const fail = (issue, stepKey) => {
            show(stepKey);
            issue.input?.focus();
            UI.toast(issue.message);
        };
        modal.querySelectorAll('.wizard-step').forEach(btn => btn.onclick = () => {
            // Vorwaerts nur ueber gepruefte Schritte (beim Anlegen); zurueck und beim Bearbeiten frei.
            const list = activeSteps();
            const target = list.findIndex(step => step.key === btn.dataset.step);
            const from = list.findIndex(step => step.key === current);
            if (isNew && target > from) {
                for (const step of list.slice(from, target)) { const issue = validate(step.key); if (issue) return fail(issue, step.key); }
            }
            show(btn.dataset.step);
        });
        $('#uw-role')?.addEventListener('change', () => show(current));
        $('#uw-back').onclick = () => { const list = activeSteps(); const index = list.findIndex(step => step.key === current); if (index > 0) show(list[index - 1].key); };

        const save = async () => {
            for (const step of activeSteps()) { const issue = validate(step.key); if (issue) return fail(issue, step.key); }
            const data = collect();
            const validityVal = parseDate(data.validityText);
            const users = await Store.getUsers();
            const fields = {
                name: data.name, email: data.email, groupIds: data.groupIds, locationIds: data.locationIds, supervisorUserId: data.supervisorUserId,
                department: data.department, phone: data.phone, mobile: data.mobile, jobTitle: data.jobTitle, officeLocation: data.officeLocation,
                profile: data.profile
            };
            if (isNew) {
                users.push({
                    id: Utils.uid(), username: data.username, password: data.password, role: data.role, ...fields,
                    accountValidUntil: canSetValidity ? validityVal : null,
                    ldapLoginEnabled: data.ldap,
                    permissions: isSuper ? { ...data.permissions, canManageRequests: data.canManageRequests, canManageUsers: data.canManageUsers, canViewLogs: data.canViewLogs, canManage2FA: data.canManage2FA } : undefined
                });
            } else {
                const target = users.find(x => x.id === user.id);
                if (!target) return UI.toast(Lang.t('saveFailedGeneric'));
                Object.assign(target, fields);
                if (data.password) target.password = data.password;
                if (isSuper) Object.assign(target, {
                    role: data.role, permissions: data.permissions, ldapLoginEnabled: data.ldap,
                    canManageRequests: data.canManageRequests, canManageUsers: data.canManageUsers, canViewLogs: data.canViewLogs, canManage2FA: data.canManage2FA
                });
                if (canSetValidity) target.accountValidUntil = validityVal;
            }
            const buttons = [$('#uw-next'), $('#uw-save-now')].filter(Boolean);
            buttons.forEach(btn => { btn.disabled = true; });
            const ok = await Store.saveUsers(users);
            buttons.forEach(btn => { btn.disabled = false; });
            if (!ok) {
                const errText = Store.lastError || '';
                return UI.toast(errText.includes('email_taken') ? Lang.t('emailTakenError')
                    : errText.includes('last_superadmin') ? Lang.t('lastSuperadminError')
                    : errText.includes('username_taken') ? Lang.t('usernameTakenError')
                    : errText.includes('commonPassword') ? Lang.t('uwPasswordGuessable')
                    : errText.includes('password_policy_failed') ? Lang.t('uwPasswordPolicyFailed')
                    : Lang.t('saveFailedGeneric'));
            }
            if (request && !(await Store.decideAccountRequest(request.id, 'approved'))) {
                modal.remove();
                await AdminBoard.renderRequests();
                return UI.toast(Lang.t('uwRequestNotUpdated'));
            }
            modal.remove();
            if (request) await AdminBoard.renderRequests();
            else if (q('#user-man-modal.open')) AdminBoard.renderUserManager(viewContext);
            UI.toast(Lang.t(request ? 'uwRequestApprovedToast' : isNew ? 'uwCreatedToast' : 'savedToast'));
            // Neues Konto: gleich den Einrichtungscode fuer die Zwei-Faktor-Anmeldung anbieten -- ohne ihn (und ohne
            // Mailversand) kann die Person ihren zweiten Faktor bei der ersten Anmeldung nicht einrichten.
            const created = (Store.lastCreatedUsers || [])[0];
            const mayCreateCode = isSuper || (!!currentUser?.canManage2FA && created?.role === 'user');
            if (created && mayCreateCode) AdminBoard.offerMfaEnrollCode(created);
        };
        $('#uw-next').onclick = () => {
            if (current === 'review') return save();
            const issue = validate(current);
            if (issue) return fail(issue, current);
            const list = activeSteps();
            show(list[list.findIndex(step => step.key === current) + 1].key);
        };
        if ($('#uw-save-now')) $('#uw-save-now').onclick = save;
        show('account');
        $('#uw-name').focus();
    }
});
