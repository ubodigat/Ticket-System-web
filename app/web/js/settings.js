/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { q, qa, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { MFA } from './mfa.js';
import { Store } from './store.js';
import { UI } from './ui.js';
import { Auth } from './auth.js';
import { AdminBoard } from './admin-board.js';
import { UserDash } from './user-dash.js';
import { BrowserNotifications } from './browser-notifications.js';

export const Settings = {
    defaults: {
        theme: 'dark',
        accentColor: '#6366f1',
        // Ohne eigene Wahl gilt die Sprache des Browsers: Deutsch fuer de-*, sonst Englisch.
        get lang() {
            const first = String(globalThis.navigator?.languages?.[0] || globalThis.navigator?.language || 'de').toLowerCase();
            return first.startsWith('de') ? 'de' : 'en';
        },
        bgType: 'default',
        bgValue: ''
    },
    init: async () => {
        const s = await Store.getSettings();
        Settings.apply(s);
        const toggle = q('#theme-toggle');
        if (toggle) {
            toggle.innerHTML = Icon('settings', 16);
            toggle.title = Lang.t('settings');
            toggle.setAttribute('aria-label', Lang.t('settings'));
            toggle.id = 'btn-settings';
            toggle.classList.add('btn-icon');
            toggle.onclick = Settings.openModal;
            if (window.lucide) lucide.createIcons();
        }
    },

    // Jeder Hintergrund hat eine helle und eine dunkle Variante (siehe --bgp-* in style.css)
    bgPresets: [{
            type: 'default',
            val: '',
            preset: 'bg-default',
            get label() { return Lang.t('bgPresetDefault'); },
            icon: 'moon-star'
        },
        {
            type: 'class',
            val: 'bg-aurora',
            preset: 'bg-aurora',
            label: 'Aurora',
            icon: 'sparkles'
        },
        {
            type: 'class',
            val: 'bg-nebula',
            preset: 'bg-nebula',
            get label() { return Lang.t('bgPresetNebula'); },
            icon: 'orbit'
        },
        {
            type: 'class',
            val: 'bg-ocean',
            preset: 'bg-ocean',
            get label() { return Lang.t('bgPresetOcean'); },
            icon: 'waves'
        },
        {
            type: 'class',
            val: 'bg-forest',
            preset: 'bg-forest',
            get label() { return Lang.t('bgPresetForest'); },
            icon: 'trees'
        },
        {
            type: 'class',
            val: 'bg-ember',
            preset: 'bg-ember',
            get label() { return Lang.t('bgPresetEmber'); },
            icon: 'flame'
        },
        {
            type: 'class',
            val: 'bg-sand',
            preset: 'bg-sand',
            get label() { return Lang.t('bgPresetSand'); },
            icon: 'mountain'
        },
        {
            type: 'class',
            val: 'bg-graphite',
            preset: 'bg-graphite',
            get label() { return Lang.t('bgPresetGraphite'); },
            icon: 'grid-3x3'
        }
    ],

    // Alte Hintergrund-Werte auf die neuen Vorlagen abbilden
    normalizeBg: (s) => {
        const legacy = {
            'bg-anim-space': 'bg-aurora',
            'bg-anim-nebula': 'bg-nebula',
            'bg-anim-clouds': 'bg-aurora',
            'bg-anim-waves': 'bg-ocean',
            'linear-gradient(180deg, #0f172a, #1e293b)': 'bg-ocean',
            'linear-gradient(180deg, #064e3b, #065f46)': 'bg-forest',
            'linear-gradient(180deg, #f5f3ff, #ede9fe)': 'bg-nebula',
            'linear-gradient(180deg, #f0fdf4, #dcfce7)': 'bg-forest'
        };
        if ((s.bgType === 'class' || s.bgType === 'color') && legacy[s.bgValue]) {
            s.bgType = 'class';
            s.bgValue = legacy[s.bgValue];
        }
        return s;
    },
    applyAccent: (hex) => {
        const root = document.documentElement.style;
        root.setProperty('--primary-solid', hex);
        root.setProperty('--primary-rgb', Utils.hexToRgb(hex));
        root.setProperty('--primary-grad', `linear-gradient(135deg, ${hex}, ${Utils.adjustColor(hex, -20)})`);
    },
    applyBranding: (s) => {
        const name = (s.generalConfig?.portalName || s.companyConfig?.name || 'Support Portal').trim();
        qa('.brand-mini').forEach(el => {
            el.textContent = name;
        });
        const suffix = document.body.dataset.guard === 'admin' ? 'Admin' : document.body.dataset.guard === 'user' ? 'Dashboard' : 'Login';
        document.title = `${name} | ${suffix}`;
    },
    apply: (s) => {
        const isLight = s.theme === 'light';
        if (isLight) document.documentElement.className = 'light';
        else document.documentElement.className = '';

        Settings.applyAccent(s.accentColor);
        Settings.applyBranding(s);

        // Applied Background
        Settings.normalizeBg(s);
        const stars = q('#stars');
        const overlay = 'rgba(0,0,0,0.4)';

        // Clear body classes for animations
        document.body.className = '';

        if (s.bgType === 'default') {
            document.body.style.background = '';
            if (stars) stars.style.display = isLight ? 'none' : 'block';
        } else if (s.bgType === 'color') {
            document.body.style.background = isLight ? s.bgValue : `linear-gradient(${overlay}, ${overlay}), ${s.bgValue}`;
            if (stars) stars.style.display = 'none';
        } else if (s.bgType === 'image') {
            // Eigene Bilder sind oft dunkel fotografiert -- im hellen Theme braucht es einen
            // hellen statt dunklen Schleier, sonst wirkt alles (z. B. die Navbar) weiterhin dunkel.
            const imageOverlay = isLight ? 'rgba(255,255,255,0.55)' : overlay;
            document.body.style.background = `linear-gradient(${imageOverlay}, ${imageOverlay}), url(${s.bgValue}) no-repeat center center fixed`;
            document.body.style.backgroundSize = 'cover';
            if (stars) stars.style.display = 'none';
        } else if (s.bgType === 'class') {
            document.body.className = s.bgValue;
            document.body.style.background = '';
            if (stars) stars.style.display = 'none';
        }
    },
    // Default-Parameter greift nur bei "undefined", nicht bei explizitem "null" -- u.absence ist
    // bei fehlender Abwesenheit immer null (siehe mapApiUserToLegacy), deshalb zusätzlich "|| {}".
    absencePeriodMarkup: (absence, prefix = 'abs') => { absence = absence || {}; return `
        <div class="form-grid">
            <div class="field">
                <label for="${prefix}-from">${Lang.t('dateFromEmptyImmediate')}</label>
                ${UI.dateFieldMarkup(`${prefix}-from`, absence.fromMs ? Utils.fmtDateOnly(new Date(absence.fromMs)) : '', `${prefix}-from-dtp`)}
            </div>
            <div class="field">
                <label for="${prefix}-until">${Lang.t('dateUntilEmptyOpen')}</label>
                ${UI.dateFieldMarkup(`${prefix}-until`, absence.untilMs ? Utils.fmtDateOnly(new Date(absence.untilMs)) : '', `${prefix}-until-dtp`)}
            </div>
        </div>`; },

    bindAbsencePeriod: (prefix = 'abs', absence = {}) => {
        UI.bindDateField(`${prefix}-from`, { initialMs: absence.fromMs || null });
        UI.bindDateField(`${prefix}-until`, { initialMs: absence.untilMs || null });
    },

    readAbsencePeriod: (prefix = 'abs') => {
        const fromRaw = q(`#${prefix}-from`)?.value.trim() || '';
        const untilRaw = q(`#${prefix}-until`)?.value.trim() || '';
        const fromMs = fromRaw ? Utils.parseGermanDateTime(fromRaw, '00:00') : null;
        const untilMs = untilRaw ? Utils.parseGermanDateTime(untilRaw, '23:59') : null;
        if (fromRaw && !fromMs) throw new Error(Lang.t('enterStartDateFormat'));
        if (untilRaw && !untilMs) throw new Error(Lang.t('enterEndDateFormat'));
        if (fromMs && untilMs && untilMs < fromMs) throw new Error(Lang.t('endDateBeforeStartDate'));
        return { fromMs, untilMs };
    },

    renderAbsenceArea: async (user) => {
        const field = q('#s-absence-field'), area = q('#s-absence-area');
        if (!field || !area) return;
        field.hidden = !['admin', 'superadmin'].includes(user?.role);
        if (field.hidden) return;
        const tr = (de, en) => Lang.current === 'en' ? en : de;
        try {
            const users = await Store.getUserDirectory();
            const response = await fetch('/api/v2/users/me/absences', { credentials: 'same-origin' });
            if (!response.ok) throw new Error(tr('Abwesenheiten konnten nicht geladen werden.', 'Could not load absences.'));
            const periods = (await response.json()).absences || [];
            area.innerHTML = `
                <p class="hint">${tr('Mehrere Zeiträume im Voraus planen. Überschneidungen sind nicht erlaubt. Die Vertretung übernimmt offene Tickets erst ab Beginn des jeweiligen Zeitraums.', 'Plan several periods ahead. Periods may not overlap. The substitute receives open tickets when each period starts.')}</p>
                ${Settings.absencePeriodMarkup({}, 's-abs')}
                <div class="field"><label for="s-abs-sub">${Lang.t('substitute')}</label><select id="s-abs-sub"><option value="">${Lang.t('noneTicketsBackToTeam')}</option>${users.filter(u => u.id !== user.id && ['admin', 'superadmin'].includes(u.role) && !u.accountArchived).map(u => `<option value="${Utils.esc(u.id)}">${Utils.esc(u.name || u.username)}</option>`).join('')}</select></div>
                <label class="check-row"><input type="checkbox" id="s-abs-visible" checked><span>${Lang.t('showOtherAdminsAbsent')}</span></label>
                <button type="button" class="btn-primary btn-sm" id="btn-save-absence">${Icon('plus', 15)}${tr('Zeitraum hinzufügen', 'Add period')}</button>
                <div id="s-absence-periods" class="managed-list"></div>`;
            Settings.bindAbsencePeriod('s-abs', {});
            const list = q('#s-absence-periods');
            for (const period of periods) {
                const row = document.createElement('div'); row.className = 'absence-overview-row';
                const substitute = users.find(candidate => candidate.id === period.substitute_user_id);
                const label = document.createElement('span');
                label.textContent = `${period.from_at ? Utils.fmtDateOnly(new Date(period.from_at)) : tr('Ab sofort', 'From now')} – ${period.until_at ? Utils.fmtDateOnly(new Date(period.until_at)) : tr('Offen', 'Open ended')} · ${substitute?.name || substitute?.username || Lang.t('none')}`;
                const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-secondary btn-sm'; remove.textContent = Lang.t('delete');
                remove.onclick = () => UI.confirm(tr('Diesen Abwesenheitszeitraum entfernen?', 'Remove this absence period?'), async () => {
                    const result = await fetch('/api/v2/users/me/absences/' + encodeURIComponent(period.id), { method: 'DELETE', credentials: 'same-origin' });
                    if (!result.ok) return UI.toast(Lang.t('saveFailed'));
                    Store._meCache = null; Store._usersCache = null;
                    await Settings.renderAbsenceArea(user);
                    if ((!period.from_at || new Date(period.from_at) <= new Date()) && (!period.until_at || new Date(period.until_at) >= new Date())) await AdminBoard.openAbsenceReturnPopup(user);
                });
                row.append(label, remove); list.appendChild(row);
            }
            if (!periods.length) list.textContent = tr('Keine Abwesenheiten geplant.', 'No absences planned.');
            // Suche erst ab mehr als 6 Zeitraeumen; die Liste zeigt maximal 6 und scrollt dann.
            const absenceSearch = document.createElement('input');
            absenceSearch.type = 'search'; absenceSearch.id = 's-absence-search'; absenceSearch.className = 'section-search';
            absenceSearch.placeholder = Lang.t('search'); absenceSearch.setAttribute('aria-label', Lang.t('search'));
            list.before(absenceSearch);
            absenceSearch.oninput = () => {
                const query = absenceSearch.value.trim().toLocaleLowerCase();
                [...list.children].forEach(row => { row.hidden = !!query && !row.textContent.toLocaleLowerCase().includes(query); });
                UI.limitList(list, { search: absenceSearch, total: periods.length });
            };
            UI.limitList(list, { search: absenceSearch, total: periods.length });
            q('#btn-save-absence').onclick = async event => {
                const button = event.currentTarget; button.disabled = true;
                try {
                    const period = Settings.readAbsencePeriod('s-abs');
                    const result = await fetch('/api/v2/users/me/absence', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ active: true, append: true, from_at: period.fromMs ? new Date(period.fromMs).toISOString() : null,
                            until_at: period.untilMs ? new Date(period.untilMs).toISOString() : null, substitute_user_id: q('#s-abs-sub').value || null, visible: q('#s-abs-visible').checked }) });
                    if (!result.ok) { const problem = await result.json(); throw new Error(problem.error === 'absence_periods_overlap' ? tr('Der Zeitraum überschneidet sich mit einer vorhandenen Abwesenheit.', 'This period overlaps an existing absence.') : tr('Zeitraum konnte nicht gespeichert werden.', 'Could not save the period.')); }
                    Store._meCache = null; Store._usersCache = null;
                    UI.toast(Lang.t('absenceSavedToast')); await Settings.renderAbsenceArea(user);
                } catch (error) { UI.toast(error.message); } finally { button.disabled = false; }
            };
        } catch (error) { area.textContent = error.message; }
    },

    // Konto: kompakte Uebersicht wie beim Anlegen eines Kontos (Konto / Organisation / Kontakt &
    // Arbeitszeiten). Je Abschnitt "Bearbeiten" fuer die Felder, die Systemeinstellungen > Kontaktdaten
    // & Profile freigeben; alles andere ist mit Schloss als "vom Support gepflegt" erkennbar.
    renderAccountArea: async (user, settings, editSection = null) => {
        const field = q('#s-account-field');
        const area = q('#s-account-area');
        if (!field || !area) return;
        if (!user) { field.hidden = true; return; }
        field.hidden = false;
        const editable = settings.accountConfig?.editable || {};
        const profile = user.profile || {};
        const [directory, groups] = await Promise.all([Store.getUserDirectory().catch(() => []), Store.getGroups().catch(() => [])]);
        const supervisor = directory.find(u => u.id === user.supervisorUserId);
        const DAYS = [1, 2, 3, 4, 5, 6, 0];
        const schedule = days => DAYS.filter(day => days?.[day]).map(day => `${Lang.t(`uwDay${day}`)} ${days[day].start}–${days[day].end}`).join(', ');
        const sections = [
            { key: 'account', icon: 'user-round', label: 'uwStepAccount', fields: [
                { key: 'name', label: 'uwFullName', value: user.name, max: 255 },
                { key: 'email', label: 'email', value: user.email, type: 'email', max: 255 },
                { key: 'username', label: 'username', value: user.username, fixed: true },
                { key: 'role', label: 'role', value: { user: 'User', admin: 'Admin', superadmin: 'Superadmin' }[user.role] || user.role, fixed: true }] },
            { key: 'org', icon: 'building-2', label: 'uwStepOrg', fields: [
                { key: 'department', label: 'uwDepartment', value: user.department, max: 255 },
                { key: 'jobTitle', label: 'jobTitle', value: user.jobTitle, max: 255 },
                { key: 'officeLocation', label: 'uwOffice', value: user.officeLocation, max: 255 },
                { key: 'building', label: 'uwBuilding', value: profile.building, profileKey: 'building', max: 128 },
                { key: 'room', label: 'uwRoom', value: profile.room, profileKey: 'room', max: 64 },
                { key: 'employeeNumber', label: 'uwEmployeeNumber', value: profile.employee_number, profileKey: 'employee_number', max: 64 },
                { key: 'costCenter', label: 'uwCostCenter', value: profile.cost_center, profileKey: 'cost_center', max: 64 },
                { key: 'entryDate', label: 'uwEntryDate', value: profile.entry_date, display: profile.entry_date ? profile.entry_date.split('-').reverse().join('.') : '', profileKey: 'entry_date', type: 'date' },
                { key: 'supervisor', label: 'supervisor', value: supervisor ? (supervisor.name || supervisor.username) : '', fixed: true },
                { key: 'groups', label: 'userGroupsLabel', value: (user.groupIds || []).map(id => groups.find(g => g.id === id)).filter(Boolean).map(g => g.label || g.name).join(', '), fixed: true }] },
            { key: 'contact', icon: 'clock', label: 'uwStepContact', fields: [
                { key: 'phone', label: 'phone', value: user.phone, type: 'tel', max: 64 },
                { key: 'mobile', label: 'mobile', value: user.mobile, type: 'tel', max: 64 },
                { key: 'workDays', label: 'uwWorkDays', value: profile.work_days || {}, display: schedule(profile.work_days), profileKey: 'work_days', type: 'schedule' },
                { key: 'availability', label: 'uwAvailability', value: profile.availability_note, profileKey: 'availability_note', type: 'textarea', max: 500 }] }
        ];
        const canEdit = f => !f.fixed && !!editable[f.key];
        const lock = `<span class="account-lock" title="${Utils.esc(Lang.t('lockedByAdminTip'))}">${Icon('lock', 12)}<span class="sr-only">${Utils.esc(Lang.t('lockedByAdmin'))}</span></span>`;
        const show = f => (f.display ?? f.value) ? Utils.esc(f.display ?? f.value) : '<span class="hint">–</span>';
        const input = f => {
            const id = `acc-${f.key}`;
            if (f.type === 'textarea') return `<textarea id="${id}" rows="2" maxlength="${f.max}">${Utils.esc(f.value || '')}</textarea>`;
            if (f.type === 'schedule') return `<div class="uw-schedule account-schedule" id="${id}">${DAYS.map(day => {
                const entry = f.value?.[day];
                return `<div class="uw-day${entry ? ' is-on' : ''}" data-day="${day}">
                    <label class="check-row"><input type="checkbox" class="uw-day-on"${entry ? ' checked' : ''}><span>${Utils.esc(Lang.t(`uwDay${day}`))}</span></label>
                    <input type="time" class="uw-day-start" value="${Utils.esc(entry?.start || '08:00')}" aria-label="${Utils.esc(Lang.format('uwStartOf', { day: Lang.t(`uwDay${day}`) }))}"${entry ? '' : ' disabled'}>
                    <span aria-hidden="true">–</span>
                    <input type="time" class="uw-day-end" value="${Utils.esc(entry?.end || '17:00')}" aria-label="${Utils.esc(Lang.format('uwEndOf', { day: Lang.t(`uwDay${day}`) }))}"${entry ? '' : ' disabled'}>
                </div>`;
            }).join('')}</div>`;
            return `<input id="${id}" type="${f.type || 'text'}" ${f.max ? `maxlength="${f.max}"` : ''} value="${Utils.esc(f.value || '')}">`;
        };
        const anyEditable = sections.some(s => s.fields.some(canEdit));
        area.innerHTML = `
            <p class="hint account-hint">${Icon('lock', 12)} ${Utils.esc(Lang.t(anyEditable ? 'accountOverviewHint' : 'accountOverviewReadonly'))}</p>
            ${sections.map(section => {
                const editing = editSection === section.key;
                return `<div class="uw-review-section account-section${editing ? ' is-editing' : ''}" data-section="${section.key}">
                    <div class="uw-review-head"><strong>${Icon(section.icon, 15)} ${Utils.esc(Lang.t(section.label))}</strong>
                        ${!editing && section.fields.some(canEdit) ? `<button type="button" class="btn-ghost btn-sm" data-edit-section="${section.key}">${Icon('pencil', 14)}${Utils.esc(Lang.t('edit'))}</button>` : ''}</div>
                    <dl class="uw-review-list">${section.fields.map(f => `<div class="${f.type === 'schedule' || f.type === 'textarea' ? 'is-wide' : ''}">
                        <dt>${editing && canEdit(f) ? `<label for="acc-${f.key}">${Utils.esc(Lang.t(f.label))}</label>` : Utils.esc(Lang.t(f.label))}${canEdit(f) ? '' : lock}</dt>
                        <dd>${editing && canEdit(f) ? input(f) : show(f)}</dd></div>`).join('')}</dl>
                    ${editing ? `<div class="account-section-actions"><button type="button" class="btn-secondary btn-sm" data-cancel>${Utils.esc(Lang.t('cancel'))}</button>
                        <button type="button" class="btn-primary btn-sm" data-save>${Icon('save', 15)}${Utils.esc(Lang.t('saveAccountButton'))}</button></div>` : ''}
                </div>`;
            }).join('')}`;
        area.querySelectorAll('[data-edit-section]').forEach(btn => btn.onclick = () => Settings.renderAccountArea(user, settings, btn.dataset.editSection));
        const current = area.querySelector('.account-section.is-editing');
        if (!current) { if (window.lucide) lucide.createIcons(); return; }
        current.querySelectorAll('.uw-day').forEach(row => {
            row.querySelector('.uw-day-on').onchange = () => {
                const on = row.querySelector('.uw-day-on').checked;
                row.classList.toggle('is-on', on);
                row.querySelectorAll('input[type="time"]').forEach(time => { time.disabled = !on; });
            };
        });
        current.querySelector('[data-cancel]').onclick = () => Settings.renderAccountArea(user, settings);
        current.querySelector('[data-save]').onclick = async event => {
            const section = sections.find(s => s.key === editSection);
            const patch = {};
            const nextProfile = { ...profile };
            let profileChanged = false;
            for (const f of section.fields.filter(canEdit)) {
                const el = current.querySelector(`#acc-${f.key}`);
                let value;
                if (f.type === 'schedule') {
                    value = {};
                    for (const row of el.querySelectorAll('.uw-day')) {
                        if (!row.querySelector('.uw-day-on').checked) continue;
                        const start = row.querySelector('.uw-day-start').value; const end = row.querySelector('.uw-day-end').value;
                        if (!start || !end || start >= end) { row.querySelector('.uw-day-start').focus(); return UI.toast(Lang.t('uwWorkTimeInvalid')); }
                        value[row.dataset.day] = { start, end };
                    }
                } else value = el.value.trim();
                if (f.key === 'name' && !value) { el.focus(); return UI.toast(Lang.t('uwNameMissing')); }
                if (f.key === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) { el.focus(); return UI.toast(Lang.t('enterValidEmailAddress')); }
                if (f.profileKey) {
                    if (JSON.stringify(Store.cleanProfile({ [f.profileKey]: value })) !== JSON.stringify(Store.cleanProfile({ [f.profileKey]: profile[f.profileKey] }))) {
                        nextProfile[f.profileKey] = value; profileChanged = true;
                    }
                } else if (value !== (f.value || '')) {
                    patch[{ jobTitle: 'job_title', officeLocation: 'office_location' }[f.key] || f.key] = value;
                }
            }
            if (profileChanged) patch.profile = Store.cleanProfile(nextProfile);
            if (!Object.keys(patch).length) return Settings.renderAccountArea(user, settings);
            event.currentTarget.disabled = true;
            if (!(await Store.updateOwnAccount(user.id, patch))) {
                event.currentTarget.disabled = false;
                const error = Store.lastError || '';
                return UI.toast(error.includes('email_taken') ? Lang.t('emailTakenError') : error.includes('field_not_editable') ? Lang.t('fieldNotEditable') : Lang.t('saveFailedGeneric'));
            }
            UI.toast(Lang.t('accountSavedToast'));
            await Settings.renderAccountArea(await Store.currentUser(), settings);
        };
        current.querySelector('input, textarea')?.focus();
        if (window.lucide) lucide.createIcons();
    },

    openModal: async () => {
        let modal = q('#settings-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'settings-modal';
            modal.className = 'modal-overlay';
            modal.innerHTML = `
                <div class="modal modal-lg">
                    <div class="modal-header">
                        <h3>${Icon('settings', 18)} ${Lang.t('portalSettings')}</h3>
                        <div class="modal-actions">
                            <button class="btn-ghost btn-icon close-m" title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="modal-body form-grid">
                        <div class="field field-wide" id="s-absence-field" hidden>
                            <label>${Lang.t('absenceAndSubstitute')}</label>
                            <div id="s-absence-area"></div>
                        </div>
                        <div class="field">
                            <label>${Lang.t('themeMode')}</label>
                            <div class="tabs segmented">
                                <button type="button" class="tab-btn s-theme-btn" data-val="dark">${Icon('moon', 16)}${Lang.t('dark')}</button>
                                <button type="button" class="tab-btn s-theme-btn" data-val="light">${Icon('sun', 16)}${Lang.t('light')}</button>
                            </div>
                        </div>
                        <div class="field">
                            <label>${Lang.t('language')}</label>
                            <select id="s-lang"><option value="de">Deutsch</option><option value="en">English</option></select>
                        </div>
                        <div class="field field-wide">
                            <label>${Lang.t('accentColor')}</label>
                            <div class="accent-picker">
                                <div class="accent-presets" role="group" aria-label="${Lang.t('accentColor')}">
                                    <button type="button" class="accent-preset accent-preset-indigo" data-color="#6366f1" title="Indigo" aria-label="Indigo"></button>
                                    <button type="button" class="accent-preset accent-preset-sky" data-color="#63bce8" title="${Lang.t('colorSky')}" aria-label="${Lang.t('colorSky')}"></button>
                                    <button type="button" class="accent-preset accent-preset-green" data-color="#10b981" title="${Lang.t('colorGreen')}" aria-label="${Lang.t('colorGreen')}"></button>
                                    <button type="button" class="accent-preset accent-preset-orange" data-color="#f59e0b" title="${Lang.t('colorOrange')}" aria-label="${Lang.t('colorOrange')}"></button>
                                    <button type="button" class="accent-preset accent-preset-red" data-color="#ef4444" title="${Lang.t('colorRed')}" aria-label="${Lang.t('colorRed')}"></button>
                                </div>
                                <span class="accent-picker-divider"></span>
                                ${UI.colorPickerMarkup('s-color', Lang.t('customColor'))}
                                <span class="accent-picker-label" id="s-color-label"></span>
                            </div>
                        </div>
                        <div class="field field-wide">
                            <label>${Lang.t('background')}</label>
                            <div id="s-bg-grid" class="bg-grid">
                                <!-- Rendered by renderBgGrid -->
                            </div>
                            <input type="file" id="s-bg-file" accept="image/*">
                        </div>
                        <div class="field field-wide" id="s-avatar-field" hidden>
                            <label>${Lang.t('avatarLabel')}</label>
                            <div id="s-avatar-grid" class="avatar-picker" role="group" aria-label="${Lang.t('avatarLabel')}"></div>
                            <input type="file" id="s-avatar-file" accept="image/png,image/jpeg,image/webp" hidden>
                            <p class="hint">${Lang.t('avatarHint')}</p>
                        </div>
                        <div class="field field-wide" id="s-sec-field">
                            <label>${Lang.t('security')}</label>
                            <div id="s-sec-area">
                                <!-- Rendered dynamically -->
                            </div>
                        </div>
                        <div class="field field-wide" id="s-account-field" hidden>
                            <label>${Lang.t('accountLabel')}</label>
                            <div id="s-account-area"></div>
                        </div>
                        <div class="field field-wide" id="s-notif-field">
                            <label>${Lang.t('notificationsLabel')}</label>
                            <p class="hint">${Lang.t('notificationsHint')}</p>
                            <div id="s-notif-area" class="notif-personal-list"></div>
                            <label class="check-row"><input id="s-browser-notifications" type="checkbox"><span id="s-browser-notifications-label"></span></label>
                            <p class="hint" id="s-browser-notifications-status" role="status"></p>
                        </div>
                        <div class="field field-wide" id="s-privacy-field">
                            <label>${Lang.t('privacyLabel')}</label>
                            <div class="setting-row"><span class="hint">${Lang.t('dataExportHint')} ${Lang.t('dataExportWhy')}</span>
                                <button class="btn-secondary btn-sm" id="btn-export-my-data" type="button">${Icon('download', 15)}${Lang.t('dataExportButton')}</button>
                            </div>
                        </div>
                    </div>
                </div>`;
            document.body.appendChild(modal);
            modal.querySelectorAll('.close-m').forEach(x => x.onclick = () => modal.classList.remove('open'));
            modal.querySelector('#btn-export-my-data').addEventListener('click', event => Settings.exportMyData(event.currentTarget));

            // Listeners
            modal.querySelectorAll('.s-theme-btn').forEach(b => {
                b.onclick = async () => {
                    const s = await Store.getSettings();
                    s.theme = b.dataset.val;
                    // Auch merken, wenn es gerade dem Standard entspricht: der kann sich spaeter aendern.
                    await Store.saveSettings(s, 'theme');
                    Settings.apply(s);
                    Settings.renderState(modal, s);
                };
            });
            Settings.colorPicker = UI.createColorPicker(modal.querySelector('.color-field'), {
                value: (await Store.getSettings()).accentColor,
                onInput: (hex) => {
                    Settings.applyAccent(hex);
                    q('#s-color-label').textContent = hex;
                },
                onCommit: async (hex) => {
                    const s = await Store.getSettings();
                    s.accentColor = hex;
                    await Store.saveSettings(s);
                    Settings.apply(s);
                    Settings.renderState(modal, s);
                }
            });
            modal.querySelectorAll('.accent-preset').forEach(b => {
                b.onclick = async () => {
                    const s = await Store.getSettings();
                    s.accentColor = b.dataset.color;
                    await Store.saveSettings(s);
                    Settings.apply(s);
                    Settings.renderState(modal, s);
                };
            });
            q('#s-lang').onchange = async (e) => {
                const s = await Store.getSettings();
                s.lang = e.target.value;
                await Store.saveSettings(s);
                Settings.apply(s);
                Lang.current = e.target.value;
                Lang.applyToDOM();
                if (q('.kanban-board')) {
                    await AdminBoard.render();
                    await AdminBoard.renderArchive();
                }
                if (q('#user-tickets')) await UserDash.renderList();
                Lang.applyToDOM();
                q('#sys-settings-modal')?.remove();
                modal.remove();
                Settings.openModal();
            };
        }

        const s = await Store.getSettings();
        Settings.renderState(modal, s);

        // Render Security Section
        const user = await Store.currentUser();
        q('#s-sec-field').hidden = !user;
        q('#s-notif-field').hidden = !user;
        Settings.renderAccountArea(user, s);
        Settings.renderAbsenceArea(user);
        Settings.renderAvatarPicker(modal, user);
        const secArea = q('#s-sec-area');
        if (user && secArea) {
            const isEnabled = user.twoFactorEnabled;
            secArea.innerHTML = `
                <div class="setting-row">
                    <div class="check-text">
                        <strong>${Lang.t('twoFactorAuth')}</strong>
                        <span>${isEnabled ? Lang.t('enabled') : Lang.t('disabled2')}</span>
                    </div>
                    <button class="${isEnabled ? 'btn-secondary' : 'btn-primary'} btn-sm" id="btn-toggle-2fa">
                        ${Icon(isEnabled ? 'shield-off' : 'shield-check', 15)}${isEnabled ? Lang.t('disableButton') : Lang.t('setUpButton')}
                    </button>
                </div>
            `;
            const passkeyButton = document.createElement('button'); passkeyButton.type = 'button'; passkeyButton.className = 'btn-secondary mt-3';
            passkeyButton.textContent = Lang.current === 'en' ? 'Manage MFA / passkeys' : 'MFA / Passkeys verwalten';
            // Passkeys/Wiederherstellungscodes setzen einen eingerichteten Authenticator voraus -- ohne 2FA
            // gibt es keinen Code, den man eingeben koennte, also direkt zur Einrichtung.
            passkeyButton.onclick = () => {
                if (isEnabled) return MFA.manage().catch(error => UI.toast(error.message));
                UI.toast(Lang.t('mfaSetupFirstHint'));
                modal.classList.remove('open');
                setTimeout(() => Auth.open2FAModal(user), 200);
            };
            secArea.appendChild(passkeyButton);
            if (!isEnabled) secArea.insertAdjacentHTML('beforeend', `<p class="hint">${Lang.t('mfaSetupFirstHint')}</p>`);
            q('#btn-toggle-2fa').onclick = async () => {
                if (isEnabled) {
                    // Deaktivieren erfordert das aktuelle Passwort UND einen gültigen TOTP-Code
                    // (Step-up, docs/SPEC.md §8, Security-Audit R-12) -- keine reine
                    // Client-Entscheidung und kein reiner Passwort-Check mehr.
                    const password = await UI.promptText({
                        title: Lang.t('disable2FATitle'),
                        label: Lang.t('confirmCurrentPassword'),
                        placeholder: Lang.t('passwordPlaceholder')
                    });
                    if (!password) return;
                    const code = await UI.promptText({
                        title: Lang.t('disable2FATitle'),
                        label: Lang.t('confirmCurrentMfaCode'),
                        placeholder: '000000'
                    });
                    if (!code) return;
                    const res = await fetch('/api/v2/mfa/disable', {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ password, code })
                    }).catch(() => null);
                    if (res && res.ok) {
                        UI.toast(Lang.t('mfaDisabledToast'));
                        Settings.openModal(); // Re-render
                    } else {
                        const body = await res?.json().catch(() => null);
                        UI.toast(body?.error === 'too_many_attempts' ? Lang.t('tooManyAttemptsRetryLater')
                            : body?.error === 'invalid_code' ? Lang.t('codeWrongOrExpired') : Lang.t('wrongPasswordShort'));
                    }
                } else {
                    modal.classList.remove('open');
                    setTimeout(() => Auth.open2FAModal(user), 200); // Wait for transition
                }
            };
            if (window.lucide) lucide.createIcons();
        }

        await Settings.renderNotifArea(user);

        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },
    renderNotifArea: async (user) => {
        const area = q('#s-notif-area');
        if (!area || !user) return;
        const browserToggle = q('#s-browser-notifications');
        const browserStatus = q('#s-browser-notifications-status');
        const english = (await Store.getSettings()).lang === 'en';
        q('#s-browser-notifications-label').textContent = english ? 'Browser notifications on this device' : 'Browser-Benachrichtigungen auf diesem Ger\u00e4t';
        const updateBrowserState = () => {
            browserToggle.checked = BrowserNotifications.enabled();
            browserToggle.disabled = !BrowserNotifications.supported();
            browserStatus.textContent = !BrowserNotifications.supported()
                ? (english ? 'Unavailable. A supported browser and trusted HTTPS connection are required.' : 'Nicht verf\u00fcgbar. Ein unterst\u00fctzter Browser und vertrauensw\u00fcrdiges HTTPS sind erforderlich.')
                : Notification.permission === 'denied'
                    ? (english ? 'Blocked in browser site permissions.' : 'In den Website-Berechtigungen des Browsers blockiert.')
                    : BrowserNotifications.enabled()
                        ? (english ? 'Enabled on this device.' : 'Auf diesem Ger\u00e4t aktiviert.')
                        : (english ? 'Disabled on this device.' : 'Auf diesem Ger\u00e4t deaktiviert.');
        };
        updateBrowserState();
        browserToggle.onchange = async () => {
            const pending = BrowserNotifications.configure(browserToggle.checked);
            browserToggle.disabled = true;
            await pending;
            updateBrowserState();
        };
        const policy = await Store.getNotifPolicy();
        const role = Store.roleGroup(user);
        const rows = [];
        Object.entries(Store.notifTypeMeta).forEach(([type, meta]) => {
            if (!meta.roles.includes(role)) return;
            const rule = policy[type]?.[role];
            if (!rule) return;
            const personal = user.notifPrefs?.[type] || {};
            const appValue = rule.appLocked ? rule.defaultApp : (typeof personal.app === 'boolean' ? personal.app : rule.defaultApp);
            const emailValue = rule.emailLocked ? rule.defaultEmail : (typeof personal.email === 'boolean' ? personal.email : rule.defaultEmail);
            const mobileValue = rule.mobileLocked ? rule.defaultMobile !== false : (typeof personal.mobile === 'boolean' ? personal.mobile : rule.defaultMobile !== false);
            rows.push(`
                <div class="notif-personal-row${rule.appLocked && rule.emailLocked && rule.mobileLocked ? ' locked' : ''}" data-notif-type="${type}">
                    <div class="notif-matrix-label"><strong>${Utils.esc(meta.label)}</strong>${rule.appLocked && rule.emailLocked && rule.mobileLocked ? `<span>${Lang.t('setByAdmin')}</span>` : ''}</div>
                    <label class="check-row compact"><input type="checkbox" class="sn-app" ${appValue ? 'checked' : ''} ${rule.appLocked ? 'disabled' : ''}>In-App</label>
                    <label class="check-row compact"><input type="checkbox" class="sn-email" ${emailValue ? 'checked' : ''} ${rule.emailLocked ? 'disabled' : ''}>${Lang.t('email')}</label>
                    <label class="check-row compact"><input type="checkbox" class="sn-mobile" ${mobileValue ? 'checked' : ''} ${rule.mobileLocked ? 'disabled' : ''}>${Lang.t('mobileApp')}</label>
                </div>`);
        });
        area.innerHTML = rows.join('') || `<div class="empty-state compact">${Lang.t('noPersonalizableNotifications')}</div>`;
        area.querySelectorAll('.notif-personal-row').forEach(row => {
            const type = row.dataset.notifType;
            const appBox = row.querySelector('.sn-app');
            const emailBox = row.querySelector('.sn-email');
            const mobileBox = row.querySelector('.sn-mobile');
            const persist = async () => {
                const users = await Store.getUsers();
                const target = users.find(u => u.id === user.id);
                if (!target) return;
                target.notifPrefs = target.notifPrefs || {};
                target.notifPrefs[type] = { app: appBox.checked, email: emailBox.checked, mobile: mobileBox.checked };
                await Store.saveUsers(users);
                user.notifPrefs = target.notifPrefs;
            };
            if (!appBox.disabled) appBox.onchange = persist;
            if (!emailBox.disabled) emailBox.onchange = persist;
            if (!mobileBox.disabled) mobileBox.onchange = persist;
        });
    },
    renderState: (modal, s) => {
        modal.querySelectorAll('.s-theme-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.val === (s.theme || 'dark'));
        });

        // Dynamic Background Grid
        const currentTheme = modal.dataset.renderedTheme;
        if (currentTheme !== s.theme) {
            modal.dataset.renderedTheme = s.theme;
            Settings.renderBgGrid(modal, s);
        }

        Settings.colorPicker?.setValue(s.accentColor);
        const accent = (s.accentColor || '').toLowerCase();
        let isPreset = false;
        modal.querySelectorAll('.accent-preset').forEach(b => {
            const active = b.dataset.color.toLowerCase() === accent;
            if (active) isPreset = true;
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', active);
        });
        q('#s-color').classList.toggle('active', !isPreset);
        q('#s-color-label').textContent = s.accentColor;
        q('#s-lang').value = s.lang || 'de';

        Settings.normalizeBg(s);
        modal.querySelectorAll('.s-bg-btn').forEach(b => {
            let active = false;
            if (b.dataset.type === 'image') {
                active = (s.bgType === 'image'); // Pure type check for custom upload
            } else {
                active = (b.dataset.type === s.bgType && (b.dataset.val || '') === s.bgValue);
            }
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', active);
            if (b.dataset.type === 'image') {
                b.style.backgroundImage = (s.bgType === 'image' && s.bgValue) ? `url(${s.bgValue})` : '';
            }
        });
    },

    renderBgGrid: (modal, s) => {
        const grid = modal.querySelector('#s-bg-grid');
        if (!grid) return;

        const presets = Settings.bgPresets;
        grid.innerHTML = '';

        presets.forEach(p => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-secondary s-bg-btn';
            btn.dataset.type = p.type;
            btn.dataset.val = p.val;
            btn.dataset.preset = p.preset;
            btn.title = p.label;
            btn.innerHTML = `${Icon(p.icon, 16)}<span>${p.label}</span>`;
            btn.onclick = async () => {
                s.bgType = p.type;
                s.bgValue = p.val;
                await Store.saveSettings(s);
                Settings.apply(s);
                Settings.renderState(modal, s);
            };
            grid.appendChild(btn);
        });

        // Add upload button
        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'btn-secondary s-bg-btn';
        upBtn.id = 's-bg-upload';
        upBtn.dataset.type = 'image';
        upBtn.dataset.preset = 'upload';
        upBtn.title = Lang.t('customImage');
        upBtn.innerHTML = `${Icon('image-plus', 16)}<span>${Lang.t('customImage')}</span>`;
        upBtn.onclick = () => q('#s-bg-file').click();
        grid.appendChild(upBtn);
        if (window.lucide) lucide.createIcons();

        q('#s-bg-file').onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
                UI.toast(Lang.current === 'en' ? 'Please choose PNG, JPEG, WebP or GIF.' : 'Bitte PNG, JPEG, WebP oder GIF auswählen.');
                return;
            }
            if (file.size > 4 * 1024 * 1024) {
                UI.toast(Lang.t('imageTooLarge4MB'));
                return;
            }
            try {
                const data = await Store.readFile(file);
                s.bgType = 'image';
                s.bgValue = data;
                await Store.saveSettings(s);
                Settings.apply(s);
                Settings.renderState(modal, s);
                UI.toast(Lang.t('backgroundUpdatedToast'));
            } catch (err) {
                UI.toast(Lang.t('uploadErrorToast'));
            }
        };
    },
    save: async (s) => {
        await Store.saveSettings(s);
        Settings.apply(s);
    },

    // DSGVO Art. 15/20: eigene Daten als JSON-Datei. Nutzt ausschliesslich die normalen,
    // rechtegeprueften Schnittstellen -- enthalten ist nur, was die Person ohnehin sehen darf:
    // Profil, persoenliche Einstellungen, Benachrichtigungen und die selbst erstellten Tickets samt
    // Nachrichtenverlauf. Interne Notizen des Supports gehoeren nicht dazu.
    // Vollstaendiger Export vom Server (alle Daten zum Konto, entschluesselt); verlangt das Passwort
    // und -- falls eingerichtet -- den zweiten Faktor, weil er alles auf einmal herausgibt.
    exportMyData: async (button) => {
        const stepUp = await AdminBoard.confirmStepUp(Lang.t('dataExportConfirm'));
        if (!stepUp) return;
        if (button) button.disabled = true;
        try {
            await Settings.downloadPersonalData(null, stepUp);
        } finally {
            if (button) button.disabled = false;
        }
    },
    downloadPersonalData: async (userId, stepUp) => {
        const result = await Store.exportPersonalData(userId, stepUp.password, stepUp.totpCode);
        if (!result.blob) {
            const known = { wrong_password: 'wrongPassword', totp_code_required: 'backupTotpRequired', step_up_required: 'passwordRequired', invalid_totp_code: 'invalidMfaCode', mfa_required: 'dataExportMfaRequired', rate_limited: 'tooManyAttemptsRetryLater', too_many_attempts: 'tooManyAttemptsRetryLater' };
            return UI.toast(Lang.t(known[result.error] || 'dataExportFailed'));
        }
        const url = URL.createObjectURL(result.blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = result.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        UI.toast(Lang.t('dataExportDone'));
    },

    // Profilbild: automatische Vorlage, eine der sechs Vorlagen oder ein eigenes Bild.
    renderAvatarPicker: (modal, user) => {
        const field = modal.querySelector('#s-avatar-field');
        if (!field) return;
        field.hidden = !user || !Utils.avatarsEnabled;
        if (field.hidden) return;
        const avatar = user.avatar || { preset: null, custom: null };
        const tiles = [
            { kind: 'auto', url: Utils.avatarFallbackUrl(user.id), label: Lang.t('avatarAutomatic'), active: !avatar.preset && !avatar.custom },
            ...[1, 2, 3, 4, 5, 6].map(preset => ({ kind: 'preset', preset, url: `picture/avatars/avatar-${preset}.png`, label: Lang.format('avatarPresetLabel', { n: preset }), active: avatar.preset === preset })),
            { kind: 'upload', url: avatar.custom ? `/api/v2/users/${encodeURIComponent(user.id)}/avatar?v=${encodeURIComponent(avatar.custom)}` : null, label: Lang.t('avatarUpload'), active: !!avatar.custom }
        ];
        const grid = modal.querySelector('#s-avatar-grid');
        grid.innerHTML = tiles.map((tile, index) => `<button type="button" class="avatar-choice${tile.active ? ' active' : ''}${tile.kind === 'upload' ? ' is-upload' : ''}" data-index="${index}" aria-pressed="${Utils.esc(tile.active)}" title="${Utils.esc(tile.label)}" aria-label="${Utils.esc(tile.label)}">${tile.url ? `<img src="${Utils.esc(tile.url)}" alt="">` : Icon('image-plus', 20)}${tile.kind === 'upload' && tile.url ? `<span class="avatar-choice-badge">${Icon('upload', 12)}</span>` : ''}${tile.kind === 'auto' ? `<span class="avatar-choice-badge">${Icon('sparkles', 12)}</span>` : ''}</button>`).join('');
        const applied = result => {
            if (!result) return UI.toast(Lang.t('avatarUploadFailed'));
            user.avatar = result;
            Utils.setAvatar(user, result);
            Settings.renderAvatarPicker(modal, user);
            UI.toast(Lang.t('avatarSavedToast'));
        };
        grid.querySelectorAll('.avatar-choice').forEach(btn => btn.onclick = async () => {
            const tile = tiles[Number(btn.dataset.index)];
            if (tile.kind === 'upload') return modal.querySelector('#s-avatar-file').click();
            applied(tile.kind === 'auto' ? await Store.resetAvatar() : await Store.setAvatarPreset(tile.preset));
        });
        modal.querySelector('#s-avatar-file').onchange = async event => {
            const file = event.target.files[0];
            event.target.value = '';
            if (!file) return;
            if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return UI.toast(Lang.t('avatarInvalidType'));
            if (file.size > 15 * 1024 * 1024) return UI.toast(Lang.t('avatarTooLarge'));
            const data = await Settings.resizeAvatar(file).catch(() => null);
            if (!data) return UI.toast(Lang.t('avatarInvalidType'));
            applied(await Store.uploadAvatar(data));
        };
        if (window.lucide) lucide.createIcons();
    },

    // Verkleinert ein eigenes Profilbild auf 256 x 256 (mittig zugeschnitten). Das Neuzeichnen
    // entfernt dabei auch Metadaten wie Kamera- oder GPS-Angaben.
    resizeAvatar: async (file) => {
        const url = URL.createObjectURL(file);
        try {
            const img = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = url; });
            const side = Math.min(img.naturalWidth, img.naturalHeight);
            if (!side) throw new Error('empty_image');
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
            for (const [type, quality] of [['image/webp', 0.9], ['image/jpeg', 0.88]]) {
                const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
                if (blob && blob.type === type && blob.size <= 280 * 1024) return String(await Store.readFile(blob)).split(',').pop();
            }
            throw new Error('image_too_large');
        } finally {
            URL.revokeObjectURL(url);
        }
    }
};
