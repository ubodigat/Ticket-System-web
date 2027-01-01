/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Auswahlfelder mit Suche fuer Personen, Standorte, Kategorien und Organisationseinheiten. Das native <select> bleibt
// die Quelle: Es behaelt Wert, change-Ereignis und Formularlogik und wird nur ausgeblendet. Ein Wechsel in der Liste setzt
// seinen Wert und loest "change" aus; ein im Code gesetzter Wert oder neue Optionen erscheinen sofort in der Liste.
import { UI } from '../ui.js';
import { A } from './core.js';

const enhanced = new WeakSet();

// Eintraege aus den Stammdaten erkennen: Dann lohnt die Suche, und die Liste waechst mit dem Bestand.
function isEntitySelect(select) {
    if (select.multiple || select.closest('[data-no-picker]')) return false;
    const ids = new Set([...A.users, ...A.locations, ...A.categories, ...A.orgUnits].map(item => item.id));
    return [...select.options].some(option => ids.has(option.value));
}

// Baum-Optionen tragen ihre Tiefe als Einrueckung; in der Liste steht stattdessen der ganze Pfad, damit auch die Suche
// nach "Gebaeude A" alle Raeume darin findet.
function optionsOf(select) {
    const trail = [];
    return [...select.options].map(option => {
        const raw = option.textContent;
        const depth = raw.length - raw.replace(/^\u2003+/, '').length;
        const name = raw.slice(depth).trim();
        trail.length = depth;
        trail[depth] = name;
        return { value: option.value, label: depth ? trail.filter(Boolean).join(' › ') : name, disabled: option.disabled };
    });
}

function enhance(select) {
    if (enhanced.has(select)) return;
    enhanced.add(select);
    const host = document.createElement('div');
    host.className = 'asset-picker';
    select.after(host);
    select.classList.add('asset-picker-source');
    let syncing = false;
    let picker = null;
    const build = () => {
        const options = optionsOf(select);
        picker = UI.createMultiSelect(host, options.filter(option => !option.disabled), select.value, value => {
            if (syncing || value === select.value) return;
            nativeValue.set.call(select, value);
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, { single: true, emptyLabel: options.find(option => option.value === '')?.label || '–' });
        // Ohne leere Option im Original (Pflichtfeld) bietet auch die Liste keine an.
        if (!options.some(option => option.value === '')) host.querySelector('.ms-row input[value=""]')?.closest('.ms-row')?.remove();
        const header = host.querySelector('.multi-select-header');
        const labelText = select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`)?.textContent : '';
        header.setAttribute('aria-label', select.getAttribute('aria-label') || labelText || '');
        picker.setDisabled(select.disabled);
    };
    const refresh = () => { if (!picker) return; syncing = true; picker.setValue(select.value); syncing = false; };
    // Werte, die der Code direkt setzt (select.value = ...), auch in der Liste zeigen.
    const nativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    Object.defineProperty(select, 'value', {
        configurable: true,
        get() { return nativeValue.get.call(this); },
        set(value) { nativeValue.set.call(this, value); refresh(); }
    });
    select.addEventListener('change', refresh);
    // Neue Optionen (z. B. nach dem Anlegen eines Standorts) oder ein gesperrtes Feld uebernehmen.
    new MutationObserver(build).observe(select, { childList: true, attributes: true, attributeFilter: ['disabled'] });
    // Ein Klick auf die Beschriftung oeffnet die Liste, wie beim nativen Feld.
    if (select.id) document.querySelector(`label[for="${CSS.escape(select.id)}"]`)?.addEventListener('click', event => {
        event.preventDefault();
        host.querySelector('.multi-select-header')?.focus();
    });
    build();
}

function scan(root) {
    if (!A.loaded) return;
    const selects = root instanceof HTMLSelectElement ? [root] : root.querySelectorAll?.('select') || [];
    selects.forEach(select => { if (!enhanced.has(select) && isEntitySelect(select)) enhance(select); });
}

// Einmal je Seite: alles, was neu in die Seite oder in einen Dialog kommt, wird geprueft.
export function startPickers() {
    scan(document.body);
    new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
        if (node.nodeType !== 1) return;
        // Optionen, die spaeter in ein schon vorhandenes Feld kommen, zaehlen fuer dieses Feld.
        scan(node instanceof HTMLOptionElement ? node.parentElement : node);
    }))).observe(document.body, { childList: true, subtree: true });
}
