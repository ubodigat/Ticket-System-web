/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Etiketten > Vorlagen und Designer: WYSIWYG in Millimetern mit Ziehen, Groesse, Drehen, Ebenen, Gruppen, Sperren,
// Raster, Ausrichten, Rueckgaengig/Wiederholen, Zoom und Tastenkuerzeln. Gespeichert wird JSON; jede Aenderung
// ergibt auf dem Server eine neue Version.
import { Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { A, Api, confirmAction, dialog, emptyState, esc, fail, fmtDateTime, head, icons, label, treeOrder } from './core.js';
import { FONTS, LABEL_KINDS, PLACEHOLDERS, deviceData, labelSvg, loadQr, openLabelPrint, prepareQr, sampleData } from './label-render.js';

const MM = 3.7795; // Bildschirmpixel je mm bei 100 %
// Gaengige Etikettengroessen [Breite, Hoehe, Bezeichnung] -- Rollen fuer Thermo- und Etikettendrucker sowie A4-Boegen.
const PRESETS = [[50, 25, ''], [57, 32, 'DYMO 11354'], [60, 30, ''], [62, 29, 'Brother DK-11209'], [70, 36, ''], [89, 28, 'DYMO 99010'],
    [89, 36, 'DYMO 99012'], [90, 29, 'Brother DK-11201'], [90, 38, 'Brother DK-11208'], [54, 17, 'Brother DK-11204'], [100, 50, ''],
    [50.8, 25.4, 'Zebra 2" × 1"'], [76.2, 50.8, 'Zebra 3" × 2"'], [101.6, 50.8, 'Zebra 4" × 2"'], [101.6, 152.4, 'Zebra 4" × 6"'],
    [63.5, 38.1, 'Avery Zweckform L7160 (A4)'], [99.1, 38.1, 'Avery Zweckform L7163 (A4)'], [38.1, 21.2, 'Avery Zweckform L7651 (A4)'],
    [70, 37, 'Avery Zweckform 3474 (A4)'], [70, 41, 'Avery Zweckform 3481 (A4)'], [105, 48, 'Avery Zweckform 3424 (A4)']];
const uid = () => Utils.uid().slice(0, 8);

export function defaultDesign(kind = 'asset', width = 60, height = 30) {
    const qr = Math.min(height - 4, width * 0.45);
    const text = (id, y, content, size, weight = 400) => ({ id, type: 'text', x: qr + 4, y, w: Math.max(5, width - qr - 6), h: size * 0.45, text: content, fontSize: size, fontFamily: 'Arial', fontWeight: weight, align: 'left', valign: 'top', color: '#000000', wrap: false });
    if (kind === 'location') return { version: 1, width, height, background: '#ffffff', grid: 1, elements: [
        { id: uid(), type: 'qr', x: 2, y: 2, w: qr, h: qr, content: '{{location.url}}', ecc: 'M', color: '#000000' },
        text(uid(), 3, '{{location.name}}', 11, 700), text(uid(), 9, '{{location.path}}', 6), text(uid(), height - 7, '{{location.code}}', 9, 700)] };
    if (kind === 'inspection') return { version: 1, width, height, background: '#ffffff', grid: 1, elements: [
        { id: uid(), type: 'rect', x: 0.5, y: 0.5, w: width - 1, h: height - 1, radius: 1.5, stroke: '#000000', strokeWidth: 0.4 },
        { id: uid(), type: 'qr', x: 2, y: 2, w: qr, h: qr, content: '{{asset.url}}', ecc: 'M', color: '#000000' },
        text(uid(), 3, '{{inspection.title}}', 9, 700), text(uid(), 9, `${Lang.t('assetLabelNextDue')}: {{inspection.next_due}}`, 8, 700),
        text(uid(), 15, '{{asset.inventory_id}}', 7)] };
    return { version: 1, width, height, background: '#ffffff', grid: 1, elements: [
        { id: uid(), type: 'qr', x: 2, y: 2, w: qr, h: qr, content: '{{asset.url}}', ecc: 'M', color: '#000000' },
        text(uid(), 3, '{{company.name}}', 6), text(uid(), 7, '{{asset.inventory_id}}', 11, 700), text(uid(), 14, '{{asset.name}}', 7),
        { id: uid(), type: 'barcode', x: qr + 4, y: height - 9, w: Math.max(10, width - qr - 6), h: 7, content: '{{asset.inventory_id}}', showText: false, color: '#000000' }] };
}

// --- Vorlagenliste ---------------------------------------------------------------------------------------------
export async function renderLabels(root) {
    const [templatesResult, jobsResult] = await Promise.all([Api.templates(), Api.printJobs()]);
    const templates = templatesResult.ok ? templatesResult.data.templates || [] : [];
    const jobs = jobsResult.ok ? jobsResult.data.jobs || [] : [];
    for (const template of templates.filter(t => t.design)) await prepareQr(template.design, [sampleData()]);
    root.innerHTML = `
        ${head(Lang.t('assetNavLabels'), Lang.t('assetLabelsHint'), `
            <button type="button" class="btn-secondary" id="lb-location-print">${Icon('map-pin', 15)}<span>${esc(Lang.t('assetPrintLocationLabels'))}</span></button>
            ${A.can.labels ? `<button type="button" class="btn-primary" id="lb-new">${Icon('plus', 15)}<span>${esc(Lang.t('assetNewTemplate'))}</span></button>` : ''}`)}
        <section class="card asset-card">
            <h2 class="asset-card-title">${esc(Lang.t('assetTemplates'))}</h2>
            ${templates.length ? `<div class="asset-template-grid">${templates.map(t => `
                <article class="asset-template${t.archived ? ' is-archived' : ''}" data-id="${esc(t.id)}">
                    <div class="asset-template-preview">${t.design ? labelSvg(t.design, sampleData(), { className: 'asset-preview-svg' }) : ''}</div>
                    <div class="asset-template-meta">
                        <strong>${esc(t.name)}</strong>
                        <span class="hint">${esc(label('assetLabelKind_', t.kind))} · ${Utils.esc(t.design ? `${t.design.width} × ${t.design.height} mm` : '')} · v${Utils.esc(t.version)}${t.is_default ? ` · ${esc(Lang.t('assetDefault'))}` : ''}</span>
                    </div>
                    ${A.can.labels ? `<div class="asset-template-actions">
                        <a class="btn-secondary btn-sm" href="#label/${esc(t.id)}">${Icon('pencil', 14)}<span>${esc(Lang.t('edit'))}</span></a>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-copy title="${esc(Lang.t('assetDuplicate'))}" aria-label="${esc(Lang.t('assetDuplicate'))}">${Icon('copy', 14)}</button>
                        ${t.is_default ? '' : `<button type="button" class="btn-ghost btn-icon btn-sm" data-default title="${esc(Lang.t('assetMakeDefault'))}" aria-label="${esc(Lang.t('assetMakeDefault'))}">${Icon('star', 14)}</button>`}
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-delete title="${esc(Lang.t('delete'))}" aria-label="${esc(Lang.t('delete'))}">${Icon('trash-2', 14)}</button></div>` : ''}
                </article>`).join('')}</div>` : emptyState('tag', Lang.t('assetNoTemplatesYet'))}
        </section>
        <section class="card asset-card">
            <h2 class="asset-card-title">${esc(Lang.t('assetPrintHistory'))}</h2>
            ${jobs.length ? `<div class="asset-table-wrap"><table class="asset-table"><thead><tr><th>${esc(Lang.t('assetDate'))}</th><th>${esc(Lang.t('assetTemplate'))}</th>
                <th>${esc(Lang.t('assetOutput'))}</th><th class="col-num">${esc(Lang.t('assetQuantity'))}</th><th>${esc(Lang.t('assetPrintedBy'))}</th></tr></thead><tbody>${jobs.map(job => `
                <tr><td>${esc(fmtDateTime(job.created_at))}</td><td>${esc(job.template_name)} <span class="hint">v${Utils.esc(job.template_version)}</span></td>
                    <td>${esc(label('assetOutput_', job.output))} · ${esc(label('assetTarget_', job.target_type))}</td><td class="col-num">${Utils.esc(job.item_count)}</td><td>${esc(job.printed_by_username)}</td></tr>`).join('')}
            </tbody></table></div>` : `<p class="hint">${esc(Lang.t('assetNoPrintJobs'))}</p>`}
        </section>`;
    root.querySelector('#lb-new')?.addEventListener('click', () => openNewTemplate());
    root.querySelector('#lb-location-print').onclick = () => pickLocations(ids => openLabelPrint({ target: 'location', ids }));
    root.querySelectorAll('.asset-template').forEach(card => {
        const template = templates.find(t => t.id === card.dataset.id);
        card.querySelector('[data-copy]')?.addEventListener('click', async () => {
            const result = await Api.createTemplate({ name: `${template.name} (${Lang.t('assetCopySuffix')})`.slice(0, 128), kind: template.kind, design: template.design });
            if (!result.ok) return fail(result);
            renderLabels(root);
        });
        card.querySelector('[data-default]')?.addEventListener('click', async () => {
            const result = await Api.updateTemplate(template.id, { is_default: true });
            if (!result.ok) return fail(result);
            renderLabels(root);
        });
        card.querySelector('[data-delete]')?.addEventListener('click', async () => {
            if (!(await confirmAction(Lang.format('assetDeleteTemplateConfirm', { name: template.name })))) return;
            const result = await Api.deleteTemplate(template.id);
            if (!result.ok) return fail(result);
            renderLabels(root);
        });
    });
    icons();
}

// Auswahl der Standorte; gedruckt wird ueber das Drucker-Symbol im Kopf des Dialogs.
function pickLocations(done) {
    const places = treeOrder(A.locations.filter(place => !place.archived));
    const go = () => {
        const ids = [...modal.querySelectorAll('[data-location]:checked')].map(box => box.value);
        if (!ids.length) return UI.toast(Lang.t('assetNoLocationSelected'));
        modal.remove();
        done(ids);
    };
    const modal = dialog({
        id: 'asset-location-pick', icon: 'map-pin', size: 'md', title: Lang.t('assetPrintLocationLabels'),
        headerButtons: places.length ? [{ id: 'lp-go', icon: 'printer', title: Lang.t('assetPrintSelectedLocations'), onClick: go }] : [],
        body: places.length ? `<div class="asset-pick">
            <div class="asset-pick-bar">
                <label class="asset-pick-all"><input type="checkbox" id="lp-all"><span>${esc(Lang.t('assetSelectAllLocations'))}</span></label>
                <span class="asset-pick-count" id="lp-count" aria-live="polite"></span>
            </div>
            <div class="asset-check-list">${places.map(({ node, depth }) => `
                <label class="asset-check-item asset-depth-${Math.min(depth, 6)}">
                    <input type="checkbox" data-location value="${esc(node.id)}">
                    <span class="asset-check-icon">${Icon(depth ? 'corner-down-right' : 'map-pin', 14)}</span>
                    <span class="asset-check-name">${esc(node.name)}</span>${node.code ? `<code>${esc(node.code)}</code>` : ''}
                </label>`).join('')}</div>
            <p class="hint asset-pick-hint">${Icon('printer', 13)}<span>${esc(Lang.t('assetLocationPrintHint'))}</span></p>
        </div>` : emptyState('map-pin', Lang.t('assetNoLocations'))
    });
    const boxes = [...modal.querySelectorAll('[data-location]')];
    const all = modal.querySelector('#lp-all');
    const count = modal.querySelector('#lp-count');
    const update = () => {
        const checked = boxes.filter(box => box.checked).length;
        if (count) count.textContent = Lang.format('assetSelectedCount', { count: checked });
        if (all) { all.checked = checked === boxes.length; all.indeterminate = checked > 0 && checked < boxes.length; }
        modal.querySelector('#lp-go')?.classList.toggle('is-ready', checked > 0);
    };
    boxes.forEach(box => box.addEventListener('change', update));
    all?.addEventListener('change', () => { boxes.forEach(box => { box.checked = all.checked; }); update(); });
    update();
    icons();
}

function openNewTemplate() {
    const modal = dialog({
        id: 'asset-template-new', icon: 'tag', size: 'md', title: Lang.t('assetNewTemplate'),
        body: `<div class="form-grid">
            <div class="field field-wide"><label for="tn-name">${esc(Lang.t('name'))}</label><input type="text" id="tn-name" maxlength="128" value="${esc(Lang.t('assetDefaultTemplateName'))}"></div>
            <div class="field"><label for="tn-kind">${esc(Lang.t('assetLabelKind'))}</label><select id="tn-kind">${LABEL_KINDS.map(kind => `<option value="${kind}">${esc(label('assetLabelKind_', kind))}</option>`).join('')}</select></div>
            <div class="field"><label for="tn-preset">${esc(Lang.t('assetLabelSize'))}</label><select id="tn-preset">${PRESETS.map(([w, h, name], i) => `<option value="${i}"${w === 60 && h === 30 ? ' selected' : ''}>${name ? `${esc(name)} – ` : ''}${w} × ${h} mm</option>`).join('')}<option value="custom">${esc(Lang.t('assetCustomSize'))}</option></select></div>
            <div class="field" data-custom hidden><label for="tn-w">${esc(Lang.t('assetWidthMm'))}</label><input type="number" id="tn-w" min="5" max="300" step="0.1" value="60"></div>
            <div class="field" data-custom hidden><label for="tn-h">${esc(Lang.t('assetHeightMm'))}</label><input type="number" id="tn-h" min="5" max="300" step="0.1" value="30"></div>
        </div>
        <div class="modal-footer modal-footer-visible"><button type="button" class="btn-primary" id="tn-go">${Icon('check', 15)}<span>${esc(Lang.t('assetCreateAndEdit'))}</span></button></div>`
    });
    modal.querySelector('#tn-preset').onchange = event => modal.querySelectorAll('[data-custom]').forEach(field => { field.hidden = event.target.value !== 'custom'; });
    modal.querySelector('#tn-go').onclick = async () => {
        const preset = modal.querySelector('#tn-preset').value;
        const [w, h] = preset === 'custom' ? [Number(modal.querySelector('#tn-w').value), Number(modal.querySelector('#tn-h').value)] : PRESETS[Number(preset)];
        if (!(w >= 5 && w <= 300 && h >= 5 && h <= 300)) return UI.toast(Lang.t('assetSizeInvalid'));
        const kind = modal.querySelector('#tn-kind').value;
        const result = await Api.createTemplate({ name: modal.querySelector('#tn-name').value.trim() || Lang.t('assetDefaultTemplateName'), kind, design: defaultDesign(kind, w, h) });
        if (!result.ok) return fail(result);
        modal.remove();
        location.hash = `label/${result.data.id}`;
    };
}

// --- Designer --------------------------------------------------------------------------------------------------
let cleanup = null;
export function leaveDesigner() { cleanup?.(); cleanup = null; }

export async function renderDesigner(root, id) {
    leaveDesigner();
    const result = await Api.templates();
    const template = result.ok ? (result.data.templates || []).find(t => t.id === id) : null;
    if (!template || !template.design) { root.innerHTML = emptyState('tag', Lang.t('assetTemplateNotFound')); return; }
    const st = {
        design: JSON.parse(JSON.stringify(template.design)), name: template.name, kind: template.kind, version: template.version,
        selected: [], zoom: 1, snap: true, showGrid: true, undo: [], redo: [], clipboard: null, dirty: false, data: sampleData()
    };
    const customFields = A.categories.flatMap(category => (category.fields || []).map(field => ({ key: `asset.custom.${field.key}`, label: `${category.name}: ${field.label}` })));
    root.innerHTML = `
        <a class="asset-back" href="#labels">${Icon('arrow-left', 14)}<span>${esc(Lang.t('assetBackToTemplates'))}</span></a>
        <div class="asset-designer" tabindex="-1">
            <div class="ld-top">
                <input type="text" id="ld-name" class="ld-name" maxlength="128" value="${esc(st.name)}" aria-label="${esc(Lang.t('name'))}">
                <select id="ld-kind" aria-label="${esc(Lang.t('assetLabelKind'))}">${LABEL_KINDS.map(kind => `<option value="${kind}"${kind === st.kind ? ' selected' : ''}>${esc(label('assetLabelKind_', kind))}</option>`).join('')}</select>
                <span class="hint" id="ld-version">v${Utils.esc(st.version)}</span>
                <span class="toolbar-spacer"></span>
                <button type="button" class="btn-ghost btn-sm" id="ld-versions">${Icon('history', 14)}<span>${esc(Lang.t('assetVersions'))}</span></button>
                <button type="button" class="btn-ghost btn-sm" id="ld-sample">${Icon('scan-eye', 14)}<span>${esc(Lang.t('assetPreviewWithDevice'))}</span></button>
                <button type="button" class="btn-primary btn-sm" id="ld-save">${Icon('save', 14)}<span>${esc(Lang.t('save'))}</span></button>
            </div>
            <div class="ld-toolbar" role="toolbar" aria-label="${esc(Lang.t('assetDesignerTools'))}">
                ${tool('undo', 'undo-2', 'assetUndo', 'Ctrl+Z')}${tool('redo', 'redo-2', 'assetRedo', 'Ctrl+Y')}<span class="ld-sep"></span>
                ${tool('zoom-out', 'zoom-out', 'assetZoomOut', '-')}<button type="button" class="btn-ghost btn-sm ld-zoom" id="ld-zoom-fit" title="${esc(Lang.t('assetZoomFit'))}">100 %</button>${tool('zoom-in', 'zoom-in', 'assetZoomIn', '+')}<span class="ld-sep"></span>
                ${tool('grid', 'grid-3x3', 'assetShowGrid', '')}${tool('snap', 'magnet', 'assetSnapToGrid', '')}<span class="ld-sep"></span>
                ${tool('align-left', 'align-start-vertical', 'assetAlignLeft', '')}${tool('align-hcenter', 'align-center-vertical', 'assetAlignCenter', '')}${tool('align-right', 'align-end-vertical', 'assetAlignRight', '')}
                ${tool('align-top', 'align-start-horizontal', 'assetAlignTop', '')}${tool('align-vmiddle', 'align-center-horizontal', 'assetAlignMiddle', '')}${tool('align-bottom', 'align-end-horizontal', 'assetAlignBottom', '')}<span class="ld-sep"></span>
                ${tool('group', 'group', 'assetGroup', 'Ctrl+G')}${tool('ungroup', 'ungroup', 'assetUngroup', 'Ctrl+Shift+G')}${tool('lock', 'lock', 'assetLock', 'Ctrl+L')}<span class="ld-sep"></span>
                ${tool('forward', 'bring-to-front', 'assetBringForward', 'Ctrl+]')}${tool('backward', 'send-to-back', 'assetSendBackward', 'Ctrl+[')}${tool('duplicate', 'copy', 'assetDuplicate', 'Ctrl+D')}${tool('delete', 'trash-2', 'delete', 'Del')}
            </div>
            <div class="ld-body">
                <aside class="ld-panel ld-left">
                    <h3>${esc(Lang.t('assetAddElement'))}</h3>
                    <div class="ld-add">
                        ${add('text', 'type', 'assetElText')}${add('qr', 'qr-code', 'assetElQr')}${add('barcode', 'barcode', 'assetElBarcode')}
                        ${add('image', 'image', 'assetElImage')}${add('rect', 'square', 'assetElRect')}${add('ellipse', 'circle', 'assetElEllipse')}${add('line', 'minus', 'assetElLine')}
                    </div>
                    <input type="file" id="ld-image-file" accept="image/png,image/jpeg,image/svg+xml,image/gif,image/webp" hidden>
                    <h3>${esc(Lang.t('assetPlaceholders'))}</h3>
                    <select id="ld-placeholder" aria-label="${esc(Lang.t('assetPlaceholders'))}"><option value="">${esc(Lang.t('assetInsertPlaceholder'))}</option>
                        ${Object.entries(PLACEHOLDERS).map(([group, keys]) => `<optgroup label="${esc(label('assetPlaceholderGroup_', group))}">${keys.map(key => `<option value="${key}">{{${key}}}</option>`).join('')}</optgroup>`).join('')}
                        ${customFields.length ? `<optgroup label="${esc(Lang.t('assetCustomFields'))}">${customFields.map(field => `<option value="${esc(field.key)}">${esc(field.label)}</option>`).join('')}</optgroup>` : ''}</select>
                    <p class="hint">${esc(Lang.t('assetPlaceholderHint'))}</p>
                    <h3>${esc(Lang.t('assetLayers'))}</h3>
                    <ol class="ld-layers" id="ld-layers"></ol>
                </aside>
                <div class="ld-stage" id="ld-stage"><div class="ld-canvas" id="ld-canvas"></div></div>
                <aside class="ld-panel ld-right" id="ld-props"></aside>
            </div>
            <p class="hint ld-shortcuts">${esc(Lang.t('assetDesignerShortcuts'))}</p>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const canvas = $('#ld-canvas');
    const stage = $('#ld-stage');
    const byId = elementId => st.design.elements.find(element => element.id === elementId);
    const selection = () => st.selected.map(byId).filter(Boolean);
    const snapshot = () => JSON.stringify(st.design);
    const commit = before => { if (before !== snapshot()) { st.undo.push(before); if (st.undo.length > 100) st.undo.shift(); st.redo = []; st.dirty = true; } };
    const change = fn => { const before = snapshot(); fn(); commit(before); draw(); };
    const snapValue = value => (st.snap ? Math.round(value / (st.design.grid || 1)) * (st.design.grid || 1) : Math.round(value * 10) / 10);

    // Zeichnen: Inhalt, Raster und Auswahl in einem SVG (Masse in mm, Bildschirmgroesse ueber width/height).
    const draw = () => {
        const d = st.design;
        const px = MM * st.zoom;
        const grid = d.grid || 1;
        const content = labelSvg(d, st.data, { editing: true }).replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
        const handles = selectionOverlay();
        canvas.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" class="ld-svg" width="${Math.round(d.width * px)}" height="${Math.round(d.height * px)}" viewBox="0 0 ${Utils.esc(d.width)} ${Utils.esc(d.height)}">
            <defs><pattern id="ld-grid" width="${Utils.esc(grid)}" height="${Utils.esc(grid)}" patternUnits="userSpaceOnUse"><path d="M ${Utils.esc(grid)} 0 L 0 0 0 ${Utils.esc(grid)}" fill="none" stroke="#9aa4b5" stroke-width="${0.6 / px}" opacity="0.55"/></pattern></defs>
            ${content}
            ${st.showGrid ? `<rect x="0" y="0" width="${Utils.esc(d.width)}" height="${Utils.esc(d.height)}" fill="url(#ld-grid)" pointer-events="none"/>` : ''}
            <rect x="0" y="0" width="${Utils.esc(d.width)}" height="${Utils.esc(d.height)}" fill="none" stroke="#6b7385" stroke-width="${1 / px}" pointer-events="none"/>
            ${handles}</svg>`;
        $('#ld-zoom-fit').textContent = `${Math.round(st.zoom * 100)} %`;
        root.querySelector('[data-tool="grid"]').classList.toggle('is-on', st.showGrid);
        root.querySelector('[data-tool="snap"]').classList.toggle('is-on', st.snap);
        root.querySelector('[data-tool="undo"]').disabled = !st.undo.length;
        root.querySelector('[data-tool="redo"]').disabled = !st.redo.length;
        drawLayers();
        drawProps();
    };
    const selectionOverlay = () => {
        const items = selection();
        if (!items.length) return '';
        const px = MM * st.zoom;
        const stroke = 1.2 / px; const size = 8 / px;
        let out = items.map(el => `<rect x="${el.x}" y="${el.y}" width="${Math.max(el.w, 0.01)}" height="${Math.max(el.h, 0.01)}" fill="none" stroke="#2f80ed" stroke-width="${stroke}" stroke-dasharray="${3 / px} ${2 / px}" pointer-events="none"${el.rotation ? ` transform="rotate(${Number(el.rotation)} ${Number(el.x) + el.w / 2} ${Number(el.y) + el.h / 2})"` : ''}/>`).join('');
        if (items.length === 1 && !items[0].locked) {
            const el = items[0];
            const points = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };
            const rotate = el.rotation ? ` transform="rotate(${Number(el.rotation)} ${Number(el.x) + el.w / 2} ${Number(el.y) + el.h / 2})"` : '';
            out += `<g${rotate}>${Object.entries(points).map(([key, [fx, fy]]) => `<rect class="ld-handle ld-h-${key}" data-handle="${key}" x="${el.x + el.w * fx - size / 2}" y="${el.y + el.h * fy - size / 2}" width="${size}" height="${size}" fill="#ffffff" stroke="#2f80ed" stroke-width="${stroke}"/>`).join('')}
                <line x1="${el.x + el.w / 2}" y1="${el.y}" x2="${el.x + el.w / 2}" y2="${el.y - 14 / px}" stroke="#2f80ed" stroke-width="${stroke}" pointer-events="none"/>
                <circle class="ld-handle ld-rotate" data-handle="rotate" cx="${el.x + el.w / 2}" cy="${el.y - 14 / px}" r="${size / 1.6}" fill="#2f80ed"/></g>`;
        }
        return out;
    };
    const drawLayers = () => {
        $('#ld-layers').innerHTML = [...st.design.elements].reverse().map(el => `
            <li class="${st.selected.includes(el.id) ? 'is-selected' : ''}" data-id="${esc(el.id)}">
                <button type="button" class="ld-layer-main" data-pick>${Icon(TYPE_ICONS[el.type] || 'square', 13)}<span>${esc(el.name || layerName(el))}</span>${el.group ? `<small>${esc(Lang.t('assetGroupShort'))}</small>` : ''}</button>
                <button type="button" class="btn-ghost btn-icon btn-sm" data-hide title="${esc(Lang.t(el.hidden ? 'assetShow' : 'assetHide'))}" aria-label="${esc(Lang.t(el.hidden ? 'assetShow' : 'assetHide'))}">${Icon(el.hidden ? 'eye-off' : 'eye', 13)}</button>
                <button type="button" class="btn-ghost btn-icon btn-sm" data-lock title="${esc(Lang.t(el.locked ? 'assetUnlock' : 'assetLock'))}" aria-label="${esc(Lang.t(el.locked ? 'assetUnlock' : 'assetLock'))}">${Icon(el.locked ? 'lock' : 'lock-open', 13)}</button>
            </li>`).join('') || `<li class="hint">${esc(Lang.t('assetNoElements'))}</li>`;
        $('#ld-layers').querySelectorAll('li[data-id]').forEach(item => {
            const el = byId(item.dataset.id);
            item.querySelector('[data-pick]').onclick = event => { select(el.id, event.shiftKey); };
            item.querySelector('[data-hide]').onclick = () => change(() => { el.hidden = !el.hidden; });
            item.querySelector('[data-lock]').onclick = () => change(() => { el.locked = !el.locked; });
        });
        icons();
    };
    const select = (elementId, additive = false) => {
        const el = byId(elementId);
        const members = el?.group ? st.design.elements.filter(other => other.group === el.group).map(other => other.id) : [elementId];
        if (additive) st.selected = st.selected.includes(elementId) ? st.selected.filter(x => !members.includes(x)) : [...new Set([...st.selected, ...members])];
        else st.selected = members;
        draw();
    };

    // Eigenschaften: Etikett ohne Auswahl, sonst das gewaehlte Element.
    const drawProps = () => {
        const panel = $('#ld-props');
        const items = selection();
        const d = st.design;
        if (!items.length) {
            panel.innerHTML = `<h3>${esc(Lang.t('assetLabelProps'))}</h3><div class="ld-props">
                ${numField('width', Lang.t('assetWidthMm'), d.width, 5, 300, 0.1)}${numField('height', Lang.t('assetHeightMm'), d.height, 5, 300, 0.1)}
                ${numField('grid', Lang.t('assetGridMm'), d.grid || 1, 0.25, 20, 0.25)}
                <label class="ld-prop"><span>${esc(Lang.t('assetBackground'))}</span><input type="color" data-label="background" value="${esc(d.background || '#ffffff')}"></label></div>
                <p class="hint">${esc(Lang.t('assetSelectElementHint'))}</p>`;
            panel.querySelectorAll('[data-label]').forEach(input => input.onchange = () => change(() => {
                const key = input.dataset.label;
                d[key] = key === 'background' ? input.value : Math.max(Number(input.min) || 0, Math.min(Number(input.max) || 300, Number(input.value) || d[key]));
            }));
            return;
        }
        if (items.length > 1) {
            panel.innerHTML = `<h3>${esc(Lang.format('assetElementsSelected', { count: items.length }))}</h3><p class="hint">${esc(Lang.t('assetMultiHint'))}</p>`;
            return;
        }
        const el = items[0];
        const typeProps = {
            text: () => `<label class="ld-prop ld-wide"><span>${esc(Lang.t('assetText'))}</span><textarea data-prop="text" rows="3">${esc(el.text || '')}</textarea></label>
                <label class="ld-prop ld-wide"><span>${esc(Lang.t('assetFont'))}</span><select data-prop="fontFamily">${FONTS.map(font => `<option${font === el.fontFamily ? ' selected' : ''}>${esc(font)}</option>`).join('')}</select></label>
                ${numField('fontSize', Lang.t('assetFontSizePt'), el.fontSize || 10, 3, 120, 0.5, 'prop')}${numField('lineHeight', Lang.t('assetLineHeight'), el.lineHeight || 1.2, 0.8, 3, 0.1, 'prop')}
                <div class="ld-prop ld-wide ld-toggles">${toggle('fontWeight', 'bold', Lang.t('assetBold'), String(el.fontWeight) === '700')}${toggle('italic', 'italic', Lang.t('assetItalic'), !!el.italic)}${toggle('underline', 'underline', Lang.t('assetUnderline'), !!el.underline)}${toggle('wrap', 'wrap-text', Lang.t('assetWrap'), !!el.wrap)}</div>
                <label class="ld-prop"><span>${esc(Lang.t('assetAlign'))}</span><select data-prop="align">${['left', 'center', 'right'].map(v => `<option value="${v}"${(el.align || 'left') === v ? ' selected' : ''}>${esc(label('assetAlign_', v))}</option>`).join('')}</select></label>
                <label class="ld-prop"><span>${esc(Lang.t('assetVAlign'))}</span><select data-prop="valign">${['top', 'middle', 'bottom'].map(v => `<option value="${v}"${(el.valign || 'top') === v ? ' selected' : ''}>${esc(label('assetAlign_', v))}</option>`).join('')}</select></label>
                <label class="ld-prop"><span>${esc(Lang.t('assetColor'))}</span><input type="color" data-prop="color" value="${esc(el.color || '#000000')}"></label>`,
            qr: () => `<label class="ld-prop ld-wide"><span>${esc(Lang.t('assetContent'))}</span><input type="text" data-prop="content" value="${esc(el.content || '')}"></label>
                <label class="ld-prop"><span>${esc(Lang.t('assetEcc'))}</span><select data-prop="ecc">${['L', 'M', 'Q', 'H'].map(v => `<option${(el.ecc || 'M') === v ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
                <label class="ld-prop"><span>${esc(Lang.t('assetColor'))}</span><input type="color" data-prop="color" value="${esc(el.color || '#000000')}"></label>
                <p class="hint ld-wide">${esc(Lang.t('assetQrPrivacyHint'))}</p>`,
            barcode: () => `<label class="ld-prop ld-wide"><span>${esc(Lang.t('assetContent'))}</span><input type="text" data-prop="content" value="${esc(el.content || '')}"></label>
                <div class="ld-prop ld-wide ld-toggles">${toggle('showText', 'type', Lang.t('assetShowText'), el.showText !== false)}</div>
                <label class="ld-prop"><span>${esc(Lang.t('assetColor'))}</span><input type="color" data-prop="color" value="${esc(el.color || '#000000')}"></label>
                <p class="hint ld-wide">${esc(Lang.t('assetBarcodeHint'))}</p>`,
            image: () => `<button type="button" class="btn-secondary btn-sm ld-wide" data-replace-image>${Icon('image', 14)}<span>${esc(Lang.t('assetReplaceImage'))}</span></button>
                <label class="ld-prop"><span>${esc(Lang.t('assetImageFit'))}</span><select data-prop="fit"><option value="contain"${el.fit !== 'fill' ? ' selected' : ''}>${esc(Lang.t('assetFitContain'))}</option><option value="fill"${el.fit === 'fill' ? ' selected' : ''}>${esc(Lang.t('assetFitFill'))}</option></select></label>`,
            rect: () => shapeProps(el, true), ellipse: () => shapeProps(el, false),
            line: () => `<label class="ld-prop"><span>${esc(Lang.t('assetStroke'))}</span><input type="color" data-prop="stroke" value="${esc(el.stroke || '#000000')}"></label>${numField('strokeWidth', Lang.t('assetStrokeWidth'), el.strokeWidth ?? 0.3, 0.05, 10, 0.05, 'prop')}`
        };
        panel.innerHTML = `<h3>${esc(label('assetElType_', el.type))}</h3><div class="ld-props">
            <label class="ld-prop ld-wide"><span>${esc(Lang.t('name'))}</span><input type="text" data-prop="name" maxlength="80" value="${esc(el.name || '')}" placeholder="${esc(layerName(el))}"></label>
            ${numField('x', 'X (mm)', el.x, -500, 1000, 0.1, 'geo')}${numField('y', 'Y (mm)', el.y, -500, 1000, 0.1, 'geo')}
            ${numField('w', Lang.t(el.type === 'line' ? 'assetDeltaX' : 'assetWidthMm'), el.w, el.type === 'line' ? -1000 : 0.5, 1000, 0.1, 'geo')}${numField('h', Lang.t(el.type === 'line' ? 'assetDeltaY' : 'assetHeightMm'), el.h, el.type === 'line' ? -1000 : 0.5, 1000, 0.1, 'geo')}
            ${numField('rotation', Lang.t('assetRotation'), el.rotation || 0, -360, 360, 1, 'geo')}
            ${typeProps[el.type]?.() || ''}</div>`;
        panel.querySelectorAll('[data-geo]').forEach(input => input.onchange = () => change(() => {
            const n = Number(input.value);
            if (!Number.isFinite(n)) return;
            el[input.dataset.geo] = input.dataset.geo === 'rotation' ? ((n % 360) + 360) % 360 : n;
            if (el.type === 'qr' && ['w', 'h'].includes(input.dataset.geo)) { el.w = n; el.h = n; }
        }));
        panel.querySelectorAll('[data-prop]').forEach(input => {
            const apply = () => change(() => {
                const key = input.dataset.prop;
                if (input.type === 'number') { const n = Number(input.value); if (Number.isFinite(n)) el[key] = n; } else el[key] = input.value;
                if (key === 'name' && !input.value.trim()) delete el.name;
            });
            input.addEventListener(input.tagName === 'TEXTAREA' || input.type === 'text' ? 'change' : 'input', apply);
            if (input.dataset.prop === 'content' || input.dataset.prop === 'text') input.addEventListener('change', () => refreshQr());
        });
        panel.querySelectorAll('[data-flag]').forEach(btn => btn.onclick = () => change(() => {
            const key = btn.dataset.flag;
            if (key === 'fontWeight') el.fontWeight = String(el.fontWeight) === '700' ? 400 : 700;
            else if (key === 'showText') el.showText = el.showText === false;
            else el[key] = !el[key];
        }));
        panel.querySelectorAll('[data-shape]').forEach(input => input.onchange = () => change(() => {
            const key = input.dataset.shape;
            if (key === 'fillOn') el.fill = input.checked ? (el.fill || '#000000') : null;
            else if (key === 'strokeOn') el.stroke = input.checked ? (el.stroke || '#000000') : null;
            else if (input.type === 'color') el[key] = input.value;
            else { const n = Number(input.value); if (Number.isFinite(n)) el[key] = n; }
        }));
        panel.querySelector('[data-replace-image]')?.addEventListener('click', () => pickImage(src => change(() => { el.src = src; })));
        icons();
    };
    const shapeProps = (el, rect) => `
        <label class="ld-prop"><span><input type="checkbox" data-shape="fillOn"${el.fill ? ' checked' : ''}> ${esc(Lang.t('assetFill'))}</span><input type="color" data-shape="fill" value="${esc(el.fill || '#000000')}"></label>
        <label class="ld-prop"><span><input type="checkbox" data-shape="strokeOn"${el.stroke ? ' checked' : ''}> ${esc(Lang.t('assetStroke'))}</span><input type="color" data-shape="stroke" value="${esc(el.stroke || '#000000')}"></label>
        <label class="ld-prop"><span>${esc(Lang.t('assetStrokeWidth'))}</span><input type="number" data-shape="strokeWidth" min="0" max="10" step="0.05" value="${Utils.esc(el.strokeWidth ?? 0.3)}"></label>
        ${rect ? `<label class="ld-prop"><span>${esc(Lang.t('assetRadius'))}</span><input type="number" data-shape="radius" min="0" max="50" step="0.1" value="${Utils.esc(el.radius || 0)}"></label>` : ''}`;
    const refreshQr = async () => { await prepareQr(st.design, [st.data]); draw(); };

    // Elemente hinzufuegen.
    const addElement = (type, extra = {}) => change(() => {
        const d = st.design;
        const base = { id: uid(), type, x: Math.min(4, d.width / 4), y: Math.min(4, d.height / 4), w: Math.min(30, d.width / 2), h: Math.min(8, d.height / 3) };
        const presets = {
            text: { text: Lang.t('assetElText'), fontSize: 9, fontFamily: 'Arial', fontWeight: 400, align: 'left', valign: 'top', color: '#000000' },
            qr: { w: Math.min(18, d.height - 2), h: Math.min(18, d.height - 2), content: '{{asset.url}}', ecc: 'M', color: '#000000' },
            barcode: { w: Math.min(40, d.width - 4), h: Math.min(10, d.height / 2), content: '{{asset.inventory_id}}', showText: true, color: '#000000' },
            image: { w: Math.min(20, d.width / 2), h: Math.min(12, d.height / 2), fit: 'contain' },
            rect: { stroke: '#000000', strokeWidth: 0.3, radius: 0 }, ellipse: { w: 10, h: 10, stroke: '#000000', strokeWidth: 0.3 },
            line: { w: Math.min(30, d.width - 4), h: 0, stroke: '#000000', strokeWidth: 0.3 }
        };
        const element = { ...base, ...presets[type], ...extra };
        d.elements.push(element);
        st.selected = [element.id];
    });
    const pickImage = done => {
        const input = $('#ld-image-file');
        input.value = '';
        input.onchange = () => {
            const file = input.files[0];
            if (!file) return;
            if (file.size > 250 * 1024) return UI.toast(Lang.t('assetImageTooLarge'));
            const reader = new FileReader();
            reader.onload = () => done(String(reader.result));
            reader.readAsDataURL(file);
        };
        input.click();
    };
    root.querySelectorAll('[data-add]').forEach(btn => btn.onclick = async () => {
        const type = btn.dataset.add;
        if (type === 'image') return pickImage(src => addElement('image', { src }));
        addElement(type);
        if (['qr'].includes(type)) refreshQr();
    });
    $('#ld-placeholder').onchange = event => {
        const key = event.target.value;
        event.target.value = '';
        if (!key) return;
        const el = selection()[0];
        const token = `{{${key}}}`;
        if (el && el.type === 'text') change(() => { el.text = `${el.text || ''}${el.text ? ' ' : ''}${token}`; });
        else if (el && ['qr', 'barcode'].includes(el.type)) { change(() => { el.content = token; }); refreshQr(); }
        else addElement('text', { text: token });
    };

    // Werkzeugleiste.
    const align = mode => change(() => {
        const items = selection().filter(el => !el.locked);
        if (!items.length) return;
        const single = items.length === 1;
        const box = single ? { x1: 0, y1: 0, x2: st.design.width, y2: st.design.height }
            : { x1: Math.min(...items.map(el => el.x)), y1: Math.min(...items.map(el => el.y)), x2: Math.max(...items.map(el => el.x + el.w)), y2: Math.max(...items.map(el => el.y + el.h)) };
        items.forEach(el => {
            if (mode === 'left') el.x = box.x1;
            if (mode === 'right') el.x = box.x2 - el.w;
            if (mode === 'hcenter') el.x = (box.x1 + box.x2) / 2 - el.w / 2;
            if (mode === 'top') el.y = box.y1;
            if (mode === 'bottom') el.y = box.y2 - el.h;
            if (mode === 'vmiddle') el.y = (box.y1 + box.y2) / 2 - el.h / 2;
            el.x = Math.round(el.x * 100) / 100; el.y = Math.round(el.y * 100) / 100;
        });
    });
    const move = (dx, dy) => change(() => selection().filter(el => !el.locked).forEach(el => { el.x = Math.round((el.x + dx) * 100) / 100; el.y = Math.round((el.y + dy) * 100) / 100; }));
    const reorder = delta => change(() => {
        const list = st.design.elements;
        const ids = new Set(st.selected);
        const order = delta > 0 ? [...list.keys()].reverse() : [...list.keys()];
        for (const index of order) {
            if (!ids.has(list[index].id)) continue;
            const target = index + delta;
            if (target < 0 || target >= list.length || ids.has(list[target].id)) continue;
            [list[index], list[target]] = [list[target], list[index]];
        }
    });
    const duplicate = (items = selection()) => change(() => {
        const groupMap = new Map();
        const copies = items.map(el => {
            const copy = JSON.parse(JSON.stringify(el));
            copy.id = uid(); copy.x += 2; copy.y += 2; copy.locked = false;
            if (copy.group) { if (!groupMap.has(copy.group)) groupMap.set(copy.group, uid()); copy.group = groupMap.get(copy.group); }
            return copy;
        });
        st.design.elements.push(...copies);
        st.selected = copies.map(copy => copy.id);
    });
    const remove = () => change(() => {
        const ids = new Set(selection().filter(el => !el.locked).map(el => el.id));
        st.design.elements = st.design.elements.filter(el => !ids.has(el.id));
        st.selected = [];
    });
    const setZoom = zoom => { st.zoom = Math.max(0.25, Math.min(8, Math.round(zoom * 100) / 100)); draw(); };
    const fitZoom = () => setZoom(Math.min((stage.clientWidth - 48) / (st.design.width * MM), (stage.clientHeight - 48) / (st.design.height * MM), 6) || 1);
    const actions = {
        undo: () => { if (!st.undo.length) return; st.redo.push(snapshot()); st.design = JSON.parse(st.undo.pop()); st.selected = st.selected.filter(byId); st.dirty = true; draw(); },
        redo: () => { if (!st.redo.length) return; st.undo.push(snapshot()); st.design = JSON.parse(st.redo.pop()); st.selected = st.selected.filter(byId); st.dirty = true; draw(); },
        'zoom-in': () => setZoom(st.zoom * 1.25), 'zoom-out': () => setZoom(st.zoom / 1.25),
        grid: () => { st.showGrid = !st.showGrid; draw(); }, snap: () => { st.snap = !st.snap; draw(); },
        'align-left': () => align('left'), 'align-hcenter': () => align('hcenter'), 'align-right': () => align('right'),
        'align-top': () => align('top'), 'align-vmiddle': () => align('vmiddle'), 'align-bottom': () => align('bottom'),
        group: () => { if (st.selected.length < 2) return; const group = uid(); change(() => selection().forEach(el => { el.group = group; })); },
        ungroup: () => change(() => selection().forEach(el => { delete el.group; })),
        lock: () => { const items = selection(); const lock = !items.every(el => el.locked); change(() => items.forEach(el => { el.locked = lock; })); },
        forward: () => reorder(1), backward: () => reorder(-1), duplicate: () => duplicate(), delete: () => remove()
    };
    root.querySelectorAll('[data-tool]').forEach(btn => btn.onclick = () => actions[btn.dataset.tool]?.());
    $('#ld-zoom-fit').onclick = fitZoom;
    $('#ld-name').onchange = () => { st.name = $('#ld-name').value.trim() || st.name; st.dirty = true; };
    $('#ld-kind').onchange = () => { st.kind = $('#ld-kind').value; st.dirty = true; };

    // Ziehen, Groesse aendern, Drehen.
    const toMm = event => {
        const svg = canvas.querySelector('svg');
        const point = svg.createSVGPoint();
        point.x = event.clientX; point.y = event.clientY;
        return point.matrixTransform(svg.getScreenCTM().inverse());
    };
    let drag = null;
    canvas.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        const handle = event.target.closest('[data-handle]');
        const target = event.target.closest('g[data-id]');
        const start = toMm(event);
        if (handle) {
            const el = selection()[0];
            drag = { mode: handle.dataset.handle, start, before: snapshot(), orig: { ...el }, el };
        } else if (target) {
            if (!st.selected.includes(target.dataset.id) || event.shiftKey) select(target.dataset.id, event.shiftKey);
            const items = selection().filter(el => !el.locked);
            drag = items.length ? { mode: 'move', start, before: snapshot(), items: items.map(el => ({ el, x: el.x, y: el.y })) } : null;
        } else { st.selected = []; draw(); return; }
        canvas.setPointerCapture(event.pointerId);
        event.preventDefault();
    });
    canvas.addEventListener('pointermove', event => {
        if (!drag) return;
        const now = toMm(event);
        const dx = now.x - drag.start.x; const dy = now.y - drag.start.y;
        if (drag.mode === 'move') {
            drag.items.forEach(item => { item.el.x = snapValue(item.x + dx); item.el.y = snapValue(item.y + dy); });
        } else if (drag.mode === 'rotate') {
            const o = drag.orig;
            let angle = Math.atan2(now.y - (o.y + o.h / 2), now.x - (o.x + o.w / 2)) * 180 / Math.PI + 90;
            if (event.shiftKey || st.snap) angle = Math.round(angle / 15) * 15;
            drag.el.rotation = ((Math.round(angle) % 360) + 360) % 360;
        } else {
            const o = drag.orig; const el = drag.el; const mode = drag.mode;
            // Bei gedrehten Elementen die Mausbewegung in Elementrichtung umrechnen.
            const rad = -(o.rotation || 0) * Math.PI / 180;
            const lx = dx * Math.cos(rad) - dy * Math.sin(rad); const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
            let { x, y, w, h } = o;
            if (mode.includes('e')) w = o.w + lx;
            if (mode.includes('s')) h = o.h + ly;
            if (mode.includes('w')) { w = o.w - lx; x = o.x + lx; }
            if (mode.includes('n')) { h = o.h - ly; y = o.y + ly; }
            const min = el.type === 'line' ? -1000 : 0.5;
            if (el.type !== 'line') { if (w < min) { x -= (min - w) * (mode.includes('w') ? 1 : 0); w = min; } if (h < min) { y -= (min - h) * (mode.includes('n') ? 1 : 0); h = min; } }
            if (el.type === 'qr' || (event.shiftKey && ['nw', 'ne', 'se', 'sw'].includes(mode))) {
                const ratio = o.h ? o.w / o.h : 1;
                if (el.type === 'qr') { const size = Math.max(w, h); w = size; h = size; } else h = w / ratio;
                if (mode.includes('n')) y = o.y + o.h - h;
                if (mode.includes('w')) x = o.x + o.w - w;
            }
            Object.assign(el, { x: snapValue(x), y: snapValue(y), w: el.type === 'line' ? snapValue(w) : Math.max(min, snapValue(w)), h: el.type === 'line' ? snapValue(h) : Math.max(min, snapValue(h)) });
        }
        draw();
    });
    const endDrag = () => { if (drag) { commit(drag.before); drag = null; draw(); } };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('dblclick', event => {
        const target = event.target.closest('g[data-id]');
        const el = target && byId(target.dataset.id);
        if (el?.type === 'text') $('#ld-props textarea[data-prop="text"]')?.focus();
    });
    stage.addEventListener('wheel', event => { if (!event.ctrlKey) return; event.preventDefault(); setZoom(st.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1)); }, { passive: false });

    // Tastenkuerzel (nicht in Eingabefeldern).
    const onKey = event => {
        if (!root.isConnected) { leaveDesigner(); return; }
        if (event.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('.modal-overlay.open')) return;
        const ctrl = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        const step = event.shiftKey ? 5 : (st.snap ? st.design.grid || 1 : 0.5);
        const handled = () => { event.preventDefault(); event.stopPropagation(); };
        if (ctrl && key === 'z' && !event.shiftKey) { handled(); actions.undo(); }
        else if (ctrl && (key === 'y' || (key === 'z' && event.shiftKey))) { handled(); actions.redo(); }
        else if (ctrl && key === 's') { handled(); save(); }
        else if (ctrl && key === 'd') { handled(); duplicate(); }
        else if (ctrl && key === 'c') { if (st.selected.length) { handled(); st.clipboard = JSON.stringify(selection()); } }
        else if (ctrl && key === 'v') { if (st.clipboard) { handled(); duplicate(JSON.parse(st.clipboard)); } }
        else if (ctrl && key === 'a') { handled(); st.selected = st.design.elements.map(el => el.id); draw(); }
        else if (ctrl && key === 'g') { handled(); actions[event.shiftKey ? 'ungroup' : 'group'](); }
        else if (ctrl && key === 'l') { handled(); actions.lock(); }
        else if (ctrl && key === ']') { handled(); actions.forward(); }
        else if (ctrl && key === '[') { handled(); actions.backward(); }
        else if (key === 'delete' || key === 'backspace') { if (st.selected.length) { handled(); remove(); } }
        else if (key === 'escape') { st.selected = []; draw(); }
        else if (key === '+' || key === '=') { handled(); actions['zoom-in'](); }
        else if (key === '-') { handled(); actions['zoom-out'](); }
        else if (key === '0' && ctrl) { handled(); fitZoom(); }
        else if (key.startsWith('arrow') && st.selected.length) {
            handled();
            move(key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0, key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0);
        }
    };
    document.addEventListener('keydown', onKey);
    const beforeUnload = event => { if (st.dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    cleanup = () => { document.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', beforeUnload); };

    // Speichern, Versionen, Vorschau mit echtem Geraet.
    const save = async () => {
        const result = await Api.updateTemplate(id, { name: st.name, kind: st.kind, design: st.design });
        if (!result.ok) return fail(result);
        st.version = result.data.version; st.dirty = false;
        $('#ld-version').textContent = `v${st.version}`;
        UI.toast(Lang.format('assetTemplateSaved', { version: st.version }));
    };
    $('#ld-save').onclick = save;
    $('#ld-versions').onclick = async () => {
        const versions = await Api.templateVersions(id);
        if (!versions.ok) return fail(versions);
        const modal = dialog({
            id: 'asset-template-versions', icon: 'history', size: 'md', title: Lang.t('assetVersions'),
            body: `<ul class="asset-link-list">${(versions.data.versions || []).map(v => `
                <li><span><strong>v${Utils.esc(v.version)}</strong> <span class="hint">${esc(v.created_by_username || '')} · ${esc(fmtDateTime(v.created_at))}</span></span>
                    ${v.version === st.version ? `<span class="asset-tag">${esc(Lang.t('assetCurrent'))}</span>` : `<button type="button" class="btn-secondary btn-sm" data-restore="${Utils.esc(v.version)}">${Icon('rotate-ccw', 14)}<span>${esc(Lang.t('assetRestoreVersion'))}</span></button>`}</li>`).join('')}</ul>`
        });
        modal.querySelectorAll('[data-restore]').forEach(btn => btn.onclick = async () => {
            if (st.dirty && !(await confirmAction(Lang.t('assetDiscardChanges')))) return;
            const restored = await Api.restoreTemplate(id, Number(btn.dataset.restore));
            if (!restored.ok) return fail(restored);
            modal.remove();
            st.dirty = false;
            renderDesigner(root, id);
        });
        icons();
    };
    $('#ld-sample').onclick = async () => {
        const code = await UI.promptText({ title: Lang.t('assetPreviewWithDevice'), label: Lang.t('assetScanOrNumber'), placeholder: `${A.config.inventoryPrefix || ''}000001` });
        if (!code) { st.data = sampleData(); await refreshQr(); return; }
        const found = await Api.lookup(code.trim());
        if (!found.ok) return UI.toast(Lang.t('assetDeviceNotFound'));
        const full = await Api.device(found.data.device.id);
        if (!full.ok) return fail(full);
        st.data = { ...sampleData(), ...deviceData(full.data.device) };
        await refreshQr();
    };

    await prepareQr(st.design, [st.data]);
    await loadQr([st.data['asset.url']]);
    draw();
    requestAnimationFrame(fitZoom);
    icons();
}

const TYPE_ICONS = { text: 'type', qr: 'qr-code', barcode: 'barcode', image: 'image', rect: 'square', ellipse: 'circle', line: 'minus' };
const layerName = el => (el.type === 'text' ? String(el.text || '').slice(0, 28) : el.type === 'qr' || el.type === 'barcode' ? `${label('assetElType_', el.type)}: ${String(el.content || '').slice(0, 20)}` : label('assetElType_', el.type));
const tool = (name, icon, text, shortcut) => `<button type="button" class="btn-ghost btn-icon btn-sm" data-tool="${name}" title="${esc(Lang.t(text))}${shortcut ? ` (${shortcut})` : ''}" aria-label="${esc(Lang.t(text))}">${Icon(icon, 15)}</button>`;
const add = (type, icon, text) => `<button type="button" class="ld-add-btn" data-add="${type}">${Icon(icon, 16)}<span>${esc(Lang.t(text))}</span></button>`;
const numField = (key, text, value, min, max, step, kind = 'label') => `<label class="ld-prop"><span>${esc(text)}</span><input type="number" data-${kind}="${key}" min="${min}" max="${max}" step="${step}" value="${esc(Math.round(Number(value) * 100) / 100)}"></label>`;
const toggle = (key, icon, text, on) => `<button type="button" class="btn-ghost btn-icon btn-sm${on ? ' is-on' : ''}" data-flag="${key}" title="${esc(text)}" aria-label="${esc(text)}" aria-pressed="${on}">${Icon(icon, 14)}</button>`;
