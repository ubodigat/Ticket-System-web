/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Externe Kopie der Datensicherungen einrichten: NAS bzw. Windows-Freigabe oder eigenes Backup-Programm.
// Geprueft und kopiert wird auf dem Server (app/scripts/backup-target.sh), hier stehen nur Formular und Anleitungen.
import { Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

const ERROR_KEYS = {
    wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode', step_up_required: 'backupTotpRequired',
    backup_target_unavailable: 'btErrorUnavailable', update_service_unreachable: 'btErrorService', update_service_not_configured: 'btErrorUnavailable',
    busy: 'btErrorBusy', login_failed: 'btErrorLogin', access_denied: 'btErrorAccess', share_not_found: 'btErrorShare', folder_not_found: 'btErrorFolder',
    unreachable: 'btErrorUnreachable', target_full: 'btErrorFull', encryption_unsupported: 'btErrorEncryption', copy_incomplete: 'btErrorIncomplete',
    client_missing: 'btErrorClient', client_outdated: 'btErrorClientOld', systemd_missing: 'btErrorClientOld', password_required: 'btErrorPassword',
    target_missing: 'btErrorMissing', invalid_host: 'btFieldHost', invalid_share: 'btFieldShare', invalid_folder: 'btFieldFolder',
    invalid_username: 'btFieldUser', invalid_password: 'btFieldPassword', invalid_keep: 'btFieldKeep', rate_limited: 'backupRateLimited'
};
const FIELD_KEYS = { host: 'btFieldHost', share: 'btFieldShare', folder: 'btFieldFolder', username: 'btFieldUser', password: 'btFieldPassword', keep: 'btFieldKeep' };
const POLL_MS = 1500;
const t = (key, values) => Utils.esc(values ? Lang.format(key, values) : Lang.t(key));
const code = text => `<div class="code-copy"><pre class="update-guide-code"><code>${Utils.esc(text)}</code></pre>${AdminBoard.copyButton()}</div>`;
// Ein Schritt je Eintrag: [Titel, Text, optional fertiges Markup (Befehl zum Kopieren)].
const guide = (id, title, intro, steps, note) => {
    const list = steps.map(([heading, text, extra = '']) => `<li><strong>${t(heading)}</strong><p>${t(text)}</p>${extra}</li>`).join('');
    const modal = AdminBoard.openDialog({ id, title: Lang.t(title), icon: 'book-open', size: 'lg',
        body: `<div class="cert-guide"><p>${t(intro)}</p><ol>${list}</ol><div class="callout callout-info">${t(note)}</div></div>` });
    modal.querySelector('.cert-guide').addEventListener('click', AdminBoard.handleCopyClick);
};
const backupFolder = () => `${AdminBoard.hostDir}/app/backups`;

Object.assign(AdminBoard, {
    backupTargetError: errorCode => Lang.t(ERROR_KEYS[errorCode] || 'btErrorCopy'),

    openNasGuide: () => guide('nas-guide', 'btNasGuideTitle', 'btNasGuideIntro', [
        ['btNasGuideFolder', 'btNasGuideFolderText'], ['btNasGuideUser', 'btNasGuideUserText'], ['btNasGuideSmb', 'btNasGuideSmbText'],
        ['btNasGuideEnter', 'btNasGuideEnterText'], ['btNasGuideSnapshots', 'btNasGuideSnapshotsText']
    ], 'btNasGuideNote'),

    openBackupToolGuide: () => guide('backup-tool-guide', 'btToolGuideTitle', 'btToolGuideIntro', [
        ['btToolGuideFolder', 'btToolGuideFolderText', code(backupFolder())],
        ['btToolGuideVeeam', 'btToolGuideVeeamText'], ['btToolGuideSynology', 'btToolGuideSynologyText'], ['btToolGuideWhole', 'btToolGuideWholeText'],
        ['btToolGuideDone', 'btToolGuideDoneText', code(AdminBoard.serverCommand('app/scripts/backup-target.sh', 'external-done'))]
    ], 'btToolGuideNote'),

    openBackupTarget: async () => {
        const data = await Store.getBackupTarget();
        if (data.httpStatus !== 200) return UI.toast(AdminBoard.backupTargetError(data.error || 'update_service_unreachable'));
        AdminBoard.setHostDir(data.installDir);
        if (!data.available) {
            const info = AdminBoard.openDialog({ id: 'backup-target-modal', title: Lang.t('btTitle'), icon: 'hard-drive-upload', size: 'md',
                body: `<div class="bt-unavailable"><div class="callout callout-warning">${t('btUnavailable')}</div>${code(AdminBoard.serverCommand('install/install.sh'))}</div>` });
            info.querySelector('.bt-unavailable').addEventListener('click', AdminBoard.handleCopyClick);
            return undefined;
        }
        const target = data.target;
        const selected = target.type === 'none' ? 'smb' : target.type;
        const field = (id, label, hint, attributes) => `<div class="field"><label for="${id}">${t(label)}</label><input id="${id}" ${attributes}>${hint ? `<p class="hint">${t(hint)}</p>` : ''}</div>`;
        const text = (value, placeholder, max) => `type="text" autocomplete="off" spellcheck="false" maxlength="${max}" placeholder="${Utils.esc(placeholder)}" value="${Utils.esc(value || '')}"`;
        const options = [['smb', 'btTypeSmb'], ['external', 'btTypeExternal'], ['none', 'btTypeNone']];
        const modal = AdminBoard.openDialog({
            id: 'backup-target-modal', title: Lang.t('btTitle'), icon: 'hard-drive-upload', size: 'md',
            body: `<div class="bt-form">
                <p class="hint">${t('btIntro')}</p>
                <div class="field"><label for="bt-type">${t('btType')}</label>
                    <select id="bt-type">${options.map(([value, key]) => `<option value="${value}"${value === selected ? ' selected' : ''}>${t(key)}</option>`).join('')}</select></div>
                <div data-for="smb">
                    <div class="srv-guides"><button class="btn-secondary btn-sm" id="bt-guide-nas" type="button">${Icon('book-open', 15)}${t('btNasGuideButton')}</button></div>
                    <div class="form-grid">
                        ${field('bt-host', 'btHost', 'btHostHint', text(target.host, 'nas.example.com', 400))}
                        ${field('bt-share', 'btShare', 'btShareHint', text(target.share, 'ticket-backup', 80))}
                        ${field('bt-folder', 'btFolder', 'btFolderHint', text(target.folder, '', 200))}
                        ${field('bt-keep', 'btKeep', 'btKeepHint', `type="number" min="0" max="9999" step="1" value="${target.type === 'smb' ? Number(target.keep) : 30}"`)}
                        ${field('bt-user', 'btUser', 'btUserHint', text(target.username, 'ticket-backup', 193))}
                        ${field('bt-password', 'btPassword', 'btPasswordHint', `type="password" autocomplete="new-password" maxlength="256"${target.type === 'smb' ? ` placeholder="${t('btPasswordStored')}"` : ''}`)}
                    </div>
                    <p class="hint">${t('btSmbHint')}</p></div>
                <div data-for="external">
                    <div class="srv-guides"><button class="btn-secondary btn-sm" id="bt-guide-tool" type="button">${Icon('book-open', 15)}${t('btToolGuideButton')}</button></div>
                    <p>${t('btExternalText')}</p>${code(backupFolder())}
                    <p class="hint">${t('btExternalHint')}</p></div>
                <div data-for="none" class="callout callout-warning">${t('btNoneText')}</div>
                <div class="callout" id="bt-status" role="status" hidden></div>
                <div class="button-row backup-actions">
                    ${target.type === 'smb' ? `<button type="button" class="btn-secondary" id="bt-copy">${Icon('refresh-cw', 15)}${t('btCopyNow')}</button>` : ''}
                    <button type="button" class="btn-primary" id="bt-save">${Icon('check', 15)}<span></span></button></div></div>`
        });
        const find = selector => modal.querySelector(selector);
        const buttons = [...modal.querySelectorAll('#bt-copy, #bt-save')];
        const copyButton = find('#bt-copy');
        const show = (kind, message) => {
            const box = find('#bt-status');
            box.className = `callout callout-${kind}`;
            box.textContent = message;
            box.hidden = !message;
            if (message) box.scrollIntoView({ block: 'nearest' });
        };
        const update = () => {
            const type = find('#bt-type').value;
            modal.querySelectorAll('[data-for]').forEach(element => { element.hidden = element.dataset.for !== type; });
            find('#bt-save span').textContent = Lang.t(type === 'smb' ? 'btSaveSmb' : 'save');
            if (copyButton) copyButton.hidden = type !== 'smb';
        };
        // Ein ganzer Pfad (\\nas\freigabe\ordner oder smb://...) im ersten Feld wird auf die Felder verteilt.
        const splitPath = () => {
            const match = /^(?:smb:)?[\\/]{2}([^\\/]+)(?:[\\/]+([^\\/]+)(?:[\\/]+(.*?))?)?[\\/]*$/i.exec(find('#bt-host').value.trim());
            if (!match) return;
            find('#bt-host').value = match[1];
            if (match[2]) { find('#bt-share').value = match[2]; find('#bt-folder').value = (match[3] || '').replaceAll('\\', '/'); }
        };
        find('#bt-type').onchange = () => { show('info', ''); update(); };
        find('#bt-host').onchange = splitPath;
        find('#bt-guide-nas').onclick = AdminBoard.openNasGuide;
        find('#bt-guide-tool').onclick = AdminBoard.openBackupToolGuide;
        find('.bt-form').addEventListener('click', AdminBoard.handleCopyClick);

        // Der Server meldet jeden Schritt; die erste Kopie kann je nach Groesse laenger dauern.
        const follow = async (nonce, type) => {
            let failures = 0;
            while (modal.isConnected) {
                await new Promise(resolve => setTimeout(resolve, POLL_MS));
                const state = await Store.getBackupTarget();
                if (state.httpStatus !== 200) {
                    if (++failures > 20) { show('danger', Lang.t('btErrorService')); return; }
                    continue;
                }
                failures = 0;
                const job = state.job;
                if (job?.nonce !== nonce) continue;
                if (job.running) { show('info', Lang.t({ copy: 'btStepCopy', connect: 'btStepConnect' }[job.step] || 'btStepCheck')); continue; }
                const copiedAt = state.backup?.lastOffsiteAt;
                if (job.error) show('danger', AdminBoard.backupTargetError(job.error));
                else if (type !== 'smb') show('success', Lang.t('btDoneSaved'));
                else show('success', copiedAt ? Lang.format('btDoneCopied', { date: Utils.fmtDate(copiedAt) }) : Lang.t('btDoneNext'));
                // Ab jetzt ist dieses Ziel das gespeicherte (Passwort darf beim naechsten Mal leer bleiben).
                Object.assign(target, { host: undefined, username: undefined }, state.target);
                void AdminBoard.renderBackupStatus();
                return;
            }
        };
        const run = async (message, send, type) => {
            const stepUp = await AdminBoard.confirmStepUp(message);
            if (!stepUp) return;
            buttons.forEach(button => { button.disabled = true; });
            show('info', Lang.t('btStepCheck'));
            const result = await send(stepUp);
            if (result.httpStatus === 202) await follow(result.nonce, type);
            else {
                const name = result.fields?.[0]?.path?.split('.').pop();
                show('danger', FIELD_KEYS[name] ? Lang.t(FIELD_KEYS[name]) : AdminBoard.backupTargetError(result.httpStatus === 429 ? 'rate_limited' : result.error || 'update_service_unreachable'));
            }
            buttons.forEach(button => { button.disabled = false; });
        };
        find('#bt-save').onclick = () => {
            const type = find('#bt-type').value;
            const body = { type };
            if (type === 'smb') {
                splitPath();
                Object.assign(body, {
                    host: find('#bt-host').value.trim(), share: find('#bt-share').value.trim(), folder: find('#bt-folder').value.trim(),
                    username: find('#bt-user').value.trim(), password: find('#bt-password').value || undefined, keep: Number(find('#bt-keep').value || NaN)
                });
                const missing = ['host', 'share', 'username'].find(key => !body[key]);
                if (missing) return show('danger', Lang.t(FIELD_KEYS[missing]));
                if (!Number.isInteger(body.keep)) return show('danger', Lang.t('btFieldKeep'));
                // Das gespeicherte Passwort gilt nur fuer denselben Server und Benutzer (prueft auch der Server).
                const sameAccount = target.type === 'smb' && target.host === body.host && target.username === body.username;
                if (!body.password && !sameAccount) return show('danger', Lang.t('btErrorPassword'));
            }
            return run(Lang.t({ smb: 'btConfirmSmb', external: 'btConfirmExternal', none: 'btConfirmNone' }[type]), stepUp => Store.saveBackupTarget(body, stepUp), type);
        };
        if (copyButton) copyButton.onclick = () => run(Lang.t('btConfirmCopy'), stepUp => Store.copyBackupNow(stepUp), 'smb');
        update();
        return undefined;
    }
});
