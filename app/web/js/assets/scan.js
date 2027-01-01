/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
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
export function leaveScanner() { stopCamera?.(); stopCamera = null; scanHandler = null; }
// Kamera geht in jedem Browser mit Kamerazugriff (HTTPS): mit dem BarcodeDetector des Browsers, wo es ihn gibt,
// sonst mit jsQR (selbst ausgeliefert, /vendor/jsqr.js) -- z. B. Safari auf iPhone/iPad, Firefox, Chrome unter Windows.
export const cameraSupported = () => !!navigator.mediaDevices?.getUserMedia;

let jsQrLoading = null;
function loadJsQr() {
    if (window.jsQR) return Promise.resolve(window.jsQR);
    jsQrLoading ||= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/vendor/jsqr.js';
        script.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error('jsqr')));
        script.onerror = () => { jsQrLoading = null; reject(new Error('jsqr')); };
        document.head.appendChild(script);
    });
    return jsQrLoading;
}

async function createDecoder(video) {
    if (window.BarcodeDetector) {
        try {
            const supported = await window.BarcodeDetector.getSupportedFormats();
            const formats = ['qr_code', 'code_128', 'data_matrix', 'ean_13', 'code_39'].filter(format => supported.includes(format));
            if (formats.includes('qr_code')) {
                const detector = new window.BarcodeDetector({ formats });
                return async () => (await detector.detect(video))[0]?.rawValue || null;
            }
        } catch { /* Ersatz unten */ }
    }
    const jsQR = await loadJsQr();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return async () => {
        const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
        if (!canvas.width || !canvas.height) return null;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        return jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data || null;
    };
}

// Kamera starten; onCode erhaelt jeden neu erkannten Code (gleiche Codes hoechstens alle 2,5 s).
export async function startCamera(box, onCode) {
    if (!cameraSupported()) { UI.toast(Lang.t('assetCameraUnsupported')); return null; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
    catch { UI.toast(Lang.t('assetCameraDenied')); return null; }
    const video = document.createElement('video');
    video.setAttribute('playsinline', ''); video.muted = true; video.srcObject = stream; video.className = 'asset-video';
    let decode;
    try { decode = await createDecoder(video); }
    catch { stream.getTracks().forEach(track => track.stop()); UI.toast(Lang.t('assetCameraUnsupported')); return null; }
    box.replaceChildren(video);
    box.hidden = false;
    await video.play().catch(() => {});
    let running = true; let last = ''; let lastAt = 0;
    const loop = async () => {
        if (!running) return;
        if (video.readyState >= 2) {
            try {
                const value = await decode();
                if (value && (value !== last || Date.now() - lastAt > 2500)) { last = value; lastAt = Date.now(); navigator.vibrate?.(60); onCode(value); }
            } catch { /* naechstes Bild */ }
        }
        setTimeout(() => requestAnimationFrame(loop), 180);
    };
    loop();
    return () => { running = false; stream.getTracks().forEach(track => track.stop()); box.replaceChildren(); box.hidden = true; };
}

// --- Handscanner -------------------------------------------------------------------------------------------
// Handscanner arbeiten wie eine Tastatur, tippen aber viel schneller als ein Mensch und schliessen mit Enter (oder
// Tab) ab. Steht der Cursor in keinem Eingabefeld, faengt das Inventar solche Eingaben ab und oeffnet den Treffer
// -- man muss vorher nichts anklicken. In Eingabefeldern landet der Code wie gewohnt im Feld.
let scanHandler = null;
let pendingCode = null;
// Seiten mit eigener Scanlogik (Scannen, Inventur) melden sich hier an; sonst fuehrt ein Scan zur Scanseite.
export function setScanHandler(handler) { scanHandler = handler; }
export function isScannerBurst(times) {
    if (times.length < 4) return false;
    const gaps = times.slice(1).map((time, i) => time - times[i]);
    return gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length <= 35 && Math.max(...gaps) <= 100;
}
export function bindHandScanner() {
    let chars = []; let times = [];
    const editable = target => !!target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
    document.addEventListener('keydown', event => {
        if (editable(event.target) || event.ctrlKey || event.metaKey || event.altKey) { chars = []; times = []; return; }
        const now = performance.now();
        if (event.key === 'Enter' || event.key === 'Tab') {
            const code = chars.join('');
            const burst = isScannerBurst([...times, now]);
            chars = []; times = [];
            if (!burst || code.length < 3) return;
            event.preventDefault();
            if (scanHandler) scanHandler(code);
            else { pendingCode = code; if (location.hash !== '#scan') location.hash = '#scan'; else window.dispatchEvent(new HashChangeEvent('hashchange')); }
            return;
        }
        if (event.key.length !== 1) return;
        if (times.length && now - times[times.length - 1] > 100) { chars = []; times = []; }
        chars.push(event.key); times.push(now);
    }, true);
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
    setScanHandler(code => find(code));
    if (pendingCode) { const code = pendingCode; pendingCode = null; find(code); }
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
