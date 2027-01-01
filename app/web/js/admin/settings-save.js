/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen: Eingaben pruefen und speichern. can() liefert die Rechte der angemeldeten Person.
import { q, qa } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { UserDash } from '../user-dash.js';
import { SlaSettings } from '../sla-settings.js';
import { Settings } from '../settings.js';
import { AdminBoard } from './core.js';
import { moduleSettingsIssue, moduleToggles, readModuleSettings } from './module-settings.js';

export async function saveSystemSettings(modal, { isSuper, can }) {
    const padding = Math.max(1, Math.min(12, parseInt(q('#sys-ticket-number-padding').value, 10) || 5));
    q('#sys-ticket-number-padding').classList.remove('is-invalid');
    q('#sys-ticket-number-padding').removeAttribute('aria-invalid');
    const ticketNumberIssue = can('settingsTicketNumbers') ? AdminBoard.renderTicketNumberPreviews(modal) : null;
    if (ticketNumberIssue) {
        modal.querySelector(`.sys-settings-nav [data-tab="${ticketNumberIssue.input.closest('.tab-content')?.id || 'sys-company'}"]`)?.click();
        ticketNumberIssue.input.focus();
        return UI.toast(ticketNumberIssue.message);
    }
    const bhHolidays = SlaSettings.readHolidays(q('#sys-bh-holidays').value);
    const siteResult = SlaSettings.readSites(q('#sys-sla-sites'));
    const slaIssue = !can('settingsSla') ? null : SlaSettings.issue(q('#sys-bh-days'))
        || (bhHolidays.invalid ? { field: q('#sys-bh-holidays'), message: Lang.format('holidayInvalid', { value: bhHolidays.invalid }) } : siteResult.problem);
    if (slaIssue) {
        modal.querySelector('.sys-settings-nav [data-tab="sys-sla"]')?.click();
        slaIssue.field?.focus();
        return UI.toast(slaIssue.message);
    }
    const moduleIssue = moduleSettingsIssue();
    if (moduleIssue && (isSuper || can('settingsDevices'))) {
        modal.querySelector(`.sys-settings-nav [data-tab="${moduleIssue.tab}"]`)?.click();
        moduleIssue.input.focus();
        return UI.toast(moduleIssue.message);
    }
    const approvalRules = modal._approvalRules || [];
    const ruleKeys = approvalRules.map(rule => `${rule.type}:${rule.target}`);
    if (can('settingsApprovals') && (approvalRules.some(rule => !rule.target || !rule.userId) || new Set(ruleKeys).size !== ruleKeys.length)) {
        modal.querySelector('.sys-settings-nav [data-tab="sys-approvals"]')?.click();
        return UI.toast(Lang.t('fallbackRulesInvalid'));
    }
    const uploadLimitMb = Number(q('#sys-upload-limit').value);
    if (can('settingsGeneral') && (!Number.isInteger(uploadLimitMb) || uploadLimitMb < 500 || uploadLimitMb > 2000)) {
        modal.querySelector('.sys-settings-nav [data-tab="sys-general"]')?.click();
        q('#sys-upload-limit').focus();
        return UI.toast(Lang.t('uploadLimitInvalid'));
    }
    const accountSelfServiceFields = qa('#sys-profiles [data-self-field]').filter(box => box.checked).map(box => box.dataset.selfField);
    const contactRules = modal._contactRules || { groups: [], users: [] };
    const contactRuleIssue = ['groups', 'users'].find(kind => {
        const targets = contactRules[kind].map(rule => rule.target);
        return targets.some(target => !target) || new Set(targets).size !== targets.length;
    });
    if (isSuper && contactRuleIssue) {
        modal.querySelector('.sys-settings-nav [data-tab="sys-profiles"]')?.click();
        return UI.toast(Lang.t('contactVisibilityInvalid'));
    }
    const contactVisibility = {
        defaults: qa('#sys-profiles [data-cv-default]').filter(box => box.checked).map(box => box.dataset.cvDefault),
        groups: Object.fromEntries(contactRules.groups.map(rule => [rule.target, rule.fields])),
        users: Object.fromEntries(contactRules.users.map(rule => [rule.target, rule.fields]))
    };
    const payload = {
        companyName: q('#sys-company-name').value.trim(),
        portalName: q('#sys-portal-name').value.trim() || 'Support Portal',
        config: {
            autoArchiveClosedAfterDays: Math.max(0, parseInt(q('#sys-auto-archive').value, 10) || 0),
            uploadConfig: { maxFileMb: uploadLimitMb },
            appearanceConfig: { defaultTheme: q('#sys-default-theme').value === 'light' ? 'light' : 'dark' },
            avatarConfig: { enabled: q('#sys-avatars').value !== 'off' },
            waitingReminderDays: Math.max(1, parseInt(q('#sys-wait-remind').value, 10) || 2),
            waitingAfterAction: q('#sys-wait-action').value,
            waitingReminderEnabled: q('#sys-wait-reminder-enabled').checked,
            waitingAutoCloseDays: Math.max(1, parseInt(q('#sys-wait-close').value, 10) || 7),
            defaultPrio: ['Niedrig', 'Normal', 'Hoch'].includes(q('#sys-default-prio').value) ? q('#sys-default-prio').value : 'Normal',
            showSlaToUsers: !!q('#sys-sla-show-users').checked,
            // slaHoursByPriority verlangt ganze Stunden (siehe settings.ts) -- Eingaben in
            // Tagen oder mit Nachkommastellen werden hier in volle Stunden umgerechnet.
            slaHoursByPriority: {
                Niedrig: Math.max(1, Math.round(AdminBoard.getSlaField('low', 72))),
                Normal: Math.max(1, Math.round(AdminBoard.getSlaField('normal', 48))),
                Hoch: Math.max(1, Math.round(AdminBoard.getSlaField('high', 24))),
                Kritisch: Math.max(1, Math.round(AdminBoard.getSlaField('critical', 4)))
            },
            // "enabled" immer explizit mitschicken (auch false) -- sonst würde ein Ausschalten
            // nie beim Server ankommen, weil PATCH /settings bestehende Werte nur ergänzt,
            // nicht ersetzt, und ein weggelassenes Feld folglich den alten Stand behält.
            businessHours: {
                enabled: q('#sys-bh-enabled').checked,
                ...SlaSettings.readDays(q('#sys-bh-days')),
                holidays: bhHolidays.holidays || []
            },
            slaCalendars: siteResult.sites || [],
            timeTrackingConfig: { requireActivity: !!q('#sys-require-activity').checked },
            securityConfig: {
                mfaMode: q('#sys-mfa-mode').value,
                mfaRoles: q('#sys-mfa-roles').value,
                passkeyEveryDays: Number(q('#sys-passkey-days').value),
                passwordPolicy: Object.fromEntries(['minLength', 'minLowercase', 'minUppercase', 'minDigits', 'minSpecial'].map(key => [key, Number(q(`#sys-pw-${key}`).value)])),
                force2FA: 'none',
                sessionTimeout: Math.max(5, parseInt(q('#sys-session-timeout').value, 10) || 480),
                idleTimeoutMinutes: Math.max(1, parseInt(q('#sys-idle-timeout').value, 10) || 60),
                maxLoginAttempts: Math.max(1, parseInt(q('#sys-max-login-attempts').value, 10) || 5),
                lockoutAction: q('#sys-lockout-action').value,
                lockoutMinutes: Math.max(1, parseInt(q('#sys-lockout-minutes').value, 10) || 15)
            },
            notifConfig: {
                accountApproved: q('#notif-account-approved').checked
            },
            notifPolicy: AdminBoard.readNotifMatrix(q('#sys-notif-matrix')),
            emailAdvancedConfig: {
                replyTo: q('#sys-email-replyto').value.trim() || null,
                bccArchive: q('#sys-email-bcc').value.trim() || null,
                template: q('#sys-email-template').value.trim(),
                signature: q('#sys-email-text-signature').value,
                htmlEnabled: q('#sys-email-html-enabled').checked,
                htmlSignature: q('#sys-email-signature').value,
                transportSecurity: q('#sys-email-transport').value,
                certificateValidation: 'strict',
                smimeCertificatePem: q('#sys-email-smime-cert').value,
                smimePrivateKeyPem: q('#sys-email-smime-key').value,
                smimePassphrase: q('#sys-email-smime-pass').value,
                dkimSelector: q('#sys-email-dkim-selector').value.trim(),
                dkimDomain: q('#sys-email-dkim-domain').value.trim(),
                dkimPrivateKeyPem: q('#sys-email-dkim-key').value.trim()
            },
            companyBrandingConfig: {
                department: q('#sys-company-dept').value.trim(),
                logoUploadId: AdminBoard.companyLogoState?.id || undefined,
                supportEmail: q('#sys-company-support').value.trim(),
                phone: q('#sys-company-phone').value.trim(),
                timezone: q('#sys-company-timezone').value.trim() || 'Europe/Berlin',
                location: q('#sys-company-location').value.trim(),
                address: q('#sys-company-address').value,
                imprintUrl: q('#sys-company-imprint').value.trim(),
                privacyUrl: q('#sys-company-privacy').value.trim()
            },
            ticketNumberFormat: {
                prefix: q('#sys-ticket-number-prefix').value.trim(),
                padding,
                format: q('#sys-ticket-number-format').value.trim() || undefined
            },
            ticketNumberCategoryFormats: Object.fromEntries(
                qa('#sys-ticket-category-formats [data-ticket-category]')
                    .map(input => [input.dataset.ticketCategory, input.value.trim()])
                    .filter(([, format]) => format)
            ),
            ticketNumberCategoryCodes: Object.fromEntries(
                qa('#sys-ticket-category-formats [data-ticket-code]')
                    .map(input => [input.dataset.ticketCode, input.value.trim()])
                    .filter(([, code]) => code)
            ),
            accountSelfServiceFields,
            contactVisibility,
            ticketFormConfig: {
                priorityMode: q('input[name="sys-prio-mode"]:checked')?.value === 'priority' ? 'priority' : 'impact',
                showServiceBar: q('#sys-show-service-bar').checked
            },
            modules: { sla: q('#sys-module-sla').checked, approvals: q('#sys-module-approvals').checked, monitoring: q('#sys-module-monitoring').checked, ...moduleToggles() },
            ...readModuleSettings(modal),
            approvalWorkflow: {
                enabled: q('#sys-appr-enabled').checked,
                priorities: qa('.sys-appr-prio:checked').map(cb => cb.value),
                fallbackApproverUserId: modal._approvalFallbackPicker?.getValue() || null,
                fallbackRules: approvalRules.map(rule => ({ type: rule.type, target: rule.target, userId: rule.userId }))
            }
        }
    };
    // Admins senden nur die Bereiche, fuer die sie ein Recht haben.
    if (!isSuper) {
        const allowed = new Set(Object.entries(AdminBoard.SETTINGS_SECTION_KEYS).filter(([perm]) => can(perm)).flatMap(([, keys]) => keys));
        Object.keys(payload.config).forEach(key => { if (!allowed.has(key)) delete payload.config[key]; });
        if (!allowed.has('companyName')) delete payload.companyName;
        if (!allowed.has('portalName')) delete payload.portalName;
        // Nur Kategorien/Tipps freigegeben: die speichern sofort, hier gibt es nichts zu senden.
        if (!Object.keys(payload.config).length && payload.companyName === undefined && payload.portalName === undefined) {
            return UI.toast(Lang.t('systemSettingsSaved'));
        }
    }
    // SMTP und LDAP haben eigene Routen; geaenderte Angaben zuerst speichern, damit kein Erfolg gemeldet wird,
    // wenn sie nicht uebernommen wurden.
    const mailProblem = await modal._saveMailServers?.();
    if (mailProblem) {
        modal.querySelector(`.sys-settings-nav [data-tab="${mailProblem.tab}"]`)?.click();
        return UI.toast(mailProblem.message);
    }
    const ok = await Store.updateServerSettings(payload);
    if (!ok) {
        const message = AdminBoard.settingsSaveErrorMessage(Store.lastError);
        let error = {};
        try { error = JSON.parse(Store.lastError || '{}'); } catch { error = {}; }
        if (error.error === 'padding_too_low') {
            modal.querySelector('.sys-settings-nav [data-tab="sys-company"]')?.click();
            const paddingInput = q('#sys-ticket-number-padding');
            paddingInput.min = String(error.minRequired || 1);
            paddingInput.classList.add('is-invalid');
            paddingInput.setAttribute('aria-invalid', 'true');
            paddingInput.focus();
        } else if (message === Lang.t('systemSettingsSaveFailed')) {
            console.error('Systemeinstellungen speichern fehlgeschlagen:', Store.lastError);
        }
        return UI.toast(message);
    }
    if (can('settingsGeneral')) {
        Store.applyAvatarSetting(q('#sys-avatars').value !== 'off');
        // Ohne eigene Auswahl gilt der neue Standard auch hier sofort.
        Settings.apply(await Store.getSettings());
    }
    if (isSuper) {
        Store.applyModules({ sla: q('#sys-module-sla').checked, approvals: q('#sys-module-approvals').checked, monitoring: q('#sys-module-monitoring').checked, ...moduleToggles() });
        AdminBoard.applyModuleNavigation?.();
        await AdminBoard.renderAnnouncementBanners?.();
    }
    if (q('.kanban-board')) await AdminBoard.render();
    if (q('#user-tickets')) await UserDash.renderList();
    // Der Dialog bleibt offen: Man kann direkt weiter einstellen; geschlossen wird ueber das X.
    UI.toast(Lang.t('systemSettingsSaved'));
}
