/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gruppen und Kategorien
import { Store } from './core.js';

Object.assign(Store, {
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
    // Automatische Team-Zuweisung: erste passende Regel (Kategorie -> Team) gewinnt.
    // Ohne Treffer bleibt das Ticket unzugewiesen und muss von Hand verteilt werden.
    // Eigene Felder sind je Kategorie definiert; bei Mehrfachkategorien gilt die Vereinigung.
    getCustomFieldsForCategories: (categories, settings) => {
        const map = new Map();
        (Array.isArray(categories) ? categories : [categories]).filter(Boolean).forEach(cat => {
            (settings.customFields?.[cat] || []).forEach(f => map.set(f.id, f));
        });
        return [...map.values()];
    }
});
