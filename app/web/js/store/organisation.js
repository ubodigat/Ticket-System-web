/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Standorte und die Module Geraeteverwaltung, Zufriedenheitsumfrage und Ankuendigungen
import { Lang } from '../lang.js';
import { Store } from './core.js';

const json = { 'content-type': 'application/json' };

Object.assign(Store, {
    // Wertet eine Antwort aus: { ok, data } bzw. { ok: false, error } mit dem Fehlercode des Servers.
    apiResult: async (request) => {
        const res = await request.catch(() => null);
        if (!res) return { ok: false, error: 'network' };
        const data = await res.json().catch(() => ({}));
        return res.ok ? { ok: true, data } : { ok: false, error: data?.error || `HTTP ${res.status}`, status: res.status, data };
    },
    // Verstaendliche Meldung zu einem Fehlercode der neuen Bereiche.
    moduleErrorMessage: (error) => {
        const key = {
            location_required: 'locationRequired', invalid_location: 'locationInvalid', location_exists: 'locationExists',
            location_in_use: 'locationInUse', inventory_number_taken: 'inventoryNumberTaken', invalid_device: 'deviceInvalid',
            invalid_period: 'announcementPeriodInvalid', feedback_not_possible: 'feedbackNotPossible', forbidden: 'noPermission',
            module_disabled: 'moduleDisabled', network: 'networkError'
        }[error];
        return key ? Lang.t(key) : Lang.t('requestFailed');
    },

    // --- Standorte ---
    _locationsCache: null,
    getLocations: async (force = false) => {
        if (Store._locationsCache && !force) return Store._locationsCache;
        const result = await Store.apiResult(fetch('/api/v2/locations', { credentials: 'same-origin' }));
        Store._locationsCache = result.ok ? (result.data.locations || []) : [];
        return Store._locationsCache;
    },
    locationName: (locations, id) => (locations || []).find(location => location.id === id)?.name || '',
    createLocation: async (location) => {
        Store._locationsCache = null;
        return Store.apiResult(fetch('/api/v2/locations', { method: 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify(location) }));
    },
    updateLocation: async (id, patch) => {
        Store._locationsCache = null;
        return Store.apiResult(fetch(`/api/v2/locations/${encodeURIComponent(id)}`, { method: 'PATCH', credentials: 'same-origin', headers: json, body: JSON.stringify(patch) }));
    },
    deleteLocation: async (id) => {
        Store._locationsCache = null;
        return Store.apiResult(fetch(`/api/v2/locations/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }));
    },
    setLocationMembers: async (id, add, remove) => {
        Store._locationsCache = null;
        Store._usersCache = null;
        return Store.apiResult(fetch(`/api/v2/locations/${encodeURIComponent(id)}/members`, {
            method: 'PATCH', credentials: 'same-origin', headers: json, body: JSON.stringify({ add, remove })
        }));
    },
    // Standort eines Tickets nachtragen oder aendern ("" = keiner).
    setTicketLocation: async (ticketId, locationId) => Store.apiResult(fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}`, {
        method: 'PATCH', credentials: 'same-origin', headers: json, body: JSON.stringify({ location_id: locationId || null })
    })),

    // --- Geraeteverwaltung ---
    // Filter wie in der Inventarliste (q, category, status, location, user, archived, sort, dir, offset, limit).
    getDevices: async (filter = {}) => {
        const params = new URLSearchParams(Object.entries(filter).filter(([, value]) => value !== '' && value !== null && value !== undefined).map(([key, value]) => [key, String(value)]));
        return Store.apiResult(fetch(`/api/v2/devices?${params}`, { credentials: 'same-origin', cache: 'no-store' }));
    },
    getMyDevices: async () => {
        if (!Store.modules.devices) return [];
        const result = await Store.apiResult(fetch('/api/v2/devices/mine', { credentials: 'same-origin' }));
        return result.ok ? (result.data.devices || []) : [];
    },
    createDevice: async (device) => Store.apiResult(fetch('/api/v2/devices', { method: 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify(device) })),
    updateDevice: async (id, patch) => Store.apiResult(fetch(`/api/v2/devices/${encodeURIComponent(id)}`, {
        method: 'PATCH', credentials: 'same-origin', headers: json, body: JSON.stringify(patch)
    })),
    deleteDevice: async (id) => Store.apiResult(fetch(`/api/v2/devices/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' })),
    getDeviceHistory: async (id) => {
        const result = await Store.apiResult(fetch(`/api/v2/devices/${encodeURIComponent(id)}/history`, { credentials: 'same-origin' }));
        return result.ok ? (result.data.entries || []) : [];
    },
    getDeviceTickets: async (id) => {
        const result = await Store.apiResult(fetch(`/api/v2/devices/${encodeURIComponent(id)}/tickets`, { credentials: 'same-origin' }));
        return result.ok ? (result.data.tickets || []) : [];
    },
    getTicketDevices: async (ticketId) => {
        if (!Store.modules.devices) return [];
        const result = await Store.apiResult(fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/devices`, { credentials: 'same-origin' }));
        return result.ok ? (result.data.devices || []) : [];
    },
    setTicketDevices: async (ticketId, deviceIds) => Store.apiResult(fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/devices`, {
        method: 'PUT', credentials: 'same-origin', headers: json, body: JSON.stringify({ device_ids: deviceIds })
    })),

    // --- Zufriedenheitsumfrage ---
    getTicketFeedback: async (ticketId) => {
        if (!Store.modules.satisfaction) return null;
        const result = await Store.apiResult(fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/feedback`, { credentials: 'same-origin' }));
        return result.ok ? result.data : null;
    },
    sendTicketFeedback: async (ticketId, rating, comment) => Store.apiResult(fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/feedback`, {
        method: 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify({ rating, ...(comment ? { comment } : {}) })
    })),
    getFeedbackSummary: async (days) => Store.apiResult(fetch(`/api/v2/feedback/summary?days=${encodeURIComponent(days)}`, { credentials: 'same-origin' })),

    // --- Ankuendigungen ---
    getActiveAnnouncements: async () => {
        if (!Store.modules.announcements) return [];
        const result = await Store.apiResult(fetch('/api/v2/announcements/active', { credentials: 'same-origin' }));
        return result.ok ? (result.data.announcements || []) : [];
    },
    getAnnouncements: async () => {
        const result = await Store.apiResult(fetch('/api/v2/announcements', { credentials: 'same-origin' }));
        return result.ok ? (result.data.announcements || []) : [];
    },
    createAnnouncement: async (announcement) => Store.apiResult(fetch('/api/v2/announcements', {
        method: 'POST', credentials: 'same-origin', headers: json, body: JSON.stringify(announcement)
    })),
    updateAnnouncement: async (id, patch) => Store.apiResult(fetch(`/api/v2/announcements/${encodeURIComponent(id)}`, {
        method: 'PATCH', credentials: 'same-origin', headers: json, body: JSON.stringify(patch)
    })),
    deleteAnnouncement: async (id) => Store.apiResult(fetch(`/api/v2/announcements/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }))
});
