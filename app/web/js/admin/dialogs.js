/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Dialoge, Bestaetigung mit Passwort und 2FA, kleine Helfer
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Wiederverwendeter Standarddialog: beim Oeffnen ans Ende von <body>, damit er vor anderen
    // offenen Dialogen (z. B. Systemeinstellungen) liegt.
    genericModal: () => {
        const existing = q('#generic-modal');
        if (!existing) return AdminBoard.createGenericModal();
        document.body.appendChild(existing);
        return existing;
    },

    createGenericModal: () => {
        const modal = document.createElement('div');
        modal.id = 'generic-modal';
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="modal modal-sm">
                    <div class="modal-header">
                        <h3></h3>
                        <div class="modal-actions">
                            <button class="btn-ghost btn-icon" id="generic-save-head" title="${Lang.t('save')}" aria-label="${Lang.t('save')}">${Icon('save', 16)}</button>
                            <button class="btn-ghost btn-icon close-m" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="modal-body"></div>
                <div class="modal-footer action-footer">
                    <button class="btn-secondary close-m footer-cancel">${Lang.t('cancel')}</button>
                    <button class="btn-primary">${Lang.t('save')}</button>
                </div>
            </div>`;
        document.body.appendChild(modal);
        modal.querySelectorAll('.close-m').forEach(b => b.onclick = () => modal.classList.remove('open'));
        modal.querySelector('#generic-save-head').onclick = () => modal.querySelector('.modal-footer .btn-primary')?.click();
        if (window.lucide) lucide.createIcons();
        return modal;
    },

    // Step-up-Bestätigung (Passwort + ggf. TOTP-Code) vor einer folgenreichen Aktion wie einem
    // In-App-Update, einer Migration oder einem Rollback -- gibt { password, totpCode } zurück
    // oder null bei Abbruch. Härtung statt Entfernung der Update-Funktion: eine gekaperte Session
    // allein reicht danach nicht mehr aus, um Code auf dem Server auszuführen.
    confirmStepUp: (message, commitLabel) => {
        return new Promise(resolve => {
            const modal = AdminBoard.genericModal();
            modal.querySelector('h3').textContent = Lang.t('securityConfirmationRequired');
            modal.querySelector('.modal-body').innerHTML = `
                <p>${Utils.esc(message)}</p>
                ${commitLabel ? `<div class="callout callout-info">${Lang.t('targetCommit')}: <code>${Utils.esc(commitLabel)}</code></div>` : ''}
                <div class="field"><label>${Lang.t('yourCurrentPassword')}</label><input id="stepup-password" type="password" autocomplete="current-password"></div>
                <div class="field"><label>${Lang.t('mfaCodeIfEnabled')}</label><input id="stepup-totp" type="text" inputmode="numeric" maxlength="6" placeholder="123456"></div>
            `;
            AdminBoard.makeModalFooterVisible(modal);
            const footerBtn = modal.querySelector('.modal-footer button:last-child');
            const cancelBtn = modal.querySelector('.modal-footer button:first-child');
            footerBtn.textContent = Lang.t('confirmAndContinue');
            cancelBtn.textContent = Lang.t('cancel');
            modal.classList.add('open');
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                modal.classList.remove('open');
                resolve(value);
            };
            // makeModalFooterVisible() entfernt .close-m vom Fußzeilen-Abbrechen-Button (damit er
            // nicht mehr doppelt mit dem Disketten-Icon im Kopf zusammenspielt) -- Kopf-X und
            // Fußzeile deshalb hier getrennt verdrahtet, statt sich auf die Klasse zu verlassen.
            modal.querySelectorAll('.modal-header .close-m').forEach(b => b.onclick = () => finish(null));
            cancelBtn.onclick = () => finish(null);
            footerBtn.onclick = () => {
                const password = q('#stepup-password').value;
                const totpCode = q('#stepup-totp').value.trim();
                if (!password) { UI.toast(Lang.t('passwordRequired')); return; }
                finish({ password, totpCode });
            };
        });
    },

    // Das generische Modal versteckt seine Fußzeile standardmäßig (Speichern l&auml;uft über das
    // Disketten-Icon im Kopf). Für Dialoge, bei denen ein eindeutig beschrifteter Button
    // klarer ist, blendet diese Funktion die Fußzeile sichtbar ein (nur für das übergebene,
    // bereits individualisierte Modal-Element -- nie das geteilte #generic-modal selbst).
    makeModalFooterVisible: (modal) => {
        const footer = modal.querySelector('.modal-footer');
        if (!footer) return;
        footer.classList.remove('action-footer');
        footer.classList.add('modal-footer-visible');
        footer.querySelectorAll('.footer-cancel, .close-m').forEach(btn => btn.classList.remove('footer-cancel', 'close-m'));
        // Das Disketten-Icon im Kopf wäre jetzt doppelt zum sichtbaren Speichern-Button in der Fußzeile
        modal.querySelector('#generic-save-head')?.remove();
    },

    // Klick auf ein Kopier-Symbol (.code-copy-btn) innerhalb eines .code-copy-Blocks.
    handleCopyClick: async (event) => {
        const button = event.target.closest('.code-copy-btn');
        if (!button) return;
        const text = button.closest('.code-copy')?.querySelector('code')?.textContent || '';
        if (!text || !(await UI.copyText(text))) return UI.toast(Lang.t('copyFailed'));
        UI.toast(Lang.t('copiedToClipboard'));
        button.classList.add('is-copied');
        button.innerHTML = Icon('check', 14);
        setTimeout(() => { button.classList.remove('is-copied'); button.innerHTML = Icon('copy', 14); if (window.lucide) lucide.createIcons(); }, 1500);
        if (window.lucide) lucide.createIcons();
    },

    // Kopier-Symbol fuer Codebloecke/Kennungen; ausgewertet per Delegation in openSystemSettings.
    copyButton: () => `<button type="button" class="btn-ghost btn-icon btn-xs code-copy-btn" title="${Utils.esc(Lang.t('copyToClipboard'))}" aria-label="${Utils.esc(Lang.t('copyToClipboard'))}">${Icon('copy', 14)}</button>`,

    // Granulare Einzelrechte wie in der lokalen Version vom 07.10.2026: Superadmin darf immer
    // alles, ein normaler Admin nur, wenn ihm die jeweilige Zusatzfunktion im Benutzer-Editor
    // explizit zugewiesen wurde (users.ts permissions_json). War zwischenzeitlich auf "jeder
    // Admin darf alles" vereinfacht, weil das zugrunde liegende user.permissions-Objekt nie
    // existierte -- jetzt wieder echt, da permissions_json tatsächlich gespeichert wird.
    can: (user, key) => {
        if (!user) return false;
        if (user.role === 'superadmin') return true;
        if (key === 'kb') return ['read', 'edit'].includes(user.permissions?.kb);
        return !!user.permissions?.[key];
    },

    openDialog: ({ id, title, icon = 'layout-grid', body, size = 'md', onSave = null, headerButtons = [] }) => {
        // headerButtons: weitere Kopf-Icons neben Speichern/Schließen, z. B. [{id, icon, title, onClick}] (Drucken, …)
        q(`#${id}`)?.remove();
        const modal = document.createElement('div');
        modal.id = id;
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="modal modal-${size}">
                <div class="modal-header">
                    <h3>${Icon(icon, 18)}${Utils.esc(title)}</h3>
                    <div class="modal-actions">
                        ${headerButtons.map(b => `<button class="btn-ghost btn-icon" id="${Utils.esc(b.id)}" title="${Utils.esc(b.title)}" aria-label="${Utils.esc(b.title)}">${Icon(b.icon, 16)}</button>`).join('')}
                        ${onSave ? `<button class="btn-ghost btn-icon" data-dialog-save title="${Lang.t('save')}" aria-label="${Lang.t('save')}">${Icon('save', 16)}</button>` : ''}
                        <button class="btn-ghost btn-icon" data-dialog-close title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                    </div>
                </div>
                <div class="modal-body">${body}</div>
            </div>`;
        document.body.appendChild(modal);
        modal.querySelector('[data-dialog-close]').onclick = () => modal.remove();
        modal.style.zIndex = String(Math.max(100, ...[...document.querySelectorAll('.modal-overlay.open')].map(el => Number(getComputedStyle(el).zIndex) || 100)) + 1);
        modal.onclick = e => { if (e.target === modal) modal.remove(); };
        if (onSave) modal.querySelector('[data-dialog-save]').onclick = () => onSave(modal);
        headerButtons.forEach(b => { if (b.onClick) modal.querySelector(`#${b.id}`).onclick = () => b.onClick(modal); });
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
        return modal;
    },

    insertTextAtCursor: (input, text) => {
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        input.value = input.value.slice(0, start) + text + input.value.slice(end);
        input.focus();
        input.selectionStart = input.selectionEnd = start + text.length;
    }
});
