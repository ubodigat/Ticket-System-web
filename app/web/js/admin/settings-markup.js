/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen: Aufbau des Dialogs. Werte fuellt settings-fill.js, gespeichert wird in settings-save.js.
import { Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { ServerSettings } from '../server-settings.js';
import { SlaSettings } from '../sla-settings.js';
import { RetentionSettings } from '../retention-settings.js';
import { AuditForwardSettings } from '../audit-forward-settings.js';
import { WebhookSettings } from '../webhook-settings.js';
import { MonitoringSettings } from '../monitoring-settings.js';
import { TICKET_NUMBER_TOKENS } from '../ticket-helpers.js';
import { AdminBoard } from './core.js';
import { FieldHelp } from './field-help.js';
import { locationsNavMarkup, moduleCardsMarkup, moduleNavMarkup, modulePanelsMarkup } from './module-settings.js';

// Beispiele mit Jahreszahl nehmen immer das laufende Jahr, damit sie nicht jedes Jahr nachgetragen werden muessen.
const sampleYear = () => new Date().getFullYear();

export const settingsMarkup = () => `
                <div class="modal modal-xl">
                    <div class="modal-header">
                        <h3>${Icon('sliders', 18)}${Lang.t('systemSettings')}</h3>
                        <div class="modal-actions">
                            <button class="btn-ghost btn-icon" id="sys-save-head" title="${Lang.t('saveSettings')}" aria-label="${Lang.t('saveSettings')}">${Icon('save', 16)}</button>
                            <button class="btn-ghost btn-icon close-m" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="sys-settings-shell">
                    <nav class="sys-settings-nav" aria-label="${Lang.t('systemSettings')}">
                        <div class="sys-settings-search">${Icon('search', 15)}<input type="search" id="sys-settings-search" placeholder="${Utils.esc(Lang.t('settingsSearchPlaceholder'))}" aria-label="${Utils.esc(Lang.t('settingsSearchPlaceholder'))}"></div>
                        <button class="tab-btn active" data-tab="sys-general">
                            <i data-lucide="sliders"></i><span>${Lang.t('general')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-ticketform">
                            <i data-lucide="file-pen-line"></i><span>${Lang.t('ticketFormTab')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-categories">
                            <i data-lucide="tags"></i><span>${Lang.t('categoriesLabel')}</span>
                        </button>
                        ${locationsNavMarkup()}
                        <button class="tab-btn" data-tab="sys-modules">
                            <i data-lucide="blocks"></i><span>${Lang.t('modulesTab')}</span>
                        </button>
                        <div class="sys-nav-group-label">${Lang.t('settingsModuleGroup')}</div>
                        <button class="tab-btn is-module" data-tab="sys-sla" data-module="sla">
                            <i data-lucide="timer"></i><span>${Lang.t('moduleSla')}</span>
                        </button>
                        <button class="tab-btn is-module" data-tab="sys-approvals" data-module="approvals">
                            <i data-lucide="badge-check"></i><span>${Lang.t('moduleApprovals')}</span>
                        </button>
                        <button class="tab-btn is-module" data-tab="sys-monitoring" data-module="monitoring">
                            <i data-lucide="activity"></i><span>${Lang.t('moduleMonitoring')}</span>
                        </button>
                        ${moduleNavMarkup()}
                        <div class="sys-nav-group-label">${Lang.t('settingsSystemGroup')}</div>
                        <button class="tab-btn" data-tab="sys-security">
                            <i data-lucide="shield"></i><span>${Lang.t('security')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-profiles">
                            <i data-lucide="contact-round"></i><span>${Lang.t('profilesTab')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-notifications">
                            <i data-lucide="bell"></i><span>${Lang.t('notifications')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-email">
                            <i data-lucide="mail"></i><span>${Lang.t('emailSettings')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-ldap">
                            <i data-lucide="server"></i><span>LDAP / LDAPS</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-company">
                            <i data-lucide="building-2"></i><span>${Lang.t('companySettingsTab')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-retention">
                            <i data-lucide="archive-x"></i><span>${Lang.t('retentionTab')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-webhooks">
                            <i data-lucide="webhook"></i><span>${Lang.t('webhooksTab')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-domain">
                            <i data-lucide="globe"></i><span>${Lang.t('domainTab')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-backup">
                            <i data-lucide="database-backup"></i><span>${Lang.t('backupSectionTitle')}</span>
                        </button>
                        <button class="tab-btn" data-tab="sys-update">
                            <i data-lucide="info"></i><span>${Lang.t('infoAndUpdates')}</span>
                        </button>
                    </nav>
                    <div class="modal-body sys-settings-content">
                        <!-- Sicherheit -->
                        <div id="sys-security" class="tab-content">
                            <div class="settings-section-title">${Lang.t('mfaPolicyTitle')}</div>
                            <div class="form-grid">
                                <div class="field"><label for="sys-mfa-mode">${Lang.t('mfaPolicyModeLabel')}</label>
                                    <select id="sys-mfa-mode"><option value="disabled">${Lang.t('mfaPolicyNone')}</option><option value="totp">${Lang.t('mfaPolicyTotp')}</option><option value="passkey">${Lang.t('mfaPolicyPasskey')}</option><option value="either">${Lang.t('mfaPolicyEither')}</option><option value="both">${Lang.t('mfaPolicyBoth')}</option></select></div>
                                <div class="field"><label for="sys-mfa-roles">${Lang.t('mfaPolicyRolesLabel')}</label><select id="sys-mfa-roles"><option value="all">${Lang.t('mfaPolicyRolesAll')}</option><option value="admin">${Lang.t('mfaPolicyRolesAdmin')}</option><option value="user">${Lang.t('mfaPolicyRolesUser')}</option></select></div>
                            </div>
                            <p class="hint">${Lang.t('mfaPolicyHint')}</p>
                            <div class="field"><label for="sys-passkey-days">${Lang.current === 'en' ? 'TOTP + passkey: verify passkey again after days (0 = every login)' : 'TOTP + Passkey: erneuter Passkey-Nachweis nach Tagen (0 = jede Anmeldung)'}</label><input id="sys-passkey-days" type="number" min="0" max="365"><p class="hint">${Lang.current === 'en' ? 'Passkeys need a trusted HTTPS domain. Phones and security keys are supported by the browser. First enroll an authenticator as a recovery method. SMS / push require an external provider.' : 'Passkeys benötigen einen vertrauenswürdigen HTTPS-Domainnamen. Handy und Sicherheitsschlüssel werden über den Browser unterstützt. Zuerst einen Authenticator als Wiederherstellungsweg einrichten. SMS / Push benötigen einen externen Anbieter.'}</p></div>
                            <div class="settings-section-title">${Lang.current === 'en' ? 'Login and sessions' : 'Anmeldung und Sitzungen'}</div>
                            <div class="field">
                                <label>${Lang.t('sessionTimeoutMinutes')}</label>
                                <input id="sys-session-timeout" type="number" placeholder="480" min="5">
                                <div class="hint">${Lang.t('sessionTimeoutHint')}</div>
                            </div>
                            <div class="field">
                                <label>${Lang.t('idleTimeoutMinutes')}</label>
                                <input id="sys-idle-timeout" type="number" placeholder="60" min="1">
                                <div class="hint">${Lang.t('idleTimeoutHint')}</div>
                            </div>
                            <div class="field">
                                <label>${Lang.t('maxLoginAttempts')}</label>
                                <input id="sys-max-login-attempts" type="number" placeholder="5" min="1">
                                <div class="hint">${Lang.t('maxLoginAttemptsHint')}</div>
                            </div>
                            <div class="field">
                                <label>${Lang.t('afterFailedAttemptsQuestion')}</label>
                                <select id="sys-lockout-action">
                                    <option value="temp">${Lang.t('lockoutActionTemp')}</option>
                                    <option value="none">${Lang.t('lockoutActionLogOnly')}</option>
                                </select>
                                <div class="hint">${Lang.t('lockoutActionHint')}</div>
                            </div>
                            <div class="field" id="sys-lockout-minutes-field">
                                <label>${Lang.t('lockoutDurationMinutes')}</label>
                                <input id="sys-lockout-minutes" type="number" placeholder="15" min="1">
                            </div>
                            <div class="settings-section-title">${Lang.t('passwordRequirementsTitle')}</div>
                            <div class="form-grid">${Object.entries({ minLength: 'passwordLength', minLowercase: 'passwordLowercase', minUppercase: 'passwordUppercase', minDigits: 'passwordDigits', minSpecial: 'passwordSpecial' }).map(([key, label]) => `<div class="field"><label for="sys-pw-${key}">${Lang.t(label)}</label><input id="sys-pw-${key}" type="number" min="${key === 'minLength' ? 14 : 0}" max="${key === 'minLength' ? 128 : 16}" required></div>`).join('')}</div>
                        </div>

                        <!-- Ticketformular im Benutzer-Dashboard -->
                        <div id="sys-ticketform" class="tab-content">
                            <div class="settings-section-title">${Lang.t('priorityModeTitle')}</div>
                            <p class="hint">${Lang.t('priorityModeHint')}</p>
                            <div class="choice-cards" role="radiogroup" aria-label="${Utils.esc(Lang.t('priorityModeTitle'))}">
                                <label class="choice-card"><input type="radio" name="sys-prio-mode" value="impact">
                                    <span class="choice-card-body"><strong>${Icon('users', 16)}${Lang.t('priorityModeImpact')}</strong><span>${Lang.t('priorityModeImpactHint')}</span>
                                    <span class="choice-preview"><span>${Lang.t('impactQuestion')}</span><span>${Lang.t('urgencyQuestion')}</span></span></span></label>
                                <label class="choice-card"><input type="radio" name="sys-prio-mode" value="priority">
                                    <span class="choice-card-body"><strong>${Icon('signal', 16)}${Lang.t('priorityModePriority')}</strong><span>${Lang.t('priorityModePriorityHint')}</span>
                                    <span class="choice-preview"><span>${Lang.t('low')}</span><span>${Lang.t('normal')}</span><span>${Lang.t('high')}</span></span></span></label>
                            </div>
                            <div class="settings-section-title">${Lang.t('serviceBarTitle')}</div>
                            <label class="check-row"><input type="checkbox" id="sys-show-service-bar"><span class="check-text"><strong>${Lang.t('serviceBarShow')}</strong><span>${Lang.t('serviceBarShowHint')}</span></span></label>
                            <div class="setting-row"><span class="hint">${Lang.t('serviceBarCategoriesHint')}</span>
                                <button type="button" class="btn-secondary btn-sm" id="sys-goto-categories">${Icon('tags', 15)}${Lang.t('categoriesLabel')}</button></div>
                        </div>

                        <!-- Kategorien (vorher Benutzerverwaltung) -->
                        <div id="sys-categories" class="tab-content">
                            <div class="settings-section-title">${Lang.t('categoriesLabel')}</div>
                            <p class="hint">${Lang.t('categoriesSettingsHint')}</p>
                            <div class="cat-settings-toolbar">
                                <div class="module-search">${Icon('search', 16)}<input type="search" id="sys-cat-search" class="section-search" placeholder="${Utils.esc(Lang.t('categorySearchPlaceholder'))}" aria-label="${Utils.esc(Lang.t('categorySearchPlaceholder'))}"></div>
                                <button type="button" class="btn-secondary btn-sm" id="sys-cat-groups" hidden>${Icon('users-round', 15)}${Lang.t('groupsTab')}</button>
                                <button type="button" class="btn-primary btn-sm" id="sys-cat-add">${Icon('plus', 15)}${Lang.t('newCategory')}</button>
                            </div>
                            <div class="callout callout-info cat-filter-note" id="sys-cat-filter-note" hidden></div>
                            <div id="sys-categories-list" class="cat-settings-list"></div>
                        </div>

                        <!-- Kontaktdaten & Profile (nur Superadmin) -->
                        <div id="sys-profiles" class="tab-content">
                            <div class="settings-section-title">${Lang.t('accountSelfManagement')}</div>
                            <p class="hint">${Lang.t('accountSelfManagementHintExtended')}</p>
                            <div class="field-group-grid">${AdminBoard.SELF_FIELD_GROUPS.map(([group, fields]) => `
                                <fieldset class="field-group"><legend>${Lang.t(group)}</legend>
                                    ${fields.map(([key, label]) => `<label class="check-row compact"><input type="checkbox" data-self-field="${key}"><span>${Lang.t(label)}</span></label>`).join('')}
                                </fieldset>`).join('')}</div>
                            <div class="settings-section-title">${Lang.t('contactVisibilityTitle')}</div>
                            <p class="hint">${Lang.t('contactVisibilityHint')}</p>
                            <div class="field"><label>${Lang.t('contactVisibilityDefaults')}</label>
                                <div class="perm-grid">${AdminBoard.CONTACT_FIELDS.map(([key, label]) => `<label class="check-row compact"><input type="checkbox" data-cv-default="${key}"><span>${Lang.t(label)}</span></label>`).join('')}</div></div>
                            <div class="field field-wide"><label>${Lang.t('contactVisibilityGroups')}</label>
                                <div id="sys-cv-groups" class="cv-rule-list"></div>
                                <button type="button" class="btn-secondary btn-sm" id="sys-cv-group-add">${Icon('plus', 15)}${Lang.t('contactVisibilityAddGroup')}</button></div>
                            <div class="field field-wide"><label>${Lang.t('contactVisibilityUsers')}</label>
                                <div id="sys-cv-users" class="cv-rule-list"></div>
                                <button type="button" class="btn-secondary btn-sm" id="sys-cv-user-add">${Icon('plus', 15)}${Lang.t('contactVisibilityAddUser')}</button></div>
                        </div>

                        <!-- Benachrichtigungen -->
                        <div id="sys-notifications" class="tab-content">
                            <div class="settings-section-title">${Icon('bell-ring', 15)}${Lang.t('emailAutoSendHeading')}</div>
                            <div class="checkbox-list">
                                <label class="check-row">
                                    <input type="checkbox" id="notif-account-approved">
                                    <span class="check-text"><strong>${Lang.t('accountApproved')}</strong><span>${Lang.t('accountApprovedHint')}</span></span>
                                </label>
                            </div>
                            <div class="settings-section-title">${Icon('sliders-horizontal', 15)}${Lang.t('policyPerEvent')}</div>
                            <p class="hint">${Lang.t('policyPerEventHint')}</p>
                            <div id="sys-notif-matrix" class="notif-matrix"></div>
                        </div>

                        <div id="sys-retention" class="tab-content">${RetentionSettings.markup()}${AuditForwardSettings.markup()}</div>

                        <!-- Webhooks -->
                        <div id="sys-webhooks" class="tab-content">${WebhookSettings.markup()}</div>

                        <!-- Adresse & HTTPS, Virenscanner -->
                        <div id="sys-domain" class="tab-content">${ServerSettings.markup()}</div>

                        <!-- Datensicherung -->
                        <div id="sys-backup" class="tab-content">
                            <div class="settings-section-title">${Lang.t('backupAutoTitle')}</div>
                            <p class="hint">${Lang.t('btIntro')}</p>
                            <div id="sys-backup-status" role="status"></div>
                            <div class="settings-section-title">${Lang.t('backupManualTitle')}</div>
                            <div class="callout">${Lang.t('backupSectionCallout')}</div>
                            <div class="backup-grid">
                                <div class="backup-card">
                                    <span class="module-icon">${Icon('database-backup', 20)}</span>
                                    <div><strong>${Lang.t('backupCreateTitle')}</strong><p class="hint">${Lang.t('backupCreateCardHint')}</p></div>
                                    <button class="btn-secondary btn-sm" id="sys-backup-create" type="button">${Icon('download', 15)}${Lang.t('backupCreateButton')}</button>
                                </div>
                                <div class="backup-card is-danger">
                                    <span class="module-icon">${Icon('database-zap', 20)}</span>
                                    <div><strong>${Lang.t('backupRestoreTitle')}</strong><p class="hint">${Lang.t('backupRestoreCardHint')}</p></div>
                                    <button class="btn-secondary btn-sm" id="sys-backup-restore" type="button">${Icon('upload', 15)}${Lang.t('backupRestoreButton')}</button>
                                </div>
                            </div>
                        </div>

                        <div id="sys-update" class="tab-content">
                            <div class="settings-section-title">${Lang.t('update')}</div>
                            <div class="update-status" id="sys-update-status">
                                <div class="empty-state compact">${Lang.t('notCheckedYet')}</div>
                            </div>
                            <div class="upd-actions">
                                <button class="btn-secondary btn-sm" id="sys-update-check" type="button">${Icon('refresh-cw', 15)}${Lang.t('check')}</button>
                                <button class="btn-primary" id="sys-update-run" type="button" hidden>${Icon('download-cloud', 16)}${Lang.t('updRunNow')}</button>
                            </div>
                            <div id="sys-update-guide">${AdminBoard.updateGuideMarkup()}</div>
                            <div class="settings-section-title">${Lang.t('sysInfoTitle')}</div>
                            <div id="sys-info"><div class="empty-state compact">${Lang.t('notCheckedYet')}</div></div>
                        </div>

                        <!-- LDAP -->
                        <div id="sys-ldap" class="tab-content">
                            <div class="callout">${Lang.t('ldapSupplementCallout')}</div>
                            <label class="check-row"><input type="checkbox" id="sys-ldap-enabled"><span><strong>${Lang.t('enableLdapLogin')}</strong></span></label>
                            <div class="form-grid">
                                <div class="field"><label for="sys-ldap-mode">${Lang.t('ldapMode')}</label><select id="sys-ldap-mode"><option value="ldaps">${Lang.t('ldapModeLdaps')}</option><option value="ldap">${Lang.t('ldapModeStarttls')}</option></select></div>
                                <div class="field"><label for="sys-ldap-url">${Lang.t('serverUrl')}</label><input id="sys-ldap-url" type="text" maxlength="255" autocomplete="off" spellcheck="false" placeholder="ldaps://dc.example.com:636"></div>
                            </div>
                            <p class="hint">${Lang.t('ldapModeHint')}</p>
                            <div class="field"><label for="sys-ldap-ca">${Lang.t('siemCa')}</label><textarea id="sys-ldap-ca" rows="3" maxlength="60000" class="mono" spellcheck="false" placeholder="-----BEGIN CERTIFICATE-----"></textarea>
                                <div class="setting-row">
                                    <input id="sys-ldap-ca-file" class="file-input-visible" type="file" multiple accept=".pem,.crt,.cer,.cert,.der,application/x-pem-file,application/x-x509-ca-cert">
                                    <button class="btn-ghost btn-sm" id="sys-ldap-ca-clear" type="button">${Icon('trash-2', 15)}${Lang.t('remove')}</button>
                                </div>
                                <p class="hint">${Lang.t('ldapCaHint')}</p><p class="hint" id="sys-ldap-ca-state" aria-live="polite"></p></div>
                            <div class="field"><label>${Lang.t('searchBaseDn')}</label><input id="sys-ldap-base-dn" type="text" placeholder="dc=example,dc=com"></div>
                            <div class="field"><label>${Lang.t('userFilter')}</label><input id="sys-ldap-filter" type="text" placeholder="(uid={username})"></div>
                            <div class="settings-section-title">${Lang.t('serviceAccountForPersonSearch')}</div>
                            <div class="field"><label>${Lang.t('bindDn')}</label><input id="sys-ldap-bind-dn" type="text" placeholder="cn=service,dc=example,dc=com"></div>
                            <div class="field"><label>${Lang.t('bindPassword')}</label><input id="sys-ldap-bind-pass" type="password" placeholder="${Lang.t('leaveEmptyUnchanged')}"></div>
                            <div class="setting-row">
                                <span class="hint" id="sys-ldap-status"></span>
                                <button class="btn-secondary btn-sm" id="sys-ldap-save" type="button">${Icon('save', 15)}${Lang.t('save')}</button>
                            </div>
                            <div class="settings-section-title">${Lang.t('testConnection')}</div>
                            <div class="hint">${Lang.t('testConnectionHint')}</div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('ownLdapPassword')}</label><input id="sys-ldap-test-pass" type="password"></div>
                            </div>
                            <button class="btn-secondary btn-sm" id="sys-ldap-test" type="button">${Icon('send', 15)}${Lang.t('testConnection')}</button>
                        </div>
                        <!-- E-Mail / SMTP -->
                        <div id="sys-email" class="tab-content">
                            <div class="callout">${Lang.t('smtpIntroCallout')}</div>
                            <div class="field"><label>${Lang.t('smtpHost')} ${FieldHelp(Lang.t('smtpHostHelp'))}</label><input id="sys-smtp-host" type="text" placeholder="smtp.example.com"></div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('smtpPort')} ${FieldHelp(Lang.t('smtpPortHelp'))}</label><input id="sys-smtp-port" type="number" placeholder="587"></div>
                                <div class="field"><label>${Lang.t('encryption')} ${FieldHelp(Lang.t('encryptionHelp'))}</label><select id="sys-smtp-secure"><option value="false">${Lang.t('starttlsRecommended')}</option><option value="true">TLS/SSL</option></select></div>
                            </div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('smtpUsername')} ${FieldHelp(Lang.t('smtpUsernameHelp'))}</label><input id="sys-smtp-user" type="text" placeholder="support@example.com"></div>
                                <div class="field"><label>${Lang.t('smtpPassword')} ${FieldHelp(Lang.t('smtpPasswordHelp'))}</label><input id="sys-smtp-pass" type="password" placeholder="${Lang.t('leaveEmptyUnchanged')}"></div>
                            </div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('senderAddress')} ${FieldHelp(Lang.t('senderAddressHelp'))}</label><input id="sys-smtp-from" type="email" placeholder="support@example.com"></div>
                                <div class="field"><label>${Lang.t('senderName')} ${FieldHelp(Lang.t('senderNameHelp'))}</label><input id="sys-smtp-fromname" type="text" placeholder="Support Portal"></div>
                            </div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('replyToAddress')} ${FieldHelp(Lang.t('replyToAddressHelp'))}</label><input id="sys-email-replyto" type="email" placeholder="reply@example.com"></div>
                                <div class="field"><label>${Lang.t('bccArchiveAddress')} ${FieldHelp(Lang.t('bccArchiveAddressHelp'))}</label><input id="sys-email-bcc" type="email" placeholder="archiv@example.com"></div>
                            </div>
                            <div class="settings-section-title">${Icon('mail-check', 15)}${Lang.t('templateAndSignature')}</div>
                            <div class="field field-wide"><label>${Lang.t('emailTemplate')} ${FieldHelp(Lang.t('emailTemplateHelp'))}</label><div class="email-template-variables">${['subject', 'message', 'recipient', 'recipientName', 'username', 'company', 'portalName', 'portalUrl', 'supportEmail', 'date', 'time', 'year'].map(key => `<button type="button" class="btn-secondary btn-sm email-variable" data-variable="${key}"><code>{{${key}}}</code></button>`).join('')}</div><p class="hint">${Lang.current === 'en' ? 'Click to insert. Name and username are available for account notifications; other messages use the email address as name.' : 'Zum Einfügen anklicken. Name und Benutzername sind bei Kontobenachrichtigungen verfügbar; sonst wird die E-Mail-Adresse als Name verwendet.'}</p><textarea id="sys-email-template" rows="4" placeholder="{{subject}}\n\n{{message}}"></textarea></div>
                            <div class="field field-wide"><label>${Lang.t('signatureText')} ${FieldHelp(Lang.t('signatureTextHelp'))}</label><textarea id="sys-email-text-signature" rows="4" placeholder="Mit freundlichen Grüßen&#10;IT Service Desk"></textarea></div>
                            <div class="field">
                                <label class="check-row">
                                    <input type="checkbox" id="sys-email-html-enabled">
                                    <span class="check-text"><strong>${Lang.t('enableHtmlEmails')}</strong><span>${Lang.t('enableHtmlEmailsHint')}</span></span>
                                </label>
                            </div>
                            <div class="field field-wide"><label>${Lang.t('signatureHtml')} ${FieldHelp(Lang.t('signatureHtmlHelp'))}</label><textarea id="sys-email-signature" rows="5" placeholder="${Utils.esc(Lang.t('signaturePlaceholder'))}"></textarea></div>
                            <div class="settings-section-title">${Icon('shield-check', 15)}${Lang.t('securityAndCertificates')}</div>
                            <div class="callout">${Lang.t('emailSecurityCallout')}</div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('transportSecurity')} ${FieldHelp(Lang.t('transportSecurityHelp'))}</label><select id="sys-email-transport"><option value="starttls">${Lang.t('forceStarttls')}</option><option value="tls">${Lang.t('forceTls')}</option></select></div>
                                <div class="field"><label>${Lang.t('certificateCheck')} ${FieldHelp(Lang.t('certificateCheckHelp'))}</label><select id="sys-email-cert-mode" disabled><option value="strict">${Lang.t('checkStrict')}</option></select></div>
                            </div>
                            <div class="field field-wide"><label>${Lang.t('smimeCert')} ${FieldHelp(Lang.t('smimeCertHelp'))}</label><textarea id="sys-email-smime-cert" rows="4" placeholder="-----BEGIN CERTIFICATE-----"></textarea></div>
                            <div class="field field-wide"><label>${Lang.t('smimeKey')} ${FieldHelp(Lang.t('smimeKeyHelp'))}</label><textarea id="sys-email-smime-key" rows="4" placeholder="-----BEGIN PRIVATE KEY-----"></textarea></div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('keyPassphrase')} ${FieldHelp(Lang.t('keyPassphraseHelp'))}</label><input id="sys-email-smime-pass" type="password" placeholder="Optional"></div>
                                <div class="field"><label>${Lang.t('dkimSelector')} ${FieldHelp(Lang.t('dkimSelectorHelp'))}</label><input id="sys-email-dkim-selector" type="text" placeholder="default"></div>
                            </div>
                            <div class="field"><label>${Lang.t('dkimDomain')} ${FieldHelp(Lang.t('dkimDomainHelp'))}</label><input id="sys-email-dkim-domain" type="text" placeholder="example.com"></div>
                            <div class="field field-wide"><label>${Lang.t('dkimPrivateKey')} ${FieldHelp(Lang.t('dkimPrivateKeyHelp'))}</label><textarea id="sys-email-dkim-key" rows="4" placeholder="-----BEGIN PRIVATE KEY-----"></textarea></div>
                            <div class="setting-row">
                                <span class="hint" id="sys-smtp-status"></span>
                                <button class="btn-secondary btn-sm" id="sys-smtp-save-test" type="button">${Icon('send', 15)}${Lang.t('saveAndSendTestEmail')}</button>
                            </div>
                        </div>
                        <!-- Allgemein -->
                        <div id="sys-general" class="tab-content active">
                            <div class="field">
                                <label>${Lang.t('portalName')}</label>
                                <input id="sys-portal-name" type="text" placeholder="Support Portal">
                            </div>
                            <div class="field">
                                <label>${Lang.t('autoArchiveDays')}</label>
                                <input id="sys-auto-archive" type="number" placeholder="0" min="0">
                            </div>
                            <div class="field">
                                <label for="sys-upload-limit">${Lang.t('uploadLimitLabel')}</label>
                                <input id="sys-upload-limit" type="number" min="500" max="2000" step="1" placeholder="1024">
                                <div class="hint">${Lang.t('uploadLimitHint')}</div>
                            </div>
                            <div class="field">
                                <label for="sys-default-theme">${Lang.t('defaultThemeLabel')}</label>
                                <select id="sys-default-theme">
                                    <option value="dark">${Lang.t('dark')}</option>
                                    <option value="light">${Lang.t('light')}</option>
                                </select>
                                <div class="hint">${Lang.t('defaultThemeHint')}</div>
                            </div>
                            <div class="field">
                                <label for="sys-avatars">${Lang.t('avatarModeLabel')}</label>
                                <select id="sys-avatars">
                                    <option value="on">${Lang.t('avatarModeOn')}</option>
                                    <option value="off">${Lang.t('avatarModeOff')}</option>
                                </select>
                                <div class="hint">${Lang.t('avatarModeHint')}</div>
                            </div>
                            <label class="check-row"><input type="checkbox" id="sys-require-activity"><span>${Lang.t('requireTimerActivity')}</span></label>
                            <div class="field">
                                <label>${Lang.t('defaultPriorityForNewTickets')}</label>
                                <select id="sys-default-prio">
                                    <option value="Normal">${Lang.t('normal')}</option>
                                    <option value="Hoch">${Lang.t('high')}</option>
                                    <option value="Niedrig">${Lang.t('low')}</option>
                                </select>
                            </div>
                            <div class="settings-section-title">${Lang.t('waitingForUser')}</div>
                            <div class="form-grid">
                                <div class="field"><label for="sys-wait-remind">${Lang.t('reminderAfterDays')}</label><input id="sys-wait-remind" type="number" min="1" placeholder="2"></div>
                                <div class="field"><label for="sys-wait-close">${Lang.t('autoCloseAfterDays')}</label><input id="sys-wait-close" type="number" min="1" placeholder="7"></div>
                            </div>
                            <div class="settings-section-title">${Lang.t('resolutionDeadlinePerPriority')}</div>
                            <div class="hint">${Lang.t('resolutionTimeHint')}</div>
                            <div class="form-grid">
                                <div class="field"><label for="sys-sla-low">${Lang.t('low')}</label><div class="sla-field-row"><input id="sys-sla-low" type="number" min="0.25" step="0.25"><select id="sys-sla-low-unit" aria-label="${Lang.format('unitFor', { name: Lang.t('low') })}"><option value="hours">${Lang.t('hoursUnit')}</option><option value="days">${Lang.t('daysUnit')}</option></select></div></div>
                                <div class="field"><label for="sys-sla-normal">${Lang.t('normal')}</label><div class="sla-field-row"><input id="sys-sla-normal" type="number" min="0.25" step="0.25"><select id="sys-sla-normal-unit" aria-label="${Lang.format('unitFor', { name: Lang.t('normal') })}"><option value="hours">${Lang.t('hoursUnit')}</option><option value="days">${Lang.t('daysUnit')}</option></select></div></div>
                                <div class="field"><label for="sys-sla-high">${Lang.t('high')}</label><div class="sla-field-row"><input id="sys-sla-high" type="number" min="0.25" step="0.25"><select id="sys-sla-high-unit" aria-label="${Lang.format('unitFor', { name: Lang.t('high') })}"><option value="hours">${Lang.t('hoursUnit')}</option><option value="days">${Lang.t('daysUnit')}</option></select></div></div>
                                <div class="field"><label for="sys-sla-critical">${Lang.t('critical')}</label><div class="sla-field-row"><input id="sys-sla-critical" type="number" min="0.25" step="0.25"><select id="sys-sla-critical-unit" aria-label="${Lang.format('unitFor', { name: Lang.t('critical') })}"><option value="hours">${Lang.t('hoursUnit')}</option><option value="days">${Lang.t('daysUnit')}</option></select></div></div>
                            </div>
                            <label class="check-row sla-user-visibility-row">
                                <input type="checkbox" id="sys-sla-show-users">
                                <span class="check-text"><strong>${Lang.t('showDeadlineToUsers')}</strong><span>${Lang.t('showDeadlineToUsersHint')}</span></span>
                            </label>

                            <div class="settings-section-title">${Lang.t('businessHoursForDeadlines')}</div>
                            <label class="check-row">
                                <input type="checkbox" id="sys-bh-enabled">
                                <span class="check-text"><strong>${Lang.t('considerBusinessHours')}</strong><span>${Lang.t('businessHoursHint')}</span></span>
                            </label>
                            <p class="hint" id="sys-bh-zone"></p>
                            <div class="field field-wide">
                                <label>${Lang.t('businessHoursPerDay')}</label>
                                <p class="hint">${Lang.t('bhBreakHint')}</p>
                                <div id="sys-bh-days">${SlaSettings.daysMarkup()}</div>
                            </div>
                            <div class="field field-wide">
                                <label for="sys-bh-holidays">${Lang.t('holidaysOneDatePerLine')}</label>
                                <textarea id="sys-bh-holidays" rows="4" placeholder="01.01.${sampleYear()}&#10;25.12.${sampleYear()}"></textarea>
                            </div>

                            <div class="settings-section-title">${Lang.t('slaSitesTitle')}</div>
                            <p class="hint">${Lang.t('slaSitesHint')}</p>
                            <div id="sys-sla-sites" class="sla-sites"></div>
                            <button type="button" class="btn-secondary btn-sm" id="sys-sla-site-add">${Icon('plus', 15)}${Lang.t('slaSiteAdd')}</button>
                        </div>

                        <!-- Module: optionale Funktionsbereiche, nur aktiv und sichtbar, wenn eingeschaltet -->
                        <div id="sys-modules" class="tab-content">
                            <p class="hint">${Lang.t('modulesHint')}</p>
                            <div class="module-search">${Icon('search', 16)}<input type="search" id="sys-module-search" class="section-search" placeholder="${Lang.t('moduleSearchPlaceholder')}" aria-label="${Lang.t('moduleSearchPlaceholder')}"></div>
                            <div class="module-list">
                                <label class="module-card"><input type="checkbox" id="sys-module-sla"><span class="module-icon">${Icon('timer', 20)}</span><span class="module-text"><strong>${Lang.t('moduleSla')}</strong><span>${Lang.t('moduleSlaHint')}</span></span><span class="module-switch" aria-hidden="true"></span></label>
                                <label class="module-card"><input type="checkbox" id="sys-module-monitoring"><span class="module-icon">${Icon('activity', 20)}</span><span class="module-text"><strong>${Lang.t('moduleMonitoring')}</strong><span>${Lang.t('moduleMonitoringHint')}</span></span><span class="module-switch" aria-hidden="true"></span></label>
                                <label class="module-card"><input type="checkbox" id="sys-module-approvals"><span class="module-icon">${Icon('badge-check', 20)}</span><span class="module-text"><strong>${Lang.t('moduleApprovals')}</strong><span>${Lang.t('moduleApprovalsHint')}</span></span><span class="module-switch" aria-hidden="true"></span></label>
                                ${moduleCardsMarkup()}
                            </div>
                            <div class="empty-state compact" id="sys-module-empty" hidden>${Lang.t('noModulesFound')}</div>
                        </div>

                        <!-- Modul-Kacheln: Inhalte werden nach dem Aufbau aus Allgemein/Unternehmen hierher verschoben -->
                        <div id="sys-sla" class="tab-content"></div>
                        <div id="sys-approvals" class="tab-content"></div>
                        <div id="sys-monitoring" class="tab-content">${MonitoringSettings.markup()}</div>
                        ${modulePanelsMarkup()}
                        <div class="empty-state" id="sys-search-empty" hidden>${Lang.t('settingsSearchNoResults')}</div>

                        <!-- Unternehmenseinstellungen -->
                        <div id="sys-company" class="tab-content">
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('companyName')}</label><input id="sys-company-name" type="text" placeholder="Muster GmbH"></div>
                                <div class="field"><label>${Lang.t('supportDepartment')}</label><input id="sys-company-dept" type="text" placeholder="IT Service Desk"></div>
                            </div>
                            <div class="settings-section-title">${Lang.t('brandingAndContactData')}</div>
                            <div class="field">
                                <label>${Lang.t('companyLogo')}</label>
                                <div class="company-logo-row">
                                    <div class="company-logo-preview" id="sys-company-logo-preview"></div>
                                    <div class="company-logo-actions">
                                        <label class="btn btn-secondary btn-sm nowrap">${Icon('upload', 15)}${Lang.t('upload')}<input type="file" id="sys-company-logo-file" accept="image/png,image/jpeg" hidden></label>
                                        <button type="button" class="btn-ghost btn-sm nowrap" id="sys-company-logo-remove">${Icon('trash-2', 15)}${Lang.t('companyLogoRemove')}</button>
                                    </div>
                                </div>
                                <div class="hint" id="sys-company-logo-hint"></div>
                            </div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('supportEmail')}</label><input id="sys-company-support" type="email" placeholder="support@example.com"></div>
                                <div class="field"><label>${Lang.t('phone')}</label><input id="sys-company-phone" type="text" placeholder="+49 ..."></div>
                            </div>
                            <div class="form-grid">
                                <div class="field"><label for="sys-company-timezone">${Lang.t('defaultTimezone')}</label><select id="sys-company-timezone"></select></div>
                                <div class="field"><label>${Lang.t('locationRegion')}</label><input id="sys-company-location" type="text" placeholder="Deutschland"></div>
                            </div>
                            <div class="field field-wide"><label>${Lang.t('address')}</label><textarea id="sys-company-address" rows="3" placeholder="Straße, PLZ Ort"></textarea></div>
                            <div class="form-grid">
                                <div class="field"><label>${Lang.t('imprintUrl')}</label><input id="sys-company-imprint" type="url" maxlength="500" placeholder="https://example.com/impressum"></div>
                                <div class="field"><label>${Lang.t('privacyUrl')}</label><input id="sys-company-privacy" type="url" maxlength="500" placeholder="https://example.com/datenschutz"></div>
                            </div>
                            <div class="hint">${Lang.t('legalUrlHint')}</div>
                            <div class="hint">${Lang.t('emailSignatureManagedElsewhere')}</div>
                            <div class="settings-section-title">${Lang.t('ticketNumbersForNewTickets')}</div>
                            <div class="callout">${Lang.format('ticketNumberFormatCallout', {})}</div>
                            <div class="ticket-token-bar" role="group" aria-label="${Lang.t('ticketTokensLabel')}">
                                <span class="ticket-token-label">${Lang.t('ticketTokensLabel')}</span>
                                ${TICKET_NUMBER_TOKENS.map(token => `<button type="button" class="ticket-token${token === '{number}' ? ' is-required' : ''}" data-token="${token}" title="${Utils.esc(Lang.format(`ticketTokenHint_${token.slice(1, -1)}`, { year: sampleYear(), yy: String(sampleYear()).slice(-2) }))}"><span>${Utils.esc(Lang.t(`ticketToken_${token.slice(1, -1)}`))}</span><code>${token}</code></button>`).join('')}
                                <span class="ticket-token-divider" aria-hidden="true"></span>
                                ${['-', '/', '_', '.'].map(sep => `<button type="button" class="ticket-token is-separator" data-token="${sep}" title="${Utils.esc(Lang.t('ticketTokenSeparator'))}"><code>${sep}</code></button>`).join('')}
                            </div>
                            <p class="hint">${Lang.t('ticketTokenUsageHint')}</p>
                            <div class="form-grid">
                                <div class="field"><label for="sys-ticket-number-format">${Lang.t('defaultFormat')}</label><input id="sys-ticket-number-format" type="text" maxlength="64" data-ticket-format placeholder="{prefix}-{number}"><div class="ticket-number-preview" data-preview-for="sys-ticket-number-format"></div></div>
                                <div class="field"><label>${Lang.t('prefixLabel')}</label><input id="sys-ticket-number-prefix" type="text" maxlength="16" placeholder="TS"></div>
                                <div class="field"><label>${Lang.t('sequenceDigits')}</label><input id="sys-ticket-number-padding" type="number" min="1" max="12" placeholder="5"></div>
                            </div>
                            <div class="field field-wide">
                                <label>${Lang.t('categoryFormats')}</label>
                                <p class="hint">${Lang.t('categoryFormatsHint')}</p>
                                <div id="sys-ticket-category-formats" class="ticket-number-category-formats"></div>
                            </div>
                            <div class="settings-section-title">${Lang.t('supervisorApprovals')}</div>
                            <div class="hint">${Lang.t('supervisorApprovalsHint')}</div>
                            <label class="check-row"><input type="checkbox" id="sys-appr-enabled"><span><strong>${Lang.t('enableApprovalWorkflow')}</strong></span></label>
                            <div class="perm-grid">
                                <label class="check-row"><input type="checkbox" class="sys-appr-prio" value="Niedrig"><span>${Lang.t('low')}</span></label>
                                <label class="check-row"><input type="checkbox" class="sys-appr-prio" value="Normal"><span>${Lang.t('normal')}</span></label>
                                <label class="check-row"><input type="checkbox" class="sys-appr-prio" value="Hoch"><span>${Lang.t('high')}</span></label>
                                <label class="check-row"><input type="checkbox" class="sys-appr-prio" value="Kritisch"><span>${Lang.t('critical')}</span></label>
                            </div>
                            <div class="field">
                                <label>${Lang.t('fallbackApproverNoSupervisor')}</label>
                                <p class="hint">${Lang.t('fallbackApproverHint')}</p>
                                <div id="sys-appr-fallback"></div>
                            </div>
                            <div class="field field-wide">
                                <label>${Lang.t('fallbackRulesLabel')}</label>
                                <p class="hint">${Lang.t('fallbackRulesHint')}</p>
                                <div id="sys-appr-rules" class="appr-rule-list"></div>
                                <button type="button" class="btn-secondary btn-sm" id="sys-appr-rule-add">${Icon('plus', 15)}${Lang.t('fallbackRuleAdd')}</button>
                            </div>
                        </div>
                    </div>
                    </div>
                    <div class="modal-footer action-footer">
                        <button class="btn-secondary close-m footer-cancel">${Lang.t('closeSystemSettings')}</button>
                        <button class="btn-primary" id="sys-save">${Icon('save', 16)}${Lang.t('saveSettings')}</button>
                    </div>
                </div>`;
