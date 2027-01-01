/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Geschaeftszeiten fuer Loesungsfristen (Systemeinstellungen > Module > Loesungsfristen): Tageszeilen,
// Feiertage und Standorte mit eigener Zeitzone. Gerechnet wird ausschliesslich auf dem Server
// (app/server/src/domain/sla.ts); hier werden die Angaben nur angezeigt, geprueft und eingesammelt.
import { Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { UI } from './ui.js';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
const DAY_KEYS = ['daySunday', 'dayMonday', 'dayTuesday', 'dayWednesday', 'dayThursday', 'dayFriday', 'daySaturday'];

const toGermanDate = value => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('.') : value);
const endOfDay = end => (end === '00:00' ? '24:00' : end);

export const timeZones = (...extra) => [...new Set(['UTC', 'Europe/Berlin', ...extra.filter(Boolean),
    ...(Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : ['Europe/London', 'America/New_York', 'Asia/Tokyo', 'Australia/Sydney'])])].sort();

export const SlaSettings = {
    daysMarkup: () => `<div class="business-hours-grid">${WEEKDAYS.map(day => {
        const name = Lang.t(DAY_KEYS[day]);
        return `<div class="business-day-row" data-day="${day}">
            <label class="check-row compact"><input type="checkbox" class="bh-day-enabled"><span>${name}</span></label>
            <input class="bh-day-start" type="time" aria-label="${Lang.format('dayStart', { day: name })}">
            <span class="business-day-sep">${Lang.t('to')}</span>
            <input class="bh-day-end" type="time" aria-label="${Lang.format('dayEnd', { day: name })}">
            <span class="business-day-sep business-break-label">${Lang.t('bhBreak')}</span>
            <input class="bh-day-break-start" type="time" aria-label="${Lang.format('bhBreakStartOf', { day: name })}">
            <span class="business-day-sep">–</span>
            <input class="bh-day-break-end" type="time" aria-label="${Lang.format('bhBreakEndOf', { day: name })}">
        </div>`;
    }).join('')}</div>`,

    // config: null bei einem neuen Standort
    fillDays: (root, config) => {
        config = config || {};
        const days = config.days?.length ? config.days : [1, 2, 3, 4, 5];
        root.querySelectorAll('.business-day-row').forEach(row => {
            const day = config.perDay?.[row.dataset.day]
                || { enabled: days.includes(Number(row.dataset.day)), start: config.start || '08:00', end: config.end || '17:00' };
            row.querySelector('.bh-day-enabled').checked = !!day.enabled;
            row.querySelector('.bh-day-start').value = day.start || '08:00';
            row.querySelector('.bh-day-end').value = day.end || '17:00';
            row.querySelector('.bh-day-break-start').value = day.breakStart || '';
            row.querySelector('.bh-day-break-end').value = day.breakEnd || '';
        });
    },

    readDays: root => {
        const perDay = {};
        root.querySelectorAll('.business-day-row').forEach(row => {
            const value = name => row.querySelector(`.bh-day-${name}`).value;
            perDay[row.dataset.day] = {
                enabled: row.querySelector('.bh-day-enabled').checked,
                start: value('start') || '08:00',
                end: value('end') || '17:00',
                ...(value('break-start') ? { breakStart: value('break-start'), breakEnd: value('break-end') } : {})
            };
        });
        return { start: '08:00', end: '17:00', days: Object.keys(perDay).filter(day => perDay[day].enabled).map(Number), perDay };
    },

    holidaysText: list => (list || []).map(toGermanDate).join('\n'),
    // Eine Zeile je Datum; eine nicht lesbare Zeile kommt als Fehler zurueck statt still zu verschwinden.
    readHolidays: text => {
        const holidays = [];
        for (const line of String(text || '').split('\n').map(item => item.trim()).filter(Boolean)) {
            const match = line.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
            const iso = match ? `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}` : line;
            const date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : null;
            if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return { invalid: line };
            holidays.push(iso);
        }
        return { holidays: [...new Set(holidays)].sort() };
    },

    // Erstes Feld mit ungueltiger Uhrzeit (Ende vor Beginn, halbe oder ausserhalb liegende Pause). Dieselbe Regel prueft der Server.
    issue: root => {
        for (const row of root.querySelectorAll('.business-day-row')) {
            const [start, end, breakStart, breakEnd] = ['start', 'end', 'break-start', 'break-end'].map(name => row.querySelector(`.bh-day-${name}`).value);
            const closes = endOfDay(end || '17:00');
            if (row.querySelector('.bh-day-enabled').checked && (start || '08:00') >= closes) return { field: row.querySelector('.bh-day-end'), message: Lang.t('bhHoursInvalid') };
            if (!breakStart && !breakEnd) continue;
            if (!(breakStart && breakEnd && (start || '08:00') < breakStart && breakStart < breakEnd && breakEnd < closes)) {
                return { field: row.querySelector(breakStart ? '.bh-day-break-end' : '.bh-day-break-start'), message: Lang.t('bhBreakInvalid') };
            }
        }
        return null;
    },

    // Standorte: je Standort Name, Zeitzone, Gruppen, Tageszeiten und Feiertage.
    renderSites: (container, sites, groups) => {
        container.replaceChildren();
        (sites || []).forEach(site => SlaSettings.addSite(container, site, groups));
    },

    addSite: (container, site, groups) => {
        const zones = timeZones(site?.timeZone);
        const id = Utils.uid();
        const card = document.createElement('details');
        card.className = 'sla-site';
        card.open = !site;
        card.innerHTML = `
            <summary><strong class="sla-site-title"></strong><span class="sla-site-zone"></span></summary>
            <div class="form-grid">
                <div class="field"><label for="site-name-${id}">${Lang.t('slaSiteName')}</label><input id="site-name-${id}" class="sla-site-name" maxlength="100" placeholder="${Lang.t('slaSiteNamePlaceholder')}"></div>
                <div class="field"><label for="site-zone-${id}">${Lang.t('slaSiteZone')}</label><select id="site-zone-${id}" class="sla-site-tz">${zones.map(zone => `<option value="${Utils.esc(zone)}">${Utils.esc(zone.replaceAll('_', ' '))}</option>`).join('')}</select></div>
            </div>
            <div class="field"><label>${Lang.t('slaSiteGroups')}</label><div class="sla-site-groups"></div></div>
            <div class="field"><label>${Lang.t('businessHoursPerDay')}</label>${SlaSettings.daysMarkup()}</div>
            <div class="field"><label for="site-holidays-${id}">${Lang.t('holidaysOneDatePerLine')}</label><textarea id="site-holidays-${id}" class="sla-site-holidays" rows="3"></textarea></div>
            <button type="button" class="btn-ghost btn-sm sla-site-remove">${Icon('trash-2', 15)}${Lang.t('slaSiteRemove')}</button>`;
        const name = card.querySelector('.sla-site-name');
        const zone = card.querySelector('.sla-site-tz');
        const refresh = () => {
            card.querySelector('.sla-site-title').textContent = name.value.trim() || Lang.t('slaSiteNew');
            card.querySelector('.sla-site-zone').textContent = zone.value.replaceAll('_', ' ');
        };
        name.value = site?.name || '';
        zone.value = site?.timeZone || 'UTC';
        name.oninput = refresh;
        zone.onchange = refresh;
        card._groups = UI.createMultiSelect(card.querySelector('.sla-site-groups'), groups.map(group => ({ value: group.id, label: group.label || group.name })),
            (site?.groupIds || []).filter(groupId => groups.some(group => group.id === groupId)));
        SlaSettings.fillDays(card, site);
        card.querySelector('.sla-site-holidays').value = SlaSettings.holidaysText(site?.holidays);
        card.querySelector('.sla-site-remove').onclick = () => card.remove();
        refresh();
        container.appendChild(card);
        if (!site) name.focus();
    },

    // { sites } oder { problem: { field, message } }
    readSites: container => {
        const sites = [];
        const taken = new Map();
        for (const card of container.querySelectorAll('.sla-site')) {
            const fail = (field, message) => { card.open = true; return { problem: { field, message } }; };
            const name = card.querySelector('.sla-site-name').value.trim();
            if (!name) return fail(card.querySelector('.sla-site-name'), Lang.t('slaSiteNameMissing'));
            const groupIds = card._groups.getValue();
            const groupField = card.querySelector('.multi-select-header');
            if (!groupIds.length) return fail(groupField, Lang.format('slaSiteGroupMissing', { name }));
            const other = groupIds.map(groupId => taken.get(groupId)).find(Boolean);
            if (other) return fail(groupField, Lang.format('slaSiteGroupTwice', { name, other }));
            groupIds.forEach(groupId => taken.set(groupId, name));
            const issue = SlaSettings.issue(card);
            if (issue) return fail(issue.field, issue.message);
            const { holidays, invalid } = SlaSettings.readHolidays(card.querySelector('.sla-site-holidays').value);
            if (invalid) return fail(card.querySelector('.sla-site-holidays'), Lang.format('holidayInvalid', { value: invalid }));
            sites.push({ name, timeZone: card.querySelector('.sla-site-tz').value, groupIds, ...SlaSettings.readDays(card), holidays });
        }
        return { sites };
    }
};
