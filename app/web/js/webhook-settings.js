/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Webhooks & Monitoring (nur Superadmins): Ereignisse an Discord, Slack/Mattermost, Microsoft Teams
// oder ein eigenes System senden; Zustellungen einsehen; Monitoring-Seite oeffnen und einen Freigabelink fuer einen
// Wandbildschirm erzeugen. Adresse, Schluessel, Details und interne Ziele bestaetigt man erneut (Passwort, ggf. Code).
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { UI } from './ui.js';
import { Store } from './store.js';

const t = (key, values) => Utils.esc(values ? Lang.format(key, values) : Lang.t(key));
const KINDS = { discord: 'message-circle', slack: 'hash', teams: 'users', generic: 'webhook' };
// Beispiel-Adresse je Dienst als Platzhalter (nur das Format, keine echte Adresse).
const URL_EXAMPLES = {
    discord: 'https://discord.com/api/webhooks/…', slack: 'https://hooks.slack.com/services/…',
    teams: 'https://….logic.azure.com/workflows/…', generic: 'https://example.com/webhook'
};
const EVENTS = ['ticket.created', 'ticket.status_changed', 'ticket.closed', 'ticket.assigned', 'ticket.sla_breached', 'asset.reminder', 'system.alert', 'daily.summary'];
const PRIORITIES = ['Niedrig', 'Normal', 'Hoch', 'Kritisch'];
const ERRORS = {
    invalid_url: 'webhookErrorUrl', internal_target: 'webhookErrorInternal', unresolvable: 'webhookErrorUnresolvable', invalid_discord_url: 'webhookErrorDiscord',
    wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode', totp_code_required: 'invalidMfaCode', rate_limited: 'backupRateLimited',
    timeout: 'webhookErrorTimeout', connection_failed: 'webhookErrorConnection'
};
const errorText = code => (ERRORS[code] ? Lang.t(ERRORS[code]) : /^HTTP \d+$/.test(code || '') ? Lang.format('webhookErrorHttp', { status: code.slice(5) }) : Lang.t('saveFailed'));
const eventKey = event => `webhookEvent_${event.replace('.', '_')}`;

const request = async (method, path, body) => {
    const res = await fetch(path, {
        method, credentials: 'same-origin', cache: 'no-store', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    }).catch(() => null);
    const payload = await res?.json().catch(() => ({})) ?? {};
    return { ...payload, ok: !!res?.ok, error: res?.status === 429 ? 'rate_limited' : payload.error };
};
const api = {
    list: () => request('GET', '/api/v2/webhooks'),
    create: body => request('POST', '/api/v2/webhooks', body),
    update: (id, body) => request('PATCH', `/api/v2/webhooks/${encodeURIComponent(id)}`, body),
    remove: id => request('DELETE', `/api/v2/webhooks/${encodeURIComponent(id)}`),
    test: id => request('POST', `/api/v2/webhooks/${encodeURIComponent(id)}/test`, {}),
    retry: id => request('POST', `/api/v2/webhook-deliveries/${encodeURIComponent(id)}/retry`, {}),
    share: body => request('PUT', '/api/v2/monitoring/share', body),
    display: body => request('PUT', '/api/v2/monitoring/display', body),
    unshare: () => request('DELETE', '/api/v2/monitoring/share')
};

let deps = null;

// Hintergrund der Monitoring-Seite (Server: domain/monitoringDisplay.ts).
const BACKGROUNDS = [['portal', 'monitoringBgPortal'], ['stars', 'monitoringBgStars'], ['plain', 'monitoringBgPlain'], ['bg-aurora', null],
    ['bg-nebula', 'bgPresetNebula'], ['bg-ocean', 'bgPresetOcean'], ['bg-forest', 'bgPresetForest'], ['bg-ember', 'bgPresetEmber'],
    ['bg-sand', 'bgPresetSand'], ['bg-graphite', 'bgPresetGraphite'], ['image', 'monitoringBgImage']];
const BACKGROUND_MAX_BYTES = 10 * 1024 * 1024;
let display = { background: 'portal', imageUploadId: null };

function renderDisplay() {
    const select = q('#wh-mon-bg');
    if (!select) return;
    select.value = display.background;
    q('#wh-mon-bg-image').hidden = display.background !== 'image';
    q('#wh-mon-bg-state').textContent = Lang.t(display.imageUploadId ? 'monitoringBgImageSet' : 'monitoringBgImageMissing');
}

async function saveDisplay(next) {
    const result = await api.display(next);
    if (!result.ok) { UI.toast(Lang.t(result.error === 'invalid_background' ? 'monitoringBgImageInvalid' : 'saveFailed')); renderDisplay(); return false; }
    display = { background: next.background, imageUploadId: next.background === 'image' ? next.imageUploadId : null };
    renderDisplay();
    UI.toast(Lang.t('monitoringBgSaved'));
    return true;
}

async function uploadBackground(file) {
    if (!['image/png', 'image/jpeg'].includes(file.type)) return UI.toast(Lang.t('monitoringBgImageType'));
    if (file.size > BACKGROUND_MAX_BYTES) return UI.toast(Lang.t('monitoringBgImageTooLarge'));
    q('#wh-mon-bg-state').textContent = Lang.t('monitoringBgUploading');
    try {
        const saved = await Store.saveChunkedAttachment(file, { purpose: 'monitoring_background' });
        await saveDisplay({ background: 'image', imageUploadId: saved.id });
    } catch (error) {
        UI.toast(Store.uploadErrorMessage(Object.assign(error || {}, { fileName: file.name })));
        renderDisplay();
    }
}

function stateHtml(hook) {
    if (!hook.active) return `<span class="wh-state">${Icon('pause', 12)}${t('webhookInactive')}</span>`;
    if (hook.last_error) return `<span class="wh-state is-bad">${Icon('circle-alert', 12)}${Utils.esc(errorText(hook.last_error))}</span>`;
    if (hook.last_sent_at) return `<span class="wh-state is-ok">${Icon('circle-check', 12)}${t('webhookLastSent', { date: Utils.fmtDate(hook.last_sent_at) })}</span>`;
    return `<span class="wh-state">${t('webhookNeverSent')}</span>`;
}

function deliveryState(entry) {
    if (entry.delivered_at) return `<span class="wh-state is-ok">${Icon('circle-check', 12)}${t('webhookDelivered')}</span>`;
    if (entry.failed_at) return `<span class="wh-state is-bad">${Icon('circle-x', 12)}${Utils.esc(errorText(entry.error))}</span>`;
    return `<span class="wh-state">${Icon('clock', 12)}${t('webhookPending', { attempt: entry.attempts + 1 })}${entry.error ? ` · ${Utils.esc(errorText(entry.error))}` : ''}</span>`;
}

async function render() {
    const box = q('#wh-content');
    if (!box) return;
    const data = await api.list();
    if (!data.ok) { box.innerHTML = `<p class="hint">${t('webhookLoadFailed')}</p>`; return; }
    const names = new Map(data.webhooks.map(hook => [hook.id, hook.name]));
    box.innerHTML = `
        ${data.webhooks.length ? `<ul class="wh-list">${data.webhooks.map(hook => `
            <li class="wh-item${hook.active ? '' : ' is-off'}" data-id="${Utils.esc(hook.id)}">
                <span class="wh-kind" title="${t(`webhookKind_${hook.kind}`)}">${Icon(KINDS[hook.kind] || 'webhook', 17)}</span>
                <div class="wh-main"><strong>${Utils.esc(hook.name)}</strong>
                    <p class="hint">${t(`webhookKind_${hook.kind}`)} · ${Utils.esc(hook.url_hint)} · ${t('webhookEventCount', { count: hook.events.length })}${hook.include_details ? ` · ${t('webhookWithDetails')}` : ''}</p>
                    ${stateHtml(hook)}</div>
                <div class="wh-actions">
                    <button type="button" class="btn-ghost btn-sm" data-act="test" title="${t('webhookTest')}">${Icon('send', 14)}<span>${t('webhookTest')}</span></button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-act="edit" title="${t('edit')}" aria-label="${t('edit')}">${Icon('pencil', 14)}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-act="toggle" title="${t(hook.active ? 'webhookPause' : 'webhookResume')}" aria-label="${t(hook.active ? 'webhookPause' : 'webhookResume')}">${Icon(hook.active ? 'pause' : 'play', 14)}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" data-act="delete" title="${t('delete')}" aria-label="${t('delete')}">${Icon('trash-2', 14)}</button>
                </div>
            </li>`).join('')}</ul>` : `<p class="hint">${t('webhookNone')}</p>`}
        <button type="button" class="btn-secondary btn-sm" id="wh-add">${Icon('plus', 15)}${t('webhookAdd')}</button>
        ${data.deliveries.length ? `<details class="wh-log"><summary>${t('webhookDeliveries')}</summary>
            <div class="asset-table-wrap"><table class="wh-deliveries"><thead><tr><th>${t('webhookTime')}</th><th>${t('webhookName')}</th><th>${t('webhookEvent')}</th><th>${t('status')}</th><th></th></tr></thead>
            <tbody>${data.deliveries.map(entry => `<tr><td>${Utils.esc(Utils.fmtDate(entry.created_at))}</td><td>${Utils.esc(names.get(entry.webhook_id) || '–')}</td>
                <td>${t(eventKey(entry.event))}</td><td>${deliveryState(entry)}</td>
                <td>${entry.failed_at ? `<button type="button" class="btn-ghost btn-sm" data-retry="${Utils.esc(entry.id)}">${Icon('rotate-ccw', 13)}${t('webhookRetry')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
    q('#wh-share-state').textContent = Lang.t(data.monitoring.public_enabled ? 'monitoringShareOn' : 'monitoringShareOff');
    q('#wh-unshare').hidden = !data.monitoring.public_enabled;
    if (data.monitoring.display) { display = data.monitoring.display; renderDisplay(); }
    box.querySelector('#wh-add').onclick = () => openEditor(null);
    box.querySelectorAll('.wh-item').forEach(item => {
        const hook = data.webhooks.find(entry => entry.id === item.dataset.id);
        item.querySelectorAll('[data-act]').forEach(button => button.onclick = () => act(button.dataset.act, hook, button));
    });
    box.querySelectorAll('[data-retry]').forEach(button => button.onclick = async () => {
        const result = await api.retry(button.dataset.retry);
        if (!result.ok) return UI.toast(errorText(result.error));
        UI.toast(Lang.t('webhookRetryQueued'));
        render();
    });
    if (window.lucide) lucide.createIcons();
}

async function act(action, hook, button) {
    if (action === 'test') {
        button.disabled = true;
        const result = await api.test(hook.id);
        button.disabled = false;
        UI.toast(result.ok && result.ok !== false && !result.error ? Lang.t('webhookTestOk') : Lang.format('webhookTestFailed', { reason: errorText(result.error) }));
        return render();
    }
    if (action === 'edit') return openEditor(hook);
    if (action === 'toggle') {
        const result = await api.update(hook.id, { webhook: { active: !hook.active } });
        if (!result.ok) return UI.toast(errorText(result.error));
        return render();
    }
    if (action === 'delete') {
        UI.confirm(Lang.format('webhookDeleteConfirm', { name: hook.name }), async () => {
            const result = await api.remove(hook.id);
            if (!result.ok) return UI.toast(errorText(result.error));
            UI.toast(Lang.t('webhookDeleted'));
            render();
        });
    }
}

function openEditor(hook) {
    const editing = !!hook;
    const h = hook || { name: '', kind: 'discord', events: ['ticket.created', 'ticket.sla_breached', 'system.alert'], min_priority: null, include_details: false,
        allow_internal: false, daily_hour: 8, language: Lang.current === 'en' ? 'en' : 'de', active: true };
    const modal = deps.openDialog({
        id: 'webhook-editor', icon: 'webhook', size: 'lg', title: Lang.t(editing ? 'webhookEdit' : 'webhookAdd'),
        body: `<form id="wh-form" class="wh-form" novalidate>
            <div class="form-grid">
                <div class="field"><label for="wh-name">${t('webhookName')}</label><input id="wh-name" maxlength="100" value="${Utils.esc(h.name)}" placeholder="${t('webhookNamePlaceholder')}"></div>
                <div class="field"><label for="wh-kind">${t('webhookKind')}</label><select id="wh-kind">${Object.keys(KINDS).map(kind => `<option value="${kind}"${kind === h.kind ? ' selected' : ''}>${t(`webhookKind_${kind}`)}</option>`).join('')}</select></div>
            </div>
            <div class="field"><label for="wh-url">${t('webhookUrl')}</label><input id="wh-url" type="url" maxlength="2048" autocomplete="off" spellcheck="false"
                placeholder="${editing ? t('webhookUrlKeep') : Utils.esc(URL_EXAMPLES[h.kind] || URL_EXAMPLES.generic)}"><p class="hint" id="wh-url-hint"></p></div>
            <div class="field" id="wh-secret-field"><label for="wh-secret">${t('webhookSecret')}</label><input id="wh-secret" type="password" maxlength="200" autocomplete="new-password"
                placeholder="${t(editing && h.has_secret ? 'webhookSecretKeep' : 'webhookSecretAuto')}"><p class="hint">${t('webhookSecretHint')}</p></div>
            <div class="settings-section-title">${t('webhookEvents')}</div>
            <div class="wh-events">${EVENTS.map(event => `<label class="check-row"><input type="checkbox" value="${event}"${h.events.includes(event) ? ' checked' : ''}><span>${t(eventKey(event))}</span></label>`).join('')}</div>
            <div class="form-grid">
                <div class="field"><label for="wh-priority">${t('webhookMinPriority')}</label><select id="wh-priority"><option value="">${t('webhookAllPriorities')}</option>
                    ${PRIORITIES.map(priority => `<option value="${priority}"${priority === h.min_priority ? ' selected' : ''}>${Utils.esc(Lang.prio(priority))}</option>`).join('')}</select></div>
                <div class="field" id="wh-hour-field"><label for="wh-hour">${t('webhookDailyHour')}</label><select id="wh-hour">${Array.from({ length: 24 }, (_, hour) =>
                    `<option value="${Utils.esc(hour)}"${hour === (h.daily_hour ?? 8) ? ' selected' : ''}>${Utils.esc(String(hour).padStart(2, '0'))}:00</option>`).join('')}</select></div>
                <div class="field"><label for="wh-language">${t('webhookLanguage')}</label><select id="wh-language"><option value="de"${h.language === 'de' ? ' selected' : ''}>Deutsch</option><option value="en"${h.language === 'en' ? ' selected' : ''}>English</option></select></div>
            </div>
            <label class="check-row"><input type="checkbox" id="wh-details"${h.include_details ? ' checked' : ''}><span class="check-text"><strong>${t('webhookDetails')}</strong><span>${t('webhookDetailsHint')}</span></span></label>
            <label class="check-row"><input type="checkbox" id="wh-internal"${h.allow_internal ? ' checked' : ''}><span class="check-text"><strong>${t('webhookInternal')}</strong><span>${t('webhookInternalHint')}</span></span></label>
            <div class="modal-footer modal-footer-visible"><button type="submit" class="btn-primary">${Icon('save', 15)}${t('save')}</button></div>
        </form>`
    });
    const form = modal.querySelector('#wh-form');
    const sync = () => {
        const kind = form.querySelector('#wh-kind').value;
        form.querySelector('#wh-secret-field').hidden = kind !== 'generic';
        form.querySelector('#wh-url-hint').textContent = Lang.t(`webhookUrlHint_${kind}`);
        // Beim Bearbeiten bleibt "leer lassen = unveraendert" stehen; sonst passt der Platzhalter zum gewaehlten Dienst.
        if (!editing) form.querySelector('#wh-url').placeholder = URL_EXAMPLES[kind] || URL_EXAMPLES.generic;
        form.querySelector('#wh-hour-field').hidden = !form.querySelector('.wh-events input[value="daily.summary"]').checked;
    };
    form.querySelector('#wh-kind').onchange = sync;
    form.querySelectorAll('.wh-events input').forEach(input => { input.onchange = sync; });
    sync();
    form.onsubmit = async event => {
        event.preventDefault();
        const url = form.querySelector('#wh-url').value.trim();
        const secret = form.querySelector('#wh-secret').value.trim();
        const kind = form.querySelector('#wh-kind').value;
        const events = [...form.querySelectorAll('.wh-events input:checked')].map(input => input.value);
        const webhook = {
            name: form.querySelector('#wh-name').value.trim(), kind, events,
            min_priority: form.querySelector('#wh-priority').value || null,
            daily_hour: events.includes('daily.summary') ? Number(form.querySelector('#wh-hour').value) : null,
            language: form.querySelector('#wh-language').value,
            include_details: form.querySelector('#wh-details').checked, allow_internal: form.querySelector('#wh-internal').checked,
            ...(url ? { url } : {}), ...(kind === 'generic' && secret ? { secret } : {}),
            ...(editing ? {} : { active: true })
        };
        if (!webhook.name) return UI.toast(Lang.t('webhookNameRequired'));
        if (!editing && !url) return UI.toast(Lang.t('webhookErrorUrl'));
        if (!events.length) return UI.toast(Lang.t('webhookEventsRequired'));
        const sensitive = !editing || !!url || !!secret || (webhook.include_details && !hook.include_details) || (webhook.allow_internal && !hook.allow_internal) || kind !== hook.kind;
        const stepUp = sensitive ? await deps.confirmStepUp(Lang.t(webhook.include_details ? 'webhookConfirmDetails' : 'webhookConfirm')) : {};
        if (!stepUp) return;
        const body = { webhook, ...(sensitive ? { password: stepUp.password, totp_code: stepUp.totpCode || undefined } : {}) };
        const result = editing ? await api.update(hook.id, body) : await api.create(body);
        if (!result.ok) return UI.toast(errorText(result.error));
        modal.remove();
        UI.toast(Lang.t('webhookSaved'));
        if (result.secret) showSecret(result.secret);
        render();
    };
}

function showSecret(secret) {
    const modal = deps.openDialog({
        id: 'webhook-secret', icon: 'key-round', size: 'md', title: Lang.t('webhookSecretTitle'),
        body: `<p>${t('webhookSecretOnce')}</p><p class="wh-secret mono">${Utils.esc(secret)}</p>
            <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="wh-secret-copy">${Icon('copy', 15)}${t('copyToClipboard')}</button></div>`
    });
    modal.querySelector('#wh-secret-copy').onclick = () => UI.copyText(secret);
}

export const WebhookSettings = {
    markup: () => `
        <div data-module="monitoring">
        <div class="settings-section-title">${Icon('activity', 15)}${t('monitoringTitle')}</div>
        <p class="hint">${t('monitoringSettingsHint')}</p>
        <div class="setting-row"><a class="btn-secondary btn-sm" href="monitoring.html" target="_blank" rel="noopener">${Icon('external-link', 15)}${t('monitoringOpenPage')}</a></div>
        <div class="settings-section-title">${Icon('monitor', 15)}${t('monitoringShareTitle')}</div>
        <p class="hint">${t('monitoringShareHint')}</p>
        <div class="setting-row"><span class="hint" id="wh-share-state" role="status"></span>
            <button type="button" class="btn-secondary btn-sm" id="wh-share">${Icon('link', 15)}${t('monitoringShareCreate')}</button>
            <button type="button" class="btn-ghost btn-sm" id="wh-unshare" hidden>${Icon('link-2-off', 15)}${t('monitoringShareRemove')}</button></div>
        <div class="monitoring-link-box" id="wh-share-link" hidden><input type="text" readonly id="wh-share-url" aria-label="${t('monitoringShareTitle')}">
            <button type="button" class="btn-secondary btn-sm" id="wh-share-copy">${Icon('copy', 15)}${t('copyToClipboard')}</button></div>
        <div class="settings-section-title">${Icon('image', 15)}${t('monitoringBgTitle')}</div>
        <p class="hint">${t('monitoringBgHint')}</p>
        <div class="form-grid"><div class="field"><label for="wh-mon-bg">${t('monitoringBgLabel')}</label><select id="wh-mon-bg">${BACKGROUNDS.map(([value, label]) =>
            `<option value="${value}">${label ? t(label) : 'Aurora'}</option>`).join('')}</select></div></div>
        <div class="setting-row" id="wh-mon-bg-image" hidden><span class="hint" id="wh-mon-bg-state" role="status"></span>
            <label class="btn-secondary btn-sm" for="wh-mon-bg-file">${Icon('image-up', 15)}<span>${t('monitoringBgUpload')}</span></label>
            <input type="file" id="wh-mon-bg-file" accept="image/png,image/jpeg"></div>
        </div>
        <div class="settings-section-title">${Icon('webhook', 15)}${t('webhookTitle')}</div>
        <p class="hint">${t('webhookHint')}</p>
        <p class="hint">${t('webhookPrivacyHint')}</p>
        <div id="wh-content"><p class="hint">${t('loading')}</p></div>`,
    open: async (confirmStepUp, openDialog) => {
        deps = { confirmStepUp, openDialog };
        q('#wh-share').onclick = async () => {
            const stepUp = await confirmStepUp(Lang.t('monitoringShareConfirm'));
            if (!stepUp) return;
            const result = await api.share({ password: stepUp.password, totp_code: stepUp.totpCode || undefined });
            if (!result.ok) return UI.toast(errorText(result.error));
            q('#wh-share-url').value = `${location.origin}/monitoring.html#key=${encodeURIComponent(result.token)}`;
            q('#wh-share-link').hidden = false;
            UI.toast(Lang.t('monitoringShareCreated'));
            render();
        };
        q('#wh-share-copy').onclick = () => UI.copyText(q('#wh-share-url').value);
        q('#wh-mon-bg').onchange = async event => {
            const background = event.target.value;
            // Eigenes Bild: erst nach dem Hochladen speichern (ohne Bild bleibt die bisherige Einstellung).
            if (background === 'image' && !display.imageUploadId) { q('#wh-mon-bg-image').hidden = false; q('#wh-mon-bg-state').textContent = Lang.t('monitoringBgImageMissing'); return; }
            await saveDisplay({ background, imageUploadId: background === 'image' ? display.imageUploadId : null });
        };
        q('#wh-mon-bg-file').onchange = event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) uploadBackground(file);
        };
        q('#wh-unshare').onclick = () => UI.confirm(Lang.t('monitoringShareRemoveConfirm'), async () => {
            const result = await api.unshare();
            if (!result.ok) return UI.toast(errorText(result.error));
            q('#wh-share-link').hidden = true;
            render();
        });
        await render();
    }
};
