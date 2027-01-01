/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen, E-Mail, LDAP
import { Utils } from '../utils.js';
import { Settings } from '../settings.js';
import { Store } from './core.js';

Object.assign(Store, {
    // generalConfig/companyConfig/accountConfig kommen, soweit vorhanden, verbindlich aus der
    // echten /api/v2/settings-API (Server ist die einzige Quelle der Wahrheit für diese Felder --
    // siehe updateServerSettings). Nur Erscheinungsbild (theme/accentColor/lang/bgType/bgValue)
    // bleibt ein reines Browser-/Geräte-Setting ohne DB-Bezug.
    // Systemeinstellungen > Module (Server: domain/modules.ts). Deaktivierte Module sind in der
    // Oberflaeche nicht vorhanden; Elemente mit data-module blendet style.css ueber diese Klassen aus.
    // Spaeter hinzugekommene Module (Geraete, Umfrage, Ankuendigungen) sind erst nach dem Einschalten aktiv.
    modules: { sla: true, approvals: true, devices: false, satisfaction: false, announcements: false, secrets: false, monitoring: true },
    // Felder der Konto-Selbstverwaltung (Server: domain/adminPermissions.ts SELF_SERVICE_FIELDS).
    SELF_SERVICE_FIELDS: ['name', 'email', 'department', 'phone', 'mobile', 'jobTitle', 'officeLocation',
        'building', 'room', 'employeeNumber', 'costCenter', 'entryDate', 'workDays', 'availability'],
    applyModules: (raw = {}) => {
        // Der Server liefert den aufgeloesten Stand.
        Store.modules = { sla: raw?.sla !== false, approvals: raw?.approvals !== false,
            devices: raw?.devices === true, satisfaction: raw?.satisfaction === true, announcements: raw?.announcements === true, secrets: raw?.secrets === true,
            monitoring: raw?.monitoring !== false };
        Object.entries(Store.modules).forEach(([key, on]) => document.documentElement.classList.toggle(`module-off-${key}`, !on));
        return Store.modules;
    },
    getSettings: async () => {
        const stored = await Store.readPersistent('app_settings', {});
        // Im Serverbetrieb nur Darstellungseinstellungen aus dem Browser-Speicher uebernehmen --
        // aeltere Versionen legten dort ggf. komplette Admin-Konfiguration ab.
        const localOnly = location.protocol.startsWith('http')
            ? Object.fromEntries(Object.entries(stored || {}).filter(([key]) => Store.personalKeys.includes(key)))
            : (stored || {});
        const loadedSettings = { ...Settings.defaults, ...localOnly };
        const settings = typeof structuredClone === 'function' ? structuredClone(loadedSettings) : JSON.parse(JSON.stringify(loadedSettings));
        const serverMode = location.protocol.startsWith('http');
        const signedIn = !serverMode || !!(await Store.currentUser());
        const categories = signedIn ? await Store.getCategories() : [];
        settings.categories = categories.filter(c => !c.archived).map(c => c.name);
        settings.customFields = {};
        categories.forEach(c => { if (c.customFields.length) settings.customFields[c.name] = c.customFields; });

        let serverSettings = null;
        if (serverMode) {
            try {
                const res = signedIn ? await fetch('/api/v2/settings', { credentials: 'same-origin' }) : null;
                if (res?.ok) serverSettings = await res.json();
                else {
                    const pub = await fetch('/api/v1/public-settings', { credentials: 'same-origin' }).catch(() => null);
                    if (pub && pub.ok) {
                        const { portalName, defaultTheme } = await pub.json();
                        serverSettings = { portalName, companyName: undefined, config: { appearanceConfig: { defaultTheme } } };
                    }
                }
            } catch {
                // Einstellungen bleiben auch ohne Server-Antwort nutzbar (zuletzt bekannter Stand).
            }
        }
        // Design, solange niemand selbst eines gewaehlt hat (Systemeinstellungen > Allgemein).
        const defaultTheme = serverSettings?.config?.appearanceConfig?.defaultTheme === 'light' ? 'light' : Settings.defaults.theme;
        if (localOnly.theme === undefined) settings.theme = defaultTheme;
        if (serverSettings) {
            const cfg = serverSettings.config || {};
            settings.generalConfig = {
                ...(settings.generalConfig || {}),
                portalName: serverSettings.portalName || 'Support Portal',
                autoArchiveDays: cfg.autoArchiveClosedAfterDays ?? 0,
                waitingReminderDays: cfg.waitingReminderDays ?? 2,
                waitingAutoCloseDays: cfg.waitingAutoCloseDays ?? 7,
                waitingAfterAction: cfg.waitingAfterAction || 'close',
                waitingReminderEnabled: cfg.waitingReminderEnabled !== false,
                defaultPrio: cfg.defaultPrio || 'Normal',
                // Ticketformular: Prioritaet aus Auswirkung/Dringlichkeit (impact) oder direkt (priority).
                priorityMode: cfg.ticketFormConfig?.priorityMode === 'priority' ? 'priority' : 'impact',
                showServiceBar: cfg.ticketFormConfig?.showServiceBar !== false,
                showSlaToUsers: !!cfg.showSlaToUsers,
                notifPolicy: cfg.notifPolicy || {},
                slaHours: {
                    low: cfg.slaHoursByPriority?.Niedrig ?? 72,
                    normal: cfg.slaHoursByPriority?.Normal ?? 48,
                    high: cfg.slaHoursByPriority?.Hoch ?? 24,
                    critical: cfg.slaHoursByPriority?.Kritisch ?? 4
                },
                businessHours: {
                    enabled: !!cfg.businessHours?.enabled,
                    start: cfg.businessHours?.start || '08:00',
                    end: cfg.businessHours?.end || '17:00',
                    days: cfg.businessHours?.days || [1, 2, 3, 4, 5],
                    perDay: cfg.businessHours?.perDay || {},
                    holidays: cfg.businessHours?.holidays || []
                },
                slaCalendars: cfg.slaCalendars || []
            };
            settings.modules = Store.applyModules(cfg.modules);
            if (Number(cfg.uploadLimitBytes) > 0) Store.uploadLimitBytes = Number(cfg.uploadLimitBytes);
            Store.applyAvatarSetting(cfg.avatarConfig?.enabled !== false);
            settings.appearanceConfig = { defaultTheme };
            settings.avatarConfig = { enabled: Utils.avatarsEnabled };
            settings.uploadConfig = { maxFileMb: Math.round(Store.uploadLimitBytes / (1024 * 1024)) };
            settings.approvalConfig = {
                enabled: !!cfg.approvalWorkflow?.enabled,
                priorities: cfg.approvalWorkflow?.priorities || [],
                fallbackApproverUserId: cfg.approvalWorkflow?.fallbackApproverUserId || null,
                fallbackRules: Array.isArray(cfg.approvalWorkflow?.fallbackRules) ? cfg.approvalWorkflow.fallbackRules : []
            };
            settings.companyConfig = {
                ...(settings.companyConfig || {}),
                name: serverSettings.companyName || '',
                ticketNumberFormat: cfg.ticketNumberFormat?.format || (cfg.ticketNumberFormat?.prefix ? '{prefix}-{number}' : '{number}'),
                ticketNumberPrefix: cfg.ticketNumberFormat?.prefix || '',
                ticketNumberPadding: cfg.ticketNumberFormat?.padding || 5,
                ticketNumberCategoryFormats: cfg.ticketNumberCategoryFormats || {},
                ticketNumberCategoryCodes: cfg.ticketNumberCategoryCodes || {}
            };
            // Ohne gespeicherte Auswahl duerfen nur Name und E-Mail selbst geaendert werden (wie serverseitig).
            settings.accountConfig = {
                editable: Object.fromEntries(Store.SELF_SERVICE_FIELDS.map(key => [key,
                    cfg.accountSelfServiceFields ? cfg.accountSelfServiceFields.includes(key) : ['name', 'email'].includes(key)]))
            };
            settings.contactVisibility = cfg.contactVisibility || null;
            settings.securityConfig = {
                ...(settings.securityConfig || {}),
                ...(cfg.securityConfig || {})
            };
            settings.timeTrackingConfig = cfg.timeTrackingConfig || {};
            settings.deviceConfig = cfg.deviceConfig || {};
            settings.satisfactionConfig = cfg.satisfactionConfig || {};
            settings.notificationConfig = {
                ...(settings.notificationConfig || {}),
                ...(cfg.notificationConfig || {})
            };
            settings.notifConfig = {
                ...(settings.notifConfig || {}),
                ...(cfg.notifConfig || {})
            };
            settings.emailAdvancedConfig = {
                ...(settings.emailAdvancedConfig || {}),
                ...(cfg.emailAdvancedConfig || {})
            };
            settings.companyBrandingConfig = {
                ...(settings.companyBrandingConfig || {}),
                ...(cfg.companyBrandingConfig || {})
            };
        }
        const personalUser = await Store.currentUser();
        if (personalUser) {
            // Never seed another account with this browser's previous user's appearance.
            Store.personalKeys.forEach(key => { settings[key] = Settings.defaults[key]; });
            settings.theme = defaultTheme;
            const preferences = await Store.getPersonalPreferences();
            Store.personalKeys.forEach(key => { if (preferences[key] !== undefined) settings[key] = preferences[key]; });
            // Noch keine Sprache gewaehlt: die Browsersprache einmal speichern, damit Benachrichtigungen
            // und E-Mails des Servers in derselben Sprache ankommen wie die Oberflaeche.
            if (preferences.lang === undefined && !Store.langSeeded) {
                Store.langSeeded = true;
                Store.patchPersonalPreferences({ lang: settings.lang }).catch(() => { Store.langSeeded = false; });
            }
        }
        Store.personalSnapshots.set(settings, Object.fromEntries(Store.personalKeys.map(key => [key, settings[key]])));
        return settings;
    },
    // Personal appearance/report choices are scoped to the authenticated user in MariaDB.
    // Fachliche Einstellungen mit echter DB-Spalte (SLA, Geschaeftszeiten, Ticketnummern,
    // Firmenname, Kategorien, ...) laufen ausschliesslich ueber Store.updateServerSettings bzw.
    // die Kategorien-API und werden bei jedem getSettings() ueberschrieben -- was hier fuer diese
    // Schluessel geschrieben wird, ist also folgenlos.
    // chosen: ausdruecklich gewaehlter Schluessel, wird auch ohne Aenderung gespeichert.
    saveSettings: async (settings, chosen = null) => {
        const before = Store.personalSnapshots.get(settings) || {};
        const patch = Object.fromEntries(Store.personalKeys.filter(key => key === chosen || settings[key] !== before[key]).map(key => [key, settings[key]]));
        if (await Store.currentUser()) {
            if (Object.keys(patch).length) await Store.patchPersonalPreferences(patch);
        } else if (location.protocol.startsWith('http')) {
            // Nur das Gewaehlte merken, sonst bliebe das Design auf dem heutigen Standard stehen.
            const stored = Object.entries(await Store.readPersistent('app_settings', {}) || {}).filter(([key]) => Store.personalKeys.includes(key));
            await Store.writePersistent('app_settings', { ...Object.fromEntries(stored), ...patch });
        } else await Store.writePersistent('app_settings', settings);
        Store.personalSnapshots.set(settings, Object.fromEntries(Store.personalKeys.map(key => [key, settings[key]])));
    },
    // Schreibt gezielt gegen PATCH /api/v2/settings (nur Superadmin). patch: { companyName?,
    // portalName?, config?: {...} } -- config wird serverseitig mit dem bestehenden Stand gemerged.
    updateServerSettings: async (patch) => {
        const res = await fetch('/api/v2/settings', {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        if (!res) {
            Store.lastError = 'network';
            return false;
        }
        if (!res.ok) {
            Store.lastError = await Store.readResponseError(res, `HTTP ${res.status}`);
            return false;
        }
        Store.lastError = null;
        return true;
    },
    // SMTP: eigene, separat verschlüsselte Spalten (nicht Teil von config_json) -- das Passwort
    // wird nie vom Server zurückgegeben, siehe settings.ts.
    getSmtpConfig: async () => {
        const res = await fetch('/api/v2/settings/smtp', { credentials: 'same-origin' });
        if (!res.ok) return null;
        return res.json();
    },
    // Ergebnis { ok, error }: z. B. password_required_for_new_target bei neuem Server ohne Passwort.
    updateSmtpConfig: async (patch) => {
        const res = await fetch('/api/v2/settings/smtp', {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        if (res?.ok) return { ok: true };
        const body = res ? await res.json().catch(() => ({})) : {};
        return { ok: false, error: body?.error || 'network' };
    },
    // Ergebnis { ok, error }: error ist ein Grund wie smtp_auth_failed oder smtp_certificate (mailer.ts).
    sendTestSmtpEmail: async (to) => {
        const res = await fetch('/api/v2/settings/smtp/test', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ to })
        }).catch(() => null);
        if (res?.ok) return { ok: true };
        const body = res ? await res.json().catch(() => ({})) : {};
        return { ok: false, error: body?.error || 'network' };
    },
    // LDAP: optionale Ergänzung zum lokalen Passwort (siehe app/server/src/auth/ldap.ts) --
    // Bind-Passwort wird nie vom Server zurückgegeben.
    getLdapConfig: async () => {
        const res = await fetch('/api/v2/settings/ldap', { credentials: 'same-origin' });
        if (!res.ok) return null;
        return res.json();
    },
    updateLdapConfig: async (patch) => {
        const res = await fetch('/api/v2/settings/ldap', {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        if (res?.ok) return { ok: true };
        const body = res ? await res.json().catch(() => ({})) : {};
        return { ok: false, error: body?.error || 'network', fields: body?.details?.fieldErrors };
    },
    testLdapConfig: async (password) => {
        const res = await fetch('/api/v2/settings/ldap/test', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password })
        }).catch(() => null);
        const body = res ? await res.json().catch(() => ({})) : {};
        return { ok: !!res?.ok && body.success === true, error: body.error || 'network' };
    }
});
