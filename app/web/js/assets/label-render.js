/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Etiketten: Darstellung einer Vorlage als SVG in Millimetern (Vorschau, Druck und PDF ueber den Druckdialog des
// Browsers), Code 128, QR-Codes vom Server, ZPL fuer Thermodrucker, A4-Bogen und Druckprofile.
import { Utils } from '../utils.js';
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { BUILTIN_PROFILES, LANGUAGE_OF, FILE_EXTENSION, Printers, RASTER_OUTPUTS, SHEET_FORMATS, openPrinterAdmin, rasterDocument, rasterize } from './label-output.js';
import { A, Api, categoryName, conditionLabel, dialog, download, esc, fail, fileStamp, fmtDay, icons, label, pathOf, statusLabel,
    todayIso, userName } from './core.js';

export const LABEL_KINDS = ['asset', 'inspection', 'location', 'storage', 'shipping'];
export const FONTS = ['Arial', 'Helvetica', 'Verdana', 'Tahoma', 'Courier New', 'Georgia', 'Times New Roman'];
const PT = 0.3528; // 1 pt in mm
const PROFILE_KEY = 'asset-print-profiles';

// --- Platzhalter -------------------------------------------------------------------------------------------
export const PLACEHOLDERS = {
    asset: ['asset.inventory_id', 'asset.name', 'asset.serial_number', 'asset.manufacturer', 'asset.model', 'asset.category', 'asset.status',
        'asset.condition', 'asset.location', 'asset.room', 'asset.assigned_to', 'asset.org_unit', 'asset.cost_center', 'asset.supplier',
        'asset.purchase_date', 'asset.warranty_until', 'asset.url', 'asset.id'],
    inspection: ['inspection.last_done', 'inspection.next_due', 'inspection.title'],
    location: ['location.name', 'location.path', 'location.code', 'location.kind', 'location.url'],
    general: ['company.name', 'date.today']
};

export function deviceData(device, extra = {}) {
    const data = {
        'asset.id': device.id, 'asset.inventory_id': device.inventory_number, 'asset.inventory_number': device.inventory_number,
        'asset.name': device.name, 'asset.serial_number': device.serial_number || '', 'asset.manufacturer': device.manufacturer || '',
        'asset.model': device.model || '', 'asset.category': categoryName(device.category_id), 'asset.status': statusLabel(device.status),
        'asset.condition': conditionLabel(device.asset_condition), 'asset.location': device.location_id ? pathOf(A.locations, device.location_id) : '',
        'asset.room': device.location_detail || '', 'asset.assigned_to': device.assigned_user_id ? userName(device.assigned_user_id) : '',
        'asset.org_unit': device.org_unit_id ? pathOf(A.orgUnits, device.org_unit_id) : '', 'asset.cost_center': device.cost_center || '',
        'asset.supplier': device.supplier || '', 'asset.purchase_date': fmtDay(device.purchase_date), 'asset.warranty_until': fmtDay(device.warranty_until),
        'asset.url': `${A.publicOrigin || location.origin}/a/${device.id}`, 'date.today': fmtDay(todayIso()), ...extra
    };
    Object.entries(device.custom || {}).forEach(([key, value]) => { data[`asset.custom.${key}`] = Array.isArray(value) ? value.join(', ') : value === true ? '✓' : value === false ? '' : String(value ?? ''); });
    return data;
}
export function locationData(place, extra = {}) {
    return { 'location.name': place.name, 'location.path': pathOf(A.locations, place.id), 'location.code': place.code || '',
        'location.kind': label('assetLocationKind_', place.kind), 'location.url': place.code || place.id, 'date.today': fmtDay(todayIso()), ...extra };
}
export function sampleData() {
    // Beispielwerte mit Jahreszahl richten sich nach dem laufenden Jahr, damit die Vorschau nicht veraltet.
    const year = new Date().getFullYear();
    return { 'asset.id': '00000000-0000-4000-8000-000000000000', 'asset.inventory_id': `${A.config.inventoryPrefix || 'IT-'}${'42'.padStart(A.config.numberPadding || 6, '0')}`,
        'asset.name': 'Notebook 14"', 'asset.serial_number': 'SN4711ABC', 'asset.manufacturer': 'Lenovo', 'asset.model': 'ThinkPad T14',
        'asset.category': 'Notebook', 'asset.status': statusLabel('in_use'), 'asset.condition': conditionLabel('good'), 'asset.location': 'Zentrale › Gebäude A › 2. OG',
        'asset.room': 'Raum 204', 'asset.assigned_to': 'Max Muster', 'asset.org_unit': 'IT', 'asset.cost_center': '4711', 'asset.supplier': 'Muster GmbH',
        'asset.purchase_date': fmtDay(`${year}-03-01`), 'asset.warranty_until': fmtDay(`${year + 3}-03-01`), 'asset.url': `${A.publicOrigin || location.origin}/a/00000000-0000-4000-8000-000000000000`,
        'inspection.last_done': fmtDay(todayIso()), 'inspection.next_due': fmtDay(`${year + 1}-12-01`), 'inspection.title': 'DGUV V3',
        'location.name': 'Raum 204', 'location.path': 'Zentrale › Gebäude A › Raum 204', 'location.code': 'A-204', 'location.kind': label('assetLocationKind_', 'room'),
        'location.url': 'A-204', 'company.name': 'Muster GmbH', 'date.today': fmtDay(todayIso()) };
}
export const fill = (text, data) => String(text ?? '').replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_m, key) => String(data[key] ?? ''));

// --- Code 128 ----------------------------------------------------------------------------------------------
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 '
    + '223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 '
    + '132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 '
    + '331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 '
    + '241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 '
    + '131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ');
// Breiten der Striche und Luecken (in Modulen), mit Ruhezone. Reine Ziffernfolgen gerader Laenge als Code C, sonst Code B.
export function code128(text) {
    const value = String(text ?? '').replace(/[^\x20-\x7e]/g, '?');
    if (!value) return null;
    const codes = [];
    if (/^\d+$/.test(value) && value.length % 2 === 0 && value.length >= 4) {
        codes.push(105);
        for (let i = 0; i < value.length; i += 2) codes.push(Number(value.slice(i, i + 2)));
    } else {
        codes.push(104);
        for (const char of value) codes.push(char.charCodeAt(0) - 32);
    }
    const check = codes.reduce((sum, code, index) => sum + code * (index === 0 ? 1 : index), 0) % 103;
    codes.push(check, 106);
    return codes.map(code => C128[code]).join('').split('').map(Number);
}

// --- QR-Codes (Matrix vom Server, zwischengespeichert) ----------------------------------------------------
const qrCache = new Map();
export async function loadQr(texts, ecc = 'M') {
    const missing = [...new Set(texts.filter(text => text && !qrCache.has(`${ecc}|${text}`)))];
    for (let i = 0; i < missing.length; i += 400) {
        const part = missing.slice(i, i + 400);
        const result = await Api.qr(part, ecc);
        if (!result.ok) { fail(result); return false; }
        part.forEach((text, index) => qrCache.set(`${ecc}|${text}`, result.data.codes[index]));
    }
    return true;
}
const qrOf = (text, ecc = 'M') => qrCache.get(`${ecc}|${text}`) || null;
// Alle QR-Inhalte einer Vorlage fuer eine Datenmenge vorab laden.
export async function prepareQr(design, dataList) {
    const byEcc = new Map();
    for (const element of design.elements.filter(el => el.type === 'qr' && !el.hidden)) {
        const ecc = element.ecc || 'M';
        dataList.forEach(data => byEcc.set(ecc, [...(byEcc.get(ecc) || []), fill(element.content, data)]));
    }
    let ok = true;
    for (const [ecc, texts] of byEcc) ok = (await loadQr(texts, ecc)) !== false && ok;
    // Jeder QR-Inhalt muss als Code vorliegen -- ein Etikett mit Platzhalter statt Code wird nie gedruckt.
    return ok && [...byEcc].every(([ecc, texts]) => texts.every(text => !text || qrOf(text, ecc)));
}
// Freie Ruhezone um den QR-Code in Modulen (QR-Norm: 4). Ohne sie erkennen viele Scanner den Code neben Text oder
// am Etikettenrand nicht.
export const QR_QUIET = 4;

// --- Darstellung als SVG -----------------------------------------------------------------------------------
let measureCtx = null;
function measure(text, element) {
    measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
    measureCtx.font = `${element.italic ? 'italic ' : ''}${element.fontWeight || 400} 100px "${element.fontFamily || 'Arial'}"`;
    return measureCtx.measureText(text).width / 100 * (element.fontSize || 10) * PT;
}
// Zeilenumbruch nach Breite (in mm); harte Umbrueche bleiben erhalten.
export function wrapLines(text, element) {
    const lines = [];
    for (const paragraph of String(text).split('\n')) {
        if (!element.wrap) { lines.push(paragraph); continue; }
        let line = '';
        for (const word of paragraph.split(/\s+/)) {
            const next = line ? `${line} ${word}` : word;
            if (line && measure(next, element) > element.w) { lines.push(line); line = word; } else line = next;
        }
        lines.push(line);
    }
    return lines;
}
const num = value => Math.round(Number(value || 0) * 1000) / 1000;
const color = (value, fallback = '#000000') => (/^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? value : fallback);

function elementSvg(element, data, { editing = false } = {}) {
    const { x, y, w, h } = element;
    const cx = num(x + w / 2); const cy = num(y + h / 2);
    const transform = element.rotation ? ` transform="rotate(${num(element.rotation)} ${cx} ${cy})"` : '';
    const attrs = `data-id="${esc(element.id)}"${transform}`;
    switch (element.type) {
        case 'text': {
            const size = (element.fontSize || 10) * PT;
            const lineHeight = size * (element.lineHeight || 1.2);
            const content = fill(element.text, data) || (editing ? element.text : '');
            const lines = wrapLines(content, element);
            const anchor = element.align === 'center' ? 'middle' : element.align === 'right' ? 'end' : 'start';
            const tx = element.align === 'center' ? x + w / 2 : element.align === 'right' ? x + w : x;
            const total = lines.length * lineHeight;
            const top = element.valign === 'middle' ? y + (h - total) / 2 : element.valign === 'bottom' ? y + h - total : y;
            return `<g ${attrs}><text font-family="${esc(element.fontFamily || 'Arial')}" font-size="${num(size)}" font-weight="${esc(element.fontWeight || 400)}"${element.italic ? ' font-style="italic"' : ''}${element.underline ? ' text-decoration="underline"' : ''}
                fill="${esc(color(element.color))}" text-anchor="${anchor}">${lines.map((line, i) => `<tspan x="${num(tx)}" y="${num(top + i * lineHeight + size * 0.8)}">${esc(line)}</tspan>`).join('')}</text>
                ${editing ? `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="transparent"/>` : ''}</g>`;
        }
        case 'qr': {
            const code = qrOf(fill(element.content, data), element.ecc || 'M');
            const size = Math.min(w, h);
            if (!code) return `<g ${attrs}><rect x="${num(x)}" y="${num(y)}" width="${num(size)}" height="${num(size)}" fill="#eeeeee" stroke="#999999" stroke-width="0.2"/></g>`;
            const cell = size / (code.size + QR_QUIET * 2);
            const ox = x + QR_QUIET * cell; const oy = y + QR_QUIET * cell;
            let path = '';
            for (let r = 0; r < code.size; r += 1) for (let c = 0; c < code.size; c += 1) {
                if (code.bits[r * code.size + c] === '1') path += `M${num(ox + c * cell)} ${num(oy + r * cell)}h${num(cell)}v${num(cell)}h${num(-cell)}z`;
            }
            return `<g ${attrs}>${element.background !== false ? `<rect x="${num(x)}" y="${num(y)}" width="${num(size)}" height="${num(size)}" fill="#ffffff"/>` : ''}<path d="${path}" fill="${esc(color(element.color))}" shape-rendering="crispEdges"/></g>`;
        }
        case 'barcode': {
            const value = fill(element.content, data);
            const bars = code128(value);
            const textSize = element.showText === false ? 0 : Math.min(h * 0.28, 3);
            if (!bars) return `<g ${attrs}><rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="#eeeeee"/></g>`;
            const quiet = 6;
            const modules = bars.reduce((sum, width) => sum + width, 0) + quiet * 2;
            const unit = w / modules;
            let cursor = x + quiet * unit; let path = '';
            bars.forEach((width, index) => { if (index % 2 === 0) path += `M${num(cursor)} ${num(y)}h${num(width * unit)}v${num(h - textSize)}h${num(-width * unit)}z`; cursor += width * unit; });
            return `<g ${attrs}><rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="#ffffff"/><path d="${path}" fill="${esc(color(element.color))}" shape-rendering="crispEdges"/>
                ${textSize ? `<text x="${num(x + w / 2)}" y="${num(y + h - textSize * 0.15)}" font-family="Arial" font-size="${num(textSize)}" text-anchor="middle" fill="${esc(color(element.color))}">${esc(value)}</text>` : ''}</g>`;
        }
        case 'image':
            return /^data:image\/(png|jpeg|gif|svg\+xml|webp);base64,/i.test(element.src || '')
                ? `<g ${attrs}><image href="${esc(element.src)}" x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" preserveAspectRatio="${element.fit === 'fill' ? 'none' : 'xMidYMid meet'}"/></g>`
                : `<g ${attrs}><rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="#f2f2f2" stroke="#bbbbbb" stroke-width="0.2" stroke-dasharray="1 1"/></g>`;
        case 'rect':
            return `<g ${attrs}><rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="${num(element.radius || 0)}" fill="${element.fill ? esc(color(element.fill)) : 'none'}" stroke="${element.stroke ? esc(color(element.stroke)) : 'none'}" stroke-width="${num(element.strokeWidth ?? 0.3)}"/>${editing ? `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="transparent"/>` : ''}</g>`;
        case 'ellipse':
            return `<g ${attrs}><ellipse cx="${cx}" cy="${cy}" rx="${num(w / 2)}" ry="${num(h / 2)}" fill="${element.fill ? esc(color(element.fill)) : 'none'}" stroke="${element.stroke ? esc(color(element.stroke)) : 'none'}" stroke-width="${num(element.strokeWidth ?? 0.3)}"/>${editing ? `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="transparent"/>` : ''}</g>`;
        case 'line':
            return `<g ${attrs}><line x1="${num(x)}" y1="${num(y)}" x2="${num(x + w)}" y2="${num(y + h)}" stroke="${esc(color(element.stroke))}" stroke-width="${num(element.strokeWidth ?? 0.3)}" stroke-linecap="square"/>${editing ? `<line x1="${num(x)}" y1="${num(y)}" x2="${num(x + w)}" y2="${num(y + h)}" stroke="transparent" stroke-width="3"/>` : ''}</g>`;
        default: return '';
    }
}

// Ganzes Etikett. width/height in mm, damit der Druck masshaltig ist.
export function labelSvg(design, data, { editing = false, className = '' } = {}) {
    const w = num(design.width); const h = num(design.height);
    return `<svg xmlns="http://www.w3.org/2000/svg" class="${esc(className)}" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">
        <rect x="0" y="0" width="${w}" height="${h}" fill="${esc(color(design.background, '#ffffff'))}"/>
        ${design.elements.filter(element => !element.hidden).map(element => elementSvg(element, data, { editing })).join('')}</svg>`;
}

// --- Druck: Einzeletiketten oder A4-Bogen ------------------------------------------------------------------
// Jede Seite ist ein einziges SVG in Millimetern; die Seitengroesse kommt als Stylesheet vom Server
// (/api/v2/labels/page.css), weil die Inhaltsrichtlinie eingebettete Styles nicht zulaesst.
export function sheetPage(sheet) {
    if (sheet.format === 'custom') return [Math.min(1000, Math.max(20, Number(sheet.pageW) || 210)), Math.min(1000, Math.max(20, Number(sheet.pageH) || 297))];
    return SHEET_FORMATS[sheet.format] || SHEET_FORMATS.A4;
}
export function sheetGrid(design, sheet) {
    const [pageW, pageH] = sheetPage(sheet);
    const cols = Math.max(0, Math.floor((pageW - sheet.left - sheet.right + sheet.gapX) / (design.width + sheet.gapX)));
    const rows = Math.max(0, Math.floor((pageH - sheet.top - sheet.bottom + sheet.gapY) / (design.height + sheet.gapY)));
    return { cols, rows, perPage: cols * rows };
}
const nested = (design, data, x, y, outline) => {
    const w = num(design.width); const h = num(design.height);
    return `<svg x="${num(x)}" y="${num(y)}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" overflow="hidden">
        <rect x="0" y="0" width="${w}" height="${h}" fill="${esc(color(design.background, '#ffffff'))}"/>
        ${design.elements.filter(element => !element.hidden).map(element => elementSvg(element, data)).join('')}
        ${outline ? `<rect x="0.05" y="0.05" width="${num(w - 0.1)}" height="${num(h - 0.1)}" fill="none" stroke="#999999" stroke-width="0.1" stroke-dasharray="1 1"/>` : ''}</svg>`;
};
export function printDocument(design, dataList, profile) {
    let pages = '';
    let size = { w: design.width, h: design.height };
    if (profile.layout === 'sheet') {
        const s = profile.sheet;
        const { cols, perPage } = sheetGrid(design, s);
        if (!perPage) return null;
        const [pageW, pageH] = sheetPage(s);
        size = { w: pageW, h: pageH };
        const cells = [...Array(Math.min(perPage - 1, Math.max(0, (s.start || 1) - 1))).fill(null), ...dataList];
        for (let i = 0; i < cells.length; i += perPage) {
            const chunk = cells.slice(i, i + perPage).map((data, index) => (data ? nested(design, data,
                s.left + (index % cols) * (design.width + s.gapX), s.top + Math.floor(index / cols) * (design.height + s.gapY), profile.outlines) : '')).join('');
            pages += `<div class="label-page"><svg xmlns="http://www.w3.org/2000/svg" width="${num(pageW)}mm" height="${num(pageH)}mm" viewBox="0 0 ${num(pageW)} ${num(pageH)}">${chunk}</svg></div>`;
        }
    } else if (profile.rotate) {
        // Etikett laeuft quer durch den Drucker (z. B. DYMO, Brother QL): Seite hochkant, Inhalt um 90 Grad gedreht.
        size = { w: design.height, h: design.width };
        const W = num(design.height); const H = num(design.width);
        pages = dataList.map(data => `<div class="label-page"><svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">
            <g transform="translate(${W} 0) rotate(90)">${nested(design, data, 0, 0, false)}</g></svg></div>`).join('');
    } else {
        pages = dataList.map(data => `<div class="label-page">${labelSvg(design, data)}</div>`).join('');
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(Lang.t('assetLabels'))}</title>
        <link rel="stylesheet" href="/api/v2/labels/page.css?w=${num(size.w)}&h=${num(size.h)}"></head><body>${pages}</body></html>`;
}
// Druckt ueber ein unsichtbares iFrame (wie UI.printHTML, aber mit eigenem Seitenformat).
export function printLabelsHtml(html) {
    document.querySelector('#label-print-frame')?.remove();
    const frame = document.createElement('iframe');
    frame.id = 'label-print-frame';
    frame.className = 'print-frame';
    frame.title = Lang.t('assetLabels');
    document.body.appendChild(frame);
    frame.onload = () => { frame.contentWindow.focus(); frame.contentWindow.print(); };
    const doc = frame.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    UI.toast(Lang.t('printPreviewOpening'));
}

// --- ZPL (Thermodrucker) ------------------------------------------------------------------------------------
const zplText = text => String(text ?? '').replace(/[\^~\\_]/g, char => `_${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
    .replace(/[^\x20-\x7e\u00a0-\u00ff]/g, '?');
const zplRotation = degrees => ({ 90: 'R', 180: 'I', 270: 'B', '-90': 'B' })[String(Math.round(Number(degrees || 0)) % 360)] || 'N';

// Bild als ^GFA (1 Bit je Punkt); Schwelle 50 %.
async function zplImage(element, dots) {
    const width = Math.max(1, Math.round(dots(element.w))); const height = Math.max(1, Math.round(dots(element.h)));
    const image = new Image();
    image.src = element.src;
    await new Promise(resolve => { image.onload = resolve; image.onerror = resolve; });
    if (!image.naturalWidth) return '';
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
    const scale = element.fit === 'fill' ? null : Math.min(width / image.naturalWidth, height / image.naturalHeight);
    if (scale) ctx.drawImage(image, (width - image.naturalWidth * scale) / 2, (height - image.naturalHeight * scale) / 2, image.naturalWidth * scale, image.naturalHeight * scale);
    else ctx.drawImage(image, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const rowBytes = Math.ceil(width / 8);
    let hex = '';
    for (let yy = 0; yy < height; yy += 1) {
        for (let byte = 0; byte < rowBytes; byte += 1) {
            let value = 0;
            for (let bit = 0; bit < 8; bit += 1) {
                const xx = byte * 8 + bit;
                if (xx < width) { const i = (yy * width + xx) * 4; const lum = pixels[i] * 0.3 + pixels[i + 1] * 0.59 + pixels[i + 2] * 0.11; if (pixels[i + 3] > 127 && lum < 128) value |= 128 >> bit; }
            }
            hex += value.toString(16).toUpperCase().padStart(2, '0');
        }
    }
    return `^GFA,${rowBytes * height},${rowBytes * height},${rowBytes},${hex}`;
}

export async function zplDocument(design, dataList, dpi = 203) {
    const dots = mm => Math.round(mm / 25.4 * dpi);
    const images = new Map();
    for (const element of design.elements.filter(el => el.type === 'image' && !el.hidden && el.src)) images.set(element.id, await zplImage(element, dots));
    return dataList.map(data => {
        const parts = [`^XA^CI28^PW${dots(design.width)}^LL${dots(design.height)}^LH0,0`];
        for (const element of design.elements.filter(el => !el.hidden)) {
            const fo = `^FO${dots(element.x)},${dots(element.y)}`;
            if (element.type === 'text') {
                const size = Math.max(10, dots((element.fontSize || 10) * PT));
                const lines = wrapLines(fill(element.text, data), element);
                const just = element.align === 'center' ? 'C' : element.align === 'right' ? 'R' : 'L';
                parts.push(`${fo}^A0${zplRotation(element.rotation)},${size},${size}^FB${dots(element.w)},${Math.max(1, lines.length)},0,${just}^FH^FD${lines.map(zplText).join('\\&')}^FS`);
            } else if (element.type === 'qr') {
                const content = fill(element.content, data);
                const code = qrOf(content, element.ecc || 'M');
                const magnification = Math.max(1, Math.min(10, Math.floor(dots(Math.min(element.w, element.h)) / ((code?.size || 25) + QR_QUIET * 2))));
                parts.push(`^FO${dots(element.x) + QR_QUIET * magnification},${dots(element.y) + QR_QUIET * magnification}^BQN,2,${magnification}^FH^FD${element.ecc || 'M'}A,${zplText(content)}^FS`);
            } else if (element.type === 'barcode') {
                const content = fill(element.content, data);
                const bars = code128(content) || [];
                const modules = bars.reduce((sum, width) => sum + width, 0) + 12;
                const module = Math.max(1, Math.min(10, Math.floor(dots(element.w) / Math.max(1, modules))));
                const textSize = element.showText === false ? 0 : Math.min(element.h * 0.28, 3);
                parts.push(`^FO${dots(element.x) + module * 6},${dots(element.y)}^BY${module}^BC${zplRotation(element.rotation)},${Math.max(10, dots(element.h - textSize))},${element.showText === false ? 'N' : 'Y'},N,N^FH^FD${zplText(content)}^FS`);
            } else if (element.type === 'rect') {
                const thickness = element.fill ? Math.min(dots(element.w), dots(element.h)) : Math.max(1, dots(element.strokeWidth ?? 0.3));
                parts.push(`${fo}^GB${dots(element.w)},${dots(element.h)},${thickness},B,${Math.min(8, Math.round((element.radius || 0) / Math.max(1, Math.min(element.w, element.h)) * 16))}^FS`);
            } else if (element.type === 'ellipse') {
                const thickness = element.fill ? Math.min(dots(element.w), dots(element.h)) : Math.max(1, dots(element.strokeWidth ?? 0.3));
                parts.push(`${fo}^GE${dots(element.w)},${dots(element.h)},${thickness},B^FS`);
            } else if (element.type === 'line') {
                const thickness = Math.max(1, dots(element.strokeWidth ?? 0.3));
                if (Math.abs(element.h) < 0.01 || Math.abs(element.w) < 0.01) parts.push(`^FO${dots(Math.min(element.x, element.x + element.w))},${dots(Math.min(element.y, element.y + element.h))}^GB${Math.max(thickness, dots(Math.abs(element.w)))},${Math.max(thickness, dots(Math.abs(element.h)))},${thickness}^FS`);
                else parts.push(`^FO${dots(Math.min(element.x, element.x + element.w))},${dots(Math.min(element.y, element.y + element.h))}^GD${dots(Math.abs(element.w))},${dots(Math.abs(element.h))},${thickness},B,${(element.w > 0) === (element.h > 0) ? 'L' : 'R'}^FS`);
            } else if (element.type === 'image' && images.get(element.id)) {
                parts.push(`${fo}${images.get(element.id)}^FS`);
            }
        }
        parts.push('^XZ');
        return parts.join('\n');
    }).join('\n');
}

// --- Druckprofile (je Browser gespeichert) ---------------------------------------------------------------------
const DEFAULT_PROFILE = { name: '', layout: 'single', output: 'print', dpi: 203, copies: 1, outlines: false, rotate: false, destination: 'download',
    printerId: '', gapMm: 2, sheet: { format: 'A4', pageW: 210, pageH: 297, top: 10, bottom: 10, left: 8, right: 8, gapX: 2.5, gapY: 0, start: 1 } };
const builtinProfile = value => (/^b\d+$/.test(value || '') ? BUILTIN_PROFILES[Number(value.slice(1))] : null);
export function loadProfiles() {
    try { const list = JSON.parse(localStorage.getItem(PROFILE_KEY) || '[]'); return Array.isArray(list) ? list.slice(0, 30) : []; } catch { return []; }
}
const saveProfiles = list => { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(list.slice(0, 30))); } catch { /* Speicher ist optional. */ } };

// Datensaetze fuer eine Auswahl von Geraeten oder Standorten (Geraete in Paketen, damit die Adresse kurz bleibt).
async function loadTargets(target, ids) {
    if (target === 'location') return ids.map(id => A.locations.find(place => place.id === id)).filter(Boolean);
    const devices = [];
    for (let i = 0; i < ids.length; i += 250) {
        const result = await Api.devices({ ids: ids.slice(i, i + 250).join(','), archived: 'all', limit: 1000 });
        if (!result.ok) { fail(result); return []; }
        devices.push(...(result.data.devices || []));
    }
    const order = new Map(ids.map((id, index) => [id, index]));
    return devices.sort((a, b) => order.get(a.id) - order.get(b.id));
}
// Naechster Pruef- bzw. Wartungstermin je Geraet fuer Pruefetiketten (nur wenn die Vorlage ihn verwendet).
async function inspectionData(devices) {
    const map = new Map();
    for (const device of devices.slice(0, 300)) {
        const result = await Api.deviceMaintenance(device.id);
        const plans = result.ok ? (result.data.plans || []).filter(plan => plan.active) : [];
        const plan = plans.find(p => p.kind === 'inspection') || plans[0];
        map.set(device.id, plan ? { 'inspection.next_due': fmtDay(plan.next_due), 'inspection.last_done': fmtDay(plan.last_done), 'inspection.title': plan.title } : {});
    }
    return map;
}

// Druckdialog: Vorlage, Layout (einzeln/A4), Ausgabe (Drucken/PDF oder ZPL), Profil, Vorschau.
export async function openLabelPrint({ target = 'device', ids = [] } = {}) {
    if (!ids.length) return UI.toast(Lang.t('assetNothingSelected'));
    const [templatesResult, settings] = await Promise.all([Api.templates(), Store.getSettings()]);
    if (!templatesResult.ok) return fail(templatesResult);
    const templates = (templatesResult.data.templates || []).filter(t => !t.archived && t.design);
    const fitting = templates.filter(t => (target === 'location' ? ['location', 'storage'] : ['asset', 'inspection', 'storage', 'shipping']).includes(t.kind));
    if (!fitting.length) return UI.toast(Lang.t(A.can.labels ? 'assetNoTemplatesCreate' : 'assetNoTemplates'));
    const targets = await loadTargets(target, ids);
    if (!targets.length) return;
    const categoryTemplate = target === 'device' ? A.categories.find(c => c.id === targets[0].category_id)?.label_template_id : null;
    let template = fitting.find(t => t.id === categoryTemplate) || fitting.find(t => t.is_default && t.kind === (target === 'location' ? 'location' : 'asset')) || fitting[0];
    const profiles = loadProfiles();
    let profile = JSON.parse(JSON.stringify({ ...DEFAULT_PROFILE, ...(profiles[0] || {}) }));
    const company = settings.companyName || '';
    const modal = dialog({
        id: 'asset-print-dialog', icon: 'printer', size: 'lg', title: Lang.format('assetPrintTitle', { count: targets.length }),
        body: `<div class="asset-print">
            <div class="asset-print-options">
                <div class="field"><label for="pr-template">${esc(Lang.t('assetTemplate'))}</label><select id="pr-template">${fitting.map(t => `<option value="${esc(t.id)}"${t.id === template.id ? ' selected' : ''}>${esc(t.name)} (${esc(label('assetLabelKind_', t.kind))}, v${Utils.esc(t.version)})</option>`).join('')}</select></div>
                <div class="field"><label for="pr-profile">${esc(Lang.t('assetPrintProfile'))}</label><div class="asset-inline"><select id="pr-profile"><option value="">${esc(Lang.t('assetProfileDefault'))}</option>${profiles.map((p, i) => `<option value="${i}"${i === 0 ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}
                    <optgroup label="${esc(Lang.t('assetBuiltinPrinters'))}">${BUILTIN_PROFILES.map((p, i) => `<option value="b${i}">${esc(p.name)}</option>`).join('')}</optgroup></select>
                    <button type="button" class="btn-ghost btn-icon btn-sm" id="pr-profile-save" title="${esc(Lang.t('assetProfileSave'))}" aria-label="${esc(Lang.t('assetProfileSave'))}">${Icon('save', 14)}</button>
                    <button type="button" class="btn-ghost btn-icon btn-sm" id="pr-profile-delete" title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button></div></div>
                <div class="field"><label for="pr-output">${esc(Lang.t('assetOutput'))}</label><select id="pr-output">
                    <option value="print">${esc(Lang.t('assetOutputPrint'))}</option>
                    <option value="zpl-raster">${esc(Lang.t('assetOutputZplRaster'))}</option><option value="zpl">${esc(Lang.t('assetOutputZpl'))}</option>
                    <option value="epl">${esc(Lang.t('assetOutputEpl'))}</option><option value="tspl">${esc(Lang.t('assetOutputTspl'))}</option></select></div>
                <div class="field" id="pr-destination-field"><label for="pr-destination">${esc(Lang.t('assetPrintDestination'))}</label><div class="asset-inline"><select id="pr-destination"></select>
                    ${A.me?.role === 'superadmin' ? `<button type="button" class="btn-ghost btn-icon btn-sm" id="pr-printers" title="${esc(Lang.t('assetLabelPrinters'))}" aria-label="${esc(Lang.t('assetLabelPrinters'))}">${Icon('settings', 14)}</button>` : ''}</div></div>
                <div class="field" id="pr-dpi-field"><label for="pr-dpi">${esc(Lang.t('assetPrinterDpi'))}</label><select id="pr-dpi"><option value="152">152 dpi</option><option value="203">203 dpi</option><option value="300">300 dpi</option><option value="600">600 dpi</option></select></div>
                <div class="field" id="pr-gap-field"><label for="pr-gap">${esc(Lang.t('assetLabelGapMm'))}</label><input type="number" id="pr-gap" min="0" max="20" step="0.5"></div>
                <div class="field" id="pr-rotate-field"><label for="pr-rotate">${esc(Lang.t('assetPrintOrientation'))}</label><select id="pr-rotate">
                    <option value="0">${esc(Lang.t('assetOrientationNormal'))}</option><option value="1">${esc(Lang.t('assetOrientationRotated'))}</option></select></div>
                <div class="field" id="pr-layout-field"><label for="pr-layout">${esc(Lang.t('assetLayout'))}</label><select id="pr-layout">
                    <option value="single">${esc(Lang.t('assetLayoutSingle'))}</option><option value="sheet">${esc(Lang.t('assetLayoutSheet'))}</option></select></div>
                <div class="field"><label for="pr-copies">${esc(Lang.t('assetCopies'))}</label><input type="number" id="pr-copies" min="1" max="50" step="1"></div>
                <fieldset class="asset-sheet" id="pr-sheet"><legend>${esc(Lang.t('assetSheetSettings'))}</legend>
                    <div class="form-grid"><div class="field"><label for="pr-format">${esc(Lang.t('assetSheetFormat'))}</label><select id="pr-format" data-sheet-text="format">
                        ${Object.keys(SHEET_FORMATS).map(key => `<option value="${key}">${key}</option>`).join('')}<option value="custom">${esc(Lang.t('assetCustomSize'))}</option></select></div>
                        <div class="field" data-custom-page><label for="pr-pageW">${esc(Lang.t('assetWidthMm'))}</label><input type="number" id="pr-pageW" data-sheet="pageW" min="20" max="1000" step="0.1"></div>
                        <div class="field" data-custom-page><label for="pr-pageH">${esc(Lang.t('assetHeightMm'))}</label><input type="number" id="pr-pageH" data-sheet="pageH" min="20" max="1000" step="0.1"></div>${[['top', 'assetMarginTop'], ['bottom', 'assetMarginBottom'], ['left', 'assetMarginLeft'], ['right', 'assetMarginRight'], ['gapX', 'assetGapX'], ['gapY', 'assetGapY']]
                        .map(([key, text]) => `<div class="field"><label for="pr-${key}">${esc(Lang.t(text))}</label><input type="number" id="pr-${key}" data-sheet="${key}" min="0" max="100" step="0.5"></div>`).join('')}
                        <div class="field"><label for="pr-start">${esc(Lang.t('assetStartPosition'))}</label><input type="number" id="pr-start" data-sheet="start" min="1" max="200" step="1"></div></div>
                    <p class="hint" id="pr-sheet-info"></p>
                    <label class="check-row compact"><input type="checkbox" id="pr-outlines"><span>${esc(Lang.t('assetPrintOutlines'))}</span></label></fieldset>
                <p class="hint">${esc(Lang.t('assetPrintPdfHint'))}</p>
            </div>
            <div class="asset-print-preview"><div class="asset-preview-box" id="pr-preview"></div><p class="hint" id="pr-preview-info"></p></div>
        </div>
        <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="pr-go">${Icon('printer', 15)}<span>${esc(Lang.t('assetPrintNow'))}</span></button></div>`
    });
    const $ = selector => modal.querySelector(selector);
    // Direkt an Netzwerkdrucker nur mit dem Recht "Etiketten" (der Server prueft das ebenfalls).
    let printers = A.can.labels ? await Printers.list() : [];
    // Ziel fuer Thermodrucker-Daten: Datei herunterladen oder ein Netzwerkdrucker derselben Sprache.
    const fillDestinations = () => {
        const language = LANGUAGE_OF[$('#pr-output').value];
        const fitting = printers.filter(p => p.language === language);
        $('#pr-destination').innerHTML = `<option value="download">${esc(Lang.t('assetDestinationDownload'))}</option>`
            + fitting.map(p => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.dpi)} dpi)</option>`).join('');
        $('#pr-destination').value = fitting.some(p => p.id === profile.printerId) ? profile.printerId : 'download';
    };
    const applyProfile = () => {
        $('#pr-output').value = profile.output; $('#pr-dpi').value = String(profile.dpi); $('#pr-layout').value = profile.layout;
        $('#pr-copies').value = profile.copies; $('#pr-outlines').checked = !!profile.outlines;
        $('#pr-rotate').value = profile.rotate ? '1' : '0'; $('#pr-gap').value = profile.gapMm ?? 2;
        $('#pr-format').value = profile.sheet.format || 'A4';
        modal.querySelectorAll('[data-sheet]').forEach(input => { input.value = profile.sheet[input.dataset.sheet] ?? ''; });
        fillDestinations();
    };
    const readProfile = () => {
        profile.output = $('#pr-output').value; profile.dpi = Number($('#pr-dpi').value); profile.layout = $('#pr-layout').value;
        profile.copies = Math.max(1, Math.min(50, parseInt($('#pr-copies').value, 10) || 1)); profile.outlines = $('#pr-outlines').checked;
        profile.rotate = $('#pr-rotate').value === '1';
        profile.gapMm = Math.max(0, Math.min(20, Number($('#pr-gap').value) || 0));
        const destination = $('#pr-destination').value;
        profile.destination = destination === 'download' ? 'download' : 'printer';
        profile.printerId = destination === 'download' ? '' : destination;
        // Ein Netzwerkdrucker bestimmt die Aufloesung.
        const printer = printers.find(p => p.id === profile.printerId);
        if (printer) { profile.dpi = printer.dpi; $('#pr-dpi').value = String(printer.dpi); }
        profile.sheet.format = $('#pr-format').value;
        modal.querySelectorAll('[data-sheet]').forEach(input => { const n = Number(input.value); profile.sheet[input.dataset.sheet] = Number.isFinite(n) && n >= 0 ? n : 0; });
    };
    let dataList = [];
    let qrReady = true;
    const buildData = async () => {
        const usesInspection = JSON.stringify(template.design).includes('inspection.');
        const inspection = usesInspection && target === 'device' ? await inspectionData(targets) : new Map();
        dataList = targets.map(item => (target === 'location' ? locationData(item, { 'company.name': company }) : deviceData(item, { 'company.name': company, ...(inspection.get(item.id) || {}) })));
        qrReady = await prepareQr(template.design, dataList);
    };
    const refresh = () => {
        readProfile();
        const thermal = profile.output !== 'print';
        $('#pr-dpi-field').hidden = !thermal || !!profile.printerId; $('#pr-destination-field').hidden = !thermal;
        $('#pr-gap-field').hidden = !RASTER_OUTPUTS.includes(profile.output) || profile.output === 'zpl-raster';
        $('#pr-layout-field').hidden = thermal; $('#pr-sheet').hidden = thermal || profile.layout !== 'sheet';
        $('#pr-rotate-field').hidden = profile.output === 'zpl' || (!thermal && profile.layout === 'sheet');
        modal.querySelectorAll('[data-custom-page]').forEach(field => { field.hidden = profile.sheet.format !== 'custom'; });
        const d = template.design;
        if (profile.layout === 'sheet') {
            const { cols, rows, perPage } = sheetGrid(d, profile.sheet);
            $('#pr-sheet-info').textContent = Lang.format('assetSheetInfo', { cols, rows, count: perPage });
        }
        $('#pr-preview').innerHTML = dataList.length ? labelSvg(d, dataList[0], { className: 'asset-preview-svg' }) : '';
        $('#pr-preview-info').textContent = `${num(d.width)} × ${num(d.height)} mm · ${Lang.format('assetLabelCount', { count: dataList.length * profile.copies })}`;
    };
    applyProfile();
    await buildData();
    refresh();
    modal.querySelectorAll('select, input').forEach(input => { if (!['pr-template', 'pr-profile'].includes(input.id)) input.addEventListener('input', refresh); });
    $('#pr-output').addEventListener('input', () => { fillDestinations(); refresh(); });
    $('#pr-printers')?.addEventListener('click', () => openPrinterAdmin(async () => { printers = A.can.labels ? await Printers.list() : []; fillDestinations(); refresh(); }));
    $('#pr-template').onchange = async () => { template = fitting.find(t => t.id === $('#pr-template').value) || template; await buildData(); refresh(); };
    $('#pr-profile').onchange = () => {
        const value = $('#pr-profile').value;
        const chosen = builtinProfile(value) || (value === '' ? null : profiles[Number(value)]);
        profile = JSON.parse(JSON.stringify({ ...DEFAULT_PROFILE, ...(chosen || {}), sheet: { ...DEFAULT_PROFILE.sheet, ...(chosen?.sheet || {}) } }));
        applyProfile(); refresh();
    };
    $('#pr-profile-save').onclick = async () => {
        readProfile();
        const name = await UI.promptText({ title: Lang.t('assetProfileSave'), label: Lang.t('name'), value: profile.name || '' });
        if (!name) return;
        const list = loadProfiles().filter(p => p.name !== name.trim());
        list.unshift({ ...profile, name: name.trim() });
        saveProfiles(list);
        UI.toast(Lang.t('assetProfileSaved'));
    };
    $('#pr-profile-delete').onclick = () => {
        const index = $('#pr-profile').value;
        if (index === '') return;
        if (builtinProfile(index)) return UI.toast(Lang.t('assetBuiltinProfileFixed'));
        const list = loadProfiles(); list.splice(Number(index), 1); saveProfiles(list);
        $('#pr-profile').querySelector(`option[value="${index}"]`)?.remove();
        $('#pr-profile').value = '';
    };
    $('#pr-go').onclick = async () => {
        readProfile();
        if (!qrReady) return UI.toast(Lang.t('assetQrMissing'));
        const all = dataList.flatMap(data => Array(profile.copies).fill(data));
        if (profile.output !== 'print') {
            const language = LANGUAGE_OF[profile.output];
            let bytes;
            try {
                if (profile.output === 'zpl') bytes = new TextEncoder().encode(await zplDocument(template.design, all, profile.dpi));
                else {
                    // Gleiche Etiketten nur einmal rastern.
                    const cache = new Map();
                    const rasters = [];
                    for (const data of all) {
                        if (!cache.has(data)) cache.set(data, await rasterize(labelSvg(template.design, data), template.design.width, template.design.height, profile.dpi, profile.rotate));
                        rasters.push(cache.get(data));
                    }
                    bytes = rasterDocument(language, rasters, { dpi: profile.dpi, gapMm: profile.gapMm });
                }
            } catch {
                return UI.toast(Lang.t('assetPrintDataFailed'));
            }
            if (profile.printerId) {
                const sent = await Printers.send(profile.printerId, bytes);
                if (!sent.ok) return UI.toast(Lang.t({ printer_unreachable: 'assetPrinterUnreachable', printer_target_forbidden: 'assetPrinterTargetForbidden' }[sent.error] || 'assetPrintDataFailed'));
                UI.toast(Lang.t('assetSentToPrinter'));
            } else {
                download(`etiketten-${fileStamp()}.${FILE_EXTENSION[language]}`, new Blob([bytes], { type: 'application/octet-stream' }));
            }
        } else {
            const html = printDocument(template.design, all, profile);
            if (!html) return UI.toast(Lang.t('assetSheetTooSmall'));
            printLabelsHtml(html);
        }
        await Api.logPrint({ template_id: template.id, target_type: target, item_ids: targets.map(item => item.id), copies: profile.copies, output: profile.output === 'print' ? 'print' : LANGUAGE_OF[profile.output] });
        modal.remove();
    };
    icons();
}
