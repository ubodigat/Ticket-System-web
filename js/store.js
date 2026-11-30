/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { UI } from './ui.js';
import { AdminBoard } from './admin-board.js';
import { UserDash } from './user-dash.js';
import { Settings } from './settings.js';
import { LogDiff } from './log-diff.js';
import { BrowserNotifications } from './browser-notifications.js';

export const Store = {
    personalSnapshots: new WeakMap(),
    preferenceCache: null,
    personalKeys: ['theme', 'accentColor', 'lang', 'bgType', 'bgValue', 'reportingConfig'],
    getPersonalPreferences: async (force = false) => {
        const user = await Store.currentUser();
        if (!user) return {};
        if (!force && Store.preferenceCache?.uid === user.id && Date.now() - Store.preferenceCache.at < 10000) return Store.preferenceCache.value;
        const response = await fetch('/api/v2/users/me/preferences', { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error('Persönliche Einstellungen konnten nicht geladen werden.');
        const value = (await response.json()).preferences || {};
        Store.preferenceCache = { uid: user.id, at: Date.now(), value };
        return value;
    },
    patchPersonalPreferences: async (patch) => {
        const user = await Store.currentUser();
        if (!user) throw new Error('Bitte erneut anmelden.');
        const response = await fetch('/api/v2/users/me/preferences', { method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
        if (!response.ok) throw new Error('Persönliche Einstellungen konnten nicht gespeichert werden.');
        const previous = Store.preferenceCache?.uid === user.id ? Store.preferenceCache.value : {};
        Store.preferenceCache = { uid: user.id, at: Date.now(), value: { ...previous, ...patch,
            ...(patch.collapsedSections ? { collapsedSections: { ...previous.collapsedSections, ...patch.collapsedSections } } : {}) } };
        return Store.preferenceCache.value;
    },
    openDataDb: () => new Promise((resolve, reject) => {
        const req = indexedDB.open('ticket_system_data', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('records', {
            keyPath: 'key'
        });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    }),
    readRecord: async (key, fallback) => {
        try {
            const db = await Store.openDataDb();
            const record = await new Promise((resolve, reject) => {
                const tx = db.transaction('records', 'readonly');
                const req = tx.objectStore('records').get(key);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return record?.value ?? fallback;
        } catch {
            return fallback;
        }
    },
    writeRecord: async (key, value) => {
        const db = await Store.openDataDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction('records', 'readwrite');
            tx.objectStore('records').put({ key, value });
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
        db.close();
    },
    readPersistent: async (key, fallback) => {
        // Im Serverbetrieb liegen fachliche Daten in der Datenbank. Reine Geräte-/UI-Einstellungen
        // wie Theme, Sprache, Akzentfarbe und eigenes Hintergrundbild bleiben bewusst lokal pro
        // Browser. Sonst würde die Oberfläche bei jedem Seitenwechsel auf Defaults zurückfallen.
        if (location.protocol.startsWith('http') && key !== 'app_settings') return fallback;
        return Store.readRecord(key, fallback);
    },
    writePersistent: async (key, value) => {
        if (location.protocol.startsWith('http') && key !== 'app_settings') return true;
        await Store.writeRecord(key, value);
        return true;
    },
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
            if (!res.ok) { Store._meCache = null; return null; }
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
            throw new Error('Benutzerverzeichnis konnte nicht geladen werden.');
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
            throw new Error('Benutzerliste konnte nicht geladen werden.');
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
                    Store.lastError = await Store.readResponseError(res, `Benutzer ${u.username || ''} konnte nicht erstellt werden.`);
                    console.error('Benutzer erstellen fehlgeschlagen:', Store.lastError, { username: u.username, role: u.role });
                    ok = false;
                }
                continue;
            }
            const patch = {};
            if (u.name !== prev.name) patch.name = u.name;
            if (u.email !== prev.email) patch.email = u.email;
            if (u.role !== prev.role && (u.role === 'user' || u.role === 'admin')) patch.role = u.role;
            if (JSON.stringify([...(u.groupIds || [])].sort()) !== JSON.stringify([...(prev.groupIds || [])].sort())) patch.group_ids = u.groupIds || [];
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
                    Store.lastError = await Store.readResponseError(res, `Benutzer ${u.username || u.id} konnte nicht gespeichert werden.`);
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
                    Store.lastError = await Store.readResponseError(res, `Passwort fuer ${u.username || u.id} konnte nicht geaendert werden.`);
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
    // Gruppen laufen über die echte /api/v2/groups-API. Eine Person kann mehreren Gruppen
    // angehoeren (group_ids am Benutzer) -- "members" wird hier zur Anzeige daraus abgeleitet.
    _groupTree: [],
    getGroups: async () => {
        const res = await fetch('/api/v2/groups', { credentials: 'same-origin' });
        if (!res.ok) return [];
        const payload = await res.json();
        const users = await Store.getUsers();
        return Store._groupTree = Store.orderGroupTree((payload.groups || []).map(g => ({
            id: g.id,
            name: g.name,
            isDefault: !!g.is_default,
            parentId: g.parent_id || null,
            members: users.filter(u => (u.groupIds || []).includes(g.id)).map(u => u.username)
        })));
    },
    // Gruppen in Baumreihenfolge (Eltern vor Untergruppen) mit Ebene, Pfadbezeichnung
    // ("IT › Netzwerk") und allen Untergruppen-IDs -- fuer eingerueckte Listen, Auswahlfelder und Filter.
    orderGroupTree: (groups) => {
        const byId = new Map(groups.map(g => [g.id, g]));
        const children = new Map();
        groups.forEach(g => {
            const parent = g.parentId && byId.has(g.parentId) ? g.parentId : null;
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(g);
        });
        const ordered = [];
        const seen = new Set();
        const visit = (parent, depth, path) => {
            (children.get(parent) || []).sort((a, b) => a.name.localeCompare(b.name, 'de')).forEach(g => {
                if (seen.has(g.id)) return;
                seen.add(g.id);
                const label = path ? `${path} › ${g.name}` : g.name;
                const entry = { ...g, depth, label, descendantIds: [] };
                ordered.push(entry);
                const start = ordered.length;
                visit(g.id, depth + 1, label);
                entry.descendantIds = ordered.slice(start).map(item => item.id);
            });
        };
        visit(null, 0, '');
        return ordered;
    },
    // Liefert null bei Erfolg, sonst den Fehlercode des Servers (z.B. group_too_deep).
    updateGroup: async (id, data) => {
        const res = await fetch(`/api/v2/groups/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(data)
        }).catch(() => null);
        if (res && res.ok) return null;
        return (await res?.json().catch(() => null))?.error || 'failed';
    },
    createGroup: async (name) => {
        const res = await fetch('/api/v2/groups', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name })
        }).catch(() => null);
        return !!res && res.ok;
    },
    renameGroup: async (id, name) => {
        const res = await fetch(`/api/v2/groups/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name })
        }).catch(() => null);
        return !!res && res.ok;
    },
    deleteGroup: async (id) => {
        const res = await fetch(`/api/v2/groups/${encodeURIComponent(id)}`, {
            method: 'DELETE', credentials: 'same-origin'
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Personen (IDs) einer Gruppe hinzufuegen/entfernen; weitere Gruppen der Personen bleiben.
    updateGroupMembers: async (groupId, { add = [], remove = [] } = {}) => {
        const res = await fetch(`/api/v2/groups/${encodeURIComponent(groupId)}/members`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ add, remove })
        }).catch(() => null);
        Store._usersCache = null;
        Store._usersSnapshot = null;
        return !!res && res.ok;
    },
    // Gespeicherte Listenansichten: echte /api/v2/list-views-API statt der entfernten Alt-Brücke.
    getListViews: async () => {
        const res = await fetch('/api/v2/list-views', { credentials: 'same-origin' });
        if (!res.ok) return [];
        const payload = await res.json();
        return (payload.views || []).map(v => ({ id: v.id, name: v.name, ownerUserId: v.owner_user_id, filters: v.filters, isShared: !!v.is_shared }));
    },
    createListView: async (name, filters, isShared = false) => {
        const res = await fetch('/api/v2/list-views', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, filters, is_shared: isShared })
        }).catch(() => null);
        return !!res && res.ok;
    },
    deleteListView: async (id) => {
        const res = await fetch(`/api/v2/list-views/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },

    // Tickets laufen NICHT mehr über die JSON-Blob-Brücke, sondern über die echte v2-API.
    // WICHTIG, ehrlich dokumentiert: Diese Abbildung deckt nur die FLACHEN Ticket-Felder ab
    // (Board/Liste, Erstellen, Status, Archivieren). Chat, interne Notizen, Teilaufgaben und
    // Protokoll sind in der v2-API eigene, erst bei Bedarf nachzuladende Ressourcen
    // (/api/v2/tickets/:id/messages|notes|todos|audit-log) -- sie werden hier absichtlich als
    // leere Arrays initialisiert, damit Code, der z.B. "(t.chat || [])" oder "t.chat.push(...)"
    // schreibt, nicht abstürzt. Die eigentliche Anbindung der Detailansicht (Chat-Tab,
    // Teilaufgaben-Tab, internes Protokoll) ist ein eigener, noch ausstehender Arbeitsschritt --
    // siehe README "Daten Und Funktionen".
    _ticketsCache: null,
    _ticketsSnapshot: null,
    cloneTicketList: (tickets) => JSON.parse(JSON.stringify(tickets || [])),
    readResponseError: async (res, fallback = 'request_failed') => {
        if (!res) return 'network';
        const text = await res.text().catch(() => '');
        if (!text) return `HTTP ${res.status}`;
        try {
            const parsed = JSON.parse(text);
            return JSON.stringify(parsed);
        } catch {
            return text || fallback;
        }
    },
    mapApiTicketToLegacy: (t) => ({
        id: t.id,
        ticketNumber: t.ticket_number,
        title: t.title,
        desc: t.description,
        prio: t.priority,
        status: t.status,
        category: t.category ? [t.category] : [],
        author: t.created_by_username,
        authorName: t.created_by_username,
        authorUserId: t.created_by_user_id,
        createdAt: t.created_at,
        owner: t.assigned_to_username || null,
        ownerUserId: t.assigned_to_user_id || null,
        team: t.assigned_group_id || null,
        assignees: t.assigned_to_username ? [t.assigned_to_username] : [],
        participants: [],
        todos: [],
        chat: [],
        comments: [],
        logs: [],
        archived: !!t.archived_at,
        archivedAt: t.archived_at,
        closedAt: t.closed_at || null,
        // Echte Zählungen/letzter Nachrichtenabsender aus der Listen-API (siehe tickets.ts GET
        // /api/v2/tickets) -- chat/comments/todos bleiben bewusst [] (siehe oben), diese Felder
        // sind fuer die Kanban-Karte gedacht, die keine vollen Inhalte braucht, nur Zahlen/Status.
        chatCount: Number(t.message_count) || 0,
        noteCount: Number(t.note_count) || 0,
        todoTotal: Number(t.todo_count) || 0,
        todoDone: Number(t.todo_done_count) || 0,
        attachmentCount: Number(t.attachment_count) || 0,
        awaitingReply: t.last_message_role === 'user',
        isMajorIncident: t.type === 'incident',
        incidentNotice: t.incident_notice || null,
        linkedIncidentId: t.incident_id || null,
        authorArchived: !!t.author_archived,
        archivedAuthorAck: !!t.archived_author_ack,
        customDueAt: t.custom_due_at,
        slaDueAt: t.sla_due_at,
        createdByAdmin: t.filed_by_username || null,
        waitingMessage: t.waiting_message || null,
        slaPausedSince: t.waiting_since || null,
        customFieldValues: t.custom_fields_json ? JSON.parse(t.custom_fields_json) : {},
        impact: Number(t.impact) || null,
        urgency: Number(t.urgency) || null,
        approvals: t.approval_status ? [{
            status: t.approval_status,
            approver: t.approval_reviewer_id,
            requestedByName: t.approval_requested_by,
            requestedAt: t.approval_requested_at || null,
            reason: t.approval_text
        }] : []
    }),
    getTickets: async () => {
        const res = await fetch('/api/v2/tickets', { credentials: 'same-origin' });
        if (!res.ok) {
            if (Store._ticketsCache) return Store._ticketsCache;
            throw new Error('Tickets konnten nicht geladen werden.');
        }
        const payload = await res.json();
        const tickets = (payload.tickets || []).map(Store.mapApiTicketToLegacy);
        Store._ticketsCache = tickets;
        Store._ticketsSnapshot = Store.cloneTicketList(tickets);
        return tickets;
    },
    // GET /api/v2/tickets schliesst archivierte Tickets serverseitig bewusst aus (Board/Liste
    // sollen sie nicht zeigen) -- das Archiv braucht den eigenen, admin-only Endpunkt.
    getArchivedTickets: async () => {
        const res = await fetch('/api/v2/tickets/archived', { credentials: 'same-origin' });
        if (!res.ok) return [];
        const payload = await res.json();
        return (payload.tickets || []).map(Store.mapApiTicketToLegacy);
    },
    // Fallback fuer Tickets, die GET /api/v2/tickets nicht liefert (archivierte Tickets sind dort
    // bewusst ausgeschlossen, siehe getArchivedTickets) -- Einzelabruf funktioniert unabhaengig
    // vom Archiv-Status.
    getTicketById: async (id) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        if (!res.ok) return null;
        return Store.mapApiTicketToLegacy((await res.json()).ticket);
    },
    // Echtes, serverseitig geschriebenes Protokoll je Ticket (ticket_audit_log) -- ersetzt die
    // alte ticket.logs-Liste, die es in der v2-API nicht gibt (immer [] via mapApiTicketToLegacy).
    // [Deutsch, Englisch]
    ticketAuditFieldLabels: {
        title: ['Titel', 'Title'], description: ['Beschreibung', 'Description'], status: ['Status', 'Status'],
        priority: ['Priorität', 'Priority'], category: ['Kategorie', 'Category'],
        assigned_to_username: ['Zuständige Person', 'Assignee'], sla_due_at: ['SLA-Frist', 'SLA deadline'],
        custom_due_at: ['Individuelle Frist', 'Custom deadline'], approval_status: ['Genehmigungsstatus', 'Approval status'],
        type: ['Typ', 'Type'], incident_notice: ['Störungs-Hinweis', 'Incident notice'], archived: ['Archiviert', 'Archived'],
        archived_author_ack: ['Archivierung bestätigt', 'Archiving acknowledged'], participants: ['Beteiligte', 'Participants'],
        incident_id: ['Großstörung', 'Major incident'], assigned_to_user_id: ['Zuständige Person (ID)', 'Assignee (ID)'],
        work_minutes: ['Erfasste Zeit (Minuten)', 'Recorded time (minutes)']
    },
    ticketAuditActionLabels: {
        created: ['Ticket erstellt', 'Ticket created'], updated: ['Ticket geändert', 'Ticket changed'],
        auto_archived: ['Automatisch archiviert', 'Archived automatically'],
        created_recurring: ['Automatisch angelegt (wiederkehrend)', 'Created automatically (recurring)'],
        linked_incident: ['Mit Störung verknüpft', 'Linked to incident'],
        approval_requested: ['Genehmigung angefordert', 'Approval requested'], approval_decided: ['Genehmigung entschieden', 'Approval decided'],
        created_on_behalf: ['Im Auftrag angelegt', 'Created on behalf'], participants_updated: ['Beteiligte geändert', 'Participants changed'],
        related_linked: ['Ticketverknüpfung hinzugefügt', 'Ticket link added'],
        calendar_event_created: ['Outlook-Termin angelegt', 'Outlook appointment created'],
        kb_linked: ['Lösung aus der Wissensdatenbank zugeordnet', 'Knowledge base solution linked'],
        kb_unlinked: ['Zuordnung einer Wissensdatenbank-Lösung entfernt', 'Knowledge base solution unlinked'],
        work_time_adjusted: ['Erfasste Zeit angepasst', 'Recorded time adjusted'],
        merged_into: ['In anderes Ticket zusammengeführt', 'Merged into another ticket'],
        merged_from: ['Anderes Ticket hierher zusammengeführt', 'Another ticket merged into this one'],
        reassigned_absence: ['Wegen Abwesenheit an Vertretung übergeben', 'Reassigned to substitute due to absence'],
        auto_closed_waiting: ['Automatisch geschlossen (keine Rückmeldung)', 'Closed automatically (no response)'],
        waiting_reminder_sent: ['Erinnerung an anfragende Person gesendet', 'Reminder sent to requester']
    },
    // Mehrfach-Beteiligte: echte /api/v2/tickets/:id/participants-API (ticket_participants-
    // Tabelle), nicht mehr ein nie persistiertes ticket.participants-Feld.
    getTicketParticipants: async (id) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/participants`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).participants || []).map(p => ({ userId: p.user_id, username: p.username }));
    },
    setTicketParticipants: async (id, userIds) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/participants`, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ user_ids: userIds })
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Verwandte Tickets: echte /api/v2/tickets/:id/related-API statt eines nie persistierten
    // ticket.relatedIds-Feldes.
    getRelatedTicketIds: async (id) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/related`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        return (await res.json()).relatedTicketIds || [];
    },
    linkRelatedTicketIds: async (id, relatedId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/related`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ related_ticket_id: relatedId })
        }).catch(() => null);
        return !!res && res.ok;
    },
    unlinkRelatedTicketIds: async (id, relatedId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/related/${encodeURIComponent(relatedId)}`, {
            method: 'DELETE', credentials: 'same-origin'
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Zusammenführen: verschiebt Chat/Notizen/Teilaufgaben/Zeiten/Anhänge/Beteiligte serverseitig
    // per Fremdschlüssel-Update auf das Zielticket und archiviert das Ursprungsticket.
    mergeTickets: async (sourceId, targetId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(sourceId)}/merge`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ target_ticket_id: targetId })
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Nur fuer Auswertung (AdminBoard.openReports) -- liefert je Ticket den Zeitpunkt der ersten
    // Antwort einer Admin-/Superadmin-Person, ohne dass Store.getTickets() dafuer alle
    // Chat-Nachrichten mitladen muesste (siehe eigener Endpunkt in tickets.ts).
    getFirstResponseTimes: async (sinceIso) => {
        const url = sinceIso ? `/api/v2/tickets/first-response-times?since=${encodeURIComponent(sinceIso)}` : '/api/v2/tickets/first-response-times';
        const res = await fetch(url, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return {};
        const rows = (await res.json()).tickets || [];
        return Object.fromEntries(rows.map(r => [r.id, r.first_response_at]));
    },
    getTicketAuditLog: async (id) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/audit-log`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        const payload = await res.json();
        const lang = Lang.current === 'en' ? 1 : 0;
        // Die Benutzernamen-Zeile zeigt dieselbe Zuweisung lesbar -- die reine ID-Zeile waere doppelt.
        return (payload.log || []).filter(l => l.field !== 'assigned_to_user_id').map(l => {
            const isActivity = typeof l.action === 'string' && l.action.startsWith('activity:');
            const activityKey = isActivity ? l.action.slice('activity:'.length) : null;
            let details = '';
            if (isActivity) {
                if (l.new_value) details = lang ? `failed/denied (${l.new_value})` : `fehlgeschlagen/abgelehnt (${l.new_value})`;
            } else if (l.field) {
                const fieldLabel = Store.ticketAuditFieldLabels[l.field]?.[lang] || l.field;
                details = `${fieldLabel}: ${l.old_value ?? '–'} → ${l.new_value ?? '–'}`;
            } else if (l.new_value) {
                details = l.new_value;
            }
            return {
                id: l.id,
                user: !l.actor_username ? 'System' : l.actor_username === '-' ? (lang ? 'Not signed in' : 'Nicht angemeldet') : l.actor_username,
                action: isActivity ? (Store.logLabels[activityKey]?.[lang] || activityKey) : (Store.ticketAuditActionLabels[l.action]?.[lang] || l.action),
                details, date: l.created_at
            };
        });
    },
    // Direkter POST, der das erstellte Ticket (inkl. echter id/ticket_number) zurückgibt --
    // von saveTickets fürs generische Erstellen genutzt, und direkt von den beiden
    // "Ticket anlegen"-Formularen, die danach noch Anhänge mit der echten ticket_id hochladen
    // müssen (Anhänge können serverseitig nicht ohne existierendes Ticket gespeichert werden).
    createTicket: async (t) => {
        const res = await fetch('/api/v2/tickets', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                title: t.title,
                description: t.desc || '',
                priority: t.prio || 'Normal',
                category: Array.isArray(t.category) ? t.category[0] : t.category,
                impact: t.impact || undefined,
                urgency: t.urgency || undefined,
                type: t.isMajorIncident ? 'incident' : 'ticket',
                incident_notice: t.isMajorIncident && t.incidentNotice ? t.incidentNotice : undefined,
                custom_fields: t.customFieldValues && Object.keys(t.customFieldValues).length ? t.customFieldValues : undefined,
                on_behalf_of_user_id: t.onBehalfOfUserId || undefined
            })
        }).catch(() => null);
        if (!res || !res.ok) return null;
        return Store.mapApiTicketToLegacy((await res.json()).ticket);
    },
    // Gleiches Diff-Prinzip wie Store.saveUsers: nur echte Änderungen an den flachen Feldern
    // werden als POST (neu) bzw. PATCH (geändert) an die v2-API geschickt.
    saveTickets: async (tickets) => {
        const before = Store._ticketsSnapshot || Store.cloneTicketList(Store._ticketsCache || await Store.getTickets());
        const beforeById = new Map(before.map(t => [t.id, t]));
        let ok = true;
        for (const t of tickets) {
            const prev = t.id ? beforeById.get(t.id) : null;
            if (!prev) {
                const created = await Store.createTicket(t);
                if (!created) ok = false;
                continue;
            }
            const patch = {};
            if (t.title !== prev.title) patch.title = t.title;
            if (t.desc !== prev.desc) patch.description = t.desc;
            if (t.status !== prev.status) {
                patch.status = t.status;
                if (t.status === 'Warten auf Benutzer') patch.waiting_message = t.waitingMessage || '';
            }
            if (t.prio !== prev.prio) patch.priority = t.prio;
            const newCategory = Array.isArray(t.category) ? t.category[0] : t.category;
            const oldCategory = Array.isArray(prev.category) ? prev.category[0] : prev.category;
            if (newCategory !== oldCategory) patch.category = newCategory ?? null;
            if (t.owner !== prev.owner) {
                patch.assigned_to_username = t.owner || null;
                patch.assigned_to_user_id = t.ownerUserId || null;
            }
            if (t.customDueAt !== prev.customDueAt) patch.custom_due_at = t.customDueAt ?? null;
            if (!!t.archived !== !!prev.archived) patch.archived = !!t.archived;
            if (!!t.archivedAuthorAck !== !!prev.archivedAuthorAck) patch.archived_author_ack = !!t.archivedAuthorAck;
            if (Object.keys(patch).length) {
                const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}`, {
                    method: 'PATCH',
                    credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(patch)
                }).catch(() => null);
                if (!res || !res.ok) {
                    Store.lastError = await Store.readResponseError(res, `Ticket ${t.id} konnte nicht gespeichert werden.`);
                    console.error('Ticket speichern fehlgeschlagen:', Store.lastError, patch);
                    ok = false;
                }
            }
        }
        Store._ticketsCache = null;
        Store._ticketsSnapshot = null;
        if (ok) Store.lastError = null;
        return ok;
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
    // Kategorien laufen über die echte /api/v2/categories-API (eigene Tabelle inkl. eigener
    // Felder je Kategorie), nicht mehr über den app_settings-Blob. getSettings() bildet daraus
    // weiterhin settings.categories (Namen, ohne archivierte) und settings.customFields ab,
    // damit die zahlreichen reinen Lesestellen im restlichen Code unverändert bleiben.
    getCategories: async () => {
        const res = await fetch('/api/v2/categories', { credentials: 'same-origin' });
        if (!res.ok) return [];
        const payload = await res.json();
        return (payload.categories || []).map(c => ({
            id: c.id,
            name: c.name,
            autoAssignGroupId: c.auto_assign_group_id ?? null,
            customFields: c.custom_fields || [],
            showInPortal: c.show_in_portal !== false,
            faq: { intro: c.faq?.intro || '', items: Array.isArray(c.faq?.items) ? c.faq.items : [] },
            locked: !!c.locked,
            archived: !!c.archived
        }));
    },
    // F&A (schnelle Tipps) einer Kategorie speichern; leer = entfernen.
    saveCategoryFaq: async (id, faq) => {
        const res = await fetch(`/api/v2/categories/${encodeURIComponent(id)}/faq`, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ intro: faq.intro || '', items: faq.items || [] })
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
    createCategory: async (data) => {
        const res = await fetch('/api/v2/categories', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                name: data.name,
                auto_assign_group_id: data.autoAssignGroupId ?? undefined,
                custom_fields: data.customFields || [],
                show_in_portal: data.showInPortal !== false
            })
        }).catch(() => null);
        if (!res || !res.ok) return null;
        return res.json();
    },
    updateCategory: async (id, patch) => {
        const body = {};
        if (patch.name !== undefined) body.name = patch.name;
        if (patch.autoAssignGroupId !== undefined) body.auto_assign_group_id = patch.autoAssignGroupId;
        if (patch.customFields !== undefined) body.custom_fields = patch.customFields;
        if (patch.showInPortal !== undefined) body.show_in_portal = patch.showInPortal;
        if (patch.locked !== undefined) body.locked = patch.locked;
        if (patch.archived !== undefined) body.archived = patch.archived;
        const res = await fetch(`/api/v2/categories/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }).catch(() => null);
        return !!res && res.ok;
    },
    // generalConfig/companyConfig/accountConfig kommen, soweit vorhanden, verbindlich aus der
    // echten /api/v2/settings-API (Server ist die einzige Quelle der Wahrheit für diese Felder --
    // siehe updateServerSettings). Nur Erscheinungsbild (theme/accentColor/lang/bgType/bgValue)
    // bleibt ein reines Browser-/Geräte-Setting ohne DB-Bezug.
    // Systemeinstellungen > Module (Server: domain/modules.ts). Deaktivierte Module sind in der
    // Oberflaeche nicht vorhanden; Elemente mit data-module blendet style.css ueber diese Klassen aus.
    modules: { sla: true, approvals: true },
    // Felder der Konto-Selbstverwaltung (Server: domain/adminPermissions.ts SELF_SERVICE_FIELDS).
    SELF_SERVICE_FIELDS: ['name', 'email', 'department', 'phone', 'mobile', 'jobTitle', 'officeLocation',
        'building', 'room', 'employeeNumber', 'costCenter', 'entryDate', 'workDays', 'availability'],
    applyModules: (raw = {}) => {
        // Der Server liefert den aufgeloesten Stand; Outlook gilt nur als aktiv, wenn ausdruecklich eingeschaltet.
        Store.modules = { sla: raw?.sla !== false, approvals: raw?.approvals !== false, outlook: raw?.outlook === true };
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
                    if (pub && pub.ok) serverSettings = { portalName: (await pub.json()).portalName, companyName: undefined, config: {} };
                }
            } catch {
                // Einstellungen bleiben auch ohne Server-Antwort nutzbar (zuletzt bekannter Stand).
            }
        }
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
                    // Individuelle Zeiten je Wochentag und Feiertage -- siehe
                    // apps/server/src/domain/sla.ts (dieselbe Struktur wird dort serverseitig
                    // fuer die tatsaechliche Frist ausgewertet, nicht nur fuer die Anzeige hier).
                    perDay: cfg.businessHours?.perDay || {},
                    holidays: cfg.businessHours?.holidays || []
                }
            };
            settings.modules = Store.applyModules(cfg.modules);
            if (Number(cfg.uploadLimitBytes) > 0) Store.uploadLimitBytes = Number(cfg.uploadLimitBytes);
            Store.applyAvatarSetting(cfg.avatarConfig?.enabled !== false);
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
            settings.outlookConfig = {
                ...(settings.outlookConfig || {}),
                ...(cfg.outlookConfig || {})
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
            const preferences = await Store.getPersonalPreferences();
            Store.personalKeys.forEach(key => { if (preferences[key] !== undefined) settings[key] = preferences[key]; });
        }
        Store.personalSnapshots.set(settings, Object.fromEntries(Store.personalKeys.map(key => [key, settings[key]])));
        return settings;
    },
    // Personal appearance/report choices are scoped to the authenticated user in MariaDB.
    // Fachliche Einstellungen mit echter DB-Spalte (SLA, Geschaeftszeiten, Ticketnummern,
    // Firmenname, Kategorien, ...) laufen ausschliesslich ueber Store.updateServerSettings bzw.
    // die Kategorien-API und werden bei jedem getSettings() ueberschrieben -- was hier fuer diese
    // Schluessel geschrieben wird, ist also folgenlos.
    saveSettings: async (settings) => {
        if (await Store.currentUser()) {
            const before = Store.personalSnapshots.get(settings) || {};
            const patch = Object.fromEntries(Store.personalKeys.filter(key => settings[key] !== before[key]).map(key => [key, settings[key]]));
            if (Object.keys(patch).length) await Store.patchPersonalPreferences(patch);
            Store.personalSnapshots.set(settings, Object.fromEntries(Store.personalKeys.map(key => [key, settings[key]])));
        } else await Store.writePersistent('app_settings', location.protocol.startsWith('http')
            ? Object.fromEntries(Store.personalKeys.map(key => [key, settings[key]]))
            : settings);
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
    updateSmtpConfig: async (patch) => {
        const res = await fetch('/api/v2/settings/smtp', {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        return !!res && res.ok;
    },
    sendTestSmtpEmail: async (to) => {
        const res = await fetch('/api/v2/settings/smtp/test', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ to })
        }).catch(() => null);
        return !!res && res.ok;
    },
    // LDAP: optionale Ergänzung zum lokalen Passwort (siehe apps/server/src/auth/ldap.ts) --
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
        return !!res && res.ok;
    },
    // Outlook/Graph: tenantId/clientId/mailbox liegen in config_json (outlookConfig, siehe oben),
    // das Client-Secret liegt wie SMTP-/LDAP-Passwort in einer eigenen verschlüsselten Spalte und
    // wird nie vom Server zurückgegeben.
    getOutlookConfig: async () => {
        const res = await fetch('/api/v2/settings/outlook', { credentials: 'same-origin' });
        if (!res.ok) return null;
        return res.json();
    },
    updateOutlookSecret: async (clientSecret) => {
        const res = await fetch('/api/v2/settings/outlook/secret', {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ clientSecret })
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Kalendertermine: legt über das Backend (Microsoft Graph, App-only) einen echten Termin im
    // konfigurierten Outlook-Postfach an und verknüpft ihn mit dem Ticket.
    getTicketCalendarEvents: async (ticketId) => {
        const res = await fetch(`/api/v2/tickets/${ticketId}/calendar-events`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        const events = (await res.json()).events || [];
        return events.map(e => ({ id: e.id, subject: e.subject, startAt: e.start_at, endAt: e.end_at, webLink: e.web_link }));
    },
    createTicketCalendarEvent: async (ticketId, payload) => {
        const res = await fetch(`/api/v2/tickets/${ticketId}/calendar-event`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload)
        }).catch(() => null);
        if (!res) { Store.lastError = 'network'; return null; }
        if (!res.ok) {
            // Fehlercode (z.B. "outlook_not_configured") statt des vollen JSON-Strings merken,
            // damit die Oberfläche gezielt darauf reagieren kann (siehe openCalendarEventModal).
            const body = await res.json().catch(() => null);
            Store.lastError = body?.error || `HTTP ${res.status}`;
            return null;
        }
        Store.lastError = null;
        return res.json();
    },
    testLdapConfig: async (password) => {
        const res = await fetch('/api/v2/settings/ldap/test', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password })
        }).catch(() => null);
        if (!res || !res.ok) return false;
        return (await res.json()).success === true;
    },
    getUpdateStatus: async () => {
        const res = await fetch('/api/v2/update/status', { credentials: 'same-origin' }).catch(() => null);
        // HTTP-Status wird mitgegeben, auch bei Fehlschlag -- renderUpdateStatus kann so zwischen
        // "nie konfiguriert" (503), "Updater antwortet nicht/Netzwerkproblem" (504) und einem
        // reinen Gateway-/Proxy-Fehler (502, z.B. App-Container restartet gerade) unterscheiden,
        // statt pauschal "nicht erreichbar oder nicht konfiguriert" zu melden.
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    // Härtung statt Entfernung der In-App-Update-Funktion: Passwort (+ TOTP bei aktiver 2FA) und
    // der zuvor angezeigte Ziel-Commit-Hash müssen mitgeschickt werden (siehe update.ts
    // requireStepUp/Commit-Pinning) -- die Oberfläche fragt beides vor dem eigentlichen Aufruf ab.
    getSystemInfo: async () => {
        const res = await fetch('/api/v2/system/info', { credentials: 'same-origin' }).catch(() => null);
        return res && res.ok ? res.json() : null;
    },
    // Erreichbarkeit (Systemeinstellungen > Domain & HTTPS): Stand, Umstellung (mit Step-up), Abbruch.
    getWebAccess: async () => {
        const res = await fetch('/api/v2/web-access', { credentials: 'same-origin' }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    applyWebAccess: async (config, password, totpCode) => {
        const res = await fetch('/api/v2/web-access/apply', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ config, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    revertWebAccess: async () => {
        const res = await fetch('/api/v2/web-access/revert', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
        return res ? res.status : 0;
    },
    runUpdate: async (expectedCommit, password, totpCode) => {
        const res = await fetch('/api/v2/update/run', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expected_commit: expectedCommit, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    // Unabhängig vom vollen Update-Zyklus, immer verfügbar (nicht durch "kein Update verfügbar"
    // blockiert) -- holt die Datenbank wieder auf den Schema-Stand des bereits laufenden Codes,
    // falls ein früherer Update-Lauf vor dem Migrations-Schritt abgebrochen ist.
    // Aktuellen Stand erneut ausrollen (Sicherung, Build, Datenbankabgleich, Neustart).
    runRepair: async (password, totpCode) => {
        const res = await fetch('/api/v2/update/repair', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },
    // Rollback auf den Commit, der vor dem letzten erfolgreichen In-App-Update aktiv war (siehe
    // ops/host-updater run_rollback) -- ebenfalls mit Step-up + Commit-Pinning.
    runRollback: async (expectedCommit, password, totpCode) => {
        const res = await fetch('/api/v2/update/rollback', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expected_commit: expectedCommit, password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { httpStatus: 0 };
        const body = await res.json().catch(() => ({}));
        return { ...body, httpStatus: res.status };
    },

    // Textbausteine: echte /api/v2/text-blocks-API statt settings.textBlocks-Blob.
    getTextBlocks: async () => {
        const res = await fetch('/api/v2/text-blocks', { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).blocks || []).map(b => ({ id: b.id, title: b.title, text: b.content }));
    },
    createTextBlock: async (title, text) => {
        const res = await fetch('/api/v2/text-blocks', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title, content: text })
        }).catch(() => null);
        return !!res && res.ok;
    },
    updateTextBlock: async (id, title, text) => {
        const res = await fetch(`/api/v2/text-blocks/${encodeURIComponent(id)}`, { method: 'PATCH', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, content: text }) });
        return res.ok;
    },
    deleteTextBlock: async (id) => {
        const res = await fetch(`/api/v2/text-blocks/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },

    // Wissensdatenbank: echte /api/v2/kb/articles-API statt settings.knowledgeBase-Blob.
    // Anhänge an KB-Artikeln gibt es im Backend nicht (kein kb_article_id in attachments) --
    // deshalb keine Datei-Upload-Option mehr im Editor, statt etwas Ungespeichertes anzubieten.
    getKbArticles: async () => {
        const res = await fetch('/api/v2/kb/articles', { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).articles || []).map(a => {
            const categories = Array.isArray(a.categories) ? a.categories.filter(Boolean) : a.category ? [a.category] : [];
            return {
            id: a.id, title: a.title, body: a.content, source: a.source_ticket_id, createdAt: a.created_at, updatedAt: a.updated_at,
            // Mehrere Kategorien je Artikel; category = erste (fuer Stellen, die nur eine anzeigen).
            categories, category: categories[0] || null, createdByUserId: a.created_by_user_id || null, createdByName: a.created_by_name || a.created_by_username || null,
            linkedTicketCount: Number(a.linked_ticket_count) || 0
            };
        });
    },
    // Wissensdatenbank-Loesungen, die einem Ticket zugeordnet sind (und umgekehrt).
    getActiveIncidents: async () => {
        const res = await fetch('/api/v2/incidents/active', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return ((await res.json()).incidents || []).map(i => ({ id: i.id, ticketNumber: i.ticket_number, title: i.title, incidentNotice: i.incident_notice || '' }));
    },
    getTicketKbLinks: async (ticketId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/kb-links`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) throw new Error(Lang.t('loadFailed'));
        return ((await res.json()).links || []).map(l => ({ articleId: l.article_id, title: l.title, category: l.category || null, linkedAt: l.linked_at }));
    },
    linkKbArticle: async (ticketId, articleId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/kb-links`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ article_id: articleId })
        }).catch(() => null);
        const payload = await res?.json().catch(() => ({})) || {};
        return res && res.ok ? { ok: true, already: !!payload.already } : { ok: false, error: payload.error || 'failed' };
    },
    unlinkKbArticle: async (ticketId, articleId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/kb-links/${encodeURIComponent(articleId)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    getKbArticleTickets: async (articleId) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(articleId)}/tickets`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return ((await res.json()).tickets || []).map(t => ({ id: t.id, ticketNumber: t.ticket_number, title: t.title || '', status: t.status, archived: !!t.archived, linkedAt: t.linked_at || null }));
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
    // Datenbank-Sicherung (nur Superadmin, siehe apps/server/src/http/routes/backup.ts).
    // Auskunft/Datenexport (DSGVO Art. 15/20): eigene Daten oder -- nur Superadmin -- die einer anderen Person.
    exportPersonalData: async (userId, password, totpCode) => {
        const res = await fetch(`/api/v2/users/${userId ? encodeURIComponent(userId) : 'me'}/export`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password, totp_code: totpCode || undefined })
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (!res.ok) return { error: (await res.json().catch(() => ({}))).error || (res.status === 429 ? 'rate_limited' : 'failed') };
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'personenbezogene-daten.json';
        return { blob: await res.blob(), name };
    },
    createBackup: async (body) => {
        const res = await fetch('/api/v2/system/backup', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (res.status === 429) return { error: 'rate_limited' };
        if (!res.ok) return { error: (await res.json().catch(() => ({}))).error || 'failed' };
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'ticketsystem-sicherung.tsbackup';
        return { blob: await res.blob(), name, hash: res.headers.get('x-backup-sha256') || '' };
    },
    uploadBackup: async (file) => {
        const res = await fetch('/api/v2/system/backup/upload', {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/octet-stream' },
            body: file
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (res.status === 429) return { error: 'rate_limited' };
        if (res.status === 413) return { error: 'backup_too_large' };
        // Antwort: Version und Herkunft aus dem Kopf der Sicherung (Warnhinweise vor dem Einspielen).
        const payload = await res.json().catch(() => ({}));
        return res.ok ? { ok: true, preview: payload } : { error: payload.error || 'failed' };
    },
    restoreBackup: async (body) => {
        const res = await fetch('/api/v2/system/backup/restore', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        }).catch(() => null);
        if (!res) return { error: 'network' };
        if (res.status === 429) return { error: 'rate_limited' };
        const payload = await res.json().catch(() => ({}));
        return res.ok ? { ok: true, ...payload } : { error: payload.error || 'failed' };
    },
    discardBackupUpload: async () => {
        await fetch('/api/v2/system/backup/upload', { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
    },
    createKbArticle: async (title, content, sourceTicketId, categories = []) => {
        const res = await fetch('/api/v2/kb/articles', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title, content, source_ticket_id: sourceTicketId || undefined, categories: (categories || []).filter(Boolean) })
        }).catch(() => null);
        if (!res || !res.ok) return null;
        return (await res.json()).id || null;
    },
    updateKbArticle: async (id, patch) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Ticket-Kategorien + zusaetzliche, reine Wissensdatenbank-Kategorien (source 'ticket' | 'kb').
    getKbCategories: async () => {
        const res = await fetch('/api/v2/kb/categories', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return (await res.json()).categories || [];
    },
    createKbCategory: async (name) => {
        const res = await fetch('/api/v2/kb/categories', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name })
        }).catch(() => null);
        if (!res) return { ok: false, error: 'network' };
        return { ok: res.ok, error: res.ok ? null : (await res.json().catch(() => ({}))).error };
    },
    deleteKbCategory: async (id) => {
        const res = await fetch(`/api/v2/kb/categories/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    deleteKbArticle: async (id) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    // Datei-Anhänge an Wissensdatenbank-Artikeln (gleiches Muster wie Ticket-Anhänge, siehe
    // saveAttachment/getTicketAttachments) -- eigener Endpunkt, da ein KB-Artikel kein Ticket ist.
    getKbArticleAttachments: async (articleId) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(articleId)}/attachments`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).attachments || []).map(a => ({
            id: a.id, attachmentId: a.id, name: a.filename, type: a.mime_type, size: a.size_bytes
        }));
    },
    saveKbAttachment: async (articleId, fileLike) => {
        Store.assertUploadAllowed(fileLike);
        if (fileLike.size > 15 * 1024 * 1024 && fileLike instanceof Blob) return Store.saveChunkedAttachment(fileLike, { article_id: articleId });
        const dataUrl = fileLike.data || await Store.readFile(fileLike);
        const data_b64 = String(dataUrl).split(',').pop();
        const name = fileLike.name || 'Anhang';
        const type = fileLike.type || 'application/octet-stream';
        const size = fileLike.size || Math.round((data_b64.length * 3) / 4);
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(articleId)}/attachments`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ filename: name, mime_type: type, size_bytes: size, data_b64 })
        }).catch(() => null);
        if (!res || !res.ok) throw Store.uploadError(res ? (await res.json().catch(() => ({}))).error : 'network', name);
        const saved = await res.json();
        return { id: saved.id, attachmentId: saved.id, name: saved.filename, type: saved.mime_type, size: saved.size_bytes };
    },
    getKbAttachment: async (id) => {
        const res = await fetch(`/api/v2/kb/attachments/${encodeURIComponent(id)}`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return null;
        const a = (await res.json()).attachment;
        if (!a) return null;
        if (a.chunked) return Store.readChunkedAttachment(a);
        return { id: a.id, name: a.filename, type: a.mime_type, size: a.size_bytes, data: `data:${a.mime_type};base64,${a.data_b64}` };
    },
    deleteKbAttachment: async (id) => {
        const res = await fetch(`/api/v2/kb/attachments/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },

    // Wiederkehrende Tickets: echte /api/v2/recurring-rules-API statt settings.recurringTickets-
    // Blob. Ausführung läuft serverseitig per Timer (jobs/maintenance.ts) -- kein Client-Trigger.
    getRecurringRules: async () => {
        const res = await fetch('/api/v2/recurring-rules', { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).rules || []).map(r => ({
            id: r.id, title: r.title, desc: r.description, category: r.category, prio: r.priority,
            intervalUnit: r.interval_unit, intervalCount: r.interval_count, nextRunAt: r.next_run_at, active: !!r.active
        }));
    },
    createRecurringRule: async (data) => {
        const res = await fetch('/api/v2/recurring-rules', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                title: data.title, description: data.desc || data.title, category: data.category || undefined,
                priority: data.prio, interval_unit: data.intervalUnit, interval_count: data.intervalCount || 1,
                next_run_at: data.nextRunAt
            })
        }).catch(() => null);
        return !!res && res.ok;
    },
    updateRecurringRule: async (id, data) => {
        const res = await fetch(`/api/v2/recurring-rules/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                title: data.title, description: data.desc || data.title, category: data.category || null,
                priority: data.prio, interval_unit: data.intervalUnit, interval_count: data.intervalCount || 1,
                next_run_at: data.nextRunAt
            })
        }).catch(() => null);
        return !!res && res.ok;
    },
    deleteRecurringRule: async (id) => {
        const res = await fetch(`/api/v2/recurring-rules/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    // Globales Audit-Log ist rein serverseitig erzeugt (siehe users.ts/settings.ts/tickets.ts) --
    // kein Client-Schreibpfad mehr, damit niemand sich selbst beliebige Logeinträge unterschieben
    // kann (Log-Integrität, "fehlendes Security Logging" aus der Anforderungsliste).
    // [Deutsch, Englisch] je fachlichem Ereignis bzw. je protokollierter Aktion ("METHODE /route").
    logLabels: {
        'login.success': ['Angemeldet', 'Signed in'],
        'login.wrong_password': ['Anmeldung fehlgeschlagen: falsches Passwort', 'Sign-in failed: wrong password'],
        'login.unknown_user': ['Anmeldung fehlgeschlagen: unbekannter Benutzername', 'Sign-in failed: unknown username'],
        'login.rejected_locked_or_archived': ['Anmeldung abgewiesen: Konto gesperrt/archiviert/abgelaufen', 'Sign-in rejected: account locked/archived/expired'],
        'login.invalid_password_hash': ['Anmeldung fehlgeschlagen: Passwort-Hash ungültig', 'Sign-in failed: invalid password hash'],
        'login.ldap_success': ['Angemeldet per LDAP', 'Signed in via LDAP'],
        'login.rejected_mfa_required': ['Anmeldung abgewiesen: 2FA erforderlich', 'Sign-in rejected: 2FA required'],
        'login.wrong_totp_code': ['Anmeldung fehlgeschlagen: falscher 2FA-Code', 'Sign-in failed: wrong 2FA code'],
        'user.created': ['Benutzer erstellt', 'User created'],
        'user.updated': ['Benutzer bearbeitet', 'User updated'],
        'user.deleted': ['Benutzer gelöscht', 'User deleted'],
        'user.mfa_reset': ['2FA zurückgesetzt', '2FA reset'],
        'user.csv_import': ['Benutzer per CSV importiert', 'Users imported from CSV'],
        'user.email_changed': ['E-Mail-Adresse geändert', 'Email address changed'],
        'user.password_changed_self': ['Eigenes Passwort geändert', 'Own password changed'],
        'user.password_changed_by_admin': ['Passwort durch Admin zurückgesetzt', 'Password reset by admin'],
        'user.mfa_recovery_used': ['Wiederherstellungscode verwendet', 'Recovery code used'],
        'group.created': ['Gruppe erstellt', 'Group created'],
        'group.updated': ['Gruppe bearbeitet', 'Group updated'],
        'group.deleted': ['Gruppe gelöscht', 'Group deleted'],
        'category.created': ['Kategorie erstellt', 'Category created'],
        'category.updated': ['Kategorie bearbeitet', 'Category updated'],
        'settings.updated': ['Systemeinstellungen gespeichert', 'System settings saved'],
        'settings.smtp_updated': ['SMTP-Einstellungen gespeichert', 'SMTP settings saved'],
        'settings.ldap_updated': ['LDAP-Einstellungen gespeichert', 'LDAP settings saved'],
        'settings.outlook_secret_updated': ['Outlook-Client-Secret gespeichert', 'Outlook client secret saved'],
        'mail.queued': ['E-Mail versendet', 'Email sent'],
        'mfa.disabled': ['2FA deaktiviert', '2FA disabled'],
        'mfa.rotated': ['2FA-Gerät gewechselt', '2FA device changed'],
        'mfa.passkey_added': ['Passkey hinzugefügt', 'Passkey added'],
        'mfa.totp_enrolled': ['Authenticator-App eingerichtet', 'Authenticator app set up'],
        'update.run_triggered': ['Update gestartet', 'Update started'],
        'update.run_rejected_commit_mismatch': ['Update abgelehnt: Zielversion stimmt nicht', 'Update rejected: target version mismatch'],
        'update.repair_triggered': ['Aktuellen Stand erneut ausgerollt', 'Current version redeployed'],
        'update.rollback_triggered': ['Rollback gestartet', 'Rollback started'],
        'POST /api/v1/auth/logout': ['Abgemeldet', 'Signed out'],
        'POST /api/v1/setup/complete': ['Ersteinrichtung abgeschlossen', 'Initial setup completed'],
        'POST /api/v2/mail/send': ['E-Mail versendet', 'Email sent'],
        'POST /api/v2/notifications': ['Benachrichtigung gesendet', 'Notification sent'],
        'POST /api/v2/notifications/:id/read': ['Benachrichtigung gelesen', 'Notification marked as read'],
        'POST /api/v2/notifications/read-all': ['Alle Benachrichtigungen gelesen', 'All notifications marked as read'],
        'DELETE /api/v2/notifications/:id': ['Benachrichtigung gelöscht', 'Notification deleted'],
        'DELETE /api/v2/notifications': ['Alle Benachrichtigungen gelöscht', 'All notifications deleted'],
        'POST /api/v2/account-requests': ['Kontoanfrage gestellt', 'Account requested'],
        'PATCH /api/v2/account-requests/:id': ['Kontoanfrage entschieden', 'Account request decided'],
        'GET /api/v2/attachments/:id': ['Anhang abgerufen', 'Attachment downloaded'],
        'DELETE /api/v2/attachments/:id': ['Anhang gelöscht', 'Attachment deleted'],
        'GET /api/v2/attachments/:id/preview': ['Anhangvorschau geöffnet', 'Attachment preview opened'],
        'GET /api/v2/attachments/:id/office-view': ['Office-Ansicht geöffnet', 'Office view opened'],
        'POST /api/v2/attachments': ['Anhang hochgeladen', 'Attachment uploaded'],
        'GET /api/v2/audit-log': ['Systemprotokoll eingesehen', 'System log viewed'],
        'POST /api/v2/list-views': ['Listenansicht gespeichert', 'List view saved'],
        'DELETE /api/v2/list-views/:id': ['Listenansicht gelöscht', 'List view deleted'],
        'POST /api/v2/kb/articles': ['Wissensartikel erstellt', 'Knowledge article created'],
        'PATCH /api/v2/kb/articles/:id': ['Wissensartikel bearbeitet', 'Knowledge article updated'],
        'DELETE /api/v2/kb/articles/:id': ['Wissensartikel gelöscht', 'Knowledge article deleted'],
        'GET /api/v2/kb/attachments/:attachmentId': ['Wissensanhang abgerufen', 'Knowledge attachment downloaded'],
        'POST /api/v2/kb/articles/:id/attachments': ['Wissensanhang hochgeladen', 'Knowledge attachment uploaded'],
        'DELETE /api/v2/kb/attachments/:attachmentId': ['Wissensanhang gelöscht', 'Knowledge attachment deleted'],
        'POST /api/v2/text-blocks': ['Textbaustein erstellt', 'Text block created'],
        'DELETE /api/v2/text-blocks/:id': ['Textbaustein gelöscht', 'Text block deleted'],
        'POST /api/v2/mfa/setup': ['2FA-Einrichtung gestartet', '2FA setup started'],
        'POST /api/v2/mfa/confirm': ['2FA bestätigt', '2FA confirmed'],
        'POST /api/v2/mfa/disable': ['2FA deaktivieren', 'Disable 2FA'],
        'POST /api/v2/mfa/login/status': ['Anmeldestatus (2FA) abgefragt', 'Sign-in status (2FA) requested'],
        'POST /api/v2/mfa/login/totp-setup': ['2FA-Einrichtung bei Anmeldung gestartet', '2FA setup started during sign-in'],
        'POST /api/v2/mfa/login/totp': ['2FA-Code bei Anmeldung eingegeben', '2FA code entered during sign-in'],
        'POST /api/v2/mfa/passkeys/options': ['Passkey-Anfrage gestartet', 'Passkey request started'],
        'POST /api/v2/mfa/passkeys/verify': ['Passkey geprüft', 'Passkey verified'],
        'POST /api/v2/mfa/login/finish': ['Anmeldung abschließen', 'Complete sign-in'],
        'POST /api/v2/mfa/manage': ['MFA-Verwaltung geöffnet', 'MFA management opened'],
        'POST /api/v2/mfa/recovery/generate': ['Wiederherstellungscodes erzeugt', 'Recovery codes generated'],
        'POST /api/v2/mfa/login/recovery': ['Wiederherstellungscode eingegeben', 'Recovery code entered'],
        'POST /api/v2/mfa/passkeys/remove': ['Passkey entfernt', 'Passkey removed'],
        'GET /api/v2/outlook/callback': ['Outlook-Kalender verbinden', 'Connect Outlook calendar'],
        'POST /api/v2/outlook/disconnect': ['Outlook-Kalender getrennt', 'Outlook calendar disconnected'],
        'POST /api/v2/outlook/events': ['Outlook-Termin angelegt', 'Outlook appointment created'],
        'PATCH /api/v2/users/me/preferences': ['Persönliche Einstellungen geändert', 'Personal preferences changed'],
        'POST /api/v2/recurring-rules': ['Wiederkehrende Ticketregel erstellt', 'Recurring ticket rule created'],
        'PATCH /api/v2/recurring-rules/:id': ['Wiederkehrende Ticketregel bearbeitet', 'Recurring ticket rule updated'],
        'DELETE /api/v2/recurring-rules/:id': ['Wiederkehrende Ticketregel gelöscht', 'Recurring ticket rule deleted'],
        'PATCH /api/v2/settings': ['Systemeinstellungen speichern', 'Save system settings'],
        'GET /api/v2/settings/smtp': ['SMTP-Einstellungen eingesehen', 'SMTP settings viewed'],
        'PATCH /api/v2/settings/smtp': ['SMTP-Einstellungen speichern', 'Save SMTP settings'],
        'POST /api/v2/settings/smtp/test': ['SMTP-Test ausgeführt', 'SMTP test run'],
        'GET /api/v2/settings/outlook': ['Outlook-Einstellungen eingesehen', 'Outlook settings viewed'],
        'PATCH /api/v2/settings/outlook/secret': ['Outlook-Client-Secret speichern', 'Save Outlook client secret'],
        'GET /api/v2/settings/ldap': ['LDAP-Einstellungen eingesehen', 'LDAP settings viewed'],
        'PATCH /api/v2/settings/ldap': ['LDAP-Einstellungen speichern', 'Save LDAP settings'],
        'POST /api/v2/settings/ldap/test': ['LDAP-Test ausgeführt', 'LDAP test run'],
        'POST /api/v2/categories': ['Kategorie erstellen', 'Create category'],
        'PATCH /api/v2/categories/:id': ['Kategorie bearbeiten', 'Update category'],
        'POST /api/v2/tickets': ['Ticket erstellt', 'Ticket created'],
        'PATCH /api/v2/tickets/:id': ['Ticket bearbeitet', 'Ticket updated'],
        'POST /api/v2/tickets/:id/messages': ['Chat-Nachricht gesendet', 'Chat message sent'],
        'PATCH /api/v2/tickets/:id/messages/:messageId': ['Chat-Nachricht bearbeitet', 'Chat message edited'],
        'POST /api/v2/tickets/:id/notes': ['Interne Notiz erstellt', 'Internal note created'],
        'PATCH /api/v2/tickets/:id/notes/:noteId': ['Interne Notiz bearbeitet', 'Internal note updated'],
        'GET /api/v2/tickets/:id/audit-log': ['Ticketprotokoll eingesehen', 'Ticket log viewed'],
        'POST /api/v2/tickets/:id/link-incident': ['Mit Großstörung verknüpft', 'Linked to major incident'],
        'POST /api/v2/tickets/:id/request-approval': ['Genehmigung angefordert', 'Approval requested'],
        'POST /api/v2/tickets/:id/approval-decision': ['Genehmigung entschieden', 'Approval decided'],
        'POST /api/v2/tickets/:id/time-entries': ['Zeit erfasst', 'Time logged'],
        'DELETE /api/v2/tickets/:id/time-entries/:entryId': ['Zeiteintrag gelöscht', 'Time entry deleted'],
        'POST /api/v2/tickets/:id/todos': ['Teilaufgabe erstellt', 'Subtask created'],
        'PATCH /api/v2/tickets/:id/todos/:todoId': ['Teilaufgabe bearbeitet', 'Subtask updated'],
        'DELETE /api/v2/tickets/:id/todos/:todoId': ['Teilaufgabe gelöscht', 'Subtask deleted'],
        'PUT /api/v2/tickets/:id/participants': ['Beteiligte geändert', 'Participants changed'],
        'POST /api/v2/tickets/:id/related': ['Ticketverknüpfung hinzugefügt', 'Ticket link added'],
        'DELETE /api/v2/tickets/:id/related/:relatedId': ['Ticketverknüpfung entfernt', 'Ticket link removed'],
        'POST /api/v2/tickets/:id/calendar-event': ['Outlook-Termin zum Ticket angelegt', 'Outlook appointment for ticket created'],
        'POST /api/v2/tickets/:id/merge': ['Tickets zusammengeführt', 'Tickets merged'],
        'POST /api/v2/todos/recurring': ['Wiederkehrende Aufgabe erstellt', 'Recurring task created'],
        'PATCH /api/v2/todos/recurring/:id': ['Wiederkehrende Aufgabe bearbeitet', 'Recurring task updated'],
        'DELETE /api/v2/todos/recurring/:id': ['Wiederkehrende Aufgabe gelöscht', 'Recurring task deleted'],
        'POST /api/v2/todos': ['Aufgabe erstellt', 'Task created'],
        'PATCH /api/v2/todos/:id': ['Aufgabe bearbeitet', 'Task updated'],
        'DELETE /api/v2/todos/:id': ['Aufgabe gelöscht', 'Task deleted'],
        'POST /api/v2/update/run': ['Update starten', 'Start update'],
        'POST /api/v2/update/repair': ['Stand erneut ausrollen', 'Redeploy current version'],
        'POST /api/v2/update/rollback': ['Rollback starten', 'Start rollback'],
        'POST /api/v2/uploads': ['Datei-Upload begonnen', 'File upload started'],
        'PUT /api/v2/uploads/:id/chunks/:part': ['Datei-Upload (Teil)', 'File upload (part)'],
        'POST /api/v2/uploads/:id/complete': ['Datei-Upload abgeschlossen', 'File upload completed'],
        'DELETE /api/v2/uploads/:id': ['Datei-Upload abgebrochen', 'File upload cancelled'],
        'GET /api/v2/uploads/:id/content': ['Datei heruntergeladen', 'File downloaded'],
        'POST /api/v2/users': ['Benutzer erstellen', 'Create user'],
        'PATCH /api/v2/users/:id': ['Benutzer bearbeitet', 'User updated'],
        'DELETE /api/v2/users/:id': ['Benutzer löschen', 'Delete user'],
        'POST /api/v2/users/:id/mfa-reset': ['2FA zurücksetzen', 'Reset 2FA'],
        'POST /api/v2/users/:id/change-password': ['Passwort ändern', 'Change password'],
        'POST /api/v2/groups': ['Gruppe erstellen', 'Create group'],
        'PATCH /api/v2/groups/:id': ['Gruppe bearbeiten', 'Update group'],
        'DELETE /api/v2/groups/:id': ['Gruppe löschen', 'Delete group'],
        'POST /api/v2/users/me/absence': ['Eigene Abwesenheit gesetzt', 'Own absence set'],
        'POST /api/v2/users/:id/absence': ['Abwesenheit gesetzt', 'Absence set'],
        'GET /api/v2/users/export.csv': ['Benutzer exportiert', 'Users exported'],
        'POST /api/v2/users/import.csv': ['Benutzer importieren', 'Import users'],
        'POST /api/v2/work-timer': ['Arbeitszeit gestartet', 'Work timer started'],
        'POST /api/v2/work-timer/:id/stop': ['Arbeitszeit gestoppt', 'Work timer stopped'],
        'POST /api/v2/work-timer/:id/complete': ['Arbeitszeit abgeschlossen', 'Work timer completed'],
        'POST /api/v2/kb/categories': ['Wissenskategorie erstellt', 'Knowledge category created'],
        'DELETE /api/v2/kb/categories/:id': ['Wissenskategorie gelöscht', 'Knowledge category deleted'],
        'GET /api/v2/system/info': ['Systeminformationen eingesehen', 'System information viewed'],
        'system.auto_archived': ['Tickets automatisch archiviert', 'Tickets archived automatically'],
        'system.recurring_tickets_created': ['Wiederkehrende Tickets automatisch angelegt', 'Recurring tickets created automatically'],
        'system.recurring_todos_created': ['Wiederkehrende Aufgaben automatisch angelegt', 'Recurring tasks created automatically'],
        'system.waiting_processed': ['Erinnerungen gesendet / Tickets automatisch geschlossen', 'Reminders sent / tickets closed automatically'],
        'system.job_failed': ['Wartungsjob fehlgeschlagen', 'Maintenance job failed']
    },
    mapGlobalLog: (l) => {
        let detail = null;
        try { detail = l.detail_json ? JSON.parse(l.detail_json) : null; } catch { detail = null; }
        const en = Lang.current === 'en';
        const isRequest = typeof l.action === 'string' && l.action.startsWith('request:');
        const key = isRequest ? l.action.slice('request:'.length) : l.action;
        const failed = isRequest && Number(detail?.status) >= 400;
        let details;
        if (isRequest) {
            const parts = [];
            if (detail?.ticket) parts.push(`Ticket ${detail.ticket}`);
            else if (l.target_id) parts.push(`${en ? 'Target' : 'Ziel'}: ${l.target_id}`);
            if (failed) parts.push(en ? `failed/denied (HTTP ${detail.status})` : `fehlgeschlagen/abgelehnt (HTTP ${detail.status})`);
            if (detail?.ip) parts.push(`IP ${detail.ip}`);
            details = parts.join(' · ');
        } else {
            details = detail ? Object.entries(detail).filter(([, v]) => v !== undefined && v !== null)
                .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') : (l.target_id || '');
        }
        const method = isRequest ? key.split(' ')[0] : '';
        const path = isRequest ? (key.split(' ')[1] || '') : '';
        const area = key.startsWith('login.') || key.startsWith('mfa.') || /\/(auth|mfa|passkeys|step-up|session)/.test(path) ? 'auth'
            : /^(ticket|attachment|approval)/.test(key) || /\/(tickets|attachments|uploads|incidents|approvals|work-timers)/.test(path) ? 'tickets'
            : /^(user|group|account)/.test(key) || /\/(users|groups|account-requests|absences)/.test(path) ? 'users'
            : key.startsWith('kb.') || /\/(kb|text-blocks)/.test(path) ? 'kb'
            : /^(update|settings|backup|system)/.test(key) || /\/(settings|system|update|backup)/.test(path) ? 'system'
            : 'other';
        const kind = key.startsWith('login.') || key.startsWith('mfa.') || /\/(auth|mfa|passkeys)/.test(path) ? 'auth'
            : method === 'GET' ? 'read'
            : method === 'DELETE' || key.endsWith('.deleted') ? 'delete'
            : method === 'POST' || key.endsWith('.created') ? 'create'
            : method === 'PATCH' || method === 'PUT' || /updated|changed/.test(key) ? 'update'
            : 'other';
        const failedEntry = failed || /fail|denied|locked|blocked/.test(key);
        const icon = failed ? 'shield-alert' : key.startsWith('login.') ? 'log-in' : key === 'POST /api/v1/auth/logout' ? 'log-out'
            : method === 'DELETE' || key.endsWith('.deleted') ? 'trash-2' : method === 'GET' ? 'eye'
            : method === 'POST' || key.endsWith('.created') ? 'plus-circle' : 'refresh-cw';
        return {
            id: l.id, raw: l, icon, failed: failedEntry, area, kind,
            user: l.actor_username === '-' ? (en ? 'Not signed in' : 'Nicht angemeldet') : l.actor_username,
            action: Store.logLabels[key]?.[en ? 1 : 0] || key,
            details,
            date: l.created_at
        };
    },
    // Seitenweise (neueste zuerst); from/to in Millisekunden, before/beforeId = Cursor des letzten Eintrags.
    getGlobalLogs: async ({ from = null, to = null, before = null, beforeId = null } = {}) => {
        const params = new URLSearchParams({ limit: '500' });
        if (from) params.set('from', new Date(from).toISOString());
        if (to) params.set('to', new Date(to).toISOString());
        if (before) params.set('before', before);
        if (beforeId) params.set('beforeId', beforeId);
        const res = await fetch(`/api/v2/audit-log?${params.toString()}`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return { entries: [], hasMore: false };
        const payload = await res.json();
        return { hasMore: !!payload.hasMore, entries: (payload.log || []).map(l => Store.mapGlobalLog(l)) };
    },
    // Benachrichtigungen laufen über die echte /api/v2/notifications-API; Erzeugung passiert
    // serverseitig bei der jeweiligen Ticket-Aktion (siehe tickets.ts), nicht mehr clientseitig.
    getNotifications: async (strict = false) => {
        const res = await fetch('/api/v2/notifications', { credentials: 'same-origin' });
        if (!res.ok) {
            if (strict) throw new Error(`notifications_${res.status}`);
            return [];
        }
        const payload = await res.json();
        return (payload.notifications || []).map(n => ({
            id: n.id,
            recipient: n.recipient_username,
            recipientUserId: n.recipient_user_id,
            ticketId: n.ticket_id,
            ticketNumber: n.ticket_number,
            message: n.message,
            type: n.type,
            date: n.created_at,
            read: !!n.is_read
        }));
    },
    markNotificationRead: async (id) => {
        await fetch(`/api/v2/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    },
    markAllNotificationsRead: async () => {
        await fetch('/api/v2/notifications/read-all', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    },
    deleteNotification: async (id) => {
        await fetch(`/api/v2/notifications/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    },
    deleteAllNotifications: async () => {
        await fetch('/api/v2/notifications', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    },

    // Welche Benachrichtigungs-Ereignisse es gibt, für wen sie relevant sind, und wie sie heißen.
    notifTypeMeta: {
        newTicket: { label: 'Neues Ticket eingegangen', roles: ['admin'] },
        ticketAssigned: { label: 'Ticket mir zugewiesen / als beteiligte Person hinzugefügt', roles: ['admin'] },
        mention: { label: 'In einem Kommentar erwähnt worden', roles: ['admin'] },
        statusChange: { label: 'Status deines Tickets geändert', roles: ['user'] },
        newMessage: { label: 'Neue Chat-Nachricht', roles: ['user', 'admin'] },
        ticketClosed: { label: 'Ticket wurde geschlossen', roles: ['user'] },
        ticketEdited: { label: 'Ticket wurde bearbeitet', roles: ['user'] }
    },
    // Werkseinstellung: wer darf was personalisieren, und was gilt, solange nichts eingestellt ist.
    defaultNotifPolicy: () => ({
        newTicket: { admin: { appLocked: true, emailLocked: false, defaultApp: true, defaultEmail: true } },
        ticketAssigned: { admin: { appLocked: true, emailLocked: false, defaultApp: true, defaultEmail: true } },
        mention: { admin: { appLocked: true, emailLocked: false, defaultApp: true, defaultEmail: false } },
        statusChange: { user: { appLocked: false, emailLocked: false, defaultApp: true, defaultEmail: true } },
        newMessage: {
            user: { appLocked: false, emailLocked: false, defaultApp: true, defaultEmail: true },
            admin: { appLocked: false, emailLocked: false, defaultApp: true, defaultEmail: false }
        },
        ticketClosed: { user: { appLocked: false, emailLocked: false, defaultApp: true, defaultEmail: true } },
        ticketEdited: { user: { appLocked: false, emailLocked: false, defaultApp: true, defaultEmail: false } }
    }),
    roleGroup: (user) => (user && (user.role === 'admin' || user.role === 'superadmin')) ? 'admin' : 'user',
    getNotifPolicy: async () => {
        const settings = await Store.getSettings();
        const base = Store.defaultNotifPolicy();
        const saved = settings.generalConfig?.notifPolicy || {};
        const merged = {};
        Object.keys(base).forEach(type => {
            merged[type] = {};
            Object.keys(base[type]).forEach(role => {
                merged[type][role] = { ...base[type][role], ...(saved[type]?.[role] || {}) };
            });
        });
        return merged;
    },
    resolveNotifPref: async (user, type) => {
        const policy = await Store.getNotifPolicy();
        const role = Store.roleGroup(user);
        const rule = policy[type]?.[role];
        if (!rule) return { app: true, email: false };
        const personal = user?.notifPrefs?.[type] || {};
        return {
            app: rule.appLocked ? rule.defaultApp : (typeof personal.app === 'boolean' ? personal.app : rule.defaultApp),
            email: rule.emailLocked ? rule.defaultEmail : (typeof personal.email === 'boolean' ? personal.email : rule.defaultEmail)
        };
    },

    // Serverseitiger, admin-only Endpunkt (siehe extras.ts) -- verhindert, dass sich Benutzer
    // beliebige Benachrichtigungen selbst unterschieben. Wird von einer Nicht-Admin-Person
    // aufgerufen, antwortet der Server mit 403 und die Benachrichtigung entfällt (bewusst, nicht
    // nachgebaut: die entsprechenden Server-seitigen Aktionen erzeugen ihre Benachrichtigungen
    // bereits selbst, z.B. neues Ticket/Statusänderung/Genehmigung in tickets.ts).
    addNotifications: async (recipients, ticket, message, actorUsername, type = 'generic') => {
        const actor = Store._sessionUserCache || Store._meCache || await Store.fetchSessionUser();
        if (!(actor?.role === 'admin' || actor?.role === 'superadmin')) return;
        const users = await Store.getUsers();
        const targets = [...new Set((recipients || []).filter(username => username && username !== actorUsername))];
        const allowed = [];
        for (const username of targets) {
            const person = users.find(u => u.username === username);
            if (!person) continue;
            const pref = await Store.resolveNotifPref(person, type);
            if (pref.app) allowed.push(person.id);
        }
        if (!allowed.length) return;
        await fetch('/api/v2/notifications', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ recipient_user_ids: allowed, type, ticket_id: ticket?.id, message })
        }).catch(() => {});
    },
    nextTicketNumber: (tickets, categories, settings) => {
        const company = settings.companyConfig || {};
        const category = Array.isArray(categories) ? (categories[0] || 'Allgemein') : (categories || 'Allgemein');
        const categoryFormats = company.ticketNumberCategoryFormats || {};
        const format = String(categoryFormats[category] || company.ticketNumberFormat || '{prefix}-{number}').trim();
        if (!format.includes('{number}')) throw new Error('TICKET_NUMBER_FORMAT_MISSING_NUMBER');

        const highest = tickets.reduce((max, ticket) => {
            const saved = Number(ticket.ticketNumberSequence) || 0;
            const legacy = Number(String(ticket.ticketNumber || '').match(/(\d+)$/)?.[1] || 0);
            return Math.max(max, saved, legacy);
        }, 0);
        const prefix = String(company.ticketNumberPrefix || 'TS').trim();
        const padding = Math.max(1, Math.min(12, parseInt(company.ticketNumberPadding, 10) || 6));
        const categoryCode = String(category).normalize('NFKD').replace(/[̀-ͯ]/g, '')
            .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toUpperCase() || 'GENERAL';
        const existing = new Set(tickets.map(ticket => ticket.ticketNumber).filter(Boolean));
        let sequence = highest + 1;
        let ticketNumber = '';
        do {
            const number = String(sequence).padStart(padding, '0');
            ticketNumber = format
                .replaceAll('{prefix}', prefix)
                .replaceAll('{category}', categoryCode)
                .replaceAll('{number}', number);
            if (!existing.has(ticketNumber)) break;
            sequence++;
        } while (sequence <= Number.MAX_SAFE_INTEGER);
        if (!ticketNumber || existing.has(ticketNumber)) throw new Error('TICKET_NUMBER_EXHAUSTED');
        return {
            ticketNumber,
            ticketNumberSequence: sequence
        };
    },
    // Automatische Team-Zuweisung: erste passende Regel (Kategorie -> Team) gewinnt.
    // Ohne Treffer bleibt das Ticket unzugewiesen und muss von Hand verteilt werden.
    // Eigene Felder sind je Kategorie definiert; bei Mehrfachkategorien gilt die Vereinigung.
    getCustomFieldsForCategories: (categories, settings) => {
        const map = new Map();
        (Array.isArray(categories) ? categories : [categories]).filter(Boolean).forEach(cat => {
            (settings.customFields?.[cat] || []).forEach(f => map.set(f.id, f));
        });
        return [...map.values()];
    },
    autoAssignTeam: (ticket, settings, groups) => {
        const rules = settings.generalConfig?.assignmentRules || [];
        const categories = Array.isArray(ticket.category) ? ticket.category : [ticket.category || 'Allgemein'];
        const rule = rules.find(r => r.groupId && categories.includes(r.category));
        if (!rule) return null;
        return groups.find(g => g.id === rule.groupId) || null;
    },
    // Addiert eine Dauer (ms) in Geschäftszeiten auf einen Startzeitpunkt, überspringt
    // Nicht-Arbeitstage/-Feiertage und Zeiten außerhalb des Arbeitsfensters.
    addBusinessMs: (startMs, durationMs, bh) => {
        const perDay = bh.perDay || {};
        const legacyDays = bh.days && bh.days.length ? bh.days : [1, 2, 3, 4, 5];
        const holidays = new Set(bh.holidays || []);
        let remaining = durationMs;
        let cursor = new Date(startMs);
        // Lokales Datum (nicht toISOString/UTC), damit es zu den lokal gepflegten Feiertagen passt
        const localDateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        for (let iter = 0; iter < 3650 && remaining > 0; iter++) {
            const dateStr = localDateStr(cursor);
            const dow = cursor.getDay();
            const dayCfg = perDay[dow] || {
                enabled: legacyDays.includes(dow),
                start: bh.start || '08:00',
                end: bh.end || '17:00'
            };
            if (dayCfg.enabled && !holidays.has(dateStr)) {
                for (const [from, to] of Store.businessWindows(cursor, dayCfg)) {
                    if (cursor >= to) continue;
                    const windowStart = cursor < from ? from : cursor;
                    const available = to.getTime() - windowStart.getTime();
                    if (remaining <= available) return windowStart.getTime() + remaining;
                    remaining -= available;
                }
            }
            cursor = new Date(cursor);
            cursor.setDate(cursor.getDate() + 1);
            cursor.setHours(0, 0, 0, 0);
        }
        return cursor.getTime();
    },
    // Geschaeftsfenster eines Tages (lokale Zeit): ganzer Tag oder, mit gueltiger Pause, Vor- und
    // Nachmittag -- dieselbe Regel wie dayWindows in apps/server/src/domain/sla.ts.
    businessWindows: (day, dayCfg) => {
        const at = value => {
            const [h, m] = String(value).split(':').map(Number);
            const d = new Date(day);
            d.setHours(h, m, 0, 0);
            return d;
        };
        const start = at(dayCfg.start || '08:00');
        const end = at(dayCfg.end || '17:00');
        if (end <= start) return [];
        if (dayCfg.breakStart && dayCfg.breakEnd) {
            const pauseStart = at(dayCfg.breakStart);
            const pauseEnd = at(dayCfg.breakEnd);
            if (start < pauseStart && pauseStart < pauseEnd && pauseEnd < end) return [[start, pauseStart], [pauseEnd, end]];
        }
        return [[start, end]];
    },
    ticketSlaDueAt: (ticket, settings) => {
        if (Store.modules.sla === false) return null;
        // Manuell gesetzte Frist überschreibt die berechnete Lösungsfrist vollständig.
        if (ticket?.customDueAt) {
            const customMs = new Date(ticket.customDueAt).getTime();
            if (Number.isFinite(customMs)) return customMs;
        }
        const priorityKey = {
            'Niedrig': 'low',
            'Normal': 'normal',
            'Hoch': 'high',
            'Kritisch': 'critical'
        } [ticket?.prio];
        if (!priorityKey || !ticket?.createdAt) return null;
        const defaults = {
            low: 72,
            normal: 48,
            high: 24,
            critical: 4
        };
        const configured = Number(settings?.generalConfig?.slaHours?.[priorityKey]);
        const hours = Number.isFinite(configured) && configured > 0 ? configured : defaults[priorityKey];
        const createdAt = new Date(ticket.createdAt).getTime();
        if (!Number.isFinite(createdAt)) return null;
        const durationMs = hours * 60 * 60 * 1000;
        const bh = settings?.generalConfig?.businessHours;
        const baseDue = bh?.enabled ? Store.addBusinessMs(createdAt, durationMs, bh) : createdAt + durationMs;
        // Die Uhr pausiert im Warte-Status: bereits pausierte Zeit plus eine laufende Pause
        // verschieben die Frist 1:1 um die stillstehende Dauer nach hinten.
        const runningPauseMs = ticket.slaPausedSince ? Math.max(0, Date.now() - new Date(ticket.slaPausedSince).getTime()) : 0;
        const pausedMs = (ticket.slaPausedMs || 0) + runningPauseMs;
        return baseDue + pausedMs;
    },
    isTicketOverdue: (ticket, settings, now = Date.now()) => {
        if (!ticket || ticket.archived || ticket.status === 'Geschlossen') return false;
        const dueAt = Store.ticketSlaDueAt(ticket, settings);
        return dueAt !== null && dueAt <= now;
    },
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
    getPendingApprovals: async () => {
        const res = await fetch('/api/v2/approvals', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return (await res.json()).approvals || [];
    },
    getTicketApprovals: async (ticketId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/approvals`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return (await res.json()).approvals || [];
    },
    describeApprover: async (approval) => {
        const users = await Store.getUsers();
        const u = users.find(x => x.id === approval.approver);
        return u?.name || u?.username || approval.approver;
    },
    formatSlaCountdown: (ticket, settings, now = Date.now()) => {
        if (!ticket || ticket.archived || ticket.status === 'Geschlossen') return null;
        const dueAt = Store.ticketSlaDueAt(ticket, settings);
        const createdAt = new Date(ticket.createdAt).getTime();
        if (dueAt === null || !Number.isFinite(createdAt)) return null;
        const diffMs = dueAt - now;
        const overdue = diffMs <= 0;
        const minutes = Math.max(1, Math.round(Math.abs(diffMs) / 60000));
        const duration = minutes >= 1440 ? `${Math.floor(minutes / 1440)} ${Lang.t('dayShort')}` :
            minutes >= 60 ? `${Math.floor(minutes / 60)} ${Lang.t('hourShort')}` : `${minutes} ${Lang.t('minuteShort')}`;
        const totalMs = Math.max(1, dueAt - createdAt);
        // Dringlichkeitsfenster: mindestens 2 Std., bei sehr langen Fristen aber höchstens 3 Tage –
        // sonst gilt bei einer 90-Tage-Frist schon "noch 22 Tage" fälschlich als dringend (gelb).
        const urgencyWindow = Math.min(Math.max(totalMs * 0.25, 2 * 60 * 60 * 1000), 3 * 24 * 60 * 60 * 1000);
        const urgent = !overdue && diffMs <= urgencyWindow;
        return {
            overdue,
            dueAt,
            tone: overdue ? 'danger' : urgent ? 'warning' : 'success',
            label: overdue ? Lang.format('overdueSince', { time: duration }) : `${Lang.t('dueIn')}${duration}`,
            dueDateLabel: Utils.fmtDate(new Date(dueAt).toISOString())
        };
    },

    notificationUI: {
        init: async () => {
            const user = await Store.currentUser();
            if (!user) return;
            const button = q('#btn-notifications');
            if (button) button.onclick = Notifications.open;
            await Notifications.refresh();
            if (button && user) BrowserNotifications.start({
                user, load: () => Store.getNotifications(true),
                onBatch: items => {
                    const count = button.querySelector('.notification-count');
                    const unread = items.filter(item => !item.read).length;
                    if (count) { count.textContent = unread > 99 ? '99+' : String(unread); count.hidden = !unread; }
                },
                title: () => Lang.t('notifications'),
                onOpen: Notifications.openItem
            });
        },

        openItem: async selected => {
            // Recheck the session: another tab may have logged into a different account.
            const res = await fetch('/api/v2/users/me', { credentials: 'same-origin' });
            if (!res.ok) return;
            const payload = await res.json();
            if ((payload.user || payload).id !== selected.recipientUserId) return;
            await Store.markNotificationRead(selected.id);
            q('#notification-modal')?.classList.remove('open');
            await Notifications.refresh();
            if (selected.type === 'todo_assigned') document.dispatchEvent(new Event('open-todos'));
            // Genehmigungsanfragen fuehren in die Genehmigungsansicht: die pruefende Person darf das
            // Ticket selbst oft nicht oeffnen (z.B. normale Konten als Vorgesetzte).
            if (selected.type === 'approvalRequested') return AdminBoard.openApprovals();
            if (selected.ticketId) {
                if (q('.kanban-board')) await AdminBoard.openModal(selected.ticketId);
                else await UserDash.openModal(selected.ticketId);
            }
        },

        refresh: async () => {
            const button = q('#btn-notifications');
            const count = button?.querySelector('.notification-count');
            if (!count) return;
            const notifications = await Store.getNotifications();
            const unread = notifications.filter(item => !item.read).length;
            count.textContent = unread > 99 ? '99+' : String(unread);
            count.hidden = unread === 0;
        },

        open: async () => {
            let modal = q('#notification-modal');
            if (!modal) {
                modal = document.createElement('div');
                modal.id = 'notification-modal';
                modal.className = 'modal-overlay';
                modal.innerHTML = `
                    <div class="modal modal-md">
                        <div class="modal-header">
                            <h3>${Icon('bell', 18)} ${Lang.t('notifications')}</h3>
                            <div class="modal-actions">
                                <button class="btn-ghost btn-icon" id="notifications-mark-all" title="${Lang.t('markAllRead')}" aria-label="${Lang.t('markAllRead')}">${Icon('check-check', 16)}</button>
                                <button class="btn-ghost btn-icon btn-danger" id="notifications-delete-all" title="${Lang.t('deleteAllNotifications')}" aria-label="${Lang.t('deleteAllNotifications')}">${Icon('trash-2', 16)}</button>
                                <button class="btn-ghost btn-icon" data-close-notifications title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                            </div>
                        </div>
                        <div class="modal-body notification-list" id="notification-list"></div>
                    </div>`;
                document.body.appendChild(modal);
                modal.querySelector('[data-close-notifications]').onclick = () => modal.classList.remove('open');
                modal.querySelector('#notifications-mark-all').onclick = Notifications.markAllRead;
                modal.querySelector('#notifications-delete-all').onclick = Notifications.deleteAll;
                modal.onclick = event => {
                    if (event.target === modal) modal.classList.remove('open');
                };
            }
            await Notifications.render();
            modal.classList.add('open');
            if (window.lucide) lucide.createIcons();
        },

        render: async () => {
            const own = (await Store.getNotifications()).sort((a, b) => new Date(b.date) - new Date(a.date));
            const list = q('#notification-list');
            if (!list) return;
            const markAll = q('#notifications-mark-all');
            const deleteAll = q('#notifications-delete-all');
            if (markAll) markAll.disabled = !own.some(item => !item.read);
            if (deleteAll) deleteAll.disabled = own.length === 0;
            list.innerHTML = own.length ? own.map(item => `
                <div class="notification-item${item.read ? '' : ' is-unread'}" data-notification-id="${Utils.esc(item.id)}">
                    <button class="notification-open" type="button">
                        <span class="notification-item-icon">${Icon('ticket', 16)}</span>
                        <span class="notification-item-content">
                            <strong>${Utils.esc(item.ticketNumber || '')}</strong>
                            <span>${Utils.esc(item.message)}</span>
                            <time>${Utils.fmtDate(item.date)}</time>
                        </span>
                    </button>
                    <button class="btn-ghost btn-icon btn-sm notification-delete" type="button" title="${Lang.t('deleteNotification')}" aria-label="${Lang.t('deleteNotification')}">${Icon('trash-2', 14)}</button>
                </div>`).join('') : `<div class="empty-state">${Lang.t('noNotifications')}</div>`;
            list.querySelectorAll('.notification-item').forEach(row => {
                const selected = own.find(item => item.id === row.dataset.notificationId);
                row.querySelector('.notification-open').onclick = async () => {
                    if (!selected) return;
                    await Notifications.openItem(selected);
                };
                row.querySelector('.notification-delete').onclick = async () => {
                    await Store.deleteNotification(row.dataset.notificationId);
                    await Notifications.render();
                    await Notifications.refresh();
                };
            });
            if (window.lucide) lucide.createIcons();
        },

        markAllRead: async () => {
            await Store.markAllNotificationsRead();
            await Notifications.render();
            await Notifications.refresh();
        },

        deleteAll: async () => {
            const notifications = await Store.getNotifications();
            if (!notifications.length) return;
            UI.confirm(Lang.t('confirmDeleteNotifications'), async () => {
                await Store.deleteAllNotifications();
                await Notifications.render();
                await Notifications.refresh();
            });
        }
    },
    // Erlaubte Dateitypen und Groesse -- dieselbe Liste wie der Server (domain/fileValidation.ts),
    // damit eine unpassende Datei sofort mit Grund abgelehnt wird statt erst nach dem Hochladen.
    uploadLimitBytes: 1024 * 1024 * 1024,
    // Profilbilder aus: keine Bilder laden, Platz dafuer im Layout freigeben (body.no-avatars).
    applyAvatarSetting: (enabled) => {
        Utils.avatarsEnabled = !!enabled;
        document.body?.classList.toggle('no-avatars', !enabled);
    },
    ALLOWED_UPLOAD_EXTENSIONS: ['.pdf', '.png', '.jpg', '.jpeg', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.txt', '.csv', '.log'],
    uploadAccept: () => Store.ALLOWED_UPLOAD_EXTENSIONS.join(','),
    uploadError: (code, name) => Object.assign(new Error(code || 'upload_failed'), { code: code || 'upload_failed', fileName: name || '' }),
    assertUploadAllowed: (file) => {
        const name = file?.name || '';
        const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
        if (!Store.ALLOWED_UPLOAD_EXTENSIONS.includes(ext)) throw Store.uploadError('extension_not_allowed', name);
        if (file?.size > Store.uploadLimitBytes) throw Store.uploadError('file_too_large', name);
        if (file?.size === 0) throw Store.uploadError('file_empty', name);
    },
    uploadErrorMessage: (error) => {
        const name = error?.fileName || '';
        const code = error?.code || error?.message || 'upload_failed';
        const max = `${Math.round(Store.uploadLimitBytes / (1024 * 1024))} MB`;
        const byCode = {
            extension_not_allowed: 'uploadTypeNotAllowed', blocked_extension: 'uploadTypeNotAllowed', blocked_detected_mime: 'uploadTypeNotAllowed',
            blocked_executable_content: 'uploadErrBlocked', blocked_script_content: 'uploadErrBlocked', content_mismatch: 'uploadErrMismatch',
            file_empty: 'uploadErrEmpty', invalid_filename: 'uploadErrName', invalid_filename_characters: 'uploadErrName',
            upload_quota_exceeded: 'uploadErrQuota', upload_capacity_exceeded: 'uploadErrCapacity', infected_file: 'uploadErrVirus',
            antivirus_unavailable: 'uploadErrScanner', upload_validation_busy: 'uploadErrBusy', file_too_large: 'uploadFileTooLarge'
        };
        return Lang.format(byCode[code] || 'uploadErrGeneric', { name, max, code });
    },
    // Laedt mehrere Dateien nacheinander; liefert gespeicherte Anhaenge und Fehlermeldungen je Datei.
    uploadFiles: async (files, save) => {
        const saved = []; const errors = [];
        for (const file of files) {
            try { saved.push(await save(file)); } catch (error) { errors.push(Store.uploadErrorMessage(error.fileName ? error : Object.assign(error, { fileName: file.name }))); }
        }
        return { saved, errors };
    },
    saveChunkedAttachment: async (file, parent) => {
        if (!(file instanceof Blob)) throw Store.uploadError('upload_failed', file?.name);
        Store.assertUploadAllowed(file);
        const request = async (path, options) => {
            for (let attempt = 0; attempt < 105; attempt++) {
                const response = await fetch(`/api/v2/uploads${path}`, { credentials: 'same-origin', ...options });
                if (response.ok) return response.json();
                const error = (await response.json().catch(() => ({}))).error || 'upload_failed';
                if (response.status !== 429 || error !== 'upload_validation_busy') throw Store.uploadError(error, file.name);
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
            throw Store.uploadError('upload_validation_busy', file.name);
        };
        const upload = await request('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...parent, filename: file.name || 'Anhang', mime_type: file.type || 'application/octet-stream', size_bytes: file.size }) });
        try {
            for (let offset = 0, index = 0; offset < file.size; offset += upload.chunk_bytes, index++) {
                await request(`/${upload.id}/chunks/${index}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: file.slice(offset, offset + upload.chunk_bytes) });
            }
            const saved = await request(`/${upload.id}/complete`, { method: 'POST' });
            return { id: saved.id, attachmentId: saved.id, name: saved.filename, type: saved.mime_type, size: saved.size_bytes };
        } catch (error) { await fetch(`/api/v2/uploads/${upload.id}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {}); throw error; }
    },
    // Anhänge laufen über die verschlüsselte /api/v2/attachments-API (bis 15 MB als JSON) bzw. den
    // gestückelten Upload (/api/v2/uploads) -- jeweils am Ticket, optional an einer Chat-Nachricht
    // (messageId) oder internen Notiz (noteId).
    saveAttachment: async (fileLike, { ticketId, messageId, noteId } = {}) => {
        if (!ticketId) throw Store.uploadError('ticket_not_found', fileLike?.name);
        Store.assertUploadAllowed(fileLike);
        if (fileLike.size > 15 * 1024 * 1024 && fileLike instanceof Blob) {
            return Store.saveChunkedAttachment(fileLike, { ticket_id: ticketId, message_id: messageId || undefined, note_id: noteId || undefined });
        }
        const dataUrl = fileLike.data || await Store.readFile(fileLike);
        const data_b64 = String(dataUrl).split(',').pop();
        const name = fileLike.name || 'Anhang';
        const type = fileLike.type || 'application/octet-stream';
        const size = fileLike.size || Math.round((data_b64.length * 3) / 4);
        const res = await fetch('/api/v2/attachments', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                ticket_id: ticketId, message_id: messageId || undefined, note_id: noteId || undefined,
                filename: name, mime_type: type, size_bytes: size, data_b64
            })
        }).catch(() => null);
        if (!res || !res.ok) throw Store.uploadError(res ? (await res.json().catch(() => ({}))).error : 'network', name);
        const saved = await res.json();
        return { id: saved.id, attachmentId: saved.id, name: saved.filename, type: saved.mime_type, size: saved.size_bytes };
    },
    readChunkedAttachment: async (attachment) => {
        const url = `/api/v2/uploads/${encodeURIComponent(attachment.id)}/content`;
        const result = { id: attachment.id, name: attachment.filename, type: attachment.mime_type, size: attachment.size_bytes };
        if (attachment.size_bytes > 15 * 1024 * 1024) return { ...result, data: url };
        const content = await fetch(url, { credentials: 'same-origin' });
        if (!content.ok) return null;
        return { ...result, data: await Store.readFile(await content.blob()) };
    },
    getAttachment: async (id) => {
        const res = await fetch(`/api/v2/attachments/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        if (!res.ok) return null;
        const { attachment } = await res.json();
        if (attachment.chunked) return Store.readChunkedAttachment(attachment);
        return {
            id: attachment.id, name: attachment.filename, type: attachment.mime_type, size: attachment.size_bytes,
            data: `data:${attachment.mime_type};base64,${attachment.data_b64}`
        };
    },
    // Nur reine Ticket-Anhänge (kein message_id/note_id) -- siehe Backend-Kommentar.
    getTicketAttachments: async (ticketId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/attachments`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).attachments || []).map(a => ({
            id: a.id, attachmentId: a.id, name: a.filename, type: a.mime_type, size: a.size_bytes, uploadedByUserId: a.uploaded_by_user_id
        }));
    },
    downloadAttachment: async (id) => {
        const file = await Store.getAttachment(id);
        if (!file?.data) {
            UI.toast('Anhang nicht gefunden');
            return;
        }
        const a = document.createElement('a');
        a.href = file.data;
        a.download = file.name || 'Anhang';
        document.body.appendChild(a);
        a.click();
        a.remove();
    },
    offloadTicketAttachments: async (tickets) => {
        for (const ticket of tickets) {
            for (const area of ['comments', 'chat']) {
                for (const entry of (ticket[area] || [])) {
                    if (!Array.isArray(entry.files)) continue;
                    for (const file of entry.files) {
                        if (file.data && !file.attachmentId) {
                            const saved = await Store.saveAttachment(file);
                            file.attachmentId = saved.id;
                            file.id = saved.id;
                            file.size = saved.size;
                            delete file.data;
                        }
                    }
                }
            }
        }
    },
    // Bewusst ein No-Op: das globale Audit-Log wird ausschließlich serverseitig bei der
    // jeweiligen Aktion selbst geschrieben (users.ts/settings.ts/tickets.ts), nie vom Client
    // übermittelt -- sonst könnte sich jede Person beliebige, nicht überprüfbare Logeinträge
    // unterschieben (Log-Integrität). Aufrufstellen bleiben unverändert, tun hier nur nichts mehr.
    addGlobalLog: async () => {},

    sendEmail: async (to, subject, body) => {
        if (location.protocol.startsWith('http')) {
            const res = await fetch('/api/v2/mail/send', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ to, subject, body })
            }).catch(() => null);
            if (!res || !res.ok) {
                Store.lastError = await Store.readResponseError(res, 'E-Mail konnte nicht gesendet werden.');
                console.error('E-Mail-Versand fehlgeschlagen:', Store.lastError);
                return false;
            }
            UI.toast(Lang.format('emailSent', { to }));
            return true;
        }
        const settings = await Store.getSettings();
        const conf = settings.emailConfig;
        if (!conf || !conf.host) {
            Store.lastError = 'SMTP ist nicht konfiguriert.';
            return false;
        }
        const signature = conf.htmlSignature || '';
        const textSignature = conf.signature || '';
        const textBody = textSignature ? `${body || ''}\n\n${textSignature}` : body;
        const htmlBody = conf.htmlEnabled ?
            `${String(body || '').replace(/\n/g, '<br>')}${signature ? `<br><br>${signature}` : ''}` :
            null;
        console.log(`Sending Email via ${conf.host}:${conf.port}`, {
            user: conf.user,
            from: conf.from,
            to,
            subject,
            body: textBody,
            htmlBody,
            security: conf.security || {}
        });
        UI.toast(Lang.format('emailSent', {
            to
        }));
        return true;
    },

    // Übernimmt die serverseitig geprüfte Sitzung in den lokalen Zustand, den der restliche
    // Code (Anzeige/Caches) erwartet -- behebt einen Absturz: diese Methode wurde in init()
    // bereits aufgerufen, war aber nirgends definiert (Store.syncSessionUser war undefined),
    // wodurch jede angemeldete Person beim Laden eine uncaught TypeError bekam.
    syncSessionUser: async (user) => {
        Store._sessionUserCache = user;
    },

    // Seed default data if empty
    init: async () => {
        const serverMode = location.protocol.startsWith('http');
        const sessionUser = await Store.fetchSessionUser();
        if (sessionUser) {
            await Store.syncSessionUser(sessionUser);
        } else if (serverMode) {
            return;
        }
        let users = await Store.getUsers();
        if (!serverMode) {
        // Lokaler Datei-Prototyp: Demo-Konten bekommen zufällige Startpasswörter.
        const adminIdx = users.findIndex(u => u.username === 'admin');
        if (adminIdx === -1) {
            users.push({
                id: Utils.uid(),
                username: 'admin',
                password: Utils.secureToken(18),
                name: 'Administrator',
                role: 'superadmin',
                dept: 'All'
            });
        } else {
            // Force upgrade existing admin to superadmin
            if (users[adminIdx].role !== 'superadmin') {
                users[adminIdx].role = 'superadmin';
                users[adminIdx].dept = 'All';
                await Store.saveUsers(users);
            }
        }

        // 1. Add a default normal user
        const userIdx = users.findIndex(u => u.username === 'user');
        if (userIdx === -1) {
            users.push({
                id: Utils.uid(),
                username: 'user',
                password: Utils.secureToken(18),
                name: 'Max Mustermann',
                role: 'user'
            });
        }

        await Store.saveUsers(users);
        } else if (sessionUser) {
            users = await Store.getUsers();
        }
        if ((await Store.getGroups()).length === 0) {
            await Store.createGroup('Admins');
            await Store.createGroup('Verwaltung');
            await Store.createGroup('Support');
        }
        if ((await Store.getTickets()).length === 0) await Store.writePersistent('tickets', []);
        if ((await Store.getRequests()).length === 0) await Store.writePersistent('account_requests', []);

        // Migration: ensure 'comments', 'chat', 'archived' are set
        const tickets = await Store.getTickets();
        let changed = false;
        let nextNumber = tickets.reduce((max, ticket) => {
            const savedSequence = Number(ticket.ticketNumberSequence) || 0;
            const legacyNumber = Number(String(ticket.ticketNumber || '').match(/(\d+)$/)?.[1] || 0);
            return Math.max(max, savedSequence, legacyNumber);
        }, 0) + 1;
        const numberingSettings = await Store.getSettings();
        const numberingCompany = numberingSettings.companyConfig || {};
        const numberingPrefix = String(numberingCompany.ticketNumberPrefix || 'TS').trim();
        const numberingPadding = Math.max(1, Math.min(12, parseInt(numberingCompany.ticketNumberPadding, 10) || 6));
        const numberingBaseFormat = String(numberingCompany.ticketNumberFormat || '{prefix}-{number}').trim();
        const numberingCategoryFormats = numberingCompany.ticketNumberCategoryFormats || {};
        const numberingCategoryCode = (cat) => String(cat || 'Allgemein').normalize('NFKD').replace(/[̀-ͯ]/g, '')
            .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toUpperCase() || 'GENERAL';
        tickets.forEach(t => {
            if (!Number.isSafeInteger(t.ticketNumberSequence) || t.ticketNumberSequence < 1) {
                const legacyNumber = Number(String(t.ticketNumber || '').match(/(\d+)$/)?.[1] || 0);
                t.ticketNumberSequence = legacyNumber || nextNumber++;
                changed = true;
            }
            if (!t.ticketNumber) {
                const category = Array.isArray(t.category) ? (t.category[0] || 'Allgemein') : (t.category || 'Allgemein');
                const format = String(numberingCategoryFormats[category] || numberingBaseFormat).trim();
                const number = String(t.ticketNumberSequence).padStart(numberingPadding, '0');
                t.ticketNumber = format.includes('{number}')
                    ? format.replaceAll('{prefix}', numberingPrefix).replaceAll('{category}', numberingCategoryCode(category)).replaceAll('{number}', number)
                    : `${numberingPrefix}-${number}`;
                changed = true;
            }
            if (!t.chat) {
                t.chat = [];
                changed = true;
            }
            if (!t.comments) {
                t.comments = [];
                changed = true;
            } // Internal notes
            if (!t.logs) {
                t.logs = [];
                changed = true;
            }
            if (t.archived === undefined) {
                t.archived = false;
                changed = true;
            }
            if (t.category && !Array.isArray(t.category)) {
                t.category = [t.category];
                changed = true;
            }
            if (!Array.isArray(t.participants)) {
                t.participants = Array.isArray(t.assignees) ? [...t.assignees] : (t.assignee ? [t.assignee] : []);
                changed = true;
            }
            if (!t.owner && t.participants.length) {
                t.owner = t.participants[0];
                changed = true;
            }
            if (!Array.isArray(t.todos)) {
                t.todos = [];
                changed = true;
            }
        });
        if (changed) await Store.saveTickets(tickets);
        // Auto-Archivierung laeuft serverseitig per Timer (jobs/maintenance.ts), kein Client-Trigger mehr.
    },

    addLog: async (ticket, msg, details) => {
        if (!ticket.logs) ticket.logs = [];
        const user = await Store.currentUser();
        ticket.logs.push({
            id: Utils.uid(),
            date: Utils.nowISO(),
            user: user ? (user.name || user.username) : 'System',
            msg: msg,
            details: details
        });
    },

    // Es gibt keinen lokalen Fallback mehr (kein localStorage-"currentUser"-Flag) -- angemeldet
    // ist ausschließlich, wer eine gültige, serverseitig geprüfte Sitzung hat.
    currentUser: async () => Store.fetchSessionUser(),

    readFile: (file) => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    },

    runAutoArchive: async () => {
        const settings = await Store.getSettings();
        const days = parseInt(settings.generalConfig?.autoArchiveDays, 10) || 0;
        if (days <= 0) return;

        const tickets = await Store.getTickets();
        const now = new Date();
        let changed = false;
        const archiveBefore = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

        // 1. Archive if Closed > 3 days
        tickets.forEach(t => {
            if (!t.archived && t.status === 'Geschlossen') {
                let closedDate = null;
                if (t.logs) {
                    for (let i = t.logs.length - 1; i >= 0; i--) {
                        if (t.logs[i].msg && t.logs[i].msg.includes('zu Geschlossen')) {
                            closedDate = new Date(t.logs[i].date);
                            break;
                        }
                    }
                }
                if (!closedDate) closedDate = new Date(t.createdAt);

                if (closedDate < archiveBefore) {
                    t.archived = true;
                    t.archivedAt = Utils.nowISO();
                    changed = true;
                }
            }
        });

        if (changed) {
            await Store.saveTickets(tickets);
            console.log('Auto-Archivierung durchgeführt');
        }
    }
};
export const Notifications = Store.notificationUI;
