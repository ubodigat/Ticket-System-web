/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Aufbewahrung & Löschung (nur Superadmins): Regeln fuer Tickets, Anhaenge, Konten
// und Protokolle. Der Server berechnet die Vorschau und fuehrt die Regeln aus (domain/retention.ts).
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { UI } from './ui.js';

const t = (key, values) => Utils.esc(values ? Lang.format(key, values) : Lang.t(key));
const ACTIONS = [['keep', 'retKeep'], ['anonymize', 'retAnonymize'], ['delete', 'retDelete']];
const OPTIONAL = [['attachmentsDays', 'retAttachments', 365], ['accountsDays', 'retAccounts', 365],
    ['accountRequestsDays', 'retAccountRequests', 90], ['notificationsDays', 'retNotifications', 180]];
const LOGS = [['requests', 'retLogRequests', 7, 3650], ['audit', 'retLogAudit', 365, 3650], ['ticketActivity', 'retLogTicket', 30, 3650],
    ['ipAddresses', 'retLogIp', 1, 365], ['sessions', 'retLogSessions', 1, 365]];
const ERRORS = { wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode', totp_code_required: 'invalidMfaCode', mfa_required: 'retMfaRequired', invalid_retention: 'retInvalid' };

let categories = [];
let confirmStepUp = async () => null;

const request = async (path, method, body) => {
    const res = await fetch(`/api/v2/retention${path}`, {
        method, credentials: 'same-origin', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    }).catch(() => null);
    return { ok: !!res?.ok, ...(await res?.json().catch(() => ({})) || {}) };
};

const actionSelect = (value, label) => `<select class="ret-action" aria-label="${label}">${ACTIONS.map(([key, text]) =>
    `<option value="${key}"${key === value ? ' selected' : ''}>${t(text)}</option>`).join('')}</select>`;
const daysInput = (value, label, { min = 1, max = 36500, name = '' } = {}) =>
    `<span class="ret-days"><input type="number" min="${min}" max="${max}" step="1" value="${Number(value)}" aria-label="${label}"${name ? ` data-name="${name}"` : ''}><span>${t('retDays')}</span></span>`;

const ruleRow = rule => `<div class="ret-row" data-category>
    <select class="ret-category" aria-label="${t('category')}">${[...new Set([...categories, rule.category].filter(Boolean))].map(name =>
        `<option${name === rule.category ? ' selected' : ''}>${Utils.esc(name)}</option>`).join('')}</select>
    ${actionSelect(rule.action, t('retAction'))}${daysInput(rule.days, t('retAfter'))}
    <button type="button" class="btn-ghost btn-icon btn-sm ret-remove" title="${t('removeFile')}" aria-label="${t('removeFile')}">${Icon('trash-2', 15)}</button></div>`;

function render(config) {
    q('#ret-tickets').innerHTML = `<div class="ret-row"><span class="ret-label">${t('retAllTickets')}</span>${actionSelect(config.tickets.action, t('retAction'))}${daysInput(config.tickets.days, t('retAfter'))}</div>`;
    q('#ret-categories').innerHTML = config.categories.map(ruleRow).join('');
    q('#ret-optional').innerHTML = OPTIONAL.map(([key, label, preset]) => `<div class="ret-row" data-optional="${key}">
        <label class="check-row compact ret-label"><input type="checkbox"${config[key] === null ? '' : ' checked'}><span>${t(label)}</span></label>
        ${daysInput(config[key] ?? preset, t(label), { min: key === 'accountsDays' ? 30 : 1 })}</div>`).join('');
    q('#ret-logs').innerHTML = LOGS.map(([key, label, min, max]) => `<div class="ret-row"><span class="ret-label">${t(label)}</span>${daysInput(config.logs[key], t(label), { min, max, name: key })}</div>`).join('');
    const start = config.notBefore ? new Date(config.notBefore) : null;
    q('#ret-status').textContent = start && start > new Date() ? Lang.format('retStartsAt', { date: Utils.fmtDate(start.toISOString()) }) : '';
    sync();
}

// Felder ohne Wirkung sperren, damit klar ist, was gilt.
function sync() {
    document.querySelectorAll('#sys-retention .ret-row').forEach(row => {
        const inactive = row.querySelector('.ret-action')?.value === 'keep' || row.querySelector('input[type="checkbox"]')?.checked === false;
        const input = row.querySelector('.ret-days input');
        input.disabled = !!inactive;
    });
    q('#ret-preview').hidden = true;
}

// Liest das Formular; null bei einer ungueltigen Angabe (das Feld meldet sich selbst).
function read() {
    const invalid = [...document.querySelectorAll('#sys-retention .ret-days input:not(:disabled)')].find(input => !input.checkValidity() || !input.value);
    if (invalid) { invalid.reportValidity(); invalid.focus(); return null; }
    const ruleOf = row => ({ action: row.querySelector('.ret-action').value, days: Number(row.querySelector('.ret-days input').value) || 365 });
    const rules = [...document.querySelectorAll('#ret-categories .ret-row')].map(row => ({ category: row.querySelector('.ret-category').value, ...ruleOf(row) }));
    if (new Set(rules.map(rule => rule.category)).size !== rules.length) { UI.toast(Lang.t('retDuplicateCategory')); return null; }
    return {
        tickets: ruleOf(q('#ret-tickets .ret-row')), categories: rules,
        ...Object.fromEntries(OPTIONAL.map(([key]) => {
            const row = q(`#ret-optional [data-optional="${key}"]`);
            return [key, row.querySelector('input[type="checkbox"]').checked ? Number(row.querySelector('.ret-days input').value) : null];
        })),
        logs: Object.fromEntries(LOGS.map(([key]) => [key, Number(q(`#ret-logs [data-name="${key}"]`).value)]))
    };
}

const number = value => new Intl.NumberFormat(Lang.current === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: 1 }).format(value);
function summary(preview) {
    return [['delete', 'retWouldDelete'], ['anonymize', 'retWouldAnonymize'], ['accounts', 'retWouldAccounts'], ['accountRequests', 'retWouldRequests'], ['notifications', 'retWouldNotifications']]
        .filter(([key]) => preview[key]).map(([key, text]) => Lang.format(text, { count: number(preview[key]) }))
        .concat(preview.attachments ? Lang.format('retWouldAttachments', { count: number(preview.attachments), size: number(preview.attachmentBytes / 1048576) }) : []);
}

async function preview() {
    const config = read();
    if (!config) return null;
    const result = await request('/preview', 'POST', { config });
    if (!result.ok) { UI.toast(Lang.t(ERRORS[result.error] || 'retLoadFailed')); return null; }
    const lines = summary(result);
    const box = q('#ret-preview');
    box.className = `callout ${lines.length ? 'callout-warning' : 'callout-info'}`;
    box.innerHTML = (lines.length ? `<strong>${t('retPreviewTitle')}</strong><ul>${lines.map(line => `<li>${Utils.esc(line)}</li>`).join('')}</ul>` : t('retPreviewNone'))
        + (result.held ? `<p>${t('retHeld', { count: number(result.held) })}</p>` : '');
    box.hidden = false;
    return { config, lines };
}

async function save() {
    const checked = await preview();
    if (!checked) return;
    const stepUp = await confirmStepUp(checked.lines.length ? `${Lang.t('retConfirm')} ${checked.lines.join(' ')}` : Lang.t('retConfirmNone'));
    if (!stepUp) return;
    const result = await request('', 'PUT', { config: checked.config, password: stepUp.password, totp_code: stepUp.totpCode || undefined });
    if (!result.ok) return UI.toast(Lang.t(ERRORS[result.error] || 'saveFailed'));
    UI.toast(Lang.t('retSaved'));
    render(result.config);
}

export const RetentionSettings = {
    // Ueberschriften stehen fest im Markup, damit die Suche in den Systemeinstellungen sie findet.
    markup: () => `
        <div class="settings-section-title">${t('retTicketsTitle')}</div>
        <div><p class="hint">${t('retTicketsHint')}</p>
            <div id="ret-tickets"></div><div id="ret-categories"></div>
            <button type="button" class="btn-secondary btn-sm" id="ret-add">${Icon('plus', 14)}${t('retAddCategory')}</button></div>
        <div class="settings-section-title">${t('retOtherTitle')}</div>
        <div><div id="ret-optional"></div><p class="hint">${t('retAccountsHint')}</p></div>
        <div class="settings-section-title">${t('retLogsTitle')}</div>
        <div id="ret-logs"></div>
        <div class="settings-section-title">${t('retApplyTitle')}</div>
        <div id="ret-preview" hidden></div>
        <div class="setting-row ret-actions"><span class="hint">${t('retApplyHint')} <strong id="ret-status"></strong></span>
            <button class="btn-secondary btn-sm" id="ret-check" type="button">${Icon('search-check', 15)}${t('retPreview')}</button>
            <button class="btn-primary btn-sm" id="ret-save" type="button">${Icon('check', 15)}${t('retSave')}</button></div>`,
    open: async askStepUp => {
        confirmStepUp = askStepUp;
        const [result, list] = await Promise.all([request('', 'GET'), Store.getCategories()]);
        if (!result.ok) return UI.toast(Lang.t('retLoadFailed'));
        categories = list.map(category => category.name);
        render(result.config);
        const root = q('#sys-retention');
        root.onchange = sync;
        q('#ret-add').onclick = () => {
            const used = new Set([...document.querySelectorAll('#ret-categories .ret-category')].map(select => select.value));
            const free = categories.find(name => !used.has(name));
            if (!free) return UI.toast(Lang.t('retNoCategoryLeft'));
            q('#ret-categories').insertAdjacentHTML('beforeend', ruleRow({ category: free, action: 'keep', days: 3650 }));
            sync();
            if (window.lucide) lucide.createIcons();
        };
        root.onclick = event => {
            const button = event.target.closest('.ret-remove');
            if (!button) return;
            button.closest('.ret-row').remove();
            sync();
        };
        q('#ret-check').onclick = preview;
        q('#ret-save').onclick = save;
        if (window.lucide) lucide.createIcons();
    }
};
