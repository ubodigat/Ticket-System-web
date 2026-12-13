/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Datensicherung und Wiederherstellung
import { Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Stand der Datensicherung (app/scripts/backup.sh) mit Warnung, solange keine externe Kopie besteht.
    renderBackupState: (status) => {
        const backup = status.backup;
        if (!status.backupReady) {
            return `<div class="callout callout-warning upd-backup">${Icon('shield-alert', 16)}<div><strong>${Lang.t('updBackupMissingTitle')}</strong><p>${Lang.t('updBackupMissingText')}</p><code>${Utils.esc(AdminBoard.serverCommand('app/scripts/backup.sh', '--init-keys'))}</code></div></div>`;
        }
        const last = backup?.lastBackupAt ? Utils.fmtDate(backup.lastBackupAt) : Lang.t('updBackupNever');
        const offsite = backup?.offsite && backup.offsite !== 'none';
        const offsiteText = offsite
            ? Lang.format('updBackupOffsite', { target: backup.offsite === 's3' ? 'S3' : 'restic', date: backup.lastOffsiteAt ? Utils.fmtDate(backup.lastOffsiteAt) : Lang.t('updBackupNever') })
            : Lang.t('updBackupNoOffsite');
        const warn = !offsite || !!backup?.error;
        return `<div class="callout ${warn ? 'callout-warning' : 'callout-info'} upd-backup">${Icon(warn ? 'shield-alert' : 'shield-check', 16)}<div>
            <strong>${Lang.format('updBackupLast', { date: Utils.esc(last) })}</strong>
            <p>${Utils.esc(offsiteText)}${backup?.error ? ` ${Utils.esc(Lang.t('updBackupOffsiteFailed'))}` : ''}</p></div></div>`;
    },

    // --- 9. Datenbank-Sicherung (nur Superadmin; alle Pruefungen erzwingt der Server) ---
    backupErrorMessage: (code) => Lang.t({
        wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode', totp_code_required: 'backupTotpRequired',
        step_up_required: 'backupTotpRequired', mfa_required: 'backupMfaRequired', passphrase_too_short: 'backupPassphraseTooShort',
        passphrase_too_weak: 'backupPassphraseTooWeak',
        backup_hash_mismatch: 'backupHashMismatch', backup_installation_mismatch: 'backupInstallationMismatch',
        backup_schema_mismatch: 'backupSchemaMismatch', backup_newer_version: 'backupNewerVersion', backup_keys_unavailable: 'backupKeysUnavailable',
        backup_differences_unconfirmed: 'backupDifferencesUnconfirmed',
        backup_decrypt_failed: 'backupDecryptFailed', backup_invalid_file: 'backupInvalidFile',
        backup_invalid_content: 'backupInvalidFile', backup_too_large: 'backupTooLarge', backup_busy: 'backupBusy',
        backup_upload_missing: 'backupUploadMissing', confirmation_required: 'backupConfirmationRequired', rate_limited: 'backupRateLimited'
    }[code] || 'backupFailed'),

    // Zufaellige Passphrase (crypto.getRandomValues, ohne verwechselbare Zeichen): 6 Bloecke a 5 Zeichen,
    // rund 175 Bit. Erfuellt immer die Mindestanforderung des Servers (backupPassphraseProblem).
    generateBackupPassphrase: () => {
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
        const pick = () => { const value = new Uint32Array(1); const limit = Math.floor(4294967296 / alphabet.length) * alphabet.length; do { crypto.getRandomValues(value); } while (value[0] >= limit); return alphabet[value[0] % alphabet.length]; };
        for (;;) {
            const text = Array.from({ length: 6 }, () => Array.from({ length: 5 }, pick).join('')).join('-');
            if (/[a-z]/.test(text) && /[A-Z]/.test(text) && /[0-9]/.test(text)) return text;
        }
    },

    openBackupCreate: () => {
        const modal = AdminBoard.openDialog({
            id: 'backup-create-modal',
            title: Lang.t('backupCreateTitle'),
            icon: 'database-backup',
            size: 'sm',
            body: `
                <p class="hint">${Lang.t('backupCreateIntro')}</p>
                <div class="field"><label for="bk-pass">${Lang.t('backupPassphrase')}</label><input id="bk-pass" type="password" autocomplete="new-password" minlength="16" maxlength="1024"><p class="hint">${Lang.t('backupPassphraseHint')}</p>
                    <button type="button" class="btn-ghost btn-sm" id="bk-generate">${Icon('key-round', 14)}${Lang.t('backupPassphraseGenerate')}</button></div>
                <div class="field" id="bk-generated" hidden><p class="hint">${Lang.t('backupPassphraseGenerated')}</p><div class="code-copy"><pre class="update-guide-code backup-hash"><code id="bk-generated-text"></code></pre>${AdminBoard.copyButton()}</div></div>
                <div class="field"><label for="bk-pass2">${Lang.t('backupPassphraseRepeat')}</label><input id="bk-pass2" type="password" autocomplete="new-password" maxlength="1024"></div>
                <div class="field"><label for="bk-pw">${Lang.t('yourCurrentPassword')}</label><input id="bk-pw" type="password" autocomplete="current-password"></div>
                <div class="field"><label for="bk-totp">${Lang.t('backupTotpLabel')}</label><input id="bk-totp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></div>
                <div class="button-row backup-actions"><button type="button" class="btn-primary" id="bk-go">${Icon('download', 15)}${Lang.t('backupCreateButton')}</button></div>
                <p class="hint" id="bk-status" role="status"></p>`
        });
        modal.addEventListener('click', AdminBoard.handleCopyClick);
        modal.querySelector('#bk-generate').onclick = () => {
            const passphrase = AdminBoard.generateBackupPassphrase();
            modal.querySelector('#bk-pass').value = passphrase;
            modal.querySelector('#bk-pass2').value = passphrase;
            modal.querySelector('#bk-generated-text').textContent = passphrase;
            modal.querySelector('#bk-generated').hidden = false;
        };
        modal.querySelector('#bk-go').onclick = async () => {
            const passphrase = modal.querySelector('#bk-pass').value;
            if (passphrase.length < 16) return UI.toast(Lang.t('backupPassphraseTooShort'));
            if (passphrase !== modal.querySelector('#bk-pass2').value) return UI.toast(Lang.t('backupPassphraseMismatch'));
            const password = modal.querySelector('#bk-pw').value;
            if (!password) return UI.toast(Lang.t('passwordRequired'));
            const button = modal.querySelector('#bk-go');
            button.disabled = true;
            modal.querySelector('#bk-status').textContent = Lang.t('backupCreating');
            const result = await Store.createBackup({ passphrase, password, totp_code: modal.querySelector('#bk-totp').value.trim() || undefined });
            button.disabled = false;
            modal.querySelector('#bk-status').textContent = '';
            if (result.error) return UI.toast(AdminBoard.backupErrorMessage(result.error));
            const url = URL.createObjectURL(result.blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = result.name;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            modal.remove();
            AdminBoard.showBackupHash(result.hash, result.name);
        };
        modal.querySelector('#bk-pass').focus();
    },

    showBackupHash: (hash, name) => {
        const modal = AdminBoard.openDialog({
            id: 'backup-hash-modal',
            title: Lang.t('backupCreatedTitle'),
            icon: 'shield-check',
            size: 'sm',
            body: `
                <div class="callout callout-info">${Utils.esc(Lang.format('backupCreatedIntro', { name }))}</div>
                <label class="backup-hash-label">${Lang.t('backupHashLabel')}</label>
                <div class="code-copy"><pre class="update-guide-code backup-hash"><code>${Utils.esc(hash)}</code></pre>${AdminBoard.copyButton()}</div>
                <p class="hint">${Lang.t('backupHashHint')}</p>`
        });
        modal.addEventListener('click', AdminBoard.handleCopyClick);
    },

    // Hinweise aus dem Kopf der hochgeladenen Sicherung (Version, Herkunft) -- vor dem Einspielen.
    backupPreviewMarkup: (preview) => {
        const release = /^\d{4}\.\d{2}\.\d{2}(\.\d{1,3})?$/;
        const created = preview.backupRelease && release.test(preview.backupRelease)
            ? Lang.format('backupPreviewCreated', { date: Utils.fmtDate(preview.createdAt), release: preview.backupRelease })
            : Lang.format('backupPreviewCreatedLegacy', { date: Utils.fmtDate(preview.createdAt) });
        if (preview.blocker) {
            return `<div class="callout callout-danger">${Icon('shield-alert', 16)}<div><p>${Utils.esc(created)}</p><p>${Utils.esc(AdminBoard.backupErrorMessage(preview.blocker))}</p></div></div>`;
        }
        const notes = [];
        if (preview.relation === 'older') notes.push(Lang.format('backupPreviewOlder', { current: release.test(preview.currentRelease || '') ? preview.currentRelease : '–' }));
        if (!preview.sameInstallation) notes.push(Lang.t('backupPreviewOtherInstallation'));
        if (!notes.length) return `<div class="callout callout-info">${Icon('shield-check', 16)}<div><p>${Utils.esc(created)} ${Utils.esc(Lang.t('backupPreviewSame'))}</p></div></div>`;
        return `<div class="callout callout-warning">${Icon('triangle-alert', 16)}<div><p>${Utils.esc(created)}</p>${notes.map(note => `<p>${Utils.esc(note)}</p>`).join('')}
            <label class="check-row"><input type="checkbox" id="br-accept"><span>${Utils.esc(Lang.t('backupAcceptDifferences'))}</span></label></div></div>`;
    },

    // Ergebnis des Einspielens: Anpassungen und Umschluesselung, falls es welche gab.
    backupResultNotes: (warnings = {}) => {
        const notes = [];
        const count = value => Array.isArray(value) ? value.length : Number(value) || 0;
        const skipped = count(warnings.skippedColumns) + count(warnings.skippedTables);
        if (skipped) notes.push(Lang.format('backupResultSkipped', { count: skipped }));
        if (count(warnings.filledColumns)) notes.push(Lang.format('backupResultFilled', { count: count(warnings.filledColumns) }));
        if (warnings.otherInstallation && count(warnings.reencrypted)) notes.push(Lang.format('backupResultReencrypted', { count: count(warnings.reencrypted) }));
        if (count(warnings.reencryptFailed)) notes.push(Lang.format('backupResultReencryptFailed', { count: count(warnings.reencryptFailed) }));
        if (warnings.passkeysOtherAddress) notes.push(Lang.t('backupResultPasskeys'));
        return notes;
    },

    openBackupRestore: () => {
        const modal = AdminBoard.openDialog({
            id: 'backup-restore-modal',
            title: Lang.t('backupRestoreTitle'),
            icon: 'database-zap',
            size: 'md',
            body: `
                <div class="callout callout-danger">${Lang.t('backupRestoreWarning')}</div>
                <div class="field"><label for="br-file">${Lang.t('backupFile')}</label>
                    <label for="br-file" class="dropzone" id="br-dropzone">${Icon('upload-cloud', 20)}
                        <span class="dropzone-text"><strong>${Lang.t('dragFilesHere')}</strong> ${Lang.t('orClickToSelect')}</span>
                        <span class="dropzone-file" id="br-file-name" hidden></span>
                        <input id="br-file" type="file" accept=".tsbackup,application/octet-stream"></label></div>
                <div id="br-preview" role="status"></div>
                <div class="field"><label for="br-hash">${Lang.t('backupHashLabel')}</label><input id="br-hash" type="text" class="mono" spellcheck="false" autocomplete="off" placeholder="${Lang.t('backupHashPlaceholder')}"><p class="hint">${Lang.t('backupHashRestoreHint')}</p></div>
                <div class="field"><label for="br-pass">${Lang.t('backupPassphrase')}</label><input id="br-pass" type="password" autocomplete="off" maxlength="1024"></div>
                <div class="field"><label for="br-pw">${Lang.t('yourCurrentPassword')}</label><input id="br-pw" type="password" autocomplete="current-password"></div>
                <div class="field"><label for="br-totp">${Lang.t('backupTotpLabel')}</label><input id="br-totp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></div>
                <div class="field"><label for="br-confirm">${Lang.format('backupConfirmLabel', { word: 'WIEDERHERSTELLEN' })}</label><input id="br-confirm" type="text" autocomplete="off" spellcheck="false"></div>
                <div class="button-row backup-actions"><button type="button" class="btn-danger" id="br-go">${Icon('database-zap', 15)}${Lang.t('backupRestoreButton')}</button></div>
                <p class="hint" id="br-status" role="status"></p>`
        });
        // Ohne Einspielen geschlossen: die hochgeladene Datei gleich vom Server entfernen.
        const discard = () => { if (preview) void Store.discardBackupUpload(); };
        modal.querySelector('[data-dialog-close]').addEventListener('click', discard);
        modal.addEventListener('click', event => { if (event.target === modal) discard(); });
        // Datei per Klick oder Ziehen waehlen (das Dateifeld selbst ist global unsichtbar, siehe style.css).
        // Sie wird sofort hochgeladen und geprueft, damit Version und Herkunft VOR dem Einspielen
        // angezeigt werden; geaendert wird dabei noch nichts.
        let preview = null;
        let selection = 0;
        const previewBox = modal.querySelector('#br-preview');
        const choose = async chosen => {
            if (!chosen) return;
            const current = ++selection;
            preview = null;
            const label = modal.querySelector('#br-file-name');
            label.hidden = false;
            label.textContent = `${chosen.name} · ${(chosen.size / (1024 * 1024)).toLocaleString(Lang.current === 'en' ? 'en-US' : 'de-DE', { maximumFractionDigits: 1 })} MB`;
            previewBox.innerHTML = `<p class="hint">${Utils.esc(Lang.t('backupPreviewChecking'))}</p>`;
            const upload = await Store.uploadBackup(chosen);
            if (current !== selection) return;
            if (upload.error) {
                previewBox.innerHTML = `<div class="callout callout-danger">${Utils.esc(AdminBoard.backupErrorMessage(upload.error))}</div>`;
                return;
            }
            preview = upload.preview || {};
            previewBox.innerHTML = AdminBoard.backupPreviewMarkup(preview);
        };
        modal.querySelector('#br-file').onchange = event => choose(event.target.files?.[0]);
        const dropzone = modal.querySelector('#br-dropzone');
        ['dragenter', 'dragover'].forEach(type => dropzone.addEventListener(type, event => { event.preventDefault(); dropzone.classList.add('drag-over'); }));
        ['dragleave', 'dragend'].forEach(type => dropzone.addEventListener(type, () => dropzone.classList.remove('drag-over')));
        dropzone.addEventListener('drop', event => { event.preventDefault(); dropzone.classList.remove('drag-over'); choose(event.dataTransfer?.files?.[0]); });
        modal.querySelector('#br-go').onclick = async () => {
            if (!preview) return UI.toast(Lang.t('backupChooseFile'));
            if (preview.blocker) return UI.toast(AdminBoard.backupErrorMessage(preview.blocker));
            if (preview.differences && !modal.querySelector('#br-accept')?.checked) return UI.toast(Lang.t('backupDifferencesUnconfirmed'));
            const sha256 = modal.querySelector('#br-hash').value.replace(/[\s:-]/g, '').toLowerCase();
            if (!/^[0-9a-f]{64}$/.test(sha256)) return UI.toast(Lang.t('backupHashFormat'));
            const passphrase = modal.querySelector('#br-pass').value;
            if (passphrase.length < 16) return UI.toast(Lang.t('backupPassphraseTooShort'));
            const password = modal.querySelector('#br-pw').value;
            if (!password) return UI.toast(Lang.t('passwordRequired'));
            const confirm = modal.querySelector('#br-confirm').value.trim();
            if (confirm !== 'WIEDERHERSTELLEN') return UI.toast(Lang.t('backupConfirmationRequired'));
            const button = modal.querySelector('#br-go');
            const status = modal.querySelector('#br-status');
            button.disabled = true;
            status.textContent = Lang.t('backupRestoring');
            const result = await Store.restoreBackup({
                sha256, passphrase, password, totp_code: modal.querySelector('#br-totp').value.trim() || undefined, confirm,
                accept_differences: preview.differences ? true : undefined
            });
            if (result.error) {
                button.disabled = false;
                status.textContent = '';
                // Abgelaufene Datei: neu auswaehlen lassen. Sonst bleibt sie fuer einen weiteren Versuch
                // (z. B. nach falscher Passphrase) bis zu 15 Minuten auf dem Server.
                if (result.error === 'backup_upload_missing') { preview = null; previewBox.innerHTML = ''; }
                return UI.toast(AdminBoard.backupErrorMessage(result.error));
            }
            // Alle Sitzungen wurden serverseitig beendet -- zur Anmeldung.
            const notes = AdminBoard.backupResultNotes(result.warnings);
            status.textContent = Lang.format('backupRestored', { rows: result.rows ?? '–' });
            UI.toast(Lang.t('backupRestoredToast'));
            if (!notes.length) { setTimeout(() => { window.location.href = '/'; }, 4000); return; }
            previewBox.innerHTML = `<div class="callout callout-warning">${Icon('triangle-alert', 16)}<div>${notes.map(note => `<p>${Utils.esc(note)}</p>`).join('')}
                <div class="button-row"><a class="btn-primary" href="/">${Utils.esc(Lang.t('backupGoToLogin'))}</a></div></div></div>`;
            previewBox.scrollIntoView({ block: 'nearest' });
        };
    }
});
