/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ausgabe fuer Etikettendrucker. Thermodrucker bekommen das Etikett als 1-Bit-Grafik in ihrer Aufloesung -- exakt
// wie die Vorschau, mit allen Schriften, Umlauten, Bildern und QR-Codes, unabhaengig von den Schriften im Drucker:
//   ZPL  (Zebra und kompatible)              ^GFA, 1 = schwarz
//   EPL2 (aeltere Zebra/Eltron)              GW,   0 = schwarz
//   TSPL (TSC, Xprinter, Munbyn, Rollo u. a.) BITMAP, 0 = schwarz
// Die Daten lassen sich herunterladen oder ueber den Server an einen Netzwerkdrucker (Port 9100) schicken.
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { confirmAction, dialog, esc, fail, icons } from './core.js';

export const RASTER_OUTPUTS = ['zpl-raster', 'epl', 'tspl'];
export const LANGUAGE_OF = { zpl: 'zpl', 'zpl-raster': 'zpl', epl: 'epl', tspl: 'tspl' };
export const FILE_EXTENSION = { zpl: 'zpl', epl: 'epl', tspl: 'prn' };
// Bogenformate fuer den Druck mehrerer Etiketten auf einem Blatt (mm).
export const SHEET_FORMATS = { A4: [210, 297], A5: [148, 210], A3: [297, 420], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };

const encoder = new TextEncoder();
const json = { 'content-type': 'application/json' };

// Etikett (SVG in mm) -> 1-Bit-Raster in Druckerpunkten. rotate: um 90 Grad gedreht (Etikett laeuft quer ein).
export async function rasterize(svg, widthMm, heightMm, dpi, rotate = false) {
    const dots = mm => Math.max(1, Math.round(mm / 25.4 * dpi));
    const w = dots(widthMm); const h = dots(heightMm);
    const width = rotate ? h : w; const height = rotate ? w : h;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
        if (rotate) { ctx.translate(width, 0); ctx.rotate(Math.PI / 2); }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        const rowBytes = Math.ceil(width / 8);
        const bits = new Uint8Array(rowBytes * height);
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                const i = (y * width + x) * 4;
                const lum = pixels[i] * 0.3 + pixels[i + 1] * 0.59 + pixels[i + 2] * 0.11;
                if (pixels[i + 3] > 127 && lum < 128) bits[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
            }
        }
        return { width, height, rowBytes, bits };
    } finally {
        URL.revokeObjectURL(url);
    }
}

const concat = parts => {
    const chunks = parts.map(part => (typeof part === 'string' ? encoder.encode(part) : part));
    const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
};
const inverted = bits => bits.map(byte => ~byte & 0xff);
const hexOf = bits => Array.from(bits, byte => byte.toString(16).toUpperCase().padStart(2, '0')).join('');

// Druckdaten fuer eine Liste von Rastern (ein Raster je Etikett). gapMm: Luecke zwischen den Etiketten.
export function rasterDocument(language, rasters, { dpi = 203, gapMm = 2 } = {}) {
    const mm = value => Math.round(value / dpi * 25.4 * 10) / 10;
    const gapDots = Math.round(gapMm / 25.4 * dpi);
    if (language === 'zpl') return concat(rasters.map(r => {
        const total = r.rowBytes * r.height;
        return `^XA^PW${r.width}^LL${r.height}^LH0,0^FO0,0^GFA,${total},${total},${r.rowBytes},${hexOf(r.bits)}^FS^XZ\n`;
    }));
    if (language === 'epl') return concat(rasters.flatMap(r => [
        `\nN\nq${r.width}\nQ${r.height},${gapDots}\nGW0,0,${r.rowBytes},${r.height},`, inverted(r.bits), '\nP1\n']));
    if (language === 'tspl') return concat(rasters.flatMap(r => [
        `SIZE ${mm(r.width)} mm,${mm(r.height)} mm\r\nGAP ${gapMm} mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nBITMAP 0,0,${r.rowBytes},${r.height},0,`,
        inverted(r.bits), '\r\nPRINT 1,1\r\n']));
    throw new Error('unknown_language');
}

const toBase64 = bytes => {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
};

// --- Netzwerkdrucker -----------------------------------------------------------------------------------------
export const Printers = {
    list: async () => {
        const result = await Store.apiResult(fetch('/api/v2/label-printers', { credentials: 'same-origin', cache: 'no-store' }));
        return result.ok ? result.data.printers || [] : [];
    },
    save: (id, printer) => Store.apiResult(fetch(id ? `/api/v2/label-printers/${encodeURIComponent(id)}` : '/api/v2/label-printers',
        { method: id ? 'PATCH' : 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify(printer) })),
    remove: id => Store.apiResult(fetch(`/api/v2/label-printers/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' })),
    send: (id, bytes) => Store.apiResult(fetch(`/api/v2/label-printers/${encodeURIComponent(id)}/print`,
        { method: 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify({ data: toBase64(bytes) }) }))
};

// Verwaltung der Netzwerkdrucker (nur Superadmins; der Server prueft das ebenfalls).
// Fest hinterlegte USB-Etikettendrucker. Sie sprechen kein ZPL/EPL/TSPL und haengen nicht im Netzwerk; gedruckt wird
// als Druckprofil ueber den Druckdialog des Browsers mit dem Herstellertreiber (Etikettengroesse im Treiber waehlen).
export const BUILTIN_PROFILES = [
    { name: 'Brother QL-800 (USB)', layout: 'single', output: 'print', dpi: 300, rotate: false }
];

export async function openPrinterAdmin(onChange = () => {}) {
    const modal = dialog({ id: 'asset-printers', icon: 'printer', size: 'md', title: Lang.t('assetLabelPrinters'), body: '<div id="lp-body"></div>' });
    const body = modal.querySelector('#lp-body');
    const render = async () => {
        const printers = await Printers.list();
        body.innerHTML = `<p class="hint">${esc(Lang.t('assetLabelPrintersHint'))}</p>
            <div class="cat-settings-list">${printers.length ? printers.map(p => `
                <div class="cat-row" data-id="${esc(p.id)}"><span class="cat-row-icon">${Icon('printer', 18)}</span>
                    <div class="cat-row-main"><strong>${esc(p.name)}</strong><span class="cat-row-meta"><span>${esc(p.language.toUpperCase())} · ${esc(p.dpi)} dpi · ${esc(p.host)}:${esc(p.port)}</span></span></div>
                    <div class="cat-row-actions"><button type="button" class="btn-ghost btn-icon btn-sm" data-edit title="${esc(Lang.t('edit'))}" aria-label="${esc(Lang.t('edit'))}">${Icon('pencil', 15)}</button>
                        <button type="button" class="btn-ghost btn-icon btn-sm btn-danger" data-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 15)}</button></div></div>`).join('')
            : ''}${BUILTIN_PROFILES.map(p => `
                <div class="cat-row is-builtin"><span class="cat-row-icon">${Icon('usb', 18)}</span>
                    <div class="cat-row-main"><strong>${esc(p.name)}</strong><span class="cat-row-meta"><span>${esc(Lang.format('assetBuiltinPrinterMeta', { dpi: p.dpi }))}</span></span></div>
                    <span class="badge">${esc(Lang.t('assetBuiltinPrinterBadge'))}</span></div>`).join('')}</div>
            <p class="hint">${esc(Lang.t('assetBuiltinPrinterHint'))}</p>
            <h3 class="asset-card-title" id="lp-form-title">${esc(Lang.t('assetAddLabelPrinter'))}</h3>
            <div class="form-grid">
                <div class="field"><label for="lp-name">${esc(Lang.t('name'))}</label><input type="text" id="lp-name" maxlength="64"></div>
                <div class="field"><label for="lp-language">${esc(Lang.t('assetPrinterLanguage'))}</label><select id="lp-language">
                    <option value="zpl">ZPL (Zebra)</option><option value="epl">EPL2 (Zebra/Eltron)</option><option value="tspl">TSPL (TSC, Xprinter, Munbyn, Rollo)</option></select></div>
                <div class="field"><label for="lp-dpi">${esc(Lang.t('assetPrinterDpi'))}</label><select id="lp-dpi">${[152, 203, 300, 600].map(d => `<option value="${d}"${d === 203 ? ' selected' : ''}>${d} dpi</option>`).join('')}</select></div>
                <div class="field"><label for="lp-host">${esc(Lang.t('assetPrinterHost'))}</label><input type="text" id="lp-host" maxlength="253" placeholder="192.0.2.10" autocomplete="off" spellcheck="false"></div>
                <div class="field"><label for="lp-port">${esc(Lang.t('assetPrinterPort'))}</label><input type="number" id="lp-port" min="9100" max="9109" value="9100"></div>
            </div>
            <div class="modal-footer modal-footer-visible"><button type="button" class="btn-secondary" id="lp-cancel" hidden>${esc(Lang.t('cancel'))}</button>
                <button type="button" class="btn-primary" id="lp-save">${Icon('save', 15)}<span>${esc(Lang.t('save'))}</span></button></div>`;
        let editing = null;
        const fillForm = p => {
            editing = p?.id || null;
            body.querySelector('#lp-name').value = p?.name || ''; body.querySelector('#lp-language').value = p?.language || 'zpl';
            body.querySelector('#lp-dpi').value = String(p?.dpi || 203); body.querySelector('#lp-host').value = p?.host || '';
            body.querySelector('#lp-port').value = String(p?.port || 9100);
            body.querySelector('#lp-form-title').textContent = Lang.t(p ? 'assetEditLabelPrinter' : 'assetAddLabelPrinter');
            body.querySelector('#lp-cancel').hidden = !p;
        };
        body.querySelectorAll('.cat-row').forEach(row => {
            const printer = printers.find(p => p.id === row.dataset.id);
            row.querySelector('[data-edit]').onclick = () => fillForm(printer);
            row.querySelector('[data-delete]').onclick = () => confirmAction(Lang.format('assetDeleteLabelPrinter', { name: printer.name }), async () => {
                const result = await Printers.remove(printer.id);
                if (!result.ok) return fail(result);
                await render(); onChange();
            });
        });
        body.querySelector('#lp-cancel').onclick = () => fillForm(null);
        body.querySelector('#lp-save').onclick = async () => {
            const printer = { name: body.querySelector('#lp-name').value.trim(), language: body.querySelector('#lp-language').value,
                dpi: Number(body.querySelector('#lp-dpi').value), host: body.querySelector('#lp-host').value.trim(), port: Number(body.querySelector('#lp-port').value) };
            if (!printer.name || !printer.host) return UI.toast(Lang.t('assetLabelPrinterMissing'));
            const result = await Printers.save(editing, printer);
            if (!result.ok) return UI.toast(Lang.t(result.error === 'invalid_printer' ? 'assetLabelPrinterInvalid' : 'requestFailed'));
            UI.toast(Lang.t('assetLabelPrinterSaved'));
            await render(); onChange();
        };
        icons();
    };
    await render();
}
