/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Module > Monitoring (nur Superadmins): Seite oeffnen, Abstand der automatischen Aktualisierung,
// Freigabelink fuer einen Wandbildschirm und Hintergrund. Alles speichert sofort; den Freigabelink bestaetigt man
// erneut (Passwort, ggf. Code).
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { UI } from './ui.js';
import { Store } from './store.js';

const t = (key, values) => Utils.esc(values ? Lang.format(key, values) : Lang.t(key));
const ERRORS = { wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode', totp_code_required: 'invalidMfaCode', rate_limited: 'backupRateLimited', module_disabled: 'monitoringDisabled' };
const errorText = code => Lang.t(ERRORS[code] || 'saveFailed');

const request = async (method, path, body) => {
    const res = await fetch(path, {
        method, credentials: 'same-origin', cache: 'no-store', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    }).catch(() => null);
    const payload = await res?.json().catch(() => ({})) ?? {};
    return { ...payload, ok: !!res?.ok, error: res?.status === 429 ? 'rate_limited' : payload.error };
};

// Stufen und Hintergruende wie im Server (domain/monitoringDisplay.ts).
const REFRESH_SECONDS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const BACKGROUNDS = [['portal', 'monitoringBgPortal'], ['stars', 'monitoringBgStars'], ['plain', 'monitoringBgPlain'], ['bg-aurora', null],
    ['bg-nebula', 'bgPresetNebula'], ['bg-ocean', 'bgPresetOcean'], ['bg-forest', 'bgPresetForest'], ['bg-ember', 'bgPresetEmber'],
    ['bg-sand', 'bgPresetSand'], ['bg-graphite', 'bgPresetGraphite'], ['image', 'monitoringBgImage']];
const BACKGROUND_MAX_BYTES = 10 * 1024 * 1024;
let display = { background: 'portal', imageUploadId: null, refreshSeconds: 60 };

// "alle 30 Sekunden", "jede Minute", "alle 5 Minuten"
export const refreshInterval = seconds => (seconds < 60 ? Lang.format('monitoringEverySeconds', { count: seconds })
    : seconds === 60 ? Lang.t('monitoringEveryMinute') : Lang.format('monitoringEveryMinutes', { count: seconds / 60 }));
const optionLabel = seconds => { const text = refreshInterval(seconds); return text.charAt(0).toUpperCase() + text.slice(1); };

function renderDisplay() {
    const select = q('#mon-set-bg');
    if (!select) return;
    select.value = display.background;
    q('#mon-set-refresh').value = String(display.refreshSeconds);
    q('#mon-set-bg-image').hidden = display.background !== 'image';
    q('#mon-set-bg-state').textContent = Lang.t(display.imageUploadId ? 'monitoringBgImageSet' : 'monitoringBgImageMissing');
}

async function saveDisplay(change, message) {
    const next = { ...display, ...change };
    if (next.background !== 'image') next.imageUploadId = null;
    const result = await request('PUT', '/api/v2/monitoring/display', next);
    if (result.ok) display = next;
    UI.toast(Lang.t(result.ok ? message : result.error === 'invalid_background' ? 'monitoringBgImageInvalid' : ERRORS[result.error] || 'saveFailed'));
    renderDisplay();
}

async function uploadBackground(file) {
    if (!['image/png', 'image/jpeg'].includes(file.type)) return UI.toast(Lang.t('monitoringBgImageType'));
    if (file.size > BACKGROUND_MAX_BYTES) return UI.toast(Lang.t('monitoringBgImageTooLarge'));
    q('#mon-set-bg-state').textContent = Lang.t('monitoringBgUploading');
    try {
        const saved = await Store.saveChunkedAttachment(file, { purpose: 'monitoring_background' });
        await saveDisplay({ background: 'image', imageUploadId: saved.id }, 'monitoringBgSaved');
    } catch (error) {
        UI.toast(Store.uploadErrorMessage(Object.assign(error || {}, { fileName: file.name })));
        renderDisplay();
    }
}

async function loadState() {
    const data = await request('GET', '/api/v2/webhooks');
    if (!q('#mon-set-share-state')) return;
    if (!data.ok || !data.monitoring) { q('#mon-set-share-state').textContent = Lang.t('monitoringSettingsLoadFailed'); return; }
    q('#mon-set-share-state').textContent = Lang.t(data.monitoring.public_enabled ? 'monitoringShareOn' : 'monitoringShareOff');
    q('#mon-set-unshare').hidden = !data.monitoring.public_enabled;
    if (data.monitoring.display) display = { ...display, ...data.monitoring.display };
    renderDisplay();
}

export const MonitoringSettings = {
    markup: () => `
        <div class="settings-section-title">${Icon('activity', 15)}${t('monitoringTitle')}</div>
        <p class="hint">${t('monitoringSettingsHint')}</p>
        <div class="setting-row"><a class="btn-secondary btn-sm" href="monitoring.html" target="_blank" rel="noopener">${Icon('external-link', 15)}${t('monitoringOpenPage')}</a></div>
        <div class="settings-section-title">${Icon('refresh-cw', 15)}${t('monitoringRefreshTitle')}</div>
        <p class="hint">${t('monitoringRefreshHint')}</p>
        <div class="form-grid"><div class="field"><label for="mon-set-refresh">${t('monitoringRefreshLabel')}</label><select id="mon-set-refresh">${REFRESH_SECONDS.map(seconds =>
            `<option value="${Utils.esc(seconds)}">${Utils.esc(optionLabel(seconds))}</option>`).join('')}</select></div></div>
        <div class="settings-section-title">${Icon('monitor', 15)}${t('monitoringShareTitle')}</div>
        <p class="hint">${t('monitoringShareHint')}</p>
        <div class="setting-row"><span class="hint" id="mon-set-share-state" role="status"></span>
            <button type="button" class="btn-secondary btn-sm" id="mon-set-share">${Icon('link', 15)}${t('monitoringShareCreate')}</button>
            <button type="button" class="btn-ghost btn-sm" id="mon-set-unshare" hidden>${Icon('link-2-off', 15)}${t('monitoringShareRemove')}</button></div>
        <div class="monitoring-link-box" id="mon-set-share-link" hidden><input type="text" readonly id="mon-set-share-url" aria-label="${t('monitoringShareTitle')}">
            <button type="button" class="btn-secondary btn-sm" id="mon-set-share-copy">${Icon('copy', 15)}${t('copyToClipboard')}</button></div>
        <div class="settings-section-title">${Icon('image', 15)}${t('monitoringBgTitle')}</div>
        <p class="hint">${t('monitoringBgHint')}</p>
        <div class="form-grid"><div class="field"><label for="mon-set-bg">${t('monitoringBgLabel')}</label><select id="mon-set-bg">${BACKGROUNDS.map(([value, label]) =>
            `<option value="${value}">${label ? t(label) : 'Aurora'}</option>`).join('')}</select></div></div>
        <div class="setting-row" id="mon-set-bg-image" hidden><span class="hint" id="mon-set-bg-state" role="status"></span>
            <label class="btn-secondary btn-sm" for="mon-set-bg-file">${Icon('image-up', 15)}<span>${t('monitoringBgUpload')}</span></label>
            <input type="file" id="mon-set-bg-file" accept="image/png,image/jpeg"></div>`,
    open: async (confirmStepUp) => {
        q('#mon-set-refresh').onchange = event => saveDisplay({ refreshSeconds: Number(event.target.value) }, 'monitoringRefreshSaved');
        q('#mon-set-share').onclick = async () => {
            const stepUp = await confirmStepUp(Lang.t('monitoringShareConfirm'));
            if (!stepUp) return;
            const result = await request('PUT', '/api/v2/monitoring/share', { password: stepUp.password, totp_code: stepUp.totpCode || undefined });
            if (!result.ok) return UI.toast(errorText(result.error));
            q('#mon-set-share-url').value = `${location.origin}/monitoring.html#key=${encodeURIComponent(result.token)}`;
            q('#mon-set-share-link').hidden = false;
            UI.toast(Lang.t('monitoringShareCreated'));
            loadState();
        };
        q('#mon-set-share-copy').onclick = () => UI.copyText(q('#mon-set-share-url').value);
        q('#mon-set-unshare').onclick = () => UI.confirm(Lang.t('monitoringShareRemoveConfirm'), async () => {
            const result = await request('DELETE', '/api/v2/monitoring/share');
            if (!result.ok) return UI.toast(errorText(result.error));
            q('#mon-set-share-link').hidden = true;
            loadState();
        });
        q('#mon-set-bg').onchange = event => {
            const background = event.target.value;
            // Eigenes Bild: erst nach dem Hochladen speichern (ohne Bild bleibt die bisherige Einstellung).
            if (background === 'image' && !display.imageUploadId) { q('#mon-set-bg-image').hidden = false; q('#mon-set-bg-state').textContent = Lang.t('monitoringBgImageMissing'); return; }
            saveDisplay({ background }, 'monitoringBgSaved');
        };
        q('#mon-set-bg-file').onchange = event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) uploadBackground(file);
        };
        await loadState();
    }
};
