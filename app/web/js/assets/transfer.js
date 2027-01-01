/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Import und Export der Geraeteliste: CSV, Excel (.xlsx, ohne Fremdbibliothek) und PDF (Druckdialog des Browsers).
// Beim Import werden Namen (Kategorie, Status, Standort, Person ...) im Browser auf IDs abgebildet; der Server prueft
// jede Zeile erneut, zuerst als Probelauf.
import { Utils } from '../utils.js';
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { A, Api, categoryName, conditionLabel, CONDITIONS, csvCell, dialog, download, esc, fail, fileStamp, fmtDay, fmtDateTime, icons, label, pathOf,
    safeCell, statusLabel, userOf, userName } from './core.js';

// --- Spalten ---------------------------------------------------------------------------------------------------
const STANDARD = ['inventory_number', 'name', 'category', 'manufacturer', 'model', 'serial_number', 'status', 'asset_condition', 'assigned_user',
    'location', 'location_detail', 'org_unit', 'cost_center', 'supplier', 'purchase_date', 'purchase_price', 'currency', 'warranty_until', 'parent', 'notes',
    'created_at', 'updated_at'];
const DEFAULT_COLUMNS = ['inventory_number', 'name', 'category', 'manufacturer', 'model', 'serial_number', 'status', 'assigned_user', 'location', 'warranty_until'];
const columnLabel = key => (key.startsWith('custom.') ? customFields().find(f => `custom.${f.key}` === key)?.label || key.slice(7) : label('assetCol_', key));
// Eigene Felder aller Kategorien; gleicher Schluessel in mehreren Kategorien ergibt eine Spalte.
function customFields() {
    const seen = new Map();
    A.categories.forEach(category => (category.fields || []).forEach(field => { if (!seen.has(field.key)) seen.set(field.key, field); }));
    return [...seen.values()];
}
function cellValue(device, key, byId) {
    switch (key) {
        case 'category': return categoryName(device.category_id);
        case 'status': return statusLabel(device.status);
        case 'asset_condition': return conditionLabel(device.asset_condition);
        case 'assigned_user': { const user = userOf(device.assigned_user_id); return user ? user.username : (device.assigned_user_id ? userName(device.assigned_user_id) : ''); }
        case 'location': return device.location_id ? pathOf(A.locations, device.location_id) : '';
        case 'org_unit': return device.org_unit_id ? pathOf(A.orgUnits, device.org_unit_id) : '';
        case 'parent': return device.parent_device_id ? byId.get(device.parent_device_id)?.inventory_number || '' : '';
        case 'created_at': case 'updated_at': return device[key] ? fmtDateTime(device[key]) : '';
        default:
            if (key.startsWith('custom.')) {
                const value = device.custom?.[key.slice(7)];
                if (value === null || value === undefined) return '';
                if (Array.isArray(value)) return value.join(', ');
                if (typeof value === 'boolean') return Lang.t(value ? 'yes' : 'no');
                return String(value);
            }
            return device[key] ?? '';
    }
}

async function fetchDevices(filter, ids) {
    if (ids?.length) {
        const all = [];
        for (let i = 0; i < ids.length; i += 250) {
            const r = await Api.devices({ ids: ids.slice(i, i + 250).join(','), archived: 'all', limit: 250 });
            if (!r.ok) return r;
            all.push(...(r.data.devices || []));
        }
        return { ok: true, data: { devices: all } };
    }
    const { offset: _o, limit: _l, ...rest } = filter || {};
    return Api.devices({ ...rest, offset: 0, limit: 100000 });
}

// --- XLSX schreiben (ZIP ohne Kompression) --------------------------------------------------------------------
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
    return table;
})();
const crc32 = bytes => { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const le = (value, size) => { const out = new Uint8Array(size); for (let i = 0; i < size; i += 1) out[i] = (value >>> (8 * i)) & 0xFF; return out; };
const concat = parts => { const total = parts.reduce((n, p) => n + p.length, 0); const out = new Uint8Array(total); let at = 0; parts.forEach(p => { out.set(p, at); at += p.length; }); return out; };

export function zipStored(files) {
    const encoder = new TextEncoder();
    const local = [];
    const central = [];
    let offset = 0;
    files.forEach(({ name, data }) => {
        const nameBytes = encoder.encode(name);
        const bytes = typeof data === 'string' ? encoder.encode(data) : data;
        const crc = crc32(bytes);
        const header = concat([le(0x04034b50, 4), le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(bytes.length, 4), le(bytes.length, 4), le(nameBytes.length, 2), le(0, 2), nameBytes]);
        local.push(header, bytes);
        central.push(concat([le(0x02014b50, 4), le(20, 2), le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(bytes.length, 4), le(bytes.length, 4),
            le(nameBytes.length, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(offset, 4), nameBytes]));
        offset += header.length + bytes.length;
    });
    const directory = concat(central);
    return concat([...local, directory, le(0x06054b50, 4), le(0, 2), le(0, 2), le(files.length, 2), le(files.length, 2), le(directory.length, 4), le(offset, 4), le(0, 2)]);
}

const xmlEsc = value => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = index => { let name = ''; let n = index + 1; while (n > 0) { const m = (n - 1) % 26; name = String.fromCharCode(65 + m) + name; n = Math.floor((n - 1) / 26); } return name; };

export function xlsxBlob(headers, rows, sheetName = 'Inventar') {
    const cell = (value, ref, header = false) => {
        if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${Utils.esc(ref)}"${header ? ' s="1"' : ''}><v>${Utils.esc(value)}</v></c>`;
        return `<c r="${Utils.esc(ref)}" t="inlineStr"${header ? ' s="1"' : ''}><is><t xml:space="preserve">${xmlEsc(value)}</t></is></c>`;
    };
    const sheetRows = [headers, ...rows].map((row, r) => `<row r="${r + 1}">${row.map((value, c) => cell(value, `${colName(c)}${r + 1}`, r === 0)).join('')}</row>`).join('');
    const widths = headers.map((h, c) => Math.min(60, Math.max(8, ...[h, ...rows.slice(0, 200).map(row => row[c])].map(v => String(v ?? '').length + 2))));
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
        + `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
        + `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Utils.esc(w)}" customWidth="1"/>`).join('')}</cols>`
        + `<sheetData>${sheetRows}</sheetData>${rows.length ? `<autoFilter ref="A1:${Utils.esc(colName(headers.length - 1))}${rows.length + 1}"/>` : ''}</worksheet>`;
    const files = [
        { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
        { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
        { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
        { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
        { name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>' },
        { name: 'xl/worksheets/sheet1.xml', data: sheet }
    ];
    return new Blob([zipStored(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// --- Export ----------------------------------------------------------------------------------------------------
const COLUMN_STORE = 'asset-export-columns';
const loadColumns = () => { try { const value = JSON.parse(localStorage.getItem(COLUMN_STORE) || 'null'); return Array.isArray(value) && value.length ? value : DEFAULT_COLUMNS; } catch { return DEFAULT_COLUMNS; } };

export function openExport(filter, selectedIds = []) {
    const available = [...STANDARD, ...customFields().map(field => `custom.${field.key}`)];
    const chosen = new Set(loadColumns().filter(key => available.includes(key)));
    const modal = dialog({
        id: 'asset-export-dialog', icon: 'download', size: 'md', title: Lang.t('assetExport'),
        body: `<div class="form-grid">
                <div class="field"><label for="ex-scope">${esc(Lang.t('assetExportScope'))}</label><select id="ex-scope">
                    ${selectedIds.length ? `<option value="selected">${esc(Lang.format('assetExportSelected', { count: selectedIds.length }))}</option>` : ''}
                    <option value="filter">${esc(Lang.t('assetExportFiltered'))}</option></select></div>
                <div class="field"><label for="ex-format">${esc(Lang.t('assetFormat'))}</label><select id="ex-format">
                    <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV</option><option value="pdf">${esc(Lang.t('assetFormatPdf'))}</option></select></div>
            </div>
            <fieldset class="asset-columns"><legend>${esc(Lang.t('assetColumns'))}</legend>
                ${available.map(key => `<label class="check-row compact"><input type="checkbox" value="${esc(key)}"${chosen.has(key) ? ' checked' : ''}><span>${esc(columnLabel(key))}</span></label>`).join('')}
            </fieldset>
            <p class="hint">${esc(Lang.t('assetExportHint'))}</p>
            <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="ex-run">${Icon('download', 15)}<span>${esc(Lang.t('assetExport'))}</span></button></div>`
    });
    modal.querySelector('#ex-run').onclick = async () => {
        const columns = [...modal.querySelectorAll('.asset-columns input:checked')].map(input => input.value);
        if (!columns.length) return UI.toast(Lang.t('assetChooseColumns'));
        localStorage.setItem(COLUMN_STORE, JSON.stringify(columns));
        const scope = modal.querySelector('#ex-scope').value;
        const format = modal.querySelector('#ex-format').value;
        const result = await fetchDevices(filter, scope === 'selected' ? selectedIds : null);
        if (!result.ok) return fail(result);
        const devices = result.data.devices || [];
        const byId = new Map(devices.map(device => [device.id, device]));
        const headers = columns.map(columnLabel);
        const rows = devices.map(device => columns.map(key => {
            const value = cellValue(device, key, byId);
            return format === 'xlsx' && key === 'purchase_price' && value !== '' ? Number(value) : value;
        }));
        if (format === 'csv') {
            download(`inventar-${fileStamp()}.csv`, new Blob(['\ufeff' + [headers, ...rows].map(row => row.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
        } else if (format === 'xlsx') {
            download(`inventar-${fileStamp()}.xlsx`, xlsxBlob(headers, rows.map(row => row.map(value => (typeof value === 'number' ? value : safeCell(value))))));
        } else {
            const company = (await Store.getSettings().catch(() => null))?.companyName || '';
            UI.printHTML(`<html><head><title>${esc(Lang.t('assetInventoryList'))}</title></head><body>
                <div class="print-head"><div><h1>${esc(Lang.t('assetInventoryList'))}</h1><div class="meta">${esc(company)} · ${esc(fmtDay(new Date().toISOString()))} · ${esc(Lang.format('assetDevicesN', { count: devices.length }))}</div></div></div>
                <table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
                <tbody>${rows.map(row => `<tr>${row.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`);
        }
        modal.remove();
    };
}

// --- Dateien lesen ----------------------------------------------------------------------------------------------
export function parseCsv(text) {
    const source = text.replace(/^\ufeff/, '');
    const firstLine = source.split(/\r?\n/, 1)[0] || '';
    const delimiter = [';', ',', '\t'].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i];
        if (quoted) {
            if (ch === '"' && source[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
        } else if (ch === '"' && cell === '') quoted = true;
        else if (ch === delimiter) { row.push(cell); cell = ''; }
        else if (ch === '\n' || ch === '\r') { if (ch === '\r' && source[i + 1] === '\n') i += 1; row.push(cell); rows.push(row); row = []; cell = ''; }
        else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(value => String(value).trim() !== ''));
}

const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
async function unzip(bytes) {
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i -= 1) if (u32(bytes, i) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error('zip');
    const count = u16(bytes, end + 10);
    let at = u32(bytes, end + 16);
    const files = new Map();
    const decoder = new TextDecoder();
    for (let n = 0; n < count; n += 1) {
        if (u32(bytes, at) !== 0x02014b50) throw new Error('zip');
        const method = u16(bytes, at + 10);
        const size = u32(bytes, at + 20);
        const nameLength = u16(bytes, at + 28);
        const extra = u16(bytes, at + 30);
        const comment = u16(bytes, at + 32);
        const localOffset = u32(bytes, at + 42);
        const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
        at += 46 + nameLength + extra + comment;
        files.set(name, async () => {
            const start = localOffset + 30 + u16(bytes, localOffset + 26) + u16(bytes, localOffset + 28);
            const data = bytes.subarray(start, start + size);
            if (method === 0) return decoder.decode(data);
            if (method !== 8 || !window.DecompressionStream) throw new Error('zip_method');
            const stream = new Blob([data]).stream().pipeThrough(new window.DecompressionStream('deflate-raw'));
            return new Response(stream).text();
        });
    }
    return files;
}

export async function parseXlsx(buffer) {
    const files = await unzip(new Uint8Array(buffer));
    const parser = new DOMParser();
    const read = async name => (files.has(name) ? parser.parseFromString(await files.get(name)(), 'application/xml') : null);
    const shared = await read('xl/sharedStrings.xml');
    const strings = shared ? [...shared.getElementsByTagName('si')].map(si => [...si.getElementsByTagName('t')].map(t => t.textContent).join('')) : [];
    const sheetName = [...files.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort((a, b) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(b.replace(/\D/g, ''), 10))[0];
    if (!sheetName) throw new Error('xlsx');
    const sheet = await read(sheetName);
    const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
    const rows = [];
    for (const row of sheet.getElementsByTagName('row')) {
        const values = [];
        for (const cell of row.getElementsByTagName('c')) {
            const type = cell.getAttribute('t');
            const v = cell.getElementsByTagName('v')[0]?.textContent ?? '';
            let value = v;
            if (type === 's') value = strings[Number(v)] ?? '';
            else if (type === 'inlineStr') value = [...cell.getElementsByTagName('t')].map(t => t.textContent).join('');
            else if (type === 'b') value = v === '1' ? 'true' : 'false';
            values[colIndex(cell.getAttribute('r') || colName(values.length))] = value;
        }
        rows.push(Array.from(values, value => value ?? ''));
    }
    return rows.filter(r => r.some(value => String(value).trim() !== ''));
}

// --- Werte zuordnen ---------------------------------------------------------------------------------------------
const norm = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const TARGETS = ['inventory_number', 'name', 'category', 'manufacturer', 'model', 'serial_number', 'status', 'asset_condition', 'assigned_user', 'location',
    'location_detail', 'org_unit', 'cost_center', 'supplier', 'purchase_date', 'purchase_price', 'currency', 'warranty_until', 'parent', 'notes'];
const ALIASES = { inventory_number: ['inventarnummer', 'inventar-nr', 'inventar nr', 'asset tag', 'asset id'], name: ['bezeichnung', 'gerät', 'geraet', 'device'],
    category: ['kategorie', 'typ', 'type'], manufacturer: ['hersteller'], model: ['modell'], serial_number: ['seriennummer', 'serial', 's/n'],
    asset_condition: ['zustand', 'condition'], assigned_user: ['person', 'benutzer', 'mitarbeiter', 'user', 'assigned to'], location: ['standort', 'raum'],
    org_unit: ['abteilung', 'organisation', 'department'], cost_center: ['kostenstelle'], supplier: ['lieferant', 'vendor'],
    purchase_date: ['kaufdatum', 'anschaffung'], purchase_price: ['kaufpreis', 'preis', 'price'], currency: ['währung', 'waehrung'],
    warranty_until: ['garantie bis', 'garantie', 'warranty'], parent: ['übergeordnet', 'uebergeordnet', 'parent'], notes: ['notizen', 'bemerkung'] };

function guessTarget(header) {
    const h = norm(header);
    const custom = customFields().find(field => norm(field.label) === h || norm(field.key) === h);
    for (const key of TARGETS) {
        if (h === key || h === norm(columnLabel(key)) || (ALIASES[key] || []).includes(h)) return key;
    }
    return custom ? `custom.${custom.key}` : '';
}

const dateValue = raw => {
    const text = String(raw ?? '').trim();
    if (!text) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
    const de = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
    if (de) { const year = de[3].length === 2 ? `20${de[3]}` : de[3]; return `${year}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}`; }
    // Excel-Seriennummer (Tage seit 1899-12-30)
    if (/^\d{5}(\.\d+)?$/.test(text)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(text)) * 86_400_000).toISOString().slice(0, 10);
    return 'invalid';
};
const numberValue = raw => {
    let text = String(raw ?? '').trim().replace(/[^\d,.-]/g, '');
    if (!text) return null;
    if (text.includes(',') && text.lastIndexOf(',') > text.lastIndexOf('.')) text = text.replace(/\./g, '').replace(',', '.');
    else text = text.replace(/,/g, '');
    const n = Number(text);
    return Number.isFinite(n) ? n : NaN;
};
const findTree = (nodes, raw) => {
    const value = norm(raw);
    if (!value) return null;
    return nodes.find(node => node.id === raw || norm(node.code) === value)
        || nodes.find(node => norm(pathOf(nodes, node.id)) === value || norm(pathOf(nodes, node.id).replace(/ › /g, '/')) === value)
        || nodes.find(node => norm(node.name) === value) || undefined;
};

// Eine Tabellenzeile in einen Datensatz fuer die API wandeln; Probleme werden je Zeile gesammelt.
function toDevice(row, mapping, devicesByNumber) {
    const device = {};
    const problems = [];
    const custom = {};
    mapping.forEach((target, index) => {
        if (!target) return;
        const raw = String(row[index] ?? '').trim();
        if (target.startsWith('custom.')) { if (raw !== '') custom[target.slice(7)] = raw; return; }
        if (raw === '') return;
        switch (target) {
            case 'category': {
                const category = A.categories.find(c => c.id === raw || norm(c.name) === norm(raw));
                if (category) device.category_id = category.id; else problems.push(Lang.format('assetImportUnknownCategory', { value: raw }));
                break;
            }
            case 'status': {
                const status = A.config.statuses.find(s => s.key === raw || norm(statusLabel(s.key)) === norm(raw));
                if (status) device.status = status.key; else problems.push(Lang.format('assetImportUnknownStatus', { value: raw }));
                break;
            }
            case 'asset_condition': {
                const condition = CONDITIONS.find(key => key === norm(raw) || norm(conditionLabel(key)) === norm(raw));
                if (condition) device.asset_condition = condition; else problems.push(Lang.format('assetImportUnknownCondition', { value: raw }));
                break;
            }
            case 'assigned_user': {
                const user = A.users.find(u => u.id === raw || norm(u.username) === norm(raw)) || A.users.find(u => norm(u.name) === norm(raw));
                if (user) device.assigned_user_id = user.id; else problems.push(Lang.format('assetImportUnknownUser', { value: raw }));
                break;
            }
            case 'location': { const node = findTree(A.locations, raw); if (node) device.location_id = node.id; else problems.push(Lang.format('assetImportUnknownLocation', { value: raw })); break; }
            case 'org_unit': { const node = findTree(A.orgUnits, raw); if (node) device.org_unit_id = node.id; else problems.push(Lang.format('assetImportUnknownOrgUnit', { value: raw })); break; }
            case 'parent': { const id = devicesByNumber.get(norm(raw)); if (id) device.parent_device_id = id; else problems.push(Lang.format('assetImportUnknownParent', { value: raw })); break; }
            case 'purchase_date': case 'warranty_until': {
                const date = dateValue(raw);
                if (date === 'invalid') problems.push(Lang.format('assetImportInvalidDate', { value: raw })); else device[target] = date;
                break;
            }
            case 'purchase_price': {
                const n = numberValue(raw);
                if (Number.isNaN(n) || n < 0) problems.push(Lang.format('assetImportInvalidNumber', { value: raw })); else device.purchase_price = n;
                break;
            }
            case 'currency': device.currency = raw.toUpperCase(); break;
            default: device[target] = raw;
        }
    });
    // Eigene Felder nur, wenn die Kategorie sie kennt; Typen wandeln wie im Formular.
    const fields = A.categories.find(c => c.id === device.category_id)?.fields || [];
    Object.entries(custom).forEach(([key, raw]) => {
        const field = fields.find(f => f.key === key);
        if (!field) return;
        if (['number', 'currency'].includes(field.type)) { const n = numberValue(raw); if (Number.isNaN(n)) problems.push(`${field.label}: ${Lang.format('assetImportInvalidNumber', { value: raw })}`); else custom[key] = n; }
        else if (field.type === 'checkbox') custom[key] = ['1', 'true', 'ja', 'yes', 'x'].includes(norm(raw));
        else if (field.type === 'date') { const date = dateValue(raw); if (date === 'invalid') problems.push(`${field.label}: ${Lang.format('assetImportInvalidDate', { value: raw })}`); else custom[key] = date; }
        else if (field.type === 'multiselect') custom[key] = raw.split(/[,;|]/).map(v => v.trim()).filter(Boolean);
        else if (field.type === 'user') { const user = A.users.find(u => norm(u.username) === norm(raw) || norm(u.name) === norm(raw)); if (user) custom[key] = user.id; else problems.push(`${field.label}: ${Lang.format('assetImportUnknownUser', { value: raw })}`); }
        else if (field.type === 'location') { const node = findTree(A.locations, raw); if (node) custom[key] = node.id; else problems.push(`${field.label}: ${Lang.format('assetImportUnknownLocation', { value: raw })}`); }
        else custom[key] = raw;
    });
    const usable = Object.fromEntries(Object.entries(custom).filter(([key]) => fields.some(f => f.key === key)));
    if (Object.keys(usable).length) device.custom = usable;
    return { device, problems };
}

// --- Import-Dialog ----------------------------------------------------------------------------------------------
export function openImport(onDone) {
    const modal = dialog({
        id: 'asset-import-dialog', icon: 'upload', size: 'lg', title: Lang.t('assetImport'),
        body: `<div id="im-body">
            <p class="hint">${esc(Lang.t('assetImportHint'))}</p>
            <div class="form-grid">
                <div class="field"><label for="im-file">${esc(Lang.t('assetImportFile'))}</label><input type="file" class="file-input-visible" id="im-file" accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
                <div class="field"><label for="im-mode">${esc(Lang.t('assetImportMode'))}</label><select id="im-mode">
                    <option value="create">${esc(Lang.t('assetImportModeCreate'))}</option><option value="upsert">${esc(Lang.t('assetImportModeUpsert'))}</option></select></div>
            </div>
            <button type="button" class="btn-ghost btn-sm" id="im-template">${Icon('file-down', 14)}<span>${esc(Lang.t('assetImportTemplate'))}</span></button>
            <div id="im-mapping"></div>
            <div id="im-result"></div>
            <div class="modal-footer modal-footer-visible">
                <button type="button" class="btn-secondary" id="im-check" disabled>${Icon('list-checks', 15)}<span>${esc(Lang.t('assetImportCheck'))}</span></button>
                <button type="button" class="btn-primary" id="im-run" disabled>${Icon('upload', 15)}<span>${esc(Lang.t('assetImportRun'))}</span></button>
            </div></div>`
    });
    let table = [];
    let mapping = [];
    let prepared = [];
    const check = modal.querySelector('#im-check');
    const run = modal.querySelector('#im-run');
    modal.querySelector('#im-template').onclick = () => {
        // Beispieldaten mit dem laufenden Jahr, damit die Vorlage nicht veraltet.
        const year = new Date().getFullYear();
        const headers = ['inventory_number', 'name', 'category', 'manufacturer', 'model', 'serial_number', 'status', 'assigned_user', 'location', 'purchase_date', 'purchase_price', 'warranty_until'].map(columnLabel);
        download('inventar-vorlage.xlsx', xlsxBlob(headers, [['', 'Notebook 14"', A.categories[0]?.name || 'Notebook', 'Hersteller', 'Modell', 'SN123', statusLabel('in_stock'), '', '', `${year}-01-15`, 999, `${year + 3}-01-15`]]));
    };
    const renderMapping = () => {
        const headers = table[0] || [];
        const targets = [...TARGETS, ...customFields().map(f => `custom.${f.key}`)];
        modal.querySelector('#im-mapping').innerHTML = `<h3 class="asset-form-title">${esc(Lang.format('assetImportMapping', { rows: table.length - 1 }))}</h3>
            <div class="asset-table-wrap"><table class="asset-table"><thead><tr><th>${esc(Lang.t('assetImportColumn'))}</th><th>${esc(Lang.t('assetImportExample'))}</th><th>${esc(Lang.t('assetImportTarget'))}</th></tr></thead>
            <tbody>${headers.map((header, index) => `<tr><td>${esc(header)}</td><td class="hint">${esc(String(table[1]?.[index] ?? '').slice(0, 60))}</td>
                <td><select data-map="${index}" aria-label="${esc(header)}"><option value="">${esc(Lang.t('assetImportIgnore'))}</option>${targets.map(key => `<option value="${esc(key)}"${mapping[index] === key ? ' selected' : ''}>${esc(columnLabel(key))}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>`;
        modal.querySelectorAll('[data-map]').forEach(select => select.onchange = () => { mapping[Number(select.dataset.map)] = select.value; run.disabled = true; modal.querySelector('#im-result').innerHTML = ''; });
    };
    modal.querySelector('#im-file').onchange = async event => {
        const file = event.target.files[0];
        if (!file) return;
        run.disabled = true;
        check.disabled = true;
        modal.querySelector('#im-result').innerHTML = '';
        try {
            table = /\.xlsx$/i.test(file.name) ? await parseXlsx(await file.arrayBuffer()) : parseCsv(await file.text());
        } catch {
            table = [];
            return UI.toast(Lang.t(window.DecompressionStream ? 'assetImportUnreadable' : 'assetImportBrowserTooOld'));
        }
        if (table.length < 2) { modal.querySelector('#im-mapping').innerHTML = ''; return UI.toast(Lang.t('assetImportEmpty')); }
        if (table.length > 5001) { table = table.slice(0, 5001); UI.toast(Lang.t('assetImportTooMany')); }
        mapping = table[0].map(guessTarget);
        renderMapping();
        check.disabled = false;
    };
    const send = async dryRun => {
        const mode = modal.querySelector('#im-mode').value;
        const results = [];
        for (let i = 0; i < prepared.length; i += 1000) {
            const chunk = prepared.slice(i, i + 1000);
            const valid = chunk.filter(entry => !entry.problems.length);
            if (valid.length) {
                const r = await Api.importRows({ mode, dry_run: dryRun, rows: valid.map(entry => entry.device) });
                if (!r.ok) { fail(r); return null; }
                r.data.results.forEach(result => results.push({ ...result, line: valid[result.row].line }));
            }
            chunk.filter(entry => entry.problems.length).forEach(entry => results.push({ line: entry.line, action: 'skip', error: entry.problems.join(' · '), local: true }));
        }
        return results.sort((a, b) => a.line - b.line);
    };
    const showResults = (results, dryRun) => {
        const count = action => results.filter(r => r.action === action).length;
        const errors = results.filter(r => r.action === 'skip');
        const problemText = r => {
            if (r.fields && typeof r.fields === 'object' && !Array.isArray(r.fields)) return Object.keys(r.fields).map(columnLabel).join(', ');
            if (Array.isArray(r.fields)) return r.fields.map(f => `${f.key}: ${label('assetFieldProblem_', f.problem)}`).join(', ');
            return '';
        };
        modal.querySelector('#im-result').innerHTML = `<h3 class="asset-form-title">${esc(Lang.t(dryRun ? 'assetImportCheckResult' : 'assetImportDone'))}</h3>
            <div class="asset-kpis"><div class="asset-kpi is-ok"><span>${esc(Lang.t('assetImportCreate'))}</span><strong>${count('create')}</strong></div>
                <div class="asset-kpi"><span>${esc(Lang.t('assetImportUpdate'))}</span><strong>${count('update')}</strong></div>
                <div class="asset-kpi${errors.length ? ' is-bad' : ''}"><span>${esc(Lang.t('assetImportSkip'))}</span><strong>${errors.length}</strong></div></div>
            ${errors.length ? `<div class="asset-table-wrap asset-scroll"><table class="asset-table"><thead><tr><th>${esc(Lang.t('assetImportLine'))}</th><th>${esc(Lang.t('assetImportProblem'))}</th></tr></thead>
                <tbody>${errors.slice(0, 300).map(r => `<tr><td class="num">${Utils.esc(r.line)}</td><td>${esc(r.local ? r.error : label('assetError_', r.error))}${problemText(r) ? ` <span class="hint">(${esc(problemText(r))})</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
    };
    check.onclick = async () => {
        if (!mapping.includes('name') && modal.querySelector('#im-mode').value === 'create') return UI.toast(Lang.t('assetImportNeedName'));
        if (!mapping.includes('category') && modal.querySelector('#im-mode').value === 'create') return UI.toast(Lang.t('assetImportNeedCategory'));
        const known = new Map();
        if (mapping.includes('parent')) {
            const r = await Api.devices({ archived: 'all', limit: 100000 });
            if (r.ok) (r.data.devices || []).forEach(d => known.set(norm(d.inventory_number), d.id));
        }
        prepared = table.slice(1).map((row, index) => ({ line: index + 2, ...toDevice(row, mapping, known) }));
        check.disabled = true;
        const results = await send(true);
        check.disabled = false;
        if (!results) return;
        showResults(results, true);
        run.disabled = !results.some(r => r.action !== 'skip');
        icons();
    };
    run.onclick = async () => {
        run.disabled = true;
        check.disabled = true;
        const results = await send(false);
        check.disabled = false;
        if (!results) return;
        showResults(results, false);
        UI.toast(Lang.format('assetImportFinished', { created: results.filter(r => r.action === 'create').length, updated: results.filter(r => r.action === 'update').length }));
        onDone?.();
    };
}
