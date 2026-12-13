/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Persoenliche Einstellungen und lokaler Speicher
import { Store } from './core.js';

Object.assign(Store, {
    personalSnapshots: new WeakMap(),
    preferenceCache: null,
    personalKeys: ['theme', 'accentColor', 'lang', 'bgType', 'bgValue'],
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

    readFile: (file) => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }
});
