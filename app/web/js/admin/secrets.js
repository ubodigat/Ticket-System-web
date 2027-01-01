/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Modul "PassLink": erstellen, Link kopieren, eigene aktive Nachrichten loeschen. Verschluesselt wird
// hier im Browser (secret-crypto.js); an den Server geht nur Chiffretext. Text und Passwort werden nach dem
// Erstellen sofort aus dem Formular entfernt, der Link-Schluessel wird nirgends gespeichert.
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { AdminBoard } from './core.js';
import { EXPIRIES, MAX_TEXT_BYTES, sealSecret } from '../secret-crypto.js';

const json = { 'content-type': 'application/json' };
const ERRORS = { too_many_secrets: 'secretTooMany', id_taken: 'secretFailed', not_found: 'secretGone' };
const errorText = error => (ERRORS[error] ? Lang.t(ERRORS[error]) : Store.moduleErrorMessage(error));

const formMarkup = () => `
    <div class="field is-required"><label for="secret-new-text">${Utils.esc(Lang.t('secretText'))}</label>
        <textarea id="secret-new-text" rows="5" autocomplete="off" spellcheck="false"></textarea></div>
    <div class="form-grid">
        <div class="field"><label for="secret-new-expiry">${Utils.esc(Lang.t('secretExpiry'))}</label>
            <select id="secret-new-expiry">${EXPIRIES.map(value => `<option value="${value}"${value === '1d' ? ' selected' : ''}>${Utils.esc(Lang.t(`secretExpiry_${value}`))}</option>`).join('')}</select></div>
        <div class="field"><label for="secret-new-password">${Utils.esc(Lang.t('secretPassword'))}</label>
            <input type="password" id="secret-new-password" autocomplete="new-password" maxlength="1024"></div>
    </div>
    <p class="hint">${Utils.esc(Lang.t('secretPasswordHint'))}</p>
    <label class="check-row"><input type="checkbox" id="secret-new-once" checked>${Utils.esc(Lang.t('secretOnce'))}</label>
    <p class="hint">${Utils.esc(Lang.t('secretOnceHint'))}</p>
    <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="secret-new-create">${Icon('lock', 15)}${Utils.esc(Lang.t('secretCreate'))}</button></div>
    <div class="secret-link" id="secret-new-result" hidden>
        <input type="text" id="secret-new-link" readonly aria-label="${Utils.esc(Lang.t('secretLink'))}">
        <button type="button" class="btn-secondary btn-sm" id="secret-new-copy">${Icon('copy', 15)}${Utils.esc(Lang.t('copyToClipboard'))}</button>
    </div>`;

// Verknuepft das Formular in root. onLink(link) erhaelt den fertigen Link (z. B. zum Einfuegen in eine Antwort).
function bindForm(root, onLink) {
    const text = root.querySelector('#secret-new-text');
    const password = root.querySelector('#secret-new-password');
    const create = root.querySelector('#secret-new-create');
    create.onclick = async () => {
        const value = text.value;
        text.closest('.field').classList.toggle('is-invalid', !value.trim());
        if (!value.trim()) return UI.toast(Lang.t('secretMissing'));
        if (new TextEncoder().encode(value).length > MAX_TEXT_BYTES) return UI.toast(Lang.t('secretTooLong'));
        create.disabled = true;
        try {
            const sealed = await sealSecret(value, { expiry: root.querySelector('#secret-new-expiry').value, password: password.value, once: root.querySelector('#secret-new-once').checked });
            const result = await Store.apiResult(fetch('/api/v2/secrets', { method: 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify(sealed.payload) }));
            if (!result.ok) return UI.toast(errorText(result.error));
            // Klartext und Passwort sofort aus dem Formular entfernen.
            text.value = '';
            password.value = '';
            const link = `${location.origin}/s/${sealed.id}#${sealed.linkKey}`;
            UI.toast(Lang.t('secretCreated'));
            await onLink(link);
        } catch {
            UI.toast(Lang.t('secretFailed'));
        } finally {
            create.disabled = false;
        }
    };
}

// Popup und Systemeinstellungen nutzen dasselbe Formular. Die Einstellungen bleiben nach dem Schliessen im Dokument und
// werden beim Oeffnen neu aufgebaut: vorher leeren, damit jede ID nur einmal vorkommt.
const clearSettingsForm = () => q('#sys-secrets-body')?.replaceChildren();

Object.assign(AdminBoard, {

    // Verwaltung: Formular, Link der zuletzt erstellten Nachricht und Liste der eigenen aktiven Nachrichten.
    renderSecretManager: async (root) => {
        if (!root) return;
        root.innerHTML = `<p class="hint">${Utils.esc(Lang.t('secretsIntro'))}</p>${formMarkup()}
            <div class="settings-section-title">${Utils.esc(Lang.t('secretsActive'))}</div><div id="secret-list" class="cat-settings-list"></div>`;
        const showLink = link => {
            root.querySelector('#secret-new-link').value = link;
            root.querySelector('#secret-new-result').hidden = false;
            root.querySelector('#secret-new-link').select();
            return AdminBoard.renderSecretList(root.querySelector('#secret-list'));
        };
        root.querySelector('#secret-new-copy').onclick = async () =>
            UI.toast(Lang.t(await UI.copyText(root.querySelector('#secret-new-link').value) ? 'copiedToClipboard' : 'copyFailed'));
        bindForm(root, showLink);
        await AdminBoard.renderSecretList(root.querySelector('#secret-list'));
        if (window.lucide) lucide.createIcons();
    },

    renderSecretList: async (list) => {
        if (!list) return;
        const result = await Store.apiResult(fetch('/api/v2/secrets', { credentials: 'same-origin' }));
        if (!result.ok) { list.innerHTML = `<div class="empty-state compact">${Utils.esc(errorText(result.error))}</div>`; return; }
        const items = result.data.secrets || [];
        list.innerHTML = items.length ? items.map(item => `
            <div class="cat-row" data-id="${Utils.esc(item.id)}">
                <span class="cat-row-icon">${Icon(item.has_password ? 'key-round' : 'lock', 18)}</span>
                <div class="cat-row-main">
                    <strong>${Utils.esc(Lang.format('secretCreatedAt', { date: Utils.fmtDate(item.created_at) }))}</strong>
                    <span class="cat-row-meta"><span>${Icon('timer', 12)}${Utils.esc(Lang.format('secretExpiresAt', { date: Utils.fmtDate(item.expires_at) }))}</span>
                        ${item.has_password ? `<span>${Icon('key-round', 12)}${Utils.esc(Lang.t('secretWithPassword'))}</span>` : ''}
                        ${item.once ? `<span>${Icon('flame', 12)}${Utils.esc(Lang.t('secretOnceShort'))}</span>` : ''}</span>
                </div>
                <div class="cat-row-actions"><button type="button" class="btn-ghost btn-icon btn-sm btn-danger" data-delete title="${Utils.esc(Lang.t('delete'))}" aria-label="${Utils.esc(Lang.t('delete'))}">${Icon('trash-2', 16)}</button></div>
            </div>`).join('') : `<div class="empty-state compact">${Utils.esc(Lang.t('secretsNone'))}</div>`;
        list.querySelectorAll('.cat-row').forEach(row => {
            row.querySelector('[data-delete]').onclick = () => UI.confirm(Lang.t('secretDeleteConfirm'), async () => {
                const removed = await Store.apiResult(fetch(`/api/v2/secrets/${encodeURIComponent(row.dataset.id)}`, { method: 'DELETE', credentials: 'same-origin' }));
                if (!removed.ok && removed.error !== 'not_found') return UI.toast(errorText(removed.error));
                await AdminBoard.renderSecretList(list);
            });
        });
        if (window.lucide) lucide.createIcons();
    },

    openSecretManager: async () => {
        clearSettingsForm();
        const modal = AdminBoard.openDialog({ id: 'secret-manager', icon: 'lock', size: 'md', title: Lang.t('moduleSecrets'), body: '<div id="secret-manager-body"></div>' });
        await AdminBoard.renderSecretManager(modal.querySelector('#secret-manager-body'));
    },

    // Aus der Ticket-Antwort: erstellen und nur den Link in das Eingabefeld einfuegen.
    openSecretForReply: (inputSelector) => {
        clearSettingsForm();
        const modal = AdminBoard.openDialog({ id: 'secret-reply', icon: 'lock', size: 'md', title: Lang.t('secretInsert'),
            body: `<p class="hint">${Utils.esc(Lang.t('secretsIntro'))}</p>${formMarkup()}` });
        bindForm(modal, link => {
            const input = q(inputSelector);
            if (input) AdminBoard.insertTextAtCursor(input, link);
            modal.remove();
        });
        if (window.lucide) lucide.createIcons();
    },

    bindSecretButton: async () => {
        const anchor = q('#m-chat-blocks') || q('#m-chat-link');
        if (!anchor || q('#m-chat-secret')) return;
        // Nur das Recht entscheidet ueber den Knopf; ist das Modul aus, blendet ihn module-off-secrets aus.
        if (!AdminBoard.can(await Store.currentUser(), 'secrets')) return;
        if (q('#m-chat-secret')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'm-chat-secret';
        btn.className = 'btn-ghost btn-icon';
        btn.dataset.module = 'secrets';
        btn.title = Lang.t('secretInsert');
        btn.setAttribute('aria-label', Lang.t('secretInsert'));
        btn.innerHTML = Icon('lock', 16);
        btn.onclick = () => AdminBoard.openSecretForReply('#m-chat-input');
        anchor.before(btn);
        if (window.lucide) lucide.createIcons();
    }
});
