/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Konten, eigene Sitzung, Profilbilder, Abwesenheiten
import { Utils } from '../utils.js';
import { LogDiff } from '../log-diff.js';
import { Store } from './core.js';
import { Lang } from '../lang.js';

Object.assign(Store, {
    // Eigenes Profil inkl. Rollen-/Sperr-/2FA-Status -- /api/v2/users/me ist für JEDE angemeldete
    // Person erreichbar (im Gegensatz zu /api/v2/users, das nur Admins die ganze Liste zeigt).
    // Kurzlebiger Zwischenspeicher (3s): AdminBoard.render() ruft Store.currentUser() bei JEDER
    // Ticket-Aktion und zusätzlich per 60-Sekunden-Timer auf -- ohne Zwischenspeicher bedeutete
    // das einen frischen Netzwerk-Request pro Render-Durchlauf, rein für die Rollenanzeige. Ein
    // einzelner fehlgeschlagener Abruf (Netzwerk-Hänger, kurzzeitige Serverlast) kostete dadurch
    // unnötig oft die komplette Render-Aktualisierung. Rechteprüfungen selbst laufen weiterhin
    // serverseitig bei jeder einzelnen API-Anfrage neu (siehe app.ts onRequest-Hook) -- dieser
    // Zwischenspeicher betrifft nur die Anzeige, nie eine Sicherheitsentscheidung.
    _meCache: null,
    _meCacheAt: 0,
    fetchSessionUser: async () => {
        if (Store._meCache && Date.now() - Store._meCacheAt < 3000) return Store._meCache;
        if (Store._anonymousAt && Date.now() - Store._anonymousAt < 3000) return null;
        try {
            // Oeffentliche Seiten (Anmeldung): erst fragen, ob eine Sitzung besteht -- ohne
            // Anmeldung werden keine geschuetzten Endpunkte aufgerufen (keine 401 in der Konsole).
            if (location.protocol.startsWith('http') && !document.body?.dataset.guard) {
                const probe = await fetch('/api/v1/auth/session', { credentials: 'same-origin' });
                if (probe.ok && !(await probe.json()).authenticated) {
                    Store._meCache = null;
                    Store._anonymousAt = Date.now();
                    return null;
                }
            }
            const res = await fetch('/api/v2/users/me', { credentials: 'same-origin' });
            // Nur 401/403 heisst "nicht angemeldet". Startet der Server gerade neu (5xx), bleibt der letzte Stand.
            if (!res.ok) {
                if (res.status === 401 || res.status === 403) Store._meCache = null;
                return Store._meCache;
            }
            const payload = await res.json();
            const user = payload.user ? Store.mapApiUserToLegacy(payload.user) : null;
            if (user) Utils.setAvatar(user, user.avatar);
            Store._meCache = user;
            Store._meCacheAt = Date.now();
            return user;
        } catch {
            return Store._meCache;
        }
    },
    // Benutzer laufen NICHT mehr über die generische readPersistent/writePersistent-Brücke
    // (die sprach die inzwischen entfernte generische Alt-Schnittstelle an) -- stattdessen
    // direkt gegen die echte, rechtegeprüfte v2-API. Rückgabeform wird auf die alten Feldnamen
    // abgebildet, damit die bestehenden Aufrufstellen in diesem Modul unverändert bleiben können.
    _usersCache: null,
    _usersSnapshot: null,
    cloneUserList: (users) => JSON.parse(JSON.stringify(users || [])),
    getUserDirectory: async () => {
        const res = await fetch('/api/v2/users/directory', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) {
            if (Store._directoryCache) return Store._directoryCache;
            throw new Error(Lang.t('directoryLoadFailed'));
        }
        const payload = await res.json();
        const users = (payload.users || []).map(Store.mapApiUserToLegacy);
        users.forEach(u => Utils.setAvatar(u, u.avatar));
        Store._directoryCache = users;
        return users;
    },
    mapApiUserToLegacy: (u) => ({
        id: u.id,
        username: u.username,
        name: u.name,
        email: u.email,
        role: u.role,
        groupIds: Array.isArray(u.group_ids) ? u.group_ids : [],
        locationIds: Array.isArray(u.location_ids) ? u.location_ids : [],
        avatar: u.avatar || null,
        department: u.department || '',
        phone: u.phone || '',
        mobile: u.mobile || '',
        jobTitle: u.job_title || '',
        officeLocation: u.office_location || '',
        ldapLoginEnabled: !!u.ldap_login_enabled,
        profile: u.profile || {},
        supervisorUserId: u.supervisor_user_id ?? null,
        accountArchived: !!u.account_archived,
        accountValidUntil: u.account_valid_until ? String(u.account_valid_until).slice(0, 10) : null,
        accountLocked: !!u.locked_permanent,
        lockedUntil: u.locked_until ? new Date(u.locked_until).getTime() : null,
        failedLogins: 0,
        twoFactorEnabled: !!u.totp_enabled,
        mobileSessions: Array.isArray(u.mobile_sessions) ? u.mobile_sessions : [],
        // Granulare Zusatzrechte fuer normale Admin-Konten -- echte, vom Superadmin vergebene
        // Werte (users.ts permissions_json), nicht mehr pauschal auf true gesetzt. Superadmin
        // bekommt ohnehin ueberall zusaetzlich "isSuper ||" davor (siehe AdminBoard.init/can),
        // braucht diese Flags hier also nicht separat.
        canManageUsers: !!u.canManageUsers,
        canManage2FA: !!u.canManage2FA,
        canManageRequests: !!u.canManageRequests,
        canViewLogs: !!u.canViewLogs,
        permissions: u.permissions || {},
        notifPrefs: u.notif_prefs || u.notifPrefs || {},
        // Echte, serverseitig berechnete Abwesenheit (siehe users.ts buildAbsence) --
        // war hier bisher hart auf null gesetzt, wodurch Abwesenheits-Badges/Vertretungslogik
        // nie griffen, obwohl die Daten in der Datenbank korrekt gespeichert waren.
        absence: u.absence ?? null
    }),
    getUsers: async () => {
        const sessionUser = Store._sessionUserCache || Store._meCache || await Store.fetchSessionUser();
        const mayReadAdminUsers = sessionUser && (
            sessionUser.role === 'superadmin' ||
            (sessionUser.role === 'admin' && (sessionUser.canManageUsers || sessionUser.canManage2FA))
        );
        if (location.protocol.startsWith('http') && !mayReadAdminUsers) return Store.getUserDirectory();
        const res = await fetch('/api/v2/users', { credentials: 'same-origin' });
        if (!res.ok) {
            if (res.status === 403) {
                return Store.getUserDirectory();
            }
            if (Store._usersCache) return Store._usersCache;
            throw new Error(Lang.t('userListLoadFailed'));
        }
        const payload = await res.json();
        const users = (payload.users || []).map(Store.mapApiUserToLegacy);
        users.forEach(u => Utils.setAvatar(u, u.avatar));
        Store._usersCache = users;
        Store._usersSnapshot = Store.cloneUserList(users);
        return users;
    },
    // Bildet das alte "ganze Liste laden, verändern, komplett zurückschreiben"-Muster auf die
    // v2-API ab: vergleicht gegen den zuletzt bekannten Stand und schickt nur echte Änderungen
    // als gezielte POST/PATCH-Aufrufe -- keine ungeprüfte Blob-Übernahme mehr.
    // Gibt true zurück nur wenn ALLE Teiloperationen erfolgreich waren -- vorher wurde der
    // Rückgabewert jeder einzelnen Anfrage ignoriert, sodass z.B. ein vom Server abgelehntes
    // neues Konto (ungültige/zu kurze Passwort, doppelter Benutzername) der Oberfläche trotzdem
    // "Gespeichert" meldete, obwohl nichts angelegt wurde.
    // Hinweis auf bestehende/ähnliche Benutzer beim Anlegen -- die harte Blockierung bei
    // exakter Übereinstimmung läuft trotzdem zusätzlich serverseitig in POST /users (E-Mail per
    // Blind-Index), das hier ist nur die vorab sichtbare Warnung in der Oberfläche.
    checkSimilarUser: async (name, email) => {
        const params = new URLSearchParams();
        if (name) params.set('name', name);
        if (email) params.set('email', email);
        const res = await fetch(`/api/v2/users/check-similar?${params}`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return { exact: false, similar: [] };
        return res.json();
    },
    generatePassword: async () => {
        const policy = { minLength: 14, minLowercase: 0, minUppercase: 0, minDigits: 0, minSpecial: 0, ...((await Store.getSettings()).securityConfig?.passwordPolicy || {}) };
        const pick = max => { const values = new Uint32Array(1); const limit = Math.floor(4294967296 / max) * max; do { crypto.getRandomValues(values); } while (values[0] >= limit); return values[0] % max; };
        const groups = { minLowercase: 'abcdefghijkmnopqrstuvwxyz', minUppercase: 'ABCDEFGHJKLMNPQRSTUVWXYZ', minDigits: '23456789', minSpecial: '!@#$%&*+-=?' };
        const chars = [];
        for (const [key, alphabet] of Object.entries(groups)) for (let i = 0; i < policy[key]; i++) chars.push(alphabet[pick(alphabet.length)]);
        const alphabet = Object.values(groups).join('');
        while (chars.length < Math.max(24, policy.minLength)) chars.push(alphabet[pick(alphabet.length)]);
        for (let i = chars.length - 1; i > 0; i--) { const j = pick(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
        return chars.join('');
    },
    // Profilangaben ohne leere Werte, Schluessel sortiert -- fuer Vergleich und Versand.
    cleanProfile: (profile) => {
        const out = {};
        Object.keys(profile || {}).sort().forEach(key => {
            const value = profile[key];
            if (value === undefined || value === null || value === '') return;
            if (key === 'work_days' && !Object.keys(value).length) return;
            out[key] = key === 'work_days' ? Object.fromEntries(Object.keys(value).sort().map(day => [day, { start: value[day].start, end: value[day].end }])) : value;
        });
        return out;
    },
    saveUsers: async (users) => {
        const before = Store._usersSnapshot || Store.cloneUserList(await Store.getUsers());
        const beforeById = new Map(before.map(u => [u.id, u]));
        let ok = true;
        // IDs der hier neu angelegten Konten (z. B. um direkt einen 2FA-Einrichtungscode anzubieten).
        Store.lastCreatedUsers = [];
        for (const u of users) {
            const prev = u.id ? beforeById.get(u.id) : null;
            if (!prev) {
                // Neuer Benutzer: das alte UI legt dafür ein Objekt mit Klartext-Passwort an.
                const res = await fetch('/api/v2/users', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        username: u.username,
                        password: u.password || await Store.generatePassword(),
                        name: u.name || u.username,
                        email: u.email || '',
                        role: u.role === 'superadmin' ? 'superadmin' : (u.role === 'admin' ? 'admin' : 'user'),
                        group_ids: u.groupIds || [],
                        location_ids: u.locationIds || [],
                        department: u.department || '',
                        phone: u.phone || '',
                        mobile: u.mobile || '',
                        job_title: u.jobTitle || '',
                        office_location: u.officeLocation || '',
                        supervisor_user_id: u.supervisorUserId ?? null,
                        account_valid_until: u.accountValidUntil ?? null,
                        permissions: u.permissions ?? undefined,
                        ldap_login_enabled: !!u.ldapLoginEnabled,
                        profile: Store.cleanProfile(u.profile)
                    })
                }).catch(() => null);
                if (!res || !res.ok) {
                    Store.lastError = await Store.readResponseError(res, Lang.format('userCreateFailedName', { name: u.username || '' }));
                    console.error('Benutzer erstellen fehlgeschlagen:', Store.lastError, { username: u.username, role: u.role });
                    ok = false;
                } else {
                    const created = await res.json().catch(() => null);
                    if (created?.id) Store.lastCreatedUsers.push({ id: created.id, username: created.username || u.username, role: u.role });
                }
                continue;
            }
            const patch = {};
            if (u.name !== prev.name) patch.name = u.name;
            if (u.email !== prev.email) patch.email = u.email;
            if (u.role !== prev.role && (u.role === 'user' || u.role === 'admin')) patch.role = u.role;
            if (JSON.stringify([...(u.groupIds || [])].sort()) !== JSON.stringify([...(prev.groupIds || [])].sort())) patch.group_ids = u.groupIds || [];
            if (JSON.stringify([...(u.locationIds || [])].sort()) !== JSON.stringify([...(prev.locationIds || [])].sort())) patch.location_ids = u.locationIds || [];
            if ((u.department || '') !== (prev.department || '')) patch.department = u.department || '';
            if ((u.phone || '') !== (prev.phone || '')) patch.phone = u.phone || '';
            if ((u.mobile || '') !== (prev.mobile || '')) patch.mobile = u.mobile || '';
            if ((u.jobTitle || '') !== (prev.jobTitle || '')) patch.job_title = u.jobTitle || '';
            if ((u.officeLocation || '') !== (prev.officeLocation || '')) patch.office_location = u.officeLocation || '';
            if (u.supervisorUserId !== prev.supervisorUserId) patch.supervisor_user_id = u.supervisorUserId ?? null;
            if (!!u.accountArchived !== prev.accountArchived) patch.account_archived = !!u.accountArchived;
            if (!!u.accountLocked !== prev.accountLocked) patch.locked_permanent = !!u.accountLocked;
            if ((u.accountValidUntil ?? null) !== (prev.accountValidUntil ?? null)) patch.account_valid_until = u.accountValidUntil ?? null;
            if (JSON.stringify(u.notifPrefs || {}) !== JSON.stringify(prev.notifPrefs || {})) patch.notif_prefs = u.notifPrefs || {};
            if (JSON.stringify(Store.cleanProfile(u.profile)) !== JSON.stringify(Store.cleanProfile(prev.profile))) patch.profile = Store.cleanProfile(u.profile);
            if (!!u.ldapLoginEnabled !== !!prev.ldapLoginEnabled) patch.ldap_login_enabled = !!u.ldapLoginEnabled;
            // Die vier "Verwaltung"-Schalter (canManageRequests/-Users/canViewLogs/canManage2FA)
            // kommen serverseitig im selben permissions-Objekt an wie die "Zusatzfunktionen"
            // (textBlocks/reports/approvals/recurring/kb) -- hier zu einem Patch zusammengeführt,
            // da das Backend (users.ts) sie nicht getrennt annimmt.
            const combinedPerms = {
                ...(u.permissions || {}),
                canManageRequests: !!u.canManageRequests,
                canManageUsers: !!u.canManageUsers,
                canViewLogs: !!u.canViewLogs,
                canManage2FA: !!u.canManage2FA
            };
            const prevCombinedPerms = {
                ...(prev.permissions || {}),
                canManageRequests: !!prev.canManageRequests,
                canManageUsers: !!prev.canManageUsers,
                canViewLogs: !!prev.canViewLogs,
                canManage2FA: !!prev.canManage2FA
            };
            if (JSON.stringify(combinedPerms) !== JSON.stringify(prevCombinedPerms)) patch.permissions = combinedPerms;
            if (Object.keys(patch).length) {
                const res = await fetch(`/api/v2/users/${encodeURIComponent(u.id)}`, {
                    method: 'PATCH',
                    credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(patch)
                }).catch(() => null);
                if (!res || !res.ok) {
                    Store.lastError = await Store.readResponseError(res, Lang.format('userSaveFailedName', { name: u.username || u.id }));
                    console.error('Benutzer speichern fehlgeschlagen:', Store.lastError, { userId: u.id, patch });
                    ok = false;
                }
            }
            if (u.password && u.password !== prev.password) {
                const res = await fetch(`/api/v2/users/${encodeURIComponent(u.id)}/change-password`, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ new_password: u.password })
                }).catch(() => null);
                if (!res || !res.ok) {
                    Store.lastError = await Store.readResponseError(res, Lang.format('userPasswordFailedName', { name: u.username || u.id }));
                    console.error('Benutzer-Passwort speichern fehlgeschlagen:', Store.lastError, { userId: u.id });
                    ok = false;
                }
            }
        }
        Store._usersCache = null;
        Store._usersSnapshot = null;
        const after = await Store.getUsers();
        await LogDiff.users(before, after);
        if (ok) Store.lastError = null;
        return ok;
    },
    // Abwesenheit & Vertretung: echte Server-Endpunkte statt der frueheren client-seitigen
    // Mutation von user.absence + Store.saveUsers (das absence-Feld dort nie kannte und daher
    // nie wirklich etwas speicherte). userId=null -> eigene Abwesenheit (/users/me/absence).
    setUserAbsence: async (userId, payload) => {
        const path = userId ? `/api/v2/users/${encodeURIComponent(userId)}/absence` : '/api/v2/users/me/absence';
        const res = await fetch(path, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload)
        }).catch(() => null);
        if (!res || !res.ok) return null;
        Store._usersCache = null;
        return res.json();
    },
    // Tickets, die wegen einer (laufenden oder beendeten) Abwesenheit dieser Person an eine
    // Vertretung übergegangen und noch nicht zurückgeholt sind -- aus dem Audit-Log abgeleitet.
    getTransferredTickets: async (userId) => {
        const res = await fetch(`/api/v2/users/${encodeURIComponent(userId)}/absence/transferred-tickets`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return (await res.json()).ticketIds || [];
    },
    // Kontoanfragen laufen über die echte /api/v2/account-requests-API. Die Entscheidung
    // (annehmen/ablehnen) wird dort vermerkt (status/reviewed_by_user_id) -- das tatsächliche
    // Anlegen des Benutzerkontos bei Annahme läuft weiterhin über Store.saveUsers (neuer
    // Eintrag im Array -> POST /api/v2/users, siehe AdminBoard.openUserWizard).
    getRequests: async () => {
        const user = Store._sessionUserCache || Store._meCache || await Store.fetchSessionUser();
        if (location.protocol.startsWith('http') && !(user?.role === 'superadmin' || user?.canManageRequests)) return [];
        const res = await fetch('/api/v2/account-requests', { credentials: 'same-origin' });
        if (!res.ok) return [];
        const payload = await res.json();
        return (payload.requests || []).filter(r => r.status === 'pending').map(r => ({
            id: r.id, name: r.name, email: r.email, company: r.company, reason: r.reason, createdAt: r.created_at
        }));
    },
    decideAccountRequest: async (id, status) => {
        const res = await fetch(`/api/v2/account-requests/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ status })
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Kontaktkarte fuer Admins: nur die in den Systemeinstellungen freigegebenen Angaben.
    // Eigenes Konto aendern (Konto-Selbstverwaltung): nur die geaenderten Felder als PATCH.
    updateOwnAccount: async (userId, patch) => {
        const res = await fetch(`/api/v2/users/${encodeURIComponent(userId)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        if (!res || !res.ok) {
            Store.lastError = await Store.readResponseError(res, 'save_failed');
            return false;
        }
        Store._meCache = null;
        Store._usersCache = null;
        Store._directoryCache = null;
        Store._sessionUserCache = await Store.fetchSessionUser();
        return true;
    },
    getContactCard: async (userId) => {
        const res = await fetch(`/api/v2/users/${encodeURIComponent(userId)}/contact-card`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return null;
        return (await res.json()).user || null;
    },
    // Eigenes Profilbild: Vorlage waehlen, eigenes Bild hochladen (Base64) oder zuruecksetzen.
    setAvatarPreset: async (preset) => Store.avatarRequest('PUT', '/api/v2/users/me/avatar', { preset }),
    uploadAvatar: async (dataB64) => Store.avatarRequest('POST', '/api/v2/users/me/avatar/image', { data_b64: dataB64 }),
    resetAvatar: async () => Store.avatarRequest('DELETE', '/api/v2/users/me/avatar'),
    avatarRequest: async (method, url, body) => {
        const res = await fetch(url, {
            method, credentials: 'same-origin',
            ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
        }).catch(() => null);
        if (!res || !res.ok) return null;
        Store._meCache = null;
        Store._usersCache = null;
        Store._directoryCache = null;
        return (await res.json()).avatar || null;
    },
    // Datenbank-Sicherung (nur Superadmin, siehe app/server/src/http/routes/backup.ts).
    // Auskunft/Datenexport (DSGVO Art. 15/20): eigene Daten oder -- nur Superadmin -- die einer anderen Person.
    exportPersonalData: async (userId, password, totpCode) => {
        const res = await fetch(`/api/v2/users/${userId ? encodeURIComponent(userId) : 'me'}/export`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (!res.ok) return { error: (await res.json().catch(() => ({}))).error || (res.status === 429 ? 'rate_limited' : 'failed') };
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || Lang.t('personalDataFileName');
        return { blob: await res.blob(), name };
    },
    roleGroup: (user) => (user && (user.role === 'admin' || user.role === 'superadmin')) ? 'admin' : 'user',
    // Countdown-Badge für ein Ticket: Ampel-Farbe (success/warning/danger) nach dem
    // üblichen Muster aus Helpdesk-Tools (z. B. Zendesk/Freshdesk) – grün = genug Zeit,
    // gelb = letztes Viertel der Frist oder unter 2 Std., rot = überschritten.
    // Menschenlesbarer Name der genehmigenden Person/Gruppe einer offenen Genehmigung
    // (gemeinsam genutzt von Admin- und Benutzer-Ticketansicht).
    // Aktuell abwesende Personen (sichtbar eingetragen, Beginn erreicht, Ende nicht ueberschritten).
    getCurrentAbsences: async () => {
        const res = await fetch('/api/v2/absences/overview', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        const now = Date.now();
        return ((await res.json()).absences || []).map(a => ({
            userId: a.user_id, username: a.username, substituteUserId: a.substitute_user_id || null,
            fromMs: a.from_at ? new Date(a.from_at).getTime() : null, untilMs: a.until_at ? new Date(a.until_at).getTime() : null
        })).filter(a => (!a.fromMs || a.fromMs <= now) && (!a.untilMs || a.untilMs >= now));
    },
    describeApprover: async (approval) => {
        const users = await Store.getUsers();
        const u = users.find(x => x.id === approval.approver);
        return u?.name || u?.username || approval.approver;
    },
    // Profilbilder aus: keine Bilder laden, Platz dafuer im Layout freigeben (body.no-avatars).
    applyAvatarSetting: (enabled) => {
        Utils.avatarsEnabled = !!enabled;
        document.body?.classList.toggle('no-avatars', !enabled);
    },

    // Es gibt keinen lokalen Fallback mehr (kein localStorage-"currentUser"-Flag) -- angemeldet
    // ist ausschließlich, wer eine gültige, serverseitig geprüfte Sitzung hat.
    currentUser: async () => Store.fetchSessionUser()
});
