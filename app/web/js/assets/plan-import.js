/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Grundriss aus Architekten- und Bildformaten: PNG, JPEG, WebP, GIF, BMP, SVG, PDF und DXF (ASCII). Alles wird im
// Browser zu einem Rasterbild (PNG, sonst WebP oder JPEG) mit hoechstens 4 MB; der Server nimmt weiterhin nur
// signaturgepruefte PNG-, JPEG- und WebP-Dateien an. SVG wird ueber ein <img> gezeichnet -- dabei laufen keine
// Skripte und es werden keine fremden Inhalte geladen. PDF zeichnet das mitgelieferte pdf.js ohne eval().
// DWG ist ein geschlossenes Format: Architekturprogramme exportieren es als DXF oder PDF.

export const PLAN_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,.pdf,.dxf,.dwg,image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml,application/pdf';
const MAX_INPUT = 40 * 1024 * 1024;
const MAX_OUTPUT = 4 * 1024 * 1024;
const TARGET = 4000;           // laengere Seite des erzeugten Bilds in Pixeln
const MAX_POINTS = 4_000_000;  // Obergrenze fuer DXF-Zeichnungen (Schutz vor Endlosschleifen und Speicherueberlauf)
const MAX_INSERT_DEPTH = 12;

export class PlanImportError extends Error {
    constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new PlanImportError(code); };

// Rueckgabe: { data (Base64 ohne Praefix), width, height } fuer Api.uploadPlanImage.
export async function importPlanFile(file, { choosePage = async () => 1 } = {}) {
    if (!file || !file.size) fail('invalid');
    if (file.size > MAX_INPUT) fail('too_large');
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const kind = detect(head, file.name || '');
    if (kind === 'png' || kind === 'jpeg' || kind === 'webp') {
        const image = await loadImage(file);
        if (file.size <= MAX_OUTPUT) return { data: await base64(file), width: image.naturalWidth, height: image.naturalHeight };
        return encode(imageCanvas(image, image.naturalWidth, image.naturalHeight));
    }
    if (kind === 'gif' || kind === 'bmp') {
        const image = await loadImage(file);
        return encode(imageCanvas(image, image.naturalWidth, image.naturalHeight));
    }
    if (kind === 'svg') return encode(await svgCanvas(await file.text()));
    if (kind === 'pdf') return encode(await pdfCanvas(await file.arrayBuffer(), choosePage));
    if (kind === 'dxf') return encode(dxfCanvas(parseDxf(await file.text())));
    fail(kind === 'dwg' || kind === 'dxf_binary' ? kind : 'unsupported');
}

function detect(head, name) {
    const ascii = String.fromCharCode(...head);
    const ext = (name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
    if (head[0] === 0x89 && ascii.slice(1, 4) === 'PNG') return 'png';
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
    if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'webp';
    if (ascii.startsWith('GIF8')) return 'gif';
    if (ascii.startsWith('BM') && ext === 'bmp') return 'bmp';
    if (ascii.startsWith('%PDF-')) return 'pdf';
    if (/^AC10\d\d/.test(ascii)) return 'dwg';
    if (ascii.startsWith('AutoCAD Binary DXF')) return 'dxf_binary';
    const text = ascii.replace(/^\uFEFF|^\u00EF\u00BB\u00BF/, '').trimStart();
    if (ext === 'svg' || /^<(\?xml|svg|!DOCTYPE svg)/i.test(text)) return 'svg';
    if (ext === 'dxf' || /^0\s*[\r\n]+\s*SECTION/.test(text)) return 'dxf';
    return '';
}

// --- Hilfen: Bild laden, Canvas, Kodierung ----------------------------------------------------------------------

function loadImage(blob) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const image = new Image();
        image.onload = () => { URL.revokeObjectURL(url); image.naturalWidth && image.naturalHeight ? resolve(image) : reject(new PlanImportError('invalid')); };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new PlanImportError('invalid')); };
        image.src = url;
    });
}

function base64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => { const url = String(reader.result); resolve(url.slice(url.indexOf(',') + 1)); };
        reader.onerror = () => reject(new PlanImportError('invalid'));
        reader.readAsDataURL(blob);
    });
}

function whiteCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
}

function fitSize(width, height, target = TARGET) {
    const scale = Math.min(1, target / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function imageCanvas(image, width, height) {
    const size = fitSize(width, height);
    const canvas = whiteCanvas(size.width, size.height);
    canvas.getContext('2d').drawImage(image, 0, 0, size.width, size.height);
    return canvas;
}

const toBlob = (canvas, type, quality) => new Promise(resolve => {
    try { canvas.toBlob(resolve, type, quality); } catch { resolve(null); }
});

// PNG bevorzugt (scharfe Linien), sonst WebP oder JPEG; passt nichts in 4 MB, wird verkleinert.
async function encode(canvas) {
    let current = canvas;
    for (let round = 0; round < 6; round++) {
        for (const [type, quality] of [['image/png'], ['image/webp', 0.92], ['image/jpeg', 0.9]]) {
            const blob = await toBlob(current, type, quality);
            if (blob && blob.size && blob.size <= MAX_OUTPUT && ['image/png', 'image/webp', 'image/jpeg'].includes(blob.type)) {
                return { data: await base64(blob), width: current.width, height: current.height };
            }
        }
        const next = whiteCanvas(current.width * 0.75, current.height * 0.75);
        next.getContext('2d').drawImage(current, 0, 0, next.width, next.height);
        current = next;
    }
    fail('too_complex');
}

// --- SVG --------------------------------------------------------------------------------------------------------

const UNIT = { px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, '': 1 };
function length(value) {
    const match = String(value || '').trim().match(/^([0-9.]+)\s*(px|pt|pc|mm|cm|in)?$/i);
    return match ? Number(match[1]) * UNIT[(match[2] || '').toLowerCase()] : 0;
}

async function svgCanvas(text) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.localName !== 'svg' || doc.querySelector('parsererror')) fail('invalid');
    // Fremdes HTML in SVG wuerde das Canvas sperren; Skripte laufen in <img> ohnehin nicht.
    root.querySelectorAll('foreignObject, script').forEach(node => node.remove());
    const box = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    let width = length(root.getAttribute('width'));
    let height = length(root.getAttribute('height'));
    if (box.length === 4 && box[2] > 0 && box[3] > 0) {
        if (!width || !height) { width = box[2]; height = box[3]; }
    } else if (width && height) {
        root.setAttribute('viewBox', `0 0 ${width} ${height}`);
    } else fail('invalid');
    // Vektorgrafik: auf die volle Zielgroesse zeichnen, auch wenn sie kleiner angelegt ist.
    const scale = TARGET / Math.max(width, height);
    const target = { width: Math.round(width * scale), height: Math.round(height * scale) };
    root.setAttribute('width', String(target.width));
    root.setAttribute('height', String(target.height));
    const blob = new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' });
    const image = await loadImage(blob);
    return imageCanvas(image, target.width, target.height);
}

// --- PDF --------------------------------------------------------------------------------------------------------

async function pdfCanvas(bytes, choosePage) {
    const pdfjs = await import('/vendor/pdfjs/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';
    const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), useWasm: false, isEvalSupported: false, verbosity: pdfjs.VerbosityLevel.ERRORS,
        standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true });
    try {
        const pdf = await loading.promise.catch(() => fail('invalid'));
        const number = pdf.numPages > 1 ? Number(await choosePage(pdf.numPages)) : 1;
        if (!Number.isInteger(number) || number < 1 || number > pdf.numPages) fail('cancelled');
        const page = await pdf.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: TARGET / Math.max(base.width, base.height) });
        const canvas = whiteCanvas(viewport.width, viewport.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
        return canvas;
    } finally {
        void loading.destroy();
    }
}

// --- DXF (ASCII) ------------------------------------------------------------------------------------------------
// Gelesen werden die ueblichen 2D-Elemente einer Architektenzeichnung: LINE, LWPOLYLINE und POLYLINE (mit Boegen),
// CIRCLE, ARC, ELLIPSE, SPLINE, SOLID, 3DFACE, TEXT, MTEXT sowie Bloecke (INSERT, auch als Raster) und Bemassungen.
// Ausgeblendete und gefrorene Layer bleiben weg; Schraffuren werden nicht gefuellt (sie wuerden den Plan verdecken).

export function parseDxf(text) {
    const lines = text.split(/\r\n|\r|\n/);
    const records = [];
    let current = null;
    for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = Number.parseInt(lines[i], 10);
        if (!Number.isFinite(code)) fail('invalid');
        const value = lines[i + 1];
        if (code === 0) { current = { type: value.trim(), pairs: [] }; records.push(current); continue; }
        if (current) current.pairs.push([code, value]);
    }
    const hiddenLayers = new Set();
    const blocks = new Map();
    const entities = [];
    let section = '';
    let block = null;
    for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (record.type === 'SECTION') { section = str(record, 2).toUpperCase(); continue; }
        if (record.type === 'ENDSEC') { section = ''; continue; }
        if (section === 'TABLES' && record.type === 'LAYER') {
            if ((num(record, 70) & 1) || num(record, 62, 7) < 0) hiddenLayers.add(str(record, 2));
            continue;
        }
        if (section === 'BLOCKS') {
            if (record.type === 'BLOCK') { block = { name: str(record, 2), base: [num(record, 10), num(record, 20)], entities: [] }; blocks.set(block.name, block); continue; }
            if (record.type === 'ENDBLK') { block = null; continue; }
        }
        if (section !== 'ENTITIES' && !(section === 'BLOCKS' && block)) continue;
        // POLYLINE sammelt die folgenden VERTEX-Eintraege bis SEQEND.
        if (record.type === 'POLYLINE') {
            record.vertices = [];
            while (i + 1 < records.length && records[i + 1].type === 'VERTEX') record.vertices.push(records[++i]);
            if (i + 1 < records.length && records[i + 1].type === 'SEQEND') i++;
        }
        (section === 'BLOCKS' ? block.entities : entities).push(record);
    }
    if (!entities.length) fail('empty');
    return { entities, blocks, hiddenLayers };
}

function str(record, code, fallback = '') {
    const pair = record.pairs.find(entry => entry[0] === code);
    return pair ? pair[1].trim() : fallback;
}
function num(record, code, fallback = 0) {
    const pair = record.pairs.find(entry => entry[0] === code);
    const value = pair ? Number(pair[1]) : NaN;
    return Number.isFinite(value) ? value : fallback;
}
function all(record, code) { return record.pairs.filter(entry => entry[0] === code).map(entry => Number(entry[1])); }

// Affine Abbildung [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f
const IDENTITY = [1, 0, 0, 1, 0, 0];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const multiply = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
];

function arcPoints(cx, cy, r, start, end, steps = 0) {
    let sweep = end - start;
    while (sweep <= 0) sweep += Math.PI * 2;
    const count = steps || Math.max(8, Math.min(180, Math.ceil(sweep / (Math.PI / 36))));
    const points = [];
    for (let i = 0; i <= count; i++) {
        const angle = start + sweep * (i / count);
        points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
    return points;
}

// Bogen zwischen zwei Polylinienpunkten (bulge = tan(Winkel/4), positiv gegen den Uhrzeigersinn).
function bulgePoints(p1, p2, bulge) {
    const angle = 4 * Math.atan(bulge);
    const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    if (!chord || Math.abs(angle) < 1e-9) return [p2];
    const radius = chord / (2 * Math.sin(Math.abs(angle) / 2));
    const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const sagitta = radius * Math.cos(Math.abs(angle) / 2);
    const normal = [-(p2[1] - p1[1]) / chord, (p2[0] - p1[0]) / chord];
    const sign = bulge > 0 ? 1 : -1;
    const center = [mid[0] + normal[0] * sagitta * sign, mid[1] + normal[1] * sagitta * sign];
    const start = Math.atan2(p1[1] - center[1], p1[0] - center[0]);
    const count = Math.max(4, Math.min(90, Math.ceil(Math.abs(angle) / (Math.PI / 36))));
    const points = [];
    for (let i = 1; i <= count; i++) {
        const a = start + angle * (i / count);
        points.push([center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)]);
    }
    return points;
}

function vertexList(xs, ys, bulges, closed) {
    const points = xs.map((x, i) => [x, ys[i] ?? 0]);
    if (points.length < 2) return points;
    const out = [points[0]];
    const last = closed ? points.length : points.length - 1;
    for (let i = 0; i < last; i++) out.push(...bulgePoints(points[i], points[(i + 1) % points.length], bulges[i] || 0));
    return out;
}

function mtextPlain(value) {
    return value
        .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
        .replace(/\\P/g, '\n')
        .replace(/\\S([^;]*);/g, (_, stacked) => stacked.replace(/[#^]/, '/'))
        .replace(/\\[ACFHQTWfhqtwp][^;]*;/g, '')
        .replace(/\\[LlOoKk]/g, '')
        .replace(/\\~/g, ' ')
        .replace(/[{}]/g, '')
        .replace(/\\\\/g, '\\');
}
const dxfText = value => value.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoOkK]/g, '').replace(/%%%/g, '%');

// Zeichnung in Linienzuege und Texte (Weltkoordinaten) aufloesen.
function flatten({ entities, blocks, hiddenLayers }) {
    const paths = [];
    const texts = [];
    let points = 0;
    const add = (matrix, list, closed = false) => {
        if (list.length < 2) return;
        points += list.length;
        if (points > MAX_POINTS) fail('too_complex');
        const mapped = list.map(([x, y]) => apply(matrix, x, y));
        if (closed) mapped.push(mapped[0]);
        paths.push(mapped);
    };
    const walk = (list, matrix, depth) => {
        if (depth > MAX_INSERT_DEPTH) return;
        for (const e of list) {
            if (hiddenLayers.has(str(e, 8))) continue;
            // Gespiegelte Objekte (Extrusion 0,0,-1): X-Achse kehrt sich um.
            const m = num(e, 230, 1) < 0 ? multiply(matrix, [-1, 0, 0, 1, 0, 0]) : matrix;
            switch (e.type) {
                case 'LINE': add(m, [[num(e, 10), num(e, 20)], [num(e, 11), num(e, 21)]]); break;
                case 'LWPOLYLINE': {
                    // Bulge (42) gehoert zum unmittelbar vorangehenden Punkt.
                    const xs = []; const ys = []; const bulges = [];
                    for (const [code, value] of e.pairs) {
                        if (code === 10) { xs.push(Number(value)); bulges.push(0); }
                        else if (code === 20) ys.push(Number(value));
                        else if (code === 42 && xs.length) bulges[xs.length - 1] = Number(value);
                    }
                    add(m, vertexList(xs, ys, bulges, (num(e, 70) & 1) === 1));
                    break;
                }
                case 'POLYLINE': {
                    const flags = num(e, 70);
                    if (flags & (16 | 64)) break; // Netze und Flaechenmodelle (3D)
                    const vertices = e.vertices || [];
                    add(m, vertexList(vertices.map(v => num(v, 10)), vertices.map(v => num(v, 20)), vertices.map(v => num(v, 42)), (flags & 1) === 1));
                    break;
                }
                case 'CIRCLE': add(m, arcPoints(num(e, 10), num(e, 20), num(e, 40), 0, Math.PI * 2, 72)); break;
                case 'ARC': add(m, arcPoints(num(e, 10), num(e, 20), num(e, 40), num(e, 50) * Math.PI / 180, num(e, 51) * Math.PI / 180)); break;
                case 'ELLIPSE': {
                    const cx = num(e, 10); const cy = num(e, 20); const mx = num(e, 11); const my = num(e, 21);
                    const ratio = num(e, 40, 1); const start = num(e, 41, 0); let end = num(e, 42, Math.PI * 2);
                    if (end <= start) end += Math.PI * 2;
                    const major = Math.hypot(mx, my); const rot = Math.atan2(my, mx);
                    const count = Math.max(12, Math.min(180, Math.ceil((end - start) / (Math.PI / 36))));
                    const list = [];
                    for (let i = 0; i <= count; i++) {
                        const t = start + (end - start) * (i / count);
                        const x = major * Math.cos(t); const y = major * ratio * Math.sin(t);
                        list.push([cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
                    }
                    add(m, list);
                    break;
                }
                case 'SPLINE': {
                    // Naeherung: Stuetzpunkte (11/21), sonst Kontrollpunkte (10/20) verbinden.
                    const fit = all(e, 11);
                    const xs = fit.length > 1 ? fit : all(e, 10);
                    const ys = fit.length > 1 ? all(e, 21) : all(e, 20);
                    add(m, xs.map((x, i) => [x, ys[i] ?? 0]), (num(e, 70) & 1) === 1);
                    break;
                }
                case 'SOLID': case '3DFACE': case 'TRACE': {
                    const corners = [[num(e, 10), num(e, 20)], [num(e, 11), num(e, 21)], [num(e, 13, num(e, 12)), num(e, 23, num(e, 22))], [num(e, 12), num(e, 22)]];
                    add(m, e.type === 'SOLID' || e.type === 'TRACE' ? corners : [corners[0], corners[1], corners[3], corners[2]], true);
                    break;
                }
                case 'TEXT': case 'ATTRIB': case 'MTEXT': {
                    const value = e.type === 'MTEXT' ? mtextPlain(e.pairs.filter(([code]) => code === 3).map(([, v]) => v).join('') + str(e, 1)) : str(e, 1);
                    const plain = dxfText(value).trim();
                    if (!plain) break;
                    const [x, y] = apply(m, num(e, 10), num(e, 20));
                    const scale = Math.hypot(m[0], m[1]) || 1;
                    let rotation = num(e, 50) * Math.PI / 180;
                    if (e.type === 'MTEXT' && e.pairs.some(([code]) => code === 11)) rotation = Math.atan2(num(e, 21), num(e, 11));
                    rotation += Math.atan2(m[1], m[0]);
                    texts.push({ x, y, height: (num(e, 40) || 2.5) * scale, rotation, lines: plain.split('\n').slice(0, 50), top: e.type === 'MTEXT' });
                    break;
                }
                case 'INSERT': case 'DIMENSION': {
                    const target = blocks.get(str(e, 2));
                    if (!target) break;
                    if (e.type === 'DIMENSION') { walk(target.entities, m, depth + 1); break; }
                    const sx = num(e, 41, 1); const sy = num(e, 42, 1); const rot = num(e, 50) * Math.PI / 180;
                    const columns = Math.max(1, Math.min(100, num(e, 70, 1))); const rows = Math.max(1, Math.min(100, num(e, 71, 1)));
                    const dx = num(e, 44); const dy = num(e, 45);
                    for (let r = 0; r < rows; r++) {
                        for (let c = 0; c < columns; c++) {
                            const cos = Math.cos(rot); const sin = Math.sin(rot);
                            const ox = c * dx; const oy = r * dy;
                            const place = [cos * sx, sin * sx, -sin * sy, cos * sy,
                                num(e, 10) + cos * ox - sin * oy - (cos * sx * target.base[0] - sin * sy * target.base[1]),
                                num(e, 20) + sin * ox + cos * oy - (sin * sx * target.base[0] + cos * sy * target.base[1])];
                            walk(target.entities, multiply(m, place), depth + 1);
                        }
                    }
                    break;
                }
                default: break;
            }
        }
    };
    walk(entities, IDENTITY, 0);
    return { paths, texts };
}

function dxfCanvas(drawing) {
    const { paths, texts } = flatten(drawing);
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    const grow = (x, y) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    };
    for (const path of paths) for (const [x, y] of path) grow(x, y);
    for (const text of texts) grow(text.x, text.y);
    const width = maxX - minX; const height = maxY - minY;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) fail('empty');
    const margin = TARGET * 0.02;
    const scale = (TARGET - margin * 2) / Math.max(width, height);
    const canvas = whiteCanvas(width * scale + margin * 2, height * scale + margin * 2);
    const ctx = canvas.getContext('2d');
    const px = x => margin + (x - minX) * scale;
    const py = y => canvas.height - margin - (y - minY) * scale; // DXF: Y nach oben
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = Math.max(1, TARGET / 2500);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    let pending = 0;
    ctx.beginPath();
    for (const path of paths) {
        ctx.moveTo(px(path[0][0]), py(path[0][1]));
        for (let i = 1; i < path.length; i++) ctx.lineTo(px(path[i][0]), py(path[i][1]));
        if (++pending >= 2000) { ctx.stroke(); ctx.beginPath(); pending = 0; }
    }
    ctx.stroke();
    ctx.fillStyle = '#111827';
    ctx.textBaseline = 'alphabetic';
    for (const text of texts) {
        const size = text.height * scale;
        if (size < 4 || size > canvas.height) continue;
        ctx.save();
        ctx.translate(px(text.x), py(text.y));
        ctx.rotate(-text.rotation);
        ctx.font = `${size}px sans-serif`;
        text.lines.forEach((line, index) => ctx.fillText(line, 0, (text.top ? index + 1 : index) * size * 1.25));
        ctx.restore();
    }
    return canvas;
}
