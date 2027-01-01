/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen: gespeicherte Werte in den Dialog eintragen und die Felder bedienbar machen.
import { q, qa, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { SlaSettings, timeZones } from '../sla-settings.js';
import { ticketCategoryCode } from '../ticket-helpers.js';
import { AdminBoard } from './core.js';
import { fillModuleSettings } from './module-settings.js';

// Allgemein, Warten auf Antwort, Fristen und Arbeitszeiten
async function fillGeneral({ settings, general, companyBranding }) {
    q('#sys-portal-name').value = general.portalName || 'Support Portal';
    q('#sys-auto-archive').value = general.autoArchiveDays || 0;
    q('#sys-upload-limit').value = settings.uploadConfig?.maxFileMb || 1024;
    q('#sys-default-theme').value = settings.appearanceConfig?.defaultTheme === 'light' ? 'light' : 'dark';
    q('#sys-avatars').value = settings.avatarConfig?.enabled === false ? 'off' : 'on';
    q('#sys-default-prio').value = ['Niedrig', 'Normal', 'Hoch'].includes(general.defaultPrio) ? general.defaultPrio : 'Normal';
    q('#sys-require-activity').checked = settings.timeTrackingConfig?.requireActivity !== false;
    q('#sys-wait-remind').value = general.waitingReminderDays ?? 2;
    q('#sys-wait-close').value = general.waitingAutoCloseDays ?? 7;
    if (!q('#sys-wait-action')) {
        const settingsFields = q('#sys-wait-close').closest('.form-grid') || q('#sys-wait-close').parentElement.parentElement;
        const info = document.createElement('p'); info.className = 'hint waiting-policy-info';
        info.textContent = Lang.current === 'en' ? 'Both periods start when a ticket begins waiting for the user. If enabled, one reminder is sent after the first period. Choose what happens after the second period. A reply ends the waiting period.' : 'Beide Fristen beginnen, sobald das Ticket auf eine Benutzerantwort wartet. Ist die Erinnerung aktiviert, wird nach der ersten Frist einmal erinnert. Für die zweite Frist wählst du die Aktion. Eine Antwort beendet die Wartephase.';
        settingsFields.before(info);
        const controls = document.createElement('div'); controls.className = 'field waiting-policy-controls';
        controls.innerHTML = `<label class="check-row"><input type="checkbox" id="sys-wait-reminder-enabled"><span>${Lang.current === 'en' ? 'Send reminder' : 'Erinnerung versenden'}</span></label><label for="sys-wait-action">${Lang.current === 'en' ? 'Action after the second period' : 'Aktion nach der zweiten Frist'}</label><select id="sys-wait-action"><option value="close">${Lang.current === 'en' ? 'Close automatically and notify user' : 'Automatisch schließen und Benutzer benachrichtigen'}</option><option value="keep_open">${Lang.current === 'en' ? 'Keep waiting; do not close automatically' : 'Weiter warten, nicht automatisch schließen'}</option></select>`;
        settingsFields.after(controls);
    }
    q('#sys-wait-reminder-enabled').checked = general.waitingReminderEnabled !== false;
    q('#sys-wait-action').value = general.waitingAfterAction || 'close';
    const updateWaitingControls = () => { q('#sys-wait-close').disabled = q('#sys-wait-action').value === 'keep_open'; q('#sys-wait-remind').disabled = !q('#sys-wait-reminder-enabled').checked; };
    q('#sys-wait-action').onchange = updateWaitingControls; q('#sys-wait-reminder-enabled').onchange = updateWaitingControls; updateWaitingControls();
    const slaHours = general.slaHours || {};
    AdminBoard.setSlaField('low', slaHours.low ?? 72);
    AdminBoard.setSlaField('normal', slaHours.normal ?? 48);
    AdminBoard.setSlaField('high', slaHours.high ?? 24);
    AdminBoard.setSlaField('critical', slaHours.critical ?? 4);
    q('#sys-sla-show-users').checked = !!general.showSlaToUsers;

    const businessHours = general.businessHours || {};
    q('#sys-bh-enabled').checked = !!businessHours.enabled;
    SlaSettings.fillDays(q('#sys-bh-days'), businessHours);
    q('#sys-bh-holidays').value = SlaSettings.holidaysText(businessHours.holidays);
    q('#sys-bh-zone').textContent = Lang.format('slaZoneHint', { zone: (companyBranding.timezone || 'Europe/Berlin').replaceAll('_', ' ') });
    const siteGroups = await Store.getGroups().catch(() => []);
    SlaSettings.renderSites(q('#sys-sla-sites'), general.slaCalendars, siteGroups);
    q('#sys-sla-site-add').onclick = () => SlaSettings.addSite(q('#sys-sla-sites'), null, siteGroups);
}

// Unternehmen und Ticketnummern
async function fillCompany({ company, companyBranding, modal }) {
    q('#sys-company-name').value = company.name || '';
    q('#sys-company-dept').value = companyBranding.department || '';
    AdminBoard.setCompanyLogo(companyBranding.logoUploadId || null);
    q('#sys-company-logo-remove').onclick = () => AdminBoard.setCompanyLogo(null, null, Lang.t('companyLogoRemovedHint'));
    q('#sys-company-logo-file').value = '';
    q('#sys-company-logo-file').onchange = async (e) => {
        const input = e.target;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        // Grenzen wie auf dem Server (domain/companyLogo.ts): PNG oder JPEG, hoechstens 200 MB.
        if (!AdminBoard.COMPANY_LOGO_TYPES.includes(file.type)) return UI.toast(Lang.t('companyLogoType'));
        if (file.size > AdminBoard.COMPANY_LOGO_MAX_BYTES) return UI.toast(Lang.t('companyLogoTooLarge'));
        const previous = AdminBoard.companyLogoState || {};
        input.disabled = true;
        q('#sys-company-logo-hint').textContent = Lang.t('companyLogoUploading');
        try {
            const saved = await Store.saveChunkedAttachment(file, { purpose: 'company_logo' });
            AdminBoard.setCompanyLogo(saved.id, URL.createObjectURL(file),
                Lang.format('companyLogoUploaded', { name: file.name, size: (file.size / (1024 * 1024)).toFixed(1) }));
        } catch (error) {
            UI.toast(Store.uploadErrorMessage(Object.assign(error || {}, { fileName: file.name })));
            AdminBoard.setCompanyLogo(previous.id || null, previous.objectUrl || null);
        } finally { input.disabled = false; }
    };
    q('#sys-company-support').value = companyBranding.supportEmail || '';
    q('#sys-company-phone').value = companyBranding.phone || '';
    const timezoneSelect = q('#sys-company-timezone');
    timezoneSelect.replaceChildren(...timeZones(companyBranding.timezone).map(zone => { const option = document.createElement('option'); option.value = zone; option.textContent = zone.replaceAll('_', ' '); return option; }));
    timezoneSelect.value = companyBranding.timezone || 'Europe/Berlin';
    q('#sys-company-location').value = companyBranding.location || '';
    q('#sys-company-address').value = companyBranding.address || '';
    q('#sys-company-imprint').value = companyBranding.imprintUrl || '';
    q('#sys-company-privacy').value = companyBranding.privacyUrl || '';
    q('#sys-ticket-number-format').value = company.ticketNumberFormat || '{prefix}-{number}';
    q('#sys-ticket-number-prefix').value = company.ticketNumberPrefix || '';
    q('#sys-ticket-number-padding').value = company.ticketNumberPadding || 5;
    {
        const categoryFormatList = q('#sys-ticket-category-formats');
        const categoryFormatValues = { ...(company.ticketNumberCategoryFormats || {}) };
        const categoryCodeValues = { ...(company.ticketNumberCategoryCodes || {}) };
        const categories = (await Store.getCategories()).filter(c => !c.archived);
        categoryFormatList.innerHTML = categories.length ? `
            <div class="ticket-number-category-row is-head" aria-hidden="true"><span>${Lang.t('ticketCategoryColumn')}</span><span>${Lang.t('ticketCategoryCode')}</span><span>${Lang.t('ticketCategoryFormat')}</span></div>
            ${categories.map((c, index) => `
            <div class="ticket-number-category-row">
                <label for="sys-ticket-cat-format-${index}">${Utils.esc(c.name)}</label>
                <input type="text" maxlength="12" data-ticket-code="${Utils.esc(c.name)}" placeholder="${Utils.esc(ticketCategoryCode(c.name))}" value="${Utils.esc(categoryCodeValues[c.name] || '')}" aria-label="${Utils.esc(Lang.format('ticketCategoryCodeFor', { name: c.name }))}">
                <div class="ticket-number-category-format">
                    <input type="text" maxlength="64" id="sys-ticket-cat-format-${index}" data-ticket-format data-ticket-category="${Utils.esc(c.name)}" placeholder="${Utils.esc(Lang.t('ticketUseDefaultFormat'))}" value="${Utils.esc(categoryFormatValues[c.name] || '')}">
                    <div class="ticket-number-preview" data-preview-for="sys-ticket-cat-format-${index}"></div>
                </div>
            </div>`).join('')}` : `<div class="empty-state compact">${Lang.t('noCategoriesCreated')}</div>`;
        // Bausteine fuegen an der Cursorposition des zuletzt gewaehlten Formatfelds ein.
        let tokenTarget = q('#sys-ticket-number-format');
        modal.querySelectorAll('[data-ticket-format]').forEach(input => input.addEventListener('focus', () => { tokenTarget = input; }));
        modal.querySelectorAll('.ticket-token').forEach(button => {
            button.onmousedown = event => event.preventDefault();
            button.onclick = () => {
                AdminBoard.insertTextAtCursor(tokenTarget, button.dataset.token);
                AdminBoard.renderTicketNumberPreviews(modal);
            };
        });
        // Ab 5 Kategorien: Suche ueber der Liste der Kategorieformate.
        q('#sys-ticket-cat-search-box')?.remove();
        if (categories.length >= 5) {
            const searchBox = document.createElement('div');
            searchBox.id = 'sys-ticket-cat-search-box';
            searchBox.className = 'module-search ticket-cat-search';
            searchBox.innerHTML = `${Icon('search', 16)}<input type="search" class="section-search" placeholder="${Utils.esc(Lang.t('categorySearchPlaceholder'))}" aria-label="${Utils.esc(Lang.t('categorySearchPlaceholder'))}">`;
            categoryFormatList.before(searchBox);
            const empty = document.createElement('div');
            empty.className = 'empty-state compact'; empty.hidden = true; empty.textContent = Lang.t('noCategoriesFound');
            categoryFormatList.appendChild(empty);
            searchBox.querySelector('input').oninput = event => {
                const term = event.target.value.trim().toLocaleLowerCase();
                let hits = 0;
                categoryFormatList.querySelectorAll('.ticket-number-category-row:not(.is-head)').forEach(row => {
                    const match = !term || row.querySelector('label').textContent.toLocaleLowerCase().includes(term);
                    row.hidden = !match;
                    if (match) hits++;
                });
                empty.hidden = hits > 0;
            };
        }
        ['#sys-ticket-number-format', '#sys-ticket-number-prefix', '#sys-ticket-number-padding', '#sys-company-timezone'].forEach(selector => q(selector)?.addEventListener('input', () => AdminBoard.renderTicketNumberPreviews(modal)));
        q('#sys-company-timezone')?.addEventListener('change', () => AdminBoard.renderTicketNumberPreviews(modal));
        categoryFormatList.addEventListener('input', () => AdminBoard.renderTicketNumberPreviews(modal));
        AdminBoard.renderTicketNumberPreviews(modal);
    }
}

// Sicherheit, Benachrichtigungen, E-Mail-Vorlage und Signaturen
async function fillSecurityAndMail({ security, notif, emailAdvanced, modal }) {
    q('#sys-mfa-mode').value = security.mfaMode || (security.force2FA && security.force2FA !== 'none' ? 'totp' : 'disabled');
    q('#sys-mfa-roles').value = security.mfaRoles || (security.force2FA !== 'none' ? security.force2FA : 'all') || 'all';
    q('#sys-passkey-days').value = security.passkeyEveryDays ?? 14;
    Object.entries({ minLength: 14, minLowercase: 0, minUppercase: 0, minDigits: 0, minSpecial: 0 }).forEach(([key, fallback]) => { q(`#sys-pw-${key}`).value = security.passwordPolicy?.[key] ?? fallback; });
    q('#sys-session-timeout').value = security.sessionTimeout ?? 480;
    q('#sys-idle-timeout').value = security.idleTimeoutMinutes ?? 60;
    q('#sys-max-login-attempts').value = security.maxLoginAttempts ?? 5;
    // Security-Audit R-11: 'lock' (frueher "dauerhaft") verhaelt sich serverseitig jetzt wie
    // 'temp' -- eine automatische Sperre ist nie mehr dauerhaft. Bestehende gespeicherte 'lock'-
    // Konfigurationen werden beim Laden deshalb als 'temp' angezeigt.
    q('#sys-lockout-action').value = security.lockoutAction === 'none' ? 'none' : 'temp';
    q('#sys-lockout-minutes').value = security.lockoutMinutes || 15;

    q('#notif-account-approved').checked = !!notif.accountApproved;
    AdminBoard.renderNotifMatrix(q('#sys-notif-matrix'), await Store.getNotifPolicy());

    q('#sys-email-replyto').value = emailAdvanced.replyTo || '';
    q('#sys-email-bcc').value = emailAdvanced.bccArchive || '';
    q('#sys-email-template').value = emailAdvanced.template || '';
    modal.querySelectorAll('.email-variable').forEach(button => button.onclick = () => AdminBoard.insertTextAtCursor(q('#sys-email-template'), `{{${button.dataset.variable}}}`));
    q('#sys-email-text-signature').value = emailAdvanced.signature || '';
    q('#sys-email-html-enabled').checked = !!emailAdvanced.htmlEnabled;
    q('#sys-email-signature').value = emailAdvanced.htmlSignature || '';
    q('#sys-email-transport').value = emailAdvanced.transportSecurity === 'tls' ? 'tls' : 'starttls';
    q('#sys-email-cert-mode').value = 'strict';
    q('#sys-email-smime-cert').value = emailAdvanced.smimeCertificatePem || '';
    q('#sys-email-smime-key').value = emailAdvanced.smimePrivateKeyPem || '';
    q('#sys-email-smime-pass').value = emailAdvanced.smimePassphrase || '';
    q('#sys-email-dkim-selector').value = emailAdvanced.dkimSelector || '';
    q('#sys-email-dkim-domain').value = emailAdvanced.dkimDomain || '';
    q('#sys-email-dkim-key').value = emailAdvanced.dkimPrivateKeyPem || '';
}

// Selbstverwaltung, Ticketformular, Sichtbarkeit von Kontaktdaten
async function fillAccess({ settings, general, isSuper, modal }) {
    const accEditable = settings.accountConfig?.editable || {};
    qa('#sys-profiles [data-self-field]').forEach(box => { box.checked = !!accEditable[box.dataset.selfField]; });

    // Ticketformular
    const prioMode = general.priorityMode === 'priority' ? 'priority' : 'impact';
    qa('input[name="sys-prio-mode"]').forEach(radio => { radio.checked = radio.value === prioMode; });
    q('#sys-show-service-bar').checked = general.showServiceBar !== false;

    // Sichtbarkeit von Kontaktdaten: Standard, je Gruppe, je Admin-Konto (genaueste Regel gilt).
    {
        const visibility = settings.contactVisibility || {};
        const defaults = Array.isArray(visibility.defaults) ? visibility.defaults : AdminBoard.DEFAULT_CONTACT_FIELDS;
        qa('#sys-profiles [data-cv-default]').forEach(box => { box.checked = defaults.includes(box.dataset.cvDefault); });
        const [cvGroups, cvUsers] = isSuper ? await Promise.all([Store.getGroups(), Store.getUsers()]) : [[], []];
        const fieldOptions = AdminBoard.CONTACT_FIELDS.map(([value, label]) => ({ value, label: Lang.t(label) }));
        const targets = {
            groups: cvGroups.map(g => ({ value: g.id, label: g.label || g.name })),
            users: cvUsers.filter(u => u.role === 'admin' && !u.accountArchived).map(u => ({ value: u.id, label: `${u.name || u.username} (${u.username})` }))
        };
        const rules = {
            groups: Object.entries(visibility.groups || {}).map(([target, fields]) => ({ target, fields })),
            users: Object.entries(visibility.users || {}).map(([target, fields]) => ({ target, fields }))
        };
        const renderRules = kind => {
            const list = q(kind === 'groups' ? '#sys-cv-groups' : '#sys-cv-users');
            list.innerHTML = rules[kind].length ? rules[kind].map((rule, index) => `
                <div class="cv-rule-row" data-index="${index}">
                    <select class="cv-rule-target" aria-label="${Utils.esc(Lang.t(kind === 'groups' ? 'fallbackRuleGroup' : 'contactVisibilityUser'))}">
                        <option value="">${Utils.esc(Lang.t('pleaseChoose'))}</option>
                        ${targets[kind].map(o => `<option value="${Utils.esc(o.value)}"${o.value === rule.target ? ' selected' : ''}>${Utils.esc(o.label)}</option>`).join('')}
                    </select>
                    <div class="cv-rule-fields"></div>
                    <button type="button" class="btn-ghost btn-icon btn-sm btn-danger cv-rule-remove" title="${Utils.esc(Lang.t('fallbackRuleRemove'))}" aria-label="${Utils.esc(Lang.t('fallbackRuleRemove'))}">${Icon('trash-2', 15)}</button>
                </div>`).join('') : `<p class="hint">${Utils.esc(Lang.t('contactVisibilityNoRules'))}</p>`;
            list.querySelectorAll('.cv-rule-row').forEach(row => {
                const rule = rules[kind][Number(row.dataset.index)];
                row.querySelector('.cv-rule-target').onchange = event => { rule.target = event.target.value; };
                UI.createMultiSelect(row.querySelector('.cv-rule-fields'), fieldOptions, rule.fields, value => { rule.fields = value; }, { emptyLabel: Lang.t('contactVisibilityNothing') });
                row.querySelector('.cv-rule-remove').onclick = () => { rules[kind].splice(Number(row.dataset.index), 1); renderRules(kind); };
            });
            if (window.lucide) lucide.createIcons();
        };
        q('#sys-cv-group-add').onclick = () => { rules.groups.push({ target: '', fields: [...defaults] }); renderRules('groups'); };
        q('#sys-cv-user-add').onclick = () => { rules.users.push({ target: '', fields: [...defaults] }); renderRules('users'); };
        renderRules('groups');
        renderRules('users');
        modal._contactRules = rules;
    }
}

// Module und Genehmigungen
async function fillModules({ settings, modal }) {
    q('#sys-module-sla').checked = settings.modules?.sla !== false;
    q('#sys-module-approvals').checked = settings.modules?.approvals !== false;
    q('#sys-module-monitoring').checked = settings.modules?.monitoring !== false;
    fillModuleSettings(modal, settings);
    q('#sys-module-search').oninput = () => {
        const term = q('#sys-module-search').value.trim().toLocaleLowerCase();
        let visible = 0;
        qa('#sys-modules .module-card').forEach(card => {
            const match = !term || card.textContent.toLocaleLowerCase().includes(term);
            card.hidden = !match;
            if (match) visible++;
        });
        q('#sys-module-empty').hidden = visible > 0;
    };
    const appr = settings.approvalConfig || {};
    q('#sys-appr-enabled').checked = !!appr.enabled;
    qa('.sys-appr-prio').forEach(cb => { cb.checked = (appr.priorities || []).includes(cb.value); });
    const apprFallbackUsers = (await Store.getUsers()).filter(u => !u.accountArchived);
    modal._approvalFallbackPicker = UI.createMultiSelect(
        q('#sys-appr-fallback'),
        apprFallbackUsers.map(u => ({ value: u.id, label: u.name || u.username })),
        appr.fallbackApproverUserId || '', null, { single: true, emptyLabel: Lang.t('noneAutoSuperadmin') }
    );
    {
        // Ersatzperson je Gruppe oder Kategorie: greift vor der allgemeinen Ersatzperson.
        const [ruleGroups, ruleCategories] = await Promise.all([Store.getGroups(), Store.getCategories()]);
        const targets = {
            group: ruleGroups.map(g => ({ value: g.id, label: g.label || g.name })),
            category: ruleCategories.filter(c => !c.archived).map(c => ({ value: c.name, label: c.name }))
        };
        const people = apprFallbackUsers.map(u => ({ value: u.id, label: u.name || u.username }));
        const rules = (appr.fallbackRules || []).map(rule => ({ ...rule }));
        const list = q('#sys-appr-rules');
        const renderRules = () => {
            list.innerHTML = rules.length ? rules.map((rule, index) => `
                <div class="appr-rule-row" data-index="${index}">
                    <select class="appr-rule-type" aria-label="${Utils.esc(Lang.t('fallbackRuleType'))}">
                        <option value="group"${rule.type === 'group' ? ' selected' : ''}>${Utils.esc(Lang.t('fallbackRuleGroup'))}</option>
                        <option value="category"${rule.type === 'category' ? ' selected' : ''}>${Utils.esc(Lang.t('fallbackRuleCategory'))}</option>
                    </select>
                    <div class="appr-rule-target" aria-label="${Utils.esc(Lang.t('fallbackRuleTarget'))}"></div>
                    <div class="appr-rule-user" aria-label="${Utils.esc(Lang.t('fallbackRuleUser'))}"></div>
                    <button type="button" class="btn-ghost btn-icon btn-sm btn-danger appr-rule-remove" title="${Utils.esc(Lang.t('fallbackRuleRemove'))}" aria-label="${Utils.esc(Lang.t('fallbackRuleRemove'))}">${Icon('trash-2', 15)}</button>
                </div>`).join('') : `<p class="hint">${Utils.esc(Lang.t('fallbackRulesEmpty'))}</p>`;
            list.querySelectorAll('.appr-rule-row').forEach(row => {
                const rule = rules[Number(row.dataset.index)];
                row.querySelector('.appr-rule-type').onchange = event => { rule.type = event.target.value; rule.target = ''; renderRules(); };
                // Auswahl mit Suche (viele Gruppen, Kategorien und Personen).
                UI.createMultiSelect(row.querySelector('.appr-rule-target'), targets[rule.type] || [], rule.target || '',
                    value => { rule.target = value || ''; }, { single: true, emptyLabel: Lang.t('pleaseChoose') });
                UI.createMultiSelect(row.querySelector('.appr-rule-user'), people, rule.userId || '',
                    value => { rule.userId = value || ''; }, { single: true, emptyLabel: Lang.t('pleaseChoose') });
                row.querySelector('.appr-rule-remove').onclick = () => { rules.splice(Number(row.dataset.index), 1); renderRules(); };
            });
            if (window.lucide) lucide.createIcons();
        };
        q('#sys-appr-rule-add').onclick = () => { rules.push({ type: 'group', target: '', userId: '' }); renderRules(); };
        renderRules();
        modal._approvalRules = rules;
    }
}

// SMTP und LDAP (nur Superadmins). Beide haben eigene, verschluesselte Spalten und eigene Routen. Geaenderte
// Angaben speichert auch das globale "Speichern" der Systemeinstellungen mit (modal._saveMailServers); bisher
// gingen sie dort ohne Hinweis verloren, obwohl die Erfolgsmeldung kam.
async function fillMailServers({ isSuper, modal }) {
    const smtp = isSuper ? await Store.getSmtpConfig() : null;
    q('#sys-smtp-host').value = smtp?.host || '';
    q('#sys-smtp-port').value = smtp?.port || 587;
    q('#sys-smtp-secure').value = smtp?.secure ? 'true' : 'false';
    q('#sys-smtp-user').value = smtp?.user || '';
    q('#sys-smtp-pass').value = '';
    q('#sys-smtp-pass').placeholder = smtp?.hasPassword ? Lang.t('leaveEmptyUnchanged') : Lang.t('enterPassword');
    q('#sys-smtp-from').value = smtp?.from || '';
    q('#sys-smtp-fromname').value = smtp?.fromName || '';
    q('#sys-smtp-status').textContent = smtp?.configured ? Lang.t('smtpConfigured') : Lang.t('smtpNotConfigured');
    const smtpForm = () => ({
        host: q('#sys-smtp-host').value.trim(), port: parseInt(q('#sys-smtp-port').value, 10) || 587,
        secure: q('#sys-smtp-secure').value === 'true', user: q('#sys-smtp-user').value.trim() || null,
        password: q('#sys-smtp-pass').value || undefined,
        from: q('#sys-smtp-from').value.trim(), fromName: q('#sys-smtp-fromname').value.trim() || null
    });
    let smtpSaved = JSON.stringify(smtpForm());
    // Liefert null (nichts zu tun oder gespeichert) oder eine Fehlermeldung.
    const saveSmtp = async (force = false) => {
        const data = smtpForm();
        if (!force && JSON.stringify(data) === smtpSaved) return null;
        // Nichts eingetragen (z. B. nur ein vom Browser vorausgefuelltes Passwort): kein SMTP, nichts zu speichern.
        if (!force && !data.host && !data.from) return null;
        if (!data.host || !data.from) return Lang.t('enterHostAndSenderAddress');
        const result = await Store.updateSmtpConfig(data);
        if (!result.ok) return Lang.t(result.error === 'password_required_for_new_target' ? 'smtpPasswordForNewServer' : 'smtpSaveFailed');
        q('#sys-smtp-pass').value = '';
        if (data.password) q('#sys-smtp-pass').placeholder = Lang.t('leaveEmptyUnchanged');
        smtpSaved = JSON.stringify(smtpForm());
        q('#sys-smtp-status').textContent = Lang.t('smtpConfigured');
        return null;
    };
    q('#sys-smtp-save-test').onclick = async () => {
        const problem = await saveSmtp(true);
        if (problem) return UI.toast(problem);
        const user = await Store.currentUser();
        if (!user?.email) return UI.toast(Lang.t('smtpSavedNoTestAddress'));
        UI.toast(Lang.t('smtpSavedSendingTest'));
        const sent = await Store.sendTestSmtpEmail(user.email);
        const reason = `smtpError_${sent.error}`;
        UI.toast(sent.ok ? Lang.format('testEmailSentTo', { email: user.email })
            : `${Lang.t('testEmailFailed')} ${Lang.t(reason) !== reason ? Lang.t(reason) : ''}`.trim());
    };

    const ldap = isSuper ? await Store.getLdapConfig() : null;
    q('#sys-ldap-enabled').checked = !!ldap?.enabled;
    q('#sys-ldap-url').value = ldap?.url || '';
    q('#sys-ldap-ca').value = ldap?.caPem || '';
    // Stammzertifikat auch als Datei statt nur als eingefuegter Text: PEM wird uebernommen, DER (Windows exportiert
    // .cer meist so) hier umgewandelt. Mehrere Dateien haengen aneinander, damit Zwischenzertifikate hineinpassen.
    // Gespeichert wird weiterhin nur der Inhalt des Textfelds; der Server prueft ihn mit normalizeLdapCa.
    const caField = q('#sys-ldap-ca');
    const caState = q('#sys-ldap-ca-state');
    const certCount = (text) => (text.match(/-----BEGIN CERTIFICATE-----/g) || []).length;
    const showCaState = () => {
        const count = certCount(caField.value);
        caState.textContent = count ? Lang.format('ldapCaLoaded', { count }) : '';
    };
    const derToPem = (bytes) => {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return `-----BEGIN CERTIFICATE-----\n${(btoa(binary).match(/.{1,64}/g) || []).join('\n')}\n-----END CERTIFICATE-----`;
    };
    q('#sys-ldap-ca-file').onchange = async (event) => {
        const files = [...event.target.files];
        event.target.value = ''; // dieselbe Datei laesst sich danach erneut waehlen
        if (!files.length) return;
        const blocks = [];
        for (const file of files) {
            if (file.size > 100000) return UI.toast(Lang.t('ldapCaInvalid'));
            const bytes = new Uint8Array(await file.arrayBuffer());
            const pem = new TextDecoder('latin1').decode(bytes)
                .match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g);
            if (pem) blocks.push(...pem.map(block => block.trim()));
            else if (bytes[0] === 0x30) blocks.push(derToPem(bytes)); // DER beginnt mit einer SEQUENCE
            else return UI.toast(Lang.t('ldapCaInvalid'));
        }
        caField.value = blocks.join('\n');
        showCaState();
        UI.toast(Lang.format('ldapCaLoaded', { count: blocks.length }));
    };
    q('#sys-ldap-ca-clear').onclick = () => { caField.value = ''; showCaState(); };
    caField.oninput = showCaState;
    showCaState();
    // Die Adresse bestimmt die Verbindungsart (ldaps:// oder ldap:// mit StartTLS); Auswahl und Adresse bleiben im Gleichschritt.
    const ldapMode = q('#sys-ldap-mode');
    const ldapUrl = q('#sys-ldap-url');
    const ldapPorts = { ldaps: '636', ldap: '389' };
    const syncLdapMode = () => {
        const scheme = ldapUrl.value.trim().match(/^(ldaps?):\/\//i)?.[1].toLowerCase();
        if (scheme) ldapMode.value = scheme;
        else if (ldapUrl.value.trim() && !ldapUrl.value.includes('://')) ldapUrl.value = `${ldapMode.value}://${ldapUrl.value.trim()}`;
        ldapUrl.placeholder = `${ldapMode.value}://dc.example.com:${ldapPorts[ldapMode.value]}`;
    };
    ldapMode.value = 'ldaps';
    syncLdapMode();
    ldapUrl.onchange = syncLdapMode;
    ldapMode.onchange = () => {
        const mode = ldapMode.value;
        const otherPort = ldapPorts[mode === 'ldaps' ? 'ldap' : 'ldaps'];
        ldapUrl.value = ldapUrl.value.trim().replace(/^ldaps?:\/\//i, `${mode}://`).replace(new RegExp(`:${otherPort}(?=/|$)`), `:${ldapPorts[mode]}`);
        syncLdapMode();
    };
    q('#sys-ldap-base-dn').value = ldap?.baseDn || '';
    q('#sys-ldap-filter').value = ldap?.userFilter || '(uid={username})';
    q('#sys-ldap-bind-dn').value = ldap?.bindDn || '';
    q('#sys-ldap-bind-pass').value = '';
    q('#sys-ldap-bind-pass').placeholder = ldap?.hasBindPassword ? Lang.t('leaveEmptyUnchanged') : Lang.t('enterPassword');
    q('#sys-ldap-status').textContent = ldap?.enabled ? Lang.t('ldapEnabled') : Lang.t('ldapDisabled');
    const ldapForm = () => ({
        enabled: q('#sys-ldap-enabled').checked, url: q('#sys-ldap-url').value.trim(), baseDn: q('#sys-ldap-base-dn').value.trim(),
        bindDn: q('#sys-ldap-bind-dn').value.trim(), bindPassword: q('#sys-ldap-bind-pass').value || undefined,
        userFilter: q('#sys-ldap-filter').value.trim() || '(uid={username})', caPem: q('#sys-ldap-ca').value.trim()
    });
    let ldapSaved = JSON.stringify(ldapForm());
    const saveLdap = async (force = false) => {
        syncLdapMode();
        const data = ldapForm();
        if (!force && JSON.stringify(data) === ldapSaved) return null;
        if (!force && !data.enabled && !data.url && !data.baseDn && !data.bindDn) return null;
        if (!data.url || !data.baseDn || !data.bindDn) return Lang.t('enterServerUrlBaseDnBindDn');
        if (!/^ldaps?:\/\/[^\s/]+/i.test(data.url)) return Lang.t('ldapUrlInvalid');
        const result = await Store.updateLdapConfig(data);
        if (!result.ok) return Lang.t(result.error === 'password_required_for_new_target' ? 'ldapPasswordForNewServer'
            : result.fields?.caPem ? 'ldapCaInvalid' : result.fields?.url ? 'ldapUrlInvalid' : result.fields?.userFilter ? 'ldapFilterInvalid' : 'ldapSaveFailed');
        q('#sys-ldap-bind-pass').value = '';
        if (data.bindPassword) q('#sys-ldap-bind-pass').placeholder = Lang.t('leaveEmptyUnchanged');
        ldapSaved = JSON.stringify(ldapForm());
        q('#sys-ldap-status').textContent = data.enabled ? Lang.t('ldapEnabled') : Lang.t('ldapDisabled');
        return null;
    };
    q('#sys-ldap-save').onclick = async () => {
        const problem = await saveLdap(true);
        UI.toast(problem || Lang.t('ldapSettingsSaved'));
    };
    // Fuer das globale Speichern: { tab, message } beim ersten Fehler, sonst null.
    modal._saveMailServers = async () => {
        if (!isSuper) return null;
        const smtpProblem = await saveSmtp();
        if (smtpProblem) return { tab: 'sys-email', message: smtpProblem };
        const ldapProblem = await saveLdap();
        return ldapProblem ? { tab: 'sys-ldap', message: ldapProblem } : null;
    };
    q('#sys-ldap-test').onclick = async () => {
        const password = q('#sys-ldap-test-pass').value;
        if (!password) return UI.toast(Lang.t('enterOwnLdapPassword'));
        UI.toast(Lang.t('testingLdapConnection'));
        const result = await Store.testLdapConfig(password);
        const reason = `ldapTestError_${result.error}`;
        UI.toast(result.ok ? Lang.t('ldapTestSuccess') : Lang.t(Lang.t(reason) !== reason ? reason : 'ldapTestFailed'));
        q('#sys-ldap-test-pass').value = '';
    };
}

export async function fillSystemSettings(modal, { isSuper }) {
    const settings = await Store.getSettings();
    const general = settings.generalConfig || {};
    const company = settings.companyConfig || {};
    const security = settings.securityConfig || {};
    const notif = settings.notifConfig || {};
    const emailAdvanced = settings.emailAdvancedConfig || {};
    const companyBranding = settings.companyBrandingConfig || {};
    const context = { settings, general, company, security, notif, emailAdvanced, companyBranding, isSuper, modal };
    await fillGeneral(context);
    await fillCompany(context);
    await fillSecurityAndMail(context);
    await fillAccess(context);
    await fillModules(context);
    await fillMailServers(context);
}
