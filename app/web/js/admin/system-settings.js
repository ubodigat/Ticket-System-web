/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen
import { q, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { ServerSettings } from '../server-settings.js';
import { RetentionSettings } from '../retention-settings.js';
import { AuditForwardSettings } from '../audit-forward-settings.js';
import { WebhookSettings } from '../webhook-settings.js';
import { MonitoringSettings } from '../monitoring-settings.js';
import { ticketNumberFormatProblem, buildTicketNumberPreview } from '../ticket-helpers.js';
import { AdminBoard } from './core.js';
import { settingsMarkup } from './settings-markup.js';
import { fillSystemSettings } from './settings-fill.js';
import { saveSystemSettings } from './settings-save.js';

// Einmalig nach dem Aufbau: Navigation, Suche, Rechte und Knoepfe.
async function bindSystemSettings(modal, { isSuper, allowedTabs, can }) {
    modal.querySelector('#sys-save-head').onclick = () => q('#sys-save')?.click();
    ['#sys-update', '#sys-backup'].forEach(id => modal.querySelector(id).addEventListener('click', AdminBoard.handleCopyClick));
    modal.querySelector('#sys-backup-create').onclick = () => AdminBoard.openBackupCreate();
    modal.querySelector('#sys-backup-restore').onclick = () => AdminBoard.openBackupRestore();
    const company = modal.querySelector('#sys-company');
    const headings = [...company.querySelectorAll('.settings-section-title')];
    const numbering = headings.find(heading => heading.textContent === Lang.t('ticketNumbersForNewTickets'));
    const approval = headings.find(heading => heading.textContent === Lang.t('supervisorApprovals'));
    const moveFrom = (start, target) => {
        const nodes = []; for (let node = start; node; node = node.nextSibling) nodes.push(node);
        nodes.forEach(node => target.appendChild(node));
    };
    if (approval) moveFrom(approval, modal.querySelector('#sys-approvals'));
    const slaHeading = [...modal.querySelectorAll('#sys-general .settings-section-title')].find(heading => heading.textContent === Lang.t('resolutionDeadlinePerPriority'));
    if (slaHeading) moveFrom(slaHeading, modal.querySelector('#sys-sla'));
    if (numbering) numbering.dataset.permission = 'settingsTicketNumbers';
    const updatePanel = modal.querySelector('#sys-update');
    const preferences = await Store.getPersonalPreferences(true);
    modal.querySelectorAll('.tab-content').forEach(panel => {
        if (!panel.firstElementChild?.classList.contains('settings-section-title')) {
            const heading = document.createElement('div'); heading.className = 'settings-section-title';
            heading.textContent = modal.querySelector(`[data-tab="${panel.id}"]`)?.textContent.trim() || panel.id;
            panel.prepend(heading);
        }
        [...panel.querySelectorAll('.settings-section-title')].forEach((heading, index) => {
            const key = `${panel.id}:${index}`;
            const details = document.createElement('details');
            details.className = 'settings-section';
            details.dataset.preferenceKey = key;
            if (heading.dataset.permission) details.dataset.permission = heading.dataset.permission;
            else if (panel.id === 'sys-company') details.dataset.permission = 'settingsCompany';
            details.open = !preferences.collapsedSections?.[key];
            const summary = document.createElement('summary');
            while (heading.firstChild) summary.appendChild(heading.firstChild);
            const nodes = [];
            for (let node = heading.nextSibling; node && !(node.nodeType === 1 && node.classList.contains('settings-section-title')); node = node.nextSibling) nodes.push(node);
            heading.replaceWith(details); details.appendChild(summary);
            nodes.forEach(node => details.appendChild(node));
            details._preferenceOpen = details.open;
            details.addEventListener('toggle', () => {
                if (details.open === details._preferenceOpen) return;
                details._preferenceOpen = details.open;
                Store.patchPersonalPreferences({ collapsedSections: { [key]: !details.open } })
                    .catch(error => UI.toast(error.message));
            });
        });
    });

    // Einstellungssuche: zeigt alle passenden Abschnitte aller Bereiche untereinander; aufgeklappt
    // wird nur fuer die Suche (der gespeicherte Auf-/Zuklapp-Zustand bleibt unveraendert).
    const searchInput = modal.querySelector('#sys-settings-search');
    const content = modal.querySelector('.sys-settings-content');
    const panels = [...content.querySelectorAll(':scope > .tab-content')];
    panels.forEach(panel => { panel.dataset.searchTitle = modal.querySelector(`.sys-settings-nav [data-tab="${panel.id}"]`)?.textContent.trim() || ''; });
    const runSettingsSearch = () => {
        const term = searchInput.value.trim().toLocaleLowerCase();
        content.classList.toggle('is-searching', !!term);
        let total = 0;
        panels.forEach(panel => {
            const nav = modal.querySelector(`.sys-settings-nav [data-tab="${panel.id}"]`);
            const moduleOff = (nav?.dataset.module && Store.modules[nav.dataset.module] === false) || panel.dataset.locked === '1';
            let hits = 0;
            panel.querySelectorAll('details.settings-section').forEach(section => {
                if (term && !('searchOpen' in section.dataset)) section.dataset.searchOpen = section.open ? '1' : '0';
                const match = !!term && !moduleOff && !section.dataset.locked && `${panel.dataset.searchTitle} ${section.textContent}`.toLocaleLowerCase().includes(term);
                section.classList.toggle('search-miss', !!term && !match);
                if (match) { hits++; section._preferenceOpen = true; section.open = true; }
                if (!term && 'searchOpen' in section.dataset) {
                    const wasOpen = section.dataset.searchOpen === '1';
                    delete section.dataset.searchOpen;
                    section._preferenceOpen = wasOpen; section.open = wasOpen;
                }
            });
            panel.classList.toggle('search-hit', hits > 0);
            nav?.classList.toggle('has-search-hits', hits > 0);
            total += hits;
        });
        modal.querySelector('#sys-search-empty').hidden = !term || total > 0;
    };
    searchInput.addEventListener('input', runSettingsSearch);
    searchInput.addEventListener('keydown', event => { if (event.key === 'Escape' && searchInput.value) { event.stopPropagation(); searchInput.value = ''; runSettingsSearch(); } });

    // Tab Logic
    modal.querySelectorAll('.tab-btn').forEach(btn => {
        btn.onclick = () => {
            if (searchInput.value) { searchInput.value = ''; runSettingsSearch(); }
            modal.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            modal.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
            q('#' + btn.dataset.tab).classList.add('active');
            if (btn.dataset.tab === 'sys-update') { AdminBoard.renderSystemInfo(); AdminBoard.renderUpdateStatus(); }
            else clearTimeout(AdminBoard.updatePollTimer);
            if (btn.dataset.tab === 'sys-backup') AdminBoard.renderBackupStatus();
            if (btn.dataset.tab === 'sys-categories') AdminBoard.renderCategorySettings();
            if (btn.dataset.tab === 'sys-locations') AdminBoard.renderLocationSettings();
            if (btn.dataset.tab === 'sys-announcements') AdminBoard.renderAnnouncementSettings();
            if (btn.dataset.tab === 'sys-secrets') AdminBoard.renderSecretManager(q('#sys-secrets-body'));
            if (btn.dataset.tab === 'sys-satisfaction') AdminBoard.renderSatisfactionSummary();
            if (btn.dataset.tab === 'sys-retention') { RetentionSettings.open(AdminBoard.confirmStepUp); AuditForwardSettings.open(AdminBoard.confirmStepUp); }
            if (btn.dataset.tab === 'sys-monitoring') MonitoringSettings.open(AdminBoard.confirmStepUp);
            if (btn.dataset.tab === 'sys-webhooks') WebhookSettings.open(AdminBoard.confirmStepUp, AdminBoard.openDialog);
            if (btn.dataset.tab === 'sys-domain') ServerSettings.open(AdminBoard.confirmStepUp);
            else ServerSettings.stop();
            if (window.lucide) lucide.createIcons();
        };
    });

    modal.querySelectorAll('.close-m').forEach(b => b.onclick = () => {
        modal.classList.remove('open');
        clearTimeout(AdminBoard.updatePollTimer);
        ServerSettings.stop();
    });
    q('#sys-update-check').onclick = () => AdminBoard.renderUpdateStatus();
    q('#sys-goto-categories').onclick = () => modal.querySelector('.sys-settings-nav [data-tab="sys-categories"]')?.click();
    q('#sys-cat-search').oninput = () => AdminBoard.renderCategorySettings();
    q('#sys-cat-add').onclick = () => AdminBoard.openEditCategoryModal(null);
    q('#sys-cat-groups').hidden = !isSuper;
    q('#sys-cat-groups').onclick = () => AdminBoard.openUserManager('groups');
    // Nur freigegebene Reiter und Abschnitte zeigen (Server prueft zusaetzlich jeden Schluessel).
    modal.querySelectorAll('.sys-settings-nav .tab-btn').forEach(btn => { btn.hidden = !allowedTabs.includes(btn.dataset.tab); });
    modal.querySelectorAll('.sys-settings-content > .tab-content').forEach(panel => { if (!allowedTabs.includes(panel.id)) panel.dataset.locked = '1'; });
    modal.querySelectorAll('details[data-permission]').forEach(section => { if (!can(section.dataset.permission)) { section.hidden = true; section.dataset.locked = '1'; } });
    modal.querySelectorAll('.sys-nav-group-label').forEach(label => {
        const buttons = []; for (let node = label.nextElementSibling; node && !node.classList.contains('sys-nav-group-label'); node = node.nextElementSibling) buttons.push(node);
        label.hidden = !buttons.some(btn => !btn.hidden);
    });
    q('#sys-update-run').onclick = async () => {
        // Commit-Pinning: Ziel ist IMMER der freigegebene bzw. neueste und hier angezeigte
        // Commit -- die Person bestätigt genau das, was sie auf dem Bildschirm sieht (update.ts).
        const status = AdminBoard._lastUpdateStatus || {};
        const targetCommit = status.armed && status.armedCommit !== status.localCommit ? status.armedCommit : null;
        if (!targetCommit) { UI.toast(Lang.t('updNotApprovedToast')); await AdminBoard.renderUpdateStatus(); return; }
        const stepUp = await AdminBoard.confirmStepUp(Lang.t('updateConfirmMessage'), targetCommit.slice(0, 12));
        if (!stepUp) return;
        q('#sys-update-run').disabled = true;
        const result = await Store.runUpdate(targetCommit, stepUp.password, stepUp.totpCode);
        if (!result || ![200, 202].includes(result.httpStatus)) {
            const msg = result?.error === 'wrong_password' ? Lang.t('wrongPassword')
                : result?.error === 'invalid_totp_code' ? Lang.t('invalidMfaCode')
                : result?.error === 'commit_mismatch' ? Lang.t('commitMismatchError')
                : result?.error === 'update_not_armed' ? Lang.t('updNotApprovedToast')
                : Lang.t('updateDisabledOrUnreachable');
            UI.toast(msg);
            await AdminBoard.renderUpdateStatus();
            return;
        }
        UI.toast(Lang.t('updateStartedToast'));
        await AdminBoard.renderUpdateStatus();
    };
}

Object.assign(AdminBoard, {
    // SLA-Felder: intern wird immer in Stunden gespeichert, angezeigt wird in der
    // Einheit, die sich am natürlichsten liest (volle Tage als "Tage", sonst "Stunden").
    setSlaField: (key, hours) => {
        const input = q(`#sys-sla-${key}`);
        const unitSelect = q(`#sys-sla-${key}-unit`);
        if (!input || !unitSelect) return;
        const asDays = hours >= 24 && hours % 24 === 0;
        unitSelect.value = asDays ? 'days' : 'hours';
        input.value = asDays ? hours / 24 : hours;
    },
    getSlaField: (key, fallbackHours) => {
        const input = q(`#sys-sla-${key}`);
        const unitSelect = q(`#sys-sla-${key}-unit`);
        const raw = parseFloat(input?.value);
        const value = Number.isFinite(raw) && raw > 0 ? raw : fallbackHours;
        return unitSelect?.value === 'days' ? value * 24 : value;
    },

    roleLabel: { get user() { return Lang.t('notifRoleUsers'); }, get admin() { return Lang.t('notifRoleAdmins'); } },
    renderNotifMatrix: (container, policy) => {
        if (!container) return;
        const rows = [];
        Object.entries(Store.notifTypeMeta).forEach(([type, meta]) => {
            meta.roles.forEach(role => {
                const rule = policy[type]?.[role] || { appLocked: false, emailLocked: false, mobileLocked: false, defaultApp: true, defaultEmail: false, defaultMobile: true };
                rows.push(`
                    <div class="notif-matrix-row" data-notif-type="${type}" data-notif-role="${role}">
                        <div class="notif-matrix-label"><strong>${Utils.esc(meta.label)}</strong><span>${Utils.esc(AdminBoard.roleLabel[role])}</span></div>
                        <label class="check-row compact"><input type="checkbox" class="nm-default-app" ${rule.defaultApp ? 'checked' : ''}>${Utils.esc(Lang.t('notifInAppDefault'))}</label>
                        <label class="check-row compact"><input type="checkbox" class="nm-default-email" ${rule.defaultEmail ? 'checked' : ''}>${Utils.esc(Lang.t('notifEmailDefault'))}</label>
                        <label class="check-row compact"><input type="checkbox" class="nm-default-mobile" ${rule.defaultMobile !== false ? 'checked' : ''}>${Utils.esc(Lang.t('notifMobileDefault'))}</label>
                        <label class="check-row compact"><input type="checkbox" class="nm-app-configurable" ${!rule.appLocked ? 'checked' : ''}>${Utils.esc(Lang.t('notifInAppConfigurable'))}</label>
                        <label class="check-row compact"><input type="checkbox" class="nm-email-configurable" ${!rule.emailLocked ? 'checked' : ''}>${Utils.esc(Lang.t('notifEmailConfigurable'))}</label>
                        <label class="check-row compact"><input type="checkbox" class="nm-mobile-configurable" ${!rule.mobileLocked ? 'checked' : ''}>${Utils.esc(Lang.t('notifMobileConfigurable'))}</label>
                    </div>`);
            });
        });
        container.innerHTML = rows.join('');
        const originalRows = [...container.querySelectorAll('.notif-matrix-row')];
        container.replaceChildren();
        for (const role of ['user', 'admin']) {
            const group = document.createElement('section'); group.className = 'notif-role-section';
            const heading = document.createElement('h4'); heading.textContent = role === 'user' ? Lang.t('users') : Lang.t('admins');
            group.appendChild(heading);
            originalRows.filter(row => row.dataset.notifRole === role).forEach(row => group.appendChild(row));
            container.appendChild(group);
        }
    },
    readNotifMatrix: (container) => {
        const policy = {};
        if (!container) return policy;
        container.querySelectorAll('.notif-matrix-row').forEach(row => {
            const type = row.dataset.notifType;
            const role = row.dataset.notifRole;
            policy[type] = policy[type] || {};
            policy[type][role] = {
                defaultApp: row.querySelector('.nm-default-app').checked,
                defaultEmail: row.querySelector('.nm-default-email').checked,
                defaultMobile: row.querySelector('.nm-default-mobile').checked,
                appLocked: !row.querySelector('.nm-app-configurable').checked,
                emailLocked: !row.querySelector('.nm-email-configurable').checked,
                mobileLocked: !row.querySelector('.nm-mobile-configurable').checked
            };
        });
        return policy;
    },

    // Vorschau je Ticketnummer-Vorlage (mit Beispielnummer 42) und Pruefung aller Vorlagen,
    // Kuerzel und des Praefix. Liefert das erste Problem ({ input, message }) oder null.
    renderTicketNumberPreviews: (modal) => {
        const prefixInput = modal.querySelector('#sys-ticket-number-prefix');
        const prefix = prefixInput.value.trim();
        const padding = Math.max(1, Math.min(12, parseInt(modal.querySelector('#sys-ticket-number-padding').value, 10) || 5));
        const timeZone = modal.querySelector('#sys-company-timezone')?.value || 'Europe/Berlin';
        const defaultInput = modal.querySelector('#sys-ticket-number-format');
        const defaultFormat = defaultInput.value.trim() || (prefix ? '{prefix}-{number}' : '{number}');
        let firstIssue = null;
        const flag = (input, message) => {
            input.classList.toggle('is-invalid', !!message);
            if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
            if (message && !firstIssue) firstIssue = { input, message };
        };
        flag(prefixInput, /^[A-Za-z0-9_.-]*$/.test(prefix) ? null : Lang.t('ticketPrefixInvalid'));
        const codes = {};
        modal.querySelectorAll('[data-ticket-code]').forEach(input => {
            const code = input.value.trim();
            flag(input, !code || /^[A-Za-z0-9]{1,12}$/.test(code) ? null : Lang.t('ticketCodeInvalid'));
            codes[input.dataset.ticketCode] = code;
        });
        modal.querySelectorAll('[data-ticket-format]').forEach(input => {
            const category = input.dataset.ticketCategory || null;
            const own = input.value.trim();
            const format = own || defaultFormat;
            const preview = modal.querySelector(`[data-preview-for="${input.id}"]`);
            const problem = own || !category ? ticketNumberFormatProblem(format) : null;
            const example = problem ? '' : buildTicketNumberPreview({ format, prefix, padding, category, code: category ? codes[category] : '', timeZone });
            const longest = problem ? '' : buildTicketNumberPreview({ format, prefix, padding, category, code: category ? codes[category] : '', timeZone, sequence: Number('9'.repeat(Math.max(6, padding))) });
            const message = problem ? Lang.t(`ticketFormat_${problem}`) : longest.length > 32 ? Lang.format('ticketNumberTooLongHint', { max: 32 }) : null;
            flag(input, message);
            if (preview) {
                preview.classList.toggle('is-invalid', !!message);
                preview.textContent = message || Lang.format(own || !category ? 'ticketNumberPreview' : 'ticketNumberPreviewDefault', { example });
            }
        });
        return firstIssue;
    },

    // Firmenlogo: verschluesselter Upload, ausgeliefert ueber /api/v2/branding/logo (siehe server domain/companyLogo.ts).
    COMPANY_LOGO_TYPES: ['image/png', 'image/jpeg'],
    COMPANY_LOGO_MAX_BYTES: 200 * 1024 * 1024,
    companyLogoUrl: (settings) => {
        const id = settings?.companyBrandingConfig?.logoUploadId;
        return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? `/api/v2/branding/logo?v=${encodeURIComponent(id)}` : '';
    },
    // Merkt sich das (noch nicht gespeicherte) Logo der Unternehmenseinstellungen und zeigt die Vorschau.
    setCompanyLogo: (id, objectUrl = null, hint = '') => {
        const previous = AdminBoard.companyLogoState;
        if (previous?.objectUrl && previous.objectUrl !== objectUrl) URL.revokeObjectURL(previous.objectUrl);
        AdminBoard.companyLogoState = { id: id || null, objectUrl };
        const preview = q('#sys-company-logo-preview');
        if (!preview) return;
        const src = objectUrl || AdminBoard.companyLogoUrl({ companyBrandingConfig: { logoUploadId: id } });
        preview.innerHTML = src ? `<img src="${Utils.esc(src)}" alt="${Utils.esc(Lang.t('companyLogo'))}">` : `<span>${Utils.esc(Lang.t('companyLogoNone'))}</span>`;
        q('#sys-company-logo-remove').hidden = !id;
        q('#sys-company-logo-hint').textContent = hint || Lang.t('companyLogoHint');
    },

    // Verstaendliche Meldung zu einer abgelehnten Speicherung der Systemeinstellungen.
    settingsSaveErrorMessage: (raw) => {
        let error = {};
        try { error = JSON.parse(raw || '{}'); } catch { error = {}; }
        if (error.error === 'ticket_number_too_long') return Lang.format('ticketNumberTooLong', { example: error.example || '', max: error.max || 32 });
        if (error.error === 'padding_too_low') return Lang.format('ticketPaddingTooLow', { min: error.minRequired || '' });
        if (error.error === 'passkey_policy_requires_configured_https_domain') return Lang.t('passkeyPolicyNeedsAddress');
        if (error.error === 'invalid_company_logo') return Lang.t('companyLogoInvalid');
        if (raw?.includes('https_url_required')) return Lang.t('legalUrlInvalid');
        const fields = error.details?.fieldErrors || {};
        const ticketField = ['ticketNumberFormat', 'ticketNumberCategoryFormats', 'ticketNumberCategoryCodes'].find(key => fields[key]);
        if (ticketField) {
            const code = String(fields[ticketField][0] || '');
            return Lang.t(code === 'invalid_code' ? 'ticketCodeInvalid' : code === 'invalid_prefix' ? 'ticketPrefixInvalid' : `ticketFormat_${code}`) || Lang.t('systemSettingsSaveFailed');
        }
        return Lang.t('systemSettingsSaveFailed');
    },

    // Einstellungsbereiche je Recht (Server: domain/adminPermissions.ts SETTINGS_SECTION_KEYS).
    SETTINGS_SECTION_KEYS: {
        settingsGeneral: ['portalName', 'autoArchiveClosedAfterDays', 'uploadConfig', 'avatarConfig', 'appearanceConfig', 'timeTrackingConfig', 'defaultPrio',
            'waitingReminderDays', 'waitingAutoCloseDays', 'waitingAfterAction', 'waitingReminderEnabled'],
        settingsTicketForm: ['ticketFormConfig'],
        settingsSla: ['slaHoursByPriority', 'showSlaToUsers', 'businessHours', 'slaCalendars'],
        settingsApprovals: ['approvalWorkflow'],
        settingsDevices: ['deviceConfig'],
        satisfactionReports: ['satisfactionConfig'],
        settingsCompany: ['companyName', 'companyBrandingConfig'],
        settingsTicketNumbers: ['ticketNumberFormat', 'ticketNumberCategoryFormats', 'ticketNumberCategoryCodes'],
        settingsNotifications: ['notifPolicy', 'notifConfig']
    },
    SETTINGS_TAB_PERMISSIONS: {
        'sys-general': ['settingsGeneral'], 'sys-ticketform': ['settingsTicketForm'], 'sys-categories': ['settingsCategories'],
        'sys-sla': ['settingsSla'], 'sys-approvals': ['settingsApprovals'], 'sys-notifications': ['settingsNotifications'],
        'sys-company': ['settingsCompany', 'settingsTicketNumbers'], 'sys-locations': ['canManageUsers'],
        'sys-devices': ['settingsDevices'], 'sys-satisfaction': ['satisfactionReports'], 'sys-announcements': ['announcements'],
        'sys-secrets': ['secrets']
    },
    // Reiter der Systemeinstellungen, die eine Person oeffnen darf (Superadmin: alle).
    settingsTabs: (user) => {
        const all = ['sys-general', 'sys-ticketform', 'sys-categories', 'sys-locations', 'sys-modules', 'sys-sla', 'sys-approvals',
            'sys-monitoring', 'sys-devices', 'sys-satisfaction', 'sys-announcements', 'sys-secrets', 'sys-security',
            'sys-profiles', 'sys-notifications', 'sys-email', 'sys-ldap', 'sys-company', 'sys-retention', 'sys-webhooks', 'sys-domain', 'sys-backup', 'sys-update'];
        if (user?.role === 'superadmin') return all;
        if (user?.role !== 'admin') return [];
        // Reiter abgeschalteter Module gibt es fuer Admins nicht (nur Superadmins schalten Module um).
        const moduleOff = { 'sys-sla': Store.modules.sla === false, 'sys-approvals': Store.modules.approvals === false,
            'sys-devices': !Store.modules.devices, 'sys-satisfaction': !Store.modules.satisfaction, 'sys-announcements': !Store.modules.announcements,
            'sys-secrets': !Store.modules.secrets };
        const has = perm => (perm === 'canManageUsers' ? user.canManageUsers === true : user.permissions?.[perm] === true);
        return all.filter(tab => !moduleOff[tab] && (AdminBoard.SETTINGS_TAB_PERMISSIONS[tab] || []).some(has));
    },
    // Konto-Selbstverwaltung (Felder wie Store.SELF_SERVICE_FIELDS) und Kontaktangaben fuer Admins.
    SELF_FIELD_GROUPS: [
        ['uwStepAccount', [['name', 'name'], ['email', 'email']]],
        ['uwStepOrg', [['department', 'uwDepartment'], ['jobTitle', 'jobTitle'], ['officeLocation', 'uwOffice'], ['building', 'uwBuilding'], ['room', 'uwRoom'],
            ['employeeNumber', 'uwEmployeeNumber'], ['costCenter', 'uwCostCenter'], ['entryDate', 'uwEntryDate']]],
        ['uwStepContact', [['phone', 'phone'], ['mobile', 'mobile'], ['workDays', 'uwWorkDays'], ['availability', 'uwAvailability']]]
    ],
    CONTACT_FIELDS: [['email', 'email'], ['phone', 'phone'], ['mobile', 'mobile'], ['department', 'uwDepartment'], ['jobTitle', 'jobTitle'],
        ['officeLocation', 'uwOffice'], ['building', 'uwBuilding'], ['room', 'uwRoom'], ['supervisor', 'supervisor'], ['groups', 'userGroupsLabel'],
        ['workTimes', 'uwWorkDays'], ['availability', 'uwAvailability'], ['employeeNumber', 'uwEmployeeNumber'], ['costCenter', 'uwCostCenter'], ['entryDate', 'uwEntryDate']],
    DEFAULT_CONTACT_FIELDS: ['email', 'phone', 'department'],

    // tab: Reiter, der geoeffnet werden soll (z. B. 'sys-categories'); options.groupId filtert die Kategorien.
    openSystemSettings: async (tab = null, options = {}) => {
        const bringSettingsForward = () => {
            const target = q('#sys-settings-modal');
            if (target) target.style.zIndex = String(Math.max(100, ...[...document.querySelectorAll('.modal-overlay.open')].filter(el => el !== target).map(el => Number(getComputedStyle(el).zIndex) || 100)) + 1);
        };
        bringSettingsForward();
        if (typeof tab !== 'string') tab = null;
        const actor = await Store.currentUser();
        const isSuper = actor?.role === 'superadmin';
        const allowedTabs = AdminBoard.settingsTabs(actor);
        if (!allowedTabs.length) return UI.toast(Lang.t('noSettingsPermission'));
        const can = perm => isSuper || actor?.permissions?.[perm] === true;
        let modal = q('#sys-settings-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'sys-settings-modal';
            modal.className = 'modal-overlay';
            modal.innerHTML = settingsMarkup();
            document.body.appendChild(modal);
            await bindSystemSettings(modal, { isSuper, allowedTabs, can });
        }
        await fillSystemSettings(modal, { isSuper });

        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
        bringSettingsForward();
        // Gewuenschten bzw. ersten erlaubten Reiter oeffnen.
        AdminBoard.categoryFilterGroupId = options.groupId || null;
        const activeTab = modal.querySelector('.sys-settings-nav .tab-btn.active')?.dataset.tab;
        const targetTab = tab && allowedTabs.includes(tab) ? tab : (allowedTabs.includes(activeTab) && !tab ? activeTab : allowedTabs[0]);
        modal.querySelector(`.sys-settings-nav [data-tab="${targetTab}"]`)?.click();
        if (targetTab !== 'sys-categories') AdminBoard.renderCategorySettings();

        const personalPreferences = await Store.getPersonalPreferences(true);
        modal.querySelectorAll('details[data-preference-key]').forEach(details => {
            const open = !personalPreferences.collapsedSections?.[details.dataset.preferenceKey];
            details._preferenceOpen = open; details.open = open;
        });
        q('#sys-save').onclick = () => saveSystemSettings(modal, { isSuper, can });
    }
});
