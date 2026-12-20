/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Scannen: Kamera (BarcodeDetector des Browsers), Handscanner oder Eingabe. Ein Treffer zeigt das Geraet mit den
// Aktionen, die die eigenen Rechte erlauben. Etiketten enthalten nur die dauerhafte Adresse /a/<id>.
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, emptyState, esc, fail, head, icons, locationText, statusBadge, statusLabel, statusOf, treeOptions, userName, userOptions } from './core.js';
import { openDefectTicket } from './device-detail.js';
import { openLabelPrint } from './label-render.js';
import { openRecordEditor } from './maintenance.js';

let stopCamera = null;
export function leaveScanner() { stopCamera?.(); stopCamera = null; }
export const cameraSupported = () => !!window.BarcodeDetector && !!navigator.mediaDevices?.getUserMedia;

// Kamera starten; onCode erhaelt jeden neu erkannten Code (gleiche Codes hoechstens alle 2,5 s).
export async function startCamera(box, onCode) {
    if (!cameraSupported()) { UI.toast(Lang.t('assetCameraUnsupported')); return null; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
    catch { UI.toast(Lang.t('assetCameraDenied')); return null; }
    let formats = ['qr_code', 'code_128', 'data_matrix', 'ean_13', 'code_39'];
    try { const supported = await window.BarcodeDetector.getSupportedFormats(); formats = formats.filter(format => supported.includes(format)); } catch { /* Standardliste */ }
    const detector = new window.BarcodeDetector({ formats });
    const video = document.createElement('video');
    video.setAttribute('playsinline', ''); video.muted = true; video.srcObject = stream; video.className = 'asset-video';
    box.replaceChildren(video);
    box.hidden = false;
    await video.play().catch(() => {});
    let running = true; let last = ''; let lastAt = 0;
    const loop = async () => {
        if (!running) return;
        if (video.readyState >= 2) {
            try {
                const codes = await detector.detect(video);
                const value = codes[0]?.rawValue;
                if (value && (value !== last || Date.now() - lastAt > 2500)) { last = value; lastAt = Date.now(); navigator.vibrate?.(60); onCode(value); }
            } catch { /* naechstes Bild */ }
        }
        setTimeout(() => requestAnimationFrame(loop), 180);
    };
    loop();
    return () => { running = false; stream.getTracks().forEach(track => track.stop()); box.replaceChildren(); box.hidden = true; };
}

const recent = [];

export async function renderScan(root) {
    leaveScanner();
    root.innerHTML = `
        ${head(Lang.t('assetNavScan'), Lang.t('assetScanHint'))}
        <div class="asset-grid-2">
            <section class="card asset-card">
                <div class="field"><label for="sc-code">${esc(Lang.t('assetScanOrNumber'))}</label>
                    <div class="asset-inline"><input type="text" id="sc-code" autocomplete="off" inputmode="text" placeholder="${esc(Lang.t('assetScanPlaceholder'))}" autofocus>
                    <button type="button" class="btn-primary" id="sc-go">${Icon('search', 15)}<span>${esc(Lang.t('assetFind'))}</span></button></div>
                    <small class="hint">${esc(Lang.t('assetHandScannerHint'))}</small></div>
                <div class="asset-inline">
                    <button type="button" class="btn-secondary" id="sc-camera"${cameraSupported() ? '' : ' disabled'}>${Icon('camera', 15)}<span>${esc(Lang.t('assetStartCamera'))}</span></button>
                    ${cameraSupported() ? '' : `<small class="hint">${esc(Lang.t('assetCameraUnsupportedHint'))}</small>`}
                </div>
                <div class="asset-camera" id="sc-video" hidden></div>
                ${recent.length ? `<h3 class="asset-card-title">${esc(Lang.t('assetRecentScans'))}</h3><ul class="asset-link-list">${recent.map(item => `
                    <li><a href="#device/${esc(item.id)}"><span class="asset-mono">${esc(item.inventory_number)}</span> ${esc(item.name)}</a></li>`).join('')}</ul>` : ''}
            </section>
            <section class="card asset-card" id="sc-result">${emptyState('scan-line', Lang.t('assetScanEmpty'))}</section>
        </div>`;
    const input = root.querySelector('#sc-code');
    const find = async code => {
        const value = String(code || '').trim();
        if (!value) return;
        input.value = '';
        const result = await Api.lookup(value);
        const box = root.querySelector('#sc-result');
        if (!result.ok) { box.innerHTML = emptyState('circle-help', Lang.format('assetScanUnknown', { code: value.slice(0, 80) })); icons(); return; }
        const full = await Api.device(result.data.device.id);
        if (!full.ok) return fail(full);
        const device = full.data.device;
        const index = recent.findIndex(item => item.id === device.id);
        if (index >= 0) recent.splice(index, 1);
        recent.unshift({ id: device.id, inventory_number: device.inventory_number, name: device.name });
        recent.splice(8);
        renderResult(box, device, () => find(device.id));
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); find(input.value); } };
    root.querySelector('#sc-go').onclick = () => find(input.value);
    const cameraButton = root.querySelector('#sc-camera');
    cameraButton.onclick = async () => {
        if (stopCamera) { leaveScanner(); cameraButton.querySelector('span').textContent = Lang.t('assetStartCamera'); return; }
        stopCamera = await startCamera(root.querySelector('#sc-video'), find);
        if (stopCamera) cameraButton.querySelector('span').textContent = Lang.t('assetStopCamera');
    };
    icons();
    input.focus();
}

// Ergebnis mit Schnellaktionen; jede Aktion prueft der Server erneut.
function renderResult(box, device, refresh) {
    const status = statusOf(device.status);
    box.innerHTML = `
        <p class="asset-kicker"><span class="asset-mono">${esc(device.inventory_number)}</span></p>
        <h2 class="asset-result-title"><a href="#device/${esc(device.id)}">${esc(device.name)}</a></h2>
        <div class="asset-head-meta">${statusBadge(device.status)}${device.archived_at ? `<span class="asset-tag is-muted">${esc(Lang.t('assetArchived'))}</span>` : ''}</div>
        <dl class="asset-dl">
            <dt>${esc(Lang.t('assignedPerson'))}</dt><dd>${esc(userName(device.assigned_user_id) || '–')}</dd>
            <dt>${esc(Lang.t('location'))}</dt><dd>${esc(locationText(device) || '–')}</dd>
            ${device.serial_number ? `<dt>${esc(Lang.t('serialNumber'))}</dt><dd>${esc(device.serial_number)}</dd>` : ''}
        </dl>
        <div class="asset-actions">
            <a class="btn-secondary btn-sm" href="#device/${esc(device.id)}">${Icon('external-link', 14)}<span>${esc(Lang.t('assetOpen'))}</span></a>
            ${A.can.edit ? `<button type="button" class="btn-secondary btn-sm" data-act="assign">${Icon('user-check', 14)}<span>${esc(Lang.t('assetAssign'))}</span></button>
                <button type="button" class="btn-secondary btn-sm" data-act="move">${Icon('map-pin', 14)}<span>${esc(Lang.t('assetMove'))}</span></button>
                <button type="button" class="btn-secondary btn-sm" data-act="status">${Icon('refresh-cw', 14)}<span>${esc(Lang.t('assetChangeStatus'))}</span></button>` : ''}
            <button type="button" class="btn-secondary btn-sm" data-act="defect">${Icon('triangle-alert', 14)}<span>${esc(Lang.t('assetReportDefect'))}</span></button>
            ${A.can.audits ? `<button type="button" class="btn-secondary btn-sm" data-act="audit">${Icon('clipboard-check', 14)}<span>${esc(Lang.t('assetRecordInAudit'))}</span></button>` : ''}
            ${A.can.maintenance ? `<button type="button" class="btn-secondary btn-sm" data-act="maintenance">${Icon('wrench', 14)}<span>${esc(Lang.t('assetRecordMaintenance'))}</span></button>` : ''}
            <button type="button" class="btn-secondary btn-sm" data-act="label">${Icon('tag', 14)}<span>${esc(Lang.t('assetPrintLabel'))}</span></button>
        </div>
        <div id="sc-action"></div>`;
    const panel = box.querySelector('#sc-action');
    const save = async patch => {
        const result = await Api.updateDevice(device.id, patch);
        if (!result.ok) return fail(result);
        UI.toast(Lang.t('assetSaved'));
        refresh();
    };
    const form = (inner, onSave) => {
        panel.innerHTML = `<div class="asset-quick">${inner}<button type="button" class="btn-primary btn-sm" data-save>${Icon('check', 14)}<span>${esc(Lang.t('save'))}</span></button></div>`;
        panel.querySelector('[data-save]').onclick = () => onSave(panel);
        icons();
    };
    const actions = {
        assign: () => form(`<select data-v="user" aria-label="${esc(Lang.t('assignedPerson'))}">${userOptions(device.assigned_user_id || '', Lang.t('assetUnassigned'))}</select>`, p => {
            const user = p.querySelector('[data-v="user"]').value || null;
            const patch = { assigned_user_id: user };
            // Zuweisen setzt "In Benutzung", wenn der bisherige Status keine Zuweisung erlaubt.
            if (user && status && !status.assignable) { const target = A.config.statuses.find(s => s.key === 'in_use') || A.config.statuses.find(s => s.assignable); if (target) patch.status = target.key; }
            save(patch);
        }),
        move: () => form(`<select data-v="location" aria-label="${esc(Lang.t('location'))}">${treeOptions(A.locations, device.location_id || '', { empty: Lang.t('none') })}</select>
            <input type="text" data-v="detail" maxlength="128" value="${esc(device.location_detail || '')}" placeholder="${esc(Lang.t('assetLocationDetail'))}">`, p => save({
            location_id: p.querySelector('[data-v="location"]').value || null, location_detail: p.querySelector('[data-v="detail"]').value.trim() || null })),
        status: () => form(`<select data-v="status" aria-label="${esc(Lang.t('status'))}">${A.config.statuses.map(s => `<option value="${esc(s.key)}"${s.key === device.status ? ' selected' : ''}>${esc(statusLabel(s.key))}</option>`).join('')}</select>`,
            p => save({ status: p.querySelector('[data-v="status"]').value })),
        defect: () => openDefectTicket(device, refresh),
        audit: async () => {
            const audits = await Api.audits();
            const open = audits.ok ? (audits.data.audits || []).filter(a => a.status === 'open') : [];
            if (!open.length) return UI.toast(Lang.t('assetNoOpenAudit'));
            form(`<select data-v="audit" aria-label="${esc(Lang.t('assetAudit'))}">${open.map(a => `<option value="${esc(a.id)}">${esc(a.title)}</option>`).join('')}</select>
                <select data-v="location" aria-label="${esc(Lang.t('assetFoundAt'))}">${treeOptions(A.locations, device.location_id || '', { empty: Lang.t('assetFoundAtUnchanged') })}</select>`, async p => {
                const result = await Api.scanAudit(p.querySelector('[data-v="audit"]').value, { code: device.id, location_id: p.querySelector('[data-v="location"]').value || null });
                if (!result.ok) return fail(result);
                UI.toast(Lang.t(`assetAuditResult_${result.data.result}`));
                panel.innerHTML = '';
            });
        },
        maintenance: () => openRecordEditor(device, null, refresh),
        label: () => openLabelPrint({ target: 'device', ids: [device.id] })
    };
    box.querySelectorAll('[data-act]').forEach(btn => btn.onclick = () => actions[btn.dataset.act]());
    icons();
}
