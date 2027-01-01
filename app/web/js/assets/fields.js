/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung: frei definierbare Felder je Kategorie -- Eingabe im Geraeteformular, Anzeige und der
// Felddesigner der Administration. Geprueft wird zusaetzlich auf dem Server (domain/devices.ts).
import { Utils } from '../utils.js';
import { Icon } from '../utils.js';
import { Lang } from '../lang.js';
import { A, Api, esc, fmtDay, fmtMoney, label, pathOf, treeOptions, userName, userOptions } from './core.js';

export const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'datetime', 'checkbox', 'select', 'multiselect',
    'user', 'location', 'device', 'url', 'email', 'auto'];
const typeLabel = type => label('assetFieldType_', type);
const id = key => `cf-${key}`;

// Eingabefelder fuer die Werte eines Geraets. Felder mit Bearbeitungsrecht "Grundeinstellungen" sind ohne dieses Recht gesperrt.
export function fieldInputs(fields, values = {}, { canRestricted = false, creating = false } = {}) {
    if (!fields.length) return '';
    return `<div class="form-grid asset-custom-fields">${fields.map(field => {
        let value = values[field.key];
        if (creating && (value === undefined || value === null) && field.default !== undefined) value = field.default;
        const locked = field.editPermission === 'settingsDevices' && !canRestricted;
        const attrs = `id="${id(field.key)}" data-field="${esc(field.key)}"${locked ? ' disabled' : ''}${field.required ? ' required' : ''}`;
        const text = value === undefined || value === null ? '' : String(value);
        const wide = ['textarea', 'multiselect'].includes(field.type) ? ' field-wide' : '';
        let input;
        switch (field.type) {
            case 'textarea': input = `<textarea ${attrs} rows="3" maxlength="5000">${esc(text)}</textarea>`; break;
            case 'number': input = `<input type="number" ${attrs} value="${esc(text)}"${field.min != null ? ` min="${Number(field.min)}"` : ''}${field.max != null ? ` max="${Number(field.max)}"` : ''} step="any">`; break;
            case 'currency': input = `<input type="number" ${attrs} value="${esc(text)}" step="0.01" min="${Utils.esc(field.min ?? 0)}">`; break;
            case 'date': input = `<input type="date" ${attrs} value="${esc(text)}">`; break;
            case 'datetime': input = `<input type="datetime-local" ${attrs} value="${esc(text)}">`; break;
            case 'checkbox': input = `<label class="check-row compact"><input type="checkbox" ${attrs}${value === true ? ' checked' : ''}><span>${esc(field.help || field.label)}</span></label>`; break;
            case 'select': input = `<select ${attrs}><option value="">${esc(Lang.t('pleaseChoose'))}</option>${(field.options || []).map(option => `<option${option === value ? ' selected' : ''}>${esc(option)}</option>`).join('')}</select>`; break;
            case 'multiselect': input = `<div class="asset-multi" ${attrs}>${(field.options || []).map(option => `
                <label class="asset-multi-item"><input type="checkbox" value="${esc(option)}"${Array.isArray(value) && value.includes(option) ? ' checked' : ''}${locked ? ' disabled' : ''}><span>${esc(option)}</span></label>`).join('')}</div>`; break;
            case 'user': input = `<select ${attrs}>${userOptions(text, Lang.t('none'))}</select>`; break;
            case 'location': input = `<select ${attrs}>${treeOptions(A.locations, text, { empty: Lang.t('none') })}</select>`; break;
            case 'device': input = `<input type="text" ${attrs} data-device-ref data-id="${esc(text)}" placeholder="${esc(Lang.t('assetDeviceRefPlaceholder'))}" autocomplete="off"><small class="hint" data-ref-label></small>`; break;
            case 'url': input = `<input type="url" ${attrs} value="${esc(text)}" maxlength="500" placeholder="https://">`; break;
            case 'email': input = `<input type="email" ${attrs} value="${esc(text)}" maxlength="254">`; break;
            case 'auto': input = `<input type="text" id="${Utils.esc(id(field.key))}" value="${esc(text || Lang.t('assetAutoValue'))}" disabled>`; break;
            default: input = `<input type="text" ${attrs} value="${esc(text)}" maxlength="500"${field.pattern ? ` pattern="${esc(field.pattern)}"` : ''}>`;
        }
        return `<div class="field${wide}"><label for="${Utils.esc(id(field.key))}">${esc(field.label)}${field.required ? ' *' : ''}</label>${input}
            ${field.help && field.type !== 'checkbox' ? `<small class="hint">${esc(field.help)}</small>` : ''}</div>`;
    }).join('')}</div>`;
}

// Geraeteverweise: Inventarnummer eingeben, beim Verlassen des Feldes wird das Geraet gesucht.
export function bindFieldInputs(root) {
    root.querySelectorAll('[data-device-ref]').forEach(async input => {
        const hint = input.parentElement.querySelector('[data-ref-label]');
        const show = device => { hint.textContent = device ? `${device.inventory_number} · ${device.name}` : ''; };
        if (input.dataset.id) {
            const result = await Api.device(input.dataset.id);
            if (result.ok) { input.value = result.data.device.inventory_number; show(result.data.device); }
        }
        input.addEventListener('change', async () => {
            const code = input.value.trim();
            if (!code) { input.dataset.id = ''; show(null); return; }
            const result = await Api.lookup(code);
            input.dataset.id = result.ok ? result.data.device.id : '';
            input.classList.toggle('is-invalid', !result.ok);
            hint.textContent = result.ok ? `${result.data.device.inventory_number} · ${result.data.device.name}` : Lang.t('assetDeviceNotFound');
        });
    });
}

// Werte aus dem Formular (gesperrte und automatische Felder werden nicht mitgeschickt).
export function readFieldInputs(root, fields) {
    const values = {};
    for (const field of fields) {
        if (field.type === 'auto') continue;
        const el = root.querySelector(`#${id(field.key)}`);
        if (!el || el.hasAttribute('disabled')) continue;
        switch (field.type) {
            case 'checkbox': values[field.key] = el.checked; break;
            case 'multiselect': values[field.key] = [...el.querySelectorAll('input:checked')].map(box => box.value); break;
            case 'number':
            case 'currency': values[field.key] = el.value.trim() === '' ? null : Number(el.value); break;
            case 'device': values[field.key] = el.value.trim() ? (el.dataset.id || el.value.trim()) : null; break;
            default: values[field.key] = el.value.trim() === '' ? null : el.value.trim();
        }
    }
    return values;
}

// Anzeige eines Wertes in der Detailansicht.
export function fieldDisplay(field, value) {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return '<span class="hint">–</span>';
    switch (field.type) {
        case 'checkbox': return esc(value ? Lang.t('yes') : Lang.t('no'));
        case 'multiselect': return esc(value.join(', '));
        case 'currency': return esc(fmtMoney(value));
        case 'date': return esc(fmtDay(value));
        case 'datetime': return esc(String(value).replace('T', ' '));
        case 'user': return esc(userName(value));
        case 'location': return esc(pathOf(A.locations, value) || '–');
        case 'device': return `<a href="#device/${esc(value)}">${Icon('link', 13)}${esc(Lang.t('assetOpenDevice'))}</a>`;
        case 'url': return /^https?:\/\//i.test(String(value)) ? `<a href="${esc(value)}" target="_blank" rel="noopener noreferrer">${esc(value)}</a>` : esc(value);
        case 'email': return `<a href="mailto:${esc(value)}">${esc(value)}</a>`;
        case 'textarea': return `<span class="asset-pre">${esc(value)}</span>`;
        default: return esc(value);
    }
}

// --- Felddesigner ------------------------------------------------------------------------------------------
const slug = text => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([^a-z])/, 'f_$1').slice(0, 40) || 'feld';

export function mountFieldDesigner(container, initial) {
    const fields = initial.map(field => ({ ...field }));
    let open = -1;
    const render = () => {
        container.innerHTML = `
            <div class="asset-field-list">${fields.length ? fields.map((field, index) => `
                <div class="asset-field-row${open === index ? ' is-open' : ''}" data-index="${index}" data-fresh="${fields[index]._new ? '1' : '0'}">
                    <div class="asset-field-summary">
                        <span class="asset-field-type">${esc(typeLabel(field.type))}</span>
                        <strong>${esc(field.label || '–')}</strong>
                        <code>${esc(field.key)}</code>
                        ${field.required ? `<span class="asset-tag">${esc(Lang.t('assetRequired'))}</span>` : ''}
                        ${field.visibility === 'admins' ? `<span class="asset-tag">${esc(Lang.t('assetAdminsOnly'))}</span>` : ''}
                        <span class="toolbar-spacer"></span>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-move="-1" ${index === 0 ? 'disabled' : ''} aria-label="${esc(Lang.t('assetMoveUp'))}" title="${esc(Lang.t('assetMoveUp'))}">${Icon('arrow-up', 14)}</button>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-move="1" ${index === fields.length - 1 ? 'disabled' : ''} aria-label="${esc(Lang.t('assetMoveDown'))}" title="${esc(Lang.t('assetMoveDown'))}">${Icon('arrow-down', 14)}</button>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-toggle aria-label="${esc(Lang.t('edit'))}" title="${esc(Lang.t('edit'))}">${Icon(open === index ? 'chevron-up' : 'pencil', 14)}</button>
                        <button type="button" class="btn-ghost btn-icon btn-sm" data-remove aria-label="${esc(Lang.t('remove'))}" title="${esc(Lang.t('remove'))}">${Icon('trash-2', 14)}</button>
                    </div>
                    ${open === index ? editor(field) : ''}
                </div>`).join('') : `<p class="hint">${esc(Lang.t('assetNoFields'))}</p>`}</div>
            <button type="button" class="btn-secondary btn-sm" data-add>${Icon('plus', 14)}<span>${esc(Lang.t('assetAddField'))}</span></button>`;
        container.querySelector('[data-add]').onclick = () => {
            collect();
            let key = 'feld'; let n = 1;
            while (fields.some(field => field.key === key)) key = `feld_${++n}`;
            fields.push({ key, label: '', type: 'text', _new: true });
            open = fields.length - 1;
            render();
            container.querySelector('[data-f="label"]')?.focus();
        };
        container.querySelectorAll('.asset-field-row').forEach(row => {
            const index = Number(row.dataset.index);
            row.querySelector('[data-toggle]').onclick = () => { collect(); open = open === index ? -1 : index; render(); };
            row.querySelector('[data-remove]').onclick = () => { collect(); fields.splice(index, 1); open = -1; render(); };
            row.querySelectorAll('[data-move]').forEach(btn => btn.onclick = () => {
                collect();
                const to = index + Number(btn.dataset.move);
                [fields[index], fields[to]] = [fields[to], fields[index]];
                open = open === index ? to : open;
                render();
            });
            const type = row.querySelector('[data-f="type"]');
            if (type) type.onchange = () => { collect(); render(); };
            const labelInput = row.querySelector('[data-f="label"]');
            const keyInput = row.querySelector('[data-f="key"]');
            if (labelInput && keyInput && !keyInput.dataset.touched) {
                labelInput.oninput = () => { if (!keyInput.dataset.touched && row.dataset.fresh === '1') keyInput.value = slug(labelInput.value); };
                keyInput.oninput = () => { keyInput.dataset.touched = '1'; };
            }
        });
        if (window.lucide) lucide.createIcons();
    };
    const editor = field => {
        const choice = ['select', 'multiselect'].includes(field.type);
        const numeric = ['number', 'currency', 'text', 'textarea'].includes(field.type);
        return `<div class="asset-field-editor form-grid">
            <div class="field"><label>${esc(Lang.t('assetFieldLabel'))}</label><input type="text" data-f="label" maxlength="80" value="${esc(field.label)}"></div>
            <div class="field"><label>${esc(Lang.t('assetFieldKey'))}</label><input type="text" data-f="key" maxlength="40" value="${esc(field.key)}" pattern="[a-z][a-z0-9_]*"></div>
            <div class="field"><label>${esc(Lang.t('assetFieldType'))}</label><select data-f="type">${FIELD_TYPES.map(type => `<option value="${type}"${type === field.type ? ' selected' : ''}>${esc(typeLabel(type))}</option>`).join('')}</select></div>
            ${field.type === 'auto' ? `<div class="field"><label>${esc(Lang.t('assetAutoTemplate'))}</label><input type="text" data-f="autoTemplate" maxlength="64" value="${esc(field.autoTemplate || '{category}-{year}-{seq:4}')}"><small class="hint">${esc(Lang.t('assetAutoTemplateHint'))}</small></div>` : `
            <div class="field"><label>${esc(Lang.t('assetFieldDefault'))}</label><input type="text" data-f="default" maxlength="200" value="${esc(Array.isArray(field.default) ? field.default.join(', ') : field.default ?? '')}"></div>`}
            ${choice ? `<div class="field field-wide"><label>${esc(Lang.t('assetFieldOptions'))}</label><textarea data-f="options" rows="3">${esc((field.options || []).join('\n'))}</textarea><small class="hint">${esc(Lang.t('assetFieldOptionsHint'))}</small></div>` : ''}
            ${numeric ? `<div class="field"><label>${esc(Lang.t(field.type === 'text' || field.type === 'textarea' ? 'assetFieldMinLength' : 'assetFieldMin'))}</label><input type="number" data-f="min" value="${esc(field.min ?? '')}"></div>
            <div class="field"><label>${esc(Lang.t(field.type === 'text' || field.type === 'textarea' ? 'assetFieldMaxLength' : 'assetFieldMax'))}</label><input type="number" data-f="max" value="${esc(field.max ?? '')}"></div>` : ''}
            ${field.type === 'text' ? `<div class="field"><label>${esc(Lang.t('assetFieldPattern'))}</label><input type="text" data-f="pattern" maxlength="200" value="${esc(field.pattern || '')}" placeholder="^[A-Z]{2}-\\d+$"></div>` : ''}
            <div class="field field-wide"><label>${esc(Lang.t('assetFieldHelp'))}</label><input type="text" data-f="help" maxlength="200" value="${esc(field.help || '')}"></div>
            <div class="field"><label>${esc(Lang.t('assetFieldVisibility'))}</label><select data-f="visibility">
                <option value="all"${field.visibility !== 'admins' ? ' selected' : ''}>${esc(Lang.t('assetVisibilityAll'))}</option>
                <option value="admins"${field.visibility === 'admins' ? ' selected' : ''}>${esc(Lang.t('assetAdminsOnly'))}</option></select></div>
            <div class="field"><label>${esc(Lang.t('assetFieldEditPermission'))}</label><select data-f="editPermission">
                <option value="devices"${field.editPermission !== 'settingsDevices' ? ' selected' : ''}>${esc(Lang.t('permDevices'))}</option>
                <option value="settingsDevices"${field.editPermission === 'settingsDevices' ? ' selected' : ''}>${esc(Lang.t('permSettingsDevices'))}</option></select></div>
            <label class="check-row compact field-wide"><input type="checkbox" data-f="required"${field.required ? ' checked' : ''}><span>${esc(Lang.t('assetRequired'))}</span></label>
        </div>`;
    };
    // Werte des offenen Editors in die Liste uebernehmen.
    const collect = () => {
        if (open < 0 || !fields[open]) return;
        const row = container.querySelector(`.asset-field-row[data-index="${open}"]`);
        if (!row) return;
        const read = name => row.querySelector(`[data-f="${name}"]`);
        const field = { key: read('key').value.trim(), label: read('label').value.trim(), type: read('type').value };
        if (read('required').checked) field.required = true;
        const help = read('help')?.value.trim(); if (help) field.help = help;
        if (read('visibility').value === 'admins') field.visibility = 'admins';
        if (read('editPermission').value === 'settingsDevices') field.editPermission = 'settingsDevices';
        if (read('options')) field.options = read('options').value.split('\n').map(line => line.trim()).filter(Boolean).filter((line, i, all) => all.indexOf(line) === i);
        for (const name of ['min', 'max']) if (read(name) && read(name).value.trim() !== '') field[name] = Number(read(name).value);
        if (read('pattern')?.value.trim()) field.pattern = read('pattern').value.trim();
        if (read('autoTemplate')) field.autoTemplate = read('autoTemplate').value.trim();
        const def = read('default')?.value.trim();
        if (def) {
            if (field.type === 'checkbox') field.default = /^(1|true|ja|yes|x)$/i.test(def);
            else if (field.type === 'number' || field.type === 'currency') { if (Number.isFinite(Number(def))) field.default = Number(def); }
            else if (field.type === 'multiselect') field.default = def.split(',').map(part => part.trim()).filter(Boolean);
            else field.default = def;
        }
        if (fields[open]._new) field._new = true;
        fields[open] = field;
    };
    // Prueft die Liste; liefert eine Fehlermeldung oder null.
    const problem = () => {
        collect();
        const keys = new Set();
        for (const field of fields) {
            if (!field.label) return Lang.t('assetFieldLabelMissing');
            if (!/^[a-z][a-z0-9_]{0,39}$/.test(field.key)) return Lang.format('assetFieldKeyInvalid', { name: field.label });
            if (keys.has(field.key)) return Lang.format('assetFieldKeyDuplicate', { name: field.key });
            keys.add(field.key);
            if (['select', 'multiselect'].includes(field.type) && !field.options?.length) return Lang.format('assetFieldOptionsMissing', { name: field.label });
            if (field.type === 'auto' && !String(field.autoTemplate || '').includes('{seq')) return Lang.format('assetAutoTemplateInvalid', { name: field.label });
            if (field.pattern) { try { new RegExp(field.pattern); } catch { return Lang.format('assetFieldPatternInvalid', { name: field.label }); } }
        }
        return null;
    };
    render();
    return { getValue: () => { collect(); return fields.map(field => { const copy = { ...field }; delete copy._new; return copy; }); }, problem };
}
