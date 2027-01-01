/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Online-Updates und Systeminformationen
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

// Fehler der taeglichen Paketaktualisierung: Text und der Befehl, der weiterhilft (Standard: erneut versuchen).
const PACKAGE_ERRORS = {
    check_failed: ['sysPackagesErrorCheck'], disk_full: ['sysPackagesErrorDisk'], restart_failed: ['sysPackagesErrorRestart'],
    code_changed: ['sysPackagesErrorCode', 'install/install.sh'], rollback_failed: ['sysPackagesErrorRollback', 'install/install.sh'],
    backup_failed: ['sysPackagesErrorBackup', 'app/scripts/backup.sh']
};

Object.assign(AdminBoard, {
    // Fortschritt eines Update-Laufs (Schritte wie in app/scripts/updater). job.step bleibt nach einem
    // Fehler auf dem zuletzt gestarteten Schritt stehen, job.failed/job.rolledBack zeigen den Ausgang.
    updateSteps: [
        { key: 'check', get label() { return Lang.t('updStepCheck'); } },
        { key: 'backup', get label() { return Lang.t('updStepBackup'); } },
        { key: 'download', get label() { return Lang.t('updStepDownload'); } },
        { key: 'build', get label() { return Lang.t('updStepBuild'); } },
        { key: 'database', get label() { return Lang.t('updStepDatabase'); } },
        { key: 'restart', get label() { return Lang.t('updStepRestart'); } }
    ],
    renderUpdateProgress: (job) => {
        const steps = AdminBoard.updateSteps;
        const done = job.step === 'done' || job.ok;
        let currentIndex = steps.findIndex(s => s.key === job.step);
        if (done) currentIndex = steps.length;
        if (currentIndex === -1 && !done) currentIndex = 0;
        const percent = done ? 100 : Math.round((currentIndex / steps.length) * 100);
        return `
            <div class="update-progress">
                <div class="update-progress-bar"><div class="update-progress-fill ${job.failed ? 'failed' : done ? 'ok' : ''}" data-percent="${percent}"></div></div>
                <ol class="update-progress-steps">
                    ${steps.map((s, i) => {
                        const state = job.failed && i === currentIndex ? 'failed' : (i < currentIndex || done) ? 'done' : i === currentIndex ? 'active' : '';
                        const icon = state === 'done' ? 'check' : state === 'failed' ? 'x' : state === 'active' ? 'loader-circle' : 'circle';
                        return `<li class="update-progress-step${state ? ' ' + state : ''}">${Icon(icon, 14)}<span>${Utils.esc(s.label)}</span></li>`;
                    }).join('')}
                </ol>
            </div>`;
    },

    // pollTimer: laeuft ein Update, wird der Status alle 4 s neu abgefragt (ein Build dauert Minuten).
    updatePollTimer: null,
    updateWaitSince: 0,
    // Anleitung im Update-Tab. Jede settings-section-title-Ueberschrift wird beim Aufbau des Dialogs
    // zu einem eigenen, einklappbaren Abschnitt (siehe Aufbau der .tab-content-Bereiche).
    // Systemeinstellungen > Info & Updates: Versionen und Zustand der Installation (nur Superadmin).
    renderSystemInfo: async () => {
        const area = q('#sys-info');
        if (!area) return;
        const actor = await Store.currentUser();
        if (actor?.role !== 'superadmin') { area.textContent = Lang.t('sysInfoSuperadminOnly'); return; }
        area.innerHTML = `<div class="empty-state compact">${Icon('loader-circle', 16)} ${Utils.esc(Lang.t('updateStatusChecking'))}</div>`;
        const info = await Store.getSystemInfo();
        if (!q('#sys-info')) return;
        if (!info) {
            area.innerHTML = `<div class="callout callout-danger">${Utils.esc(Lang.t('sysInfoLoadFailed'))}</div>`;
            return;
        }
        const v = value => Utils.esc(value === null || value === undefined || value === '' ? '–' : String(value));
        const state = on => `<span class="badge${on ? ' badge-accent' : ''}">${Utils.esc(Lang.t(on ? 'sysInfoActive' : 'sysInfoInactive'))}</span>`;
        const row = (labelKey, value) => `<div class="sys-info-row"><dt>${Utils.esc(Lang.t(labelKey))}</dt><dd>${value}</dd></div>`;
        const card = (labelKey, value, small = '') => `<div class="summary-card"><span>${Utils.esc(Lang.t(labelKey))}</span><strong>${v(value)}</strong><small>${v(small) === '–' ? '' : v(small)}</small></div>`;
        const uptime = seconds => {
            const d = Math.floor(seconds / 86400), h = Math.floor(seconds / 3600) % 24, m = Math.floor(seconds / 60) % 60;
            return Lang.current === 'en' ? `${d} d ${h} h ${m} min` : `${d} T ${h} Std. ${m} Min.`;
        };
        const commit = info.app.commit ? info.app.commit.slice(0, 12) : null;
        const libs = list => list.length
            ? list.map(lib => `<div class="sys-info-row"><dt><code>${Utils.esc(lib.name)}</code></dt><dd>${v(lib.version)}</dd></div>`).join('')
            : `<div class="sys-info-row"><dt>–</dt><dd>–</dd></div>`;
        // Laeuft taeglich auf dem Server (app/scripts/refresh-packages.sh). Bleibt sie drei Tage aus, ist das ein Hinweis wert.
        const pkg = info.systemPackages;
        const packageDate = value => value ? Utils.fmtDate(value) : '–';
        const overdue = pkg && Date.now() - Date.parse(pkg.checkedAt) > 3 * 86400000;
        const packages = !pkg ? Lang.t('sysPackagesMissing')
            : Lang.format(pkg.ok ? 'sysPackagesOk' : 'sysPackagesFailed', { checked: packageDate(pkg.checkedAt), updated: packageDate(pkg.updatedAt) });
        const [packageText, packageScript = 'app/scripts/refresh-packages.sh'] = !pkg ? ['sysPackagesMissingText', 'install/install.sh']
            : !pkg.ok ? PACKAGE_ERRORS[pkg.error] || ['sysPackagesErrorOther'] : ['sysPackagesOverdue'];
        const packageWarning = !pkg || !pkg.ok || overdue ? `<div class="callout callout-warning"><strong>${Utils.esc(Lang.t('sysPackagesWarnTitle'))}</strong>
            <p>${Utils.esc(Lang.t(packageText))}</p>
            <div class="code-copy"><pre class="update-guide-code"><code>${Utils.esc(AdminBoard.serverCommand(packageScript))}</code></pre>${AdminBoard.copyButton()}</div></div>` : '';
        area.innerHTML = `${packageWarning}
            <div class="settings-summary-grid">
                ${card('sysInfoAppVersion', info.app.version, commit ? `Commit ${commit}` : Lang.t('sysInfoUnknownCommit'))}
                ${card('sysInfoNode', info.runtime.node, info.runtime.platform)}
                ${card('sysInfoDatabase', info.database.version, Lang.t(info.database.local ? 'sysInfoDbLocal' : info.database.tls ? 'sysInfoTlsOn' : 'sysInfoTlsOff'))}
                ${card('sysInfoSchema', Lang.t(info.database.schema?.upToDate ? 'sysInfoSchemaOk' : 'sysInfoSchemaOutdated'), [Lang.format('sysInfoSchemaFingerprint', { value: (info.database.schema?.applied || '–').slice(0, 12) }), info.database.reencryptPending ? Lang.t('sysInfoReencryptPending') : ''].filter(Boolean).join(' · '))}
            </div>
            <h4 class="section-title">${Utils.esc(Lang.t('sysInfoInstallation'))}</h4>
            <dl class="sys-info-list">
                ${row('sysInfoCommit', info.app.commit ? `<span class="code-copy is-inline"><code>${v(info.app.commit)}</code>${AdminBoard.copyButton()}</span>` : v(null))}
                ${row('sysInfoBuiltAt', v(info.app.builtAt ? Utils.fmtDate(info.app.builtAt) : null))}
                ${row('sysInfoPackages', v(packages))}
                ${row('sysInfoPublicUrl', v(info.installation.publicUrl))}
                ${row('sysInfoEnvironment', v(info.installation.environment))}
                ${row('sysInfoInstallationId', info.installation.installationId ? `<span class="code-copy is-inline"><code>${v(info.installation.installationId)}</code>${AdminBoard.copyButton()}</span>` : v(null))}
                ${row('sysInfoSetupAt', v(info.installation.setupCompletedAt ? Utils.fmtDate(info.installation.setupCompletedAt) : null))}
                ${row('sysInfoKernel', v(info.runtime.kernel))}
                ${row('sysInfoUptime', v(uptime(info.runtime.uptimeSeconds || 0)))}
                ${row('sysInfoMemory', v(`${info.runtime.memoryMb} MB`))}
            </dl>
            <h4 class="section-title">${Utils.esc(Lang.t('sysInfoIntegrations'))}</h4>
            <dl class="sys-info-list">
                ${info.database.local ? row('sysInfoDbConnection', v(Lang.t('sysInfoDbLocal'))) : row('sysInfoDbTls', state(info.database.tls) + (info.database.cipher ? ` <code>${v(info.database.cipher)}</code>` : ''))}
                ${row('sysInfoSmtp', state(info.integrations.smtp))}
                ${row('sysInfoLdap', state(info.integrations.ldap))}
                ${row('sysInfoPasskeys', state(info.integrations.passkeys))}
                ${row('sysInfoAntivirus', state(info.integrations.antivirus))}
                ${row('sysInfoOfficePreview', state(info.integrations.officePreview))}
                ${row('sysInfoUpdater', state(info.integrations.updater))}
                ${row('sysInfoProxy', v(info.integrations.trustedProxy))}
            </dl>
            <h4 class="section-title">${Utils.esc(Lang.t('sysInfoServerLibs'))}</h4>
            <dl class="sys-info-list">${libs(info.libraries.server || [])}</dl>
            <h4 class="section-title">${Utils.esc(Lang.t('sysInfoClientLibs'))}</h4>
            <dl class="sys-info-list">${libs(info.libraries.client || [])}</dl>
            <h4 class="section-title">${Utils.esc(Lang.t('sysInfoCounts'))}</h4>
            <dl class="sys-info-list">
                ${row('sysInfoUsers', v(`${info.counts.usersActive ?? '–'} / ${info.counts.usersTotal ?? '–'}`))}
                ${row('sysInfoTickets', v(`${info.counts.ticketsOpen ?? '–'} / ${info.counts.ticketsArchived ?? '–'}`))}
                ${row('sysInfoAttachments', v(info.counts.attachments))}
                ${row('sysInfoKbArticles', v(info.counts.kbArticles))}
            </dl>`;
        if (window.lucide) lucide.createIcons();
    },

    // Installationsverzeichnis auf dem Server (vom Installer gemeldet, sonst das Standardverzeichnis).
    // Angezeigte Befehle nutzen absolute Pfade und kein sudo: sie funktionieren aus jedem Verzeichnis
    // und auch auf Servern ohne installiertes sudo (Anmeldung als root).
    hostDir: '/opt/ticket-system',
    setHostDir: (value) => {
        const valid = typeof value === 'string' && value.length <= 200 && /^(?:\/[A-Za-z0-9._-]+)+$/.test(value)
            && !value.split('/').some(segment => segment === '.' || segment === '..');
        const changed = valid && value !== AdminBoard.hostDir;
        if (!changed) return;
        AdminBoard.hostDir = value;
        if (q('#sys-update-guide')) q('#sys-update-guide').innerHTML = AdminBoard.updateGuideMarkup();
    },
    serverCommand: (script, args = '') => `bash ${AdminBoard.hostDir}/${script}${args ? ` ${args}` : ''}`,

    updateGuideMarkup: () => {
        const code = text => `<div class="code-copy"><pre class="update-guide-code"><code>${Utils.esc(text)}</code></pre>${AdminBoard.copyButton()}</div>`;
        const p = key => `<p class="update-guide-text">${Utils.esc(Lang.t(key))}</p>`;
        const step = (key, command) => `<li>${Utils.esc(Lang.t(key))}${command ? code(command) : ''}</li>`;
        const title = key => `<div class="settings-section-title">${Utils.esc(Lang.t(key))}</div>`;
        const cd = `cd ${AdminBoard.hostDir}`;
        const updates = action => AdminBoard.serverCommand('app/scripts/online-updates.sh', action);
        return `
            ${title('updateGuideHowTitle')}
            ${p('updateGuideHowText')}
            <ol class="update-guide-steps">
                ${step('updateGuideAlwaysStep', updates('enable --always'))}
                ${step('updateGuideApproveStep', updates('enable'))}
            </ol>
            ${title('updateGuideSecurityTitle')}
            ${p('updateGuideSecurityText1')}
            ${p('updateGuideSecurityText2')}
            ${title('updateGuideMoreTitle')}
            <ol class="update-guide-steps">
                ${step('updateGuideStatusOne', updates('status'))}
                ${step('updateGuideDisableOne', updates('disable'))}
                ${step('updateGuideAutomationStep', updates('enable --commit=<COMMIT-HASH>'))}
                ${step('updateGuideKeyStep', updates('enable --key=/root/release-signing-key.asc'))}
            </ol>
            ${title('updateGuideManualTitle')}
            ${p('updateGuideManualText')}
            ${code(`${cd}\nbash app/scripts/backup.sh\nbash app/scripts/verify-and-pull.sh\nbash install/install.sh`)}`;
    },

    renderUpdateStatus: async () => {
        const area = q('#sys-update-status');
        if (!area) return;
        clearTimeout(AdminBoard.updatePollTimer);
        const runBtn = q('#sys-update-run');
        if (runBtn) runBtn.hidden = true;
        const actor = await Store.currentUser();
        if (actor && actor.role !== 'superadmin') { area.textContent = Lang.t('onlySuperadminsCanUpdate'); return; }
        // Waehrend eines Updates bleibt der letzte Fortschritt stehen, bis der neue da ist.
        const following = !!AdminBoard._lastUpdateStatus?.job?.running && !!area.querySelector('.update-log');
        if (!following) area.innerHTML = `<div class="empty-state compact">${Icon('loader-circle', 16)} ${Lang.t('updateStatusChecking')}</div>`;
        const status = await Store.getUpdateStatus();
        if (!q('#sys-update-status')) return;
        // Datenbank und App starten beim Update neu und sind kurz nicht erreichbar: weiter abfragen (hoechstens
        // 10 Minuten), statt mit einer Fehlermeldung stehen zu bleiben.
        if (following && (status.httpStatus === 0 || status.httpStatus >= 500)) {
            AdminBoard.updateWaitSince ||= Date.now();
            if (Date.now() - AdminBoard.updateWaitSince < 600000) {
                if (!q('#sys-update-wait')) area.insertAdjacentHTML('afterbegin', `<div class="callout callout-info" id="sys-update-wait" role="status">${Utils.esc(Lang.t('updRestarting'))}</div>`);
                AdminBoard.updatePollTimer = setTimeout(() => AdminBoard.renderUpdateStatus(), 4000);
                return;
            }
        }
        AdminBoard.updateWaitSince = 0;
        // Befehle mit dem tatsaechlichen Installationsverzeichnis anzeigen (auch in der Anleitung darunter).
        AdminBoard.setHostDir(status.installDir);
        const notice = (kind, text, retry = false) => {
            area.innerHTML = `<div class="callout callout-${kind}">${text}</div>${retry ? `<button class="btn-secondary btn-sm" id="sys-update-retry" type="button">${Icon('refresh-cw', 15)}${Lang.t('checkAgain')}</button>` : ''}`;
            q('#sys-update-retry')?.addEventListener('click', () => AdminBoard.renderUpdateStatus());
            if (window.lucide) lucide.createIcons();
        };
        if (status.httpStatus === 401) return notice('warning', `<p>${Utils.esc(Lang.t('updSessionEnded'))}</p><a class="btn-primary btn-sm" href="/login">${Utils.esc(Lang.t('backupGoToLogin'))}</a>`);
        if (status.httpStatus === 403) return notice('info', Utils.esc(Lang.t('onlySuperadminsCanUpdate')));
        if (status.httpStatus === 0) return notice('danger', Lang.t('serverUnreachableRetry'), true);
        const command = text => `<div class="code-copy"><pre class="update-guide-code"><code>${Utils.esc(text)}</code></pre>${AdminBoard.copyButton()}</div>`;
        const approveCommand = command(AdminBoard.serverCommand('app/scripts/online-updates.sh', 'enable'));
        const alwaysCommand = command(AdminBoard.serverCommand('app/scripts/online-updates.sh', 'enable --always'));
        if (status.error === 'update_service_disabled' || status.error === 'update_service_not_configured' || status.enabled === false) {
            return notice('info', `<strong>${Utils.esc(Lang.t('onlineUpdatesNotSetUpTitle'))}</strong><p>${Utils.esc(Lang.t('onlineUpdatesNotSetUp'))}</p>${alwaysCommand}`);
        }
        if ([502, 503, 504].includes(status.httpStatus)) return notice('danger', Lang.format('updaterNotResponding', { code: Utils.esc(String(status.httpStatus)) }), true);
        if (status.error === 'github_unreachable') return notice('danger', Lang.t('githubUnreachable'), true);
        if (status.error || status.httpStatus !== 200) return notice('danger', Lang.format('updateStatusLoadFailed', { code: Utils.esc(String(status.httpStatus)) }), true);

        const job = status.job;
        const updateAvailable = !!status.updateAvailable;
        AdminBoard._lastUpdateStatus = status;
        const short = commit => Utils.esc((commit || '').slice(0, 7) || '-');
        const date = value => value ? Utils.esc(Utils.fmtDate(value)) : '';
        const changes = (status.changes || []).map(c => `<li><span class="upd-change-date">${Utils.esc(Utils.fmtDate(c.date).split(' ')[0])}</span><span>${Utils.esc(c.subject)}</span></li>`).join('');
        const hero = updateAvailable
            ? `<div class="upd-hero is-available">${Icon('sparkles', 22)}<div>
                    <strong>${Utils.esc(Lang.format('updNewVersion', { count: status.commitsBehind || 1 }))}</strong>
                    <span>${Lang.format('updVersionLine', { commit: short(status.remoteCommit), date: date(status.remoteDate) })}</span>
                </div></div>
                ${changes ? `<details class="upd-changes" open><summary>${Lang.t('updWhatsNew')}</summary><ul>${changes}</ul></details>` : ''}
                <div class="upd-plan">
                    <strong>${Lang.t('updPlanTitle')}</strong>
                    <ol>${['updPlanCheck', 'updPlanBackup', 'updPlanInstall', 'updPlanDatabase', 'updPlanRestart'].map(key => `<li>${Lang.t(key)}</li>`).join('')}</ol>
                    <p class="hint">${Lang.t('updPlanHint')}</p>
                </div>`
            : `<div class="upd-hero is-current">${Icon('circle-check', 22)}<div>
                    <strong>${Lang.t('upToDate')}</strong>
                    <span>${Lang.format('updVersionLine', { commit: short(status.localCommit), date: date(status.localDate) })}</span>
                </div></div>`;
        const jobBox = job ? `<div class="update-log ${job.failed ? 'failed' : job.ok ? 'ok' : 'running'}">
                <strong>${job.running ? Lang.t('updateRunning') : job.ok ? Lang.t('lastUpdateSuccessful') : job.rolledBack ? Lang.t('updRolledBack') : job.failed ? Lang.t('lastUpdateFailed') : ''}</strong>
                ${job.ok && job.needsInstaller ? `<div class="callout callout-info">${Lang.format('updateNeedsInstaller', { command: `<code>${Utils.esc(AdminBoard.serverCommand('install/install.sh'))}</code>` })}</div>` : ''}
                ${AdminBoard.renderUpdateProgress(job)}
                <details${job.failed ? ' open' : ''}><summary>${Lang.t('updShowLog')}</summary><pre>${Utils.esc((job.log || []).slice(-30).join('\n'))}</pre></details>
            </div>` : '';
        // Dauerhaft erlaubt (Wahl bei der Ersteinrichtung oder durch root): direkt einspielen. Sonst gibt root
        // jedes Update einzeln auf dem Server frei (genau ein Commit, ein Lauf, hoechstens 24 Stunden).
        const always = status.policy === 'always';
        const armedCommit = status.armed ? status.armedCommit : null;
        // Mit hinterlegtem Schluessel spielt der Server nur signierte Versionen ein -- das vorher sagen, nicht erst im Fehler.
        const unsigned = updateAvailable && status.signatureRequired && !status.remoteSigned;
        const canRun = !!armedCommit && !(unsigned && armedCommit === status.remoteCommit) && armedCommit !== status.localCommit && !job?.running;
        const policyButton = (id, label, icon) => `<button class="btn-secondary btn-sm" id="${id}" type="button">${Icon(icon, 15)}${Utils.esc(Lang.t(label))}</button>`;
        const approval = always
            ? `<div class="callout callout-success upd-approval">${Icon('shield-check', 18)}<div>
                    <strong>${Utils.esc(Lang.t('updAlwaysTitle'))}</strong><p>${Utils.esc(Lang.t('updAlwaysText'))}</p>
                    <div class="upd-actions">${policyButton('sys-update-restrict', 'updRestrict', 'lock')}</div></div></div>`
            : status.policy === 'setup'
            ? `<div class="callout callout-info upd-approval">${Icon('shield', 18)}<div>
                    <strong>${Utils.esc(Lang.t('updChooseTitle'))}</strong><p>${Utils.esc(Lang.t(status.signatureRequired ? 'updChooseText' : 'updNoSigningKey'))}</p>
                    <div class="upd-actions">${status.signatureRequired ? policyButton('sys-update-allow', 'updAllow', 'check') : ''}${policyButton('sys-update-restrict', 'updRestrict', 'lock')}</div></div></div>`
            : armedCommit
            ? `<div class="callout callout-success upd-approval">${Icon('shield-check', 18)}<div>
                    <strong>${Utils.esc(Lang.t('updApprovedTitle'))}</strong>
                    <p>${Lang.format(armedCommit === status.localCommit ? 'updApprovedMaintenanceText' : 'updApprovedText', { commit: `<code>${short(armedCommit)}</code>`, until: date(status.armedUntil) })}</p>
                    ${armedCommit !== status.localCommit && status.remoteCommit && armedCommit !== status.remoteCommit ? `<p class="hint">${Utils.esc(Lang.t('updApprovedOlderHint'))}</p>` : ''}
                </div></div>`
            : updateAvailable && !job?.running
                ? `<div class="callout callout-info upd-approval">${Icon('lock', 18)}<div>
                    <strong>${Utils.esc(Lang.t('updLockedTitle'))}</strong><p>${Utils.esc(Lang.t('updLockedText'))}</p>
                    ${approveCommand}<p class="hint">${Utils.esc(Lang.t('updApprovalOnceHint'))}</p>
                    ${status.signatureRequired ? `<p>${Utils.esc(Lang.t('updAlwaysCommandText'))}</p>${alwaysCommand}` : `<p class="hint">${Utils.esc(Lang.t('updNoSigningKey'))}</p>`}</div></div>`
                : '';
        const checks = `<p class="hint upd-checks">${Icon('shield', 14)} ${Utils.esc(Lang.t(status.signatureRequired ? 'updChecksWithSignature' : 'updChecksHashes'))}</p>`;
        const unsignedNote = unsigned ? `<div class="callout callout-warning">${Icon('shield-alert', 18)}<div><strong>${Utils.esc(Lang.t('updUnsignedTitle'))}</strong><p>${Utils.esc(Lang.t('updUnsignedText'))}</p></div></div>` : '';
        area.innerHTML = `${hero}${unsignedNote}${approval}${updateAvailable || armedCommit ? checks : ''}${AdminBoard.renderBackupSummary(status)}${jobBox}`;

        if (runBtn) {
            runBtn.hidden = !canRun;
            runBtn.disabled = !!job?.running;
        }
        const choosePolicy = policy => async () => {
            const stepUp = await AdminBoard.confirmStepUp(Lang.t(policy === 'always' ? 'updAllowConfirm' : 'updRestrictConfirm'));
            if (!stepUp) return;
            const result = await Store.setUpdatePolicy(policy, stepUp);
            UI.toast(result.httpStatus === 200 ? Lang.t(policy === 'always' ? 'updAlwaysTitle' : 'updRestrictedToast')
                : result.error === 'wrong_password' ? Lang.t('wrongPassword') : result.error === 'invalid_totp_code' ? Lang.t('invalidMfaCode')
                : Lang.t(result.error === 'signing_key_missing' ? 'updNoSigningKey' : 'updPolicyFailed'));
            await AdminBoard.renderUpdateStatus();
        };
        if (q('#sys-update-backup')) q('#sys-update-backup').onclick = () => q('.sys-settings-nav [data-tab="sys-backup"]')?.click();
        if (q('#sys-update-allow')) q('#sys-update-allow').onclick = choosePolicy('always');
        if (q('#sys-update-restrict')) q('#sys-update-restrict').onclick = choosePolicy('approve');
        // Abgebrochener Lauf ohne neue Version: den aktuellen Stand erneut ausrollen.
        if (!updateAvailable && job?.failed && !job.running && armedCommit) {
            area.insertAdjacentHTML('beforeend', `<div class="setting-row"><span class="hint">${Lang.t('updRepairHint')}</span>
                <button class="btn-secondary btn-sm" id="sys-update-repair" type="button">${Icon('wrench', 15)}${Lang.t('updRepair')}</button></div>`);
            q('#sys-update-repair').onclick = async () => {
                const stepUp = await AdminBoard.confirmStepUp(Lang.t('updRepairConfirm'));
                if (!stepUp) return;
                q('#sys-update-repair').disabled = true;
                const result = await Store.runRepair(stepUp.password, stepUp.totpCode);
                UI.toast(result && [200, 202].includes(result.httpStatus) ? Lang.t('updateStartedToast')
                    : result?.error === 'wrong_password' ? Lang.t('wrongPassword') : result?.error === 'invalid_totp_code' ? Lang.t('invalidMfaCode')
                    : result?.error === 'update_not_armed' ? Lang.t('updNotApprovedToast') : Lang.t('updateDisabledOrUnreachable'));
                await AdminBoard.renderUpdateStatus();
            };
        }
        // Zurueck auf die Version vor dem letzten Update (Daten bleiben erhalten).
        if (status.rollbackAvailable && !job?.running && armedCommit) {
            area.insertAdjacentHTML('beforeend', `<div class="setting-row"><span class="hint">${Lang.format('rollbackHint', { commit: `<code>${short(status.rollbackCommit)}</code>` })}</span>
                <button class="btn-secondary btn-sm" id="sys-update-rollback" type="button">${Icon('undo-2', 15)}${Lang.t('rollback')}</button></div>`);
            q('#sys-update-rollback').onclick = async () => {
                const stepUp = await AdminBoard.confirmStepUp(Lang.t('rollbackConfirmMessage'), (status.rollbackCommit || '').slice(0, 12));
                if (!stepUp) return;
                q('#sys-update-rollback').disabled = true;
                const result = await Store.runRollback(status.rollbackCommit, stepUp.password, stepUp.totpCode);
                UI.toast(result && [200, 202].includes(result.httpStatus) ? Lang.t('rollbackStarted')
                    : result?.error === 'wrong_password' ? Lang.t('wrongPassword') : result?.error === 'invalid_totp_code' ? Lang.t('invalidMfaCode')
                    : result?.error === 'update_not_armed' ? Lang.t('updNotApprovedToast') : Lang.t('rollbackFailed'));
                await AdminBoard.renderUpdateStatus();
            };
        }
        if (window.lucide) lucide.createIcons();
        if (job?.running) AdminBoard.updatePollTimer = setTimeout(() => AdminBoard.renderUpdateStatus(), 4000);
    }
});
