/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Tickets, Suche, Ansichten, Fristen
import { q, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from './core.js';

Object.assign(Store, {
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
        retentionHold: !!t.retention_hold,
        anonymizedAt: t.anonymized_at || null,
        customFieldValues: t.custom_fields_json ? JSON.parse(t.custom_fields_json) : {},
        impact: Number(t.impact) || null,
        locationId: t.location_id || null,
        urgency: Number(t.urgency) || null,
        approvals: t.approval_status ? [{
            status: t.approval_status,
            approver: t.approval_reviewer_id,
            requestedByName: t.approval_requested_by,
            requestedAt: t.approval_requested_at || null,
            reason: t.approval_text
        }] : []
    }),
    // Eine Seite der Ticketliste (ohne Beschreibung und Zusatzfelder, siehe getTicketDetails).
    // params: limit, cursor, status, author, from, until, q. null = Laden fehlgeschlagen.
    getTicketPage: async (params = {}, { archived = false } = {}) => {
        const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== ''));
        const res = await fetch(`/api/v2/tickets${archived ? '/archived' : ''}?${query}`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return null;
        const payload = await res.json();
        return { tickets: (payload.tickets || []).map(Store.mapApiTicketToLegacy), nextCursor: payload.next_cursor || null };
    },
    // Laufende Tickets fuer Board und Liste: alle Seiten nacheinander.
    getTickets: async () => {
        const tickets = [];
        let cursor = null;
        do {
            const page = await Store.getTicketPage({ limit: 500, cursor });
            if (!page) {
                if (Store._ticketsCache) return Store._ticketsCache;
                throw new Error(Lang.t('ticketsLoadFailed'));
            }
            tickets.push(...page.tickets);
            cursor = page.nextCursor;
        } while (cursor);
        Store._ticketsCache = tickets;
        Store._ticketsSnapshot = Store.cloneTicketList(tickets);
        return tickets;
    },
    // IDs laufender Tickets, deren Text (auch Beschreibung) den Suchbegriff enthaelt. Das Ergebnis gilt
    // kurz weiter, damit ein erneutes Zeichnen des Boards nicht jedes Mal neu sucht.
    _ticketSearch: null,
    searchTicketIds: async (query) => {
        const q = String(query || '').trim().slice(0, 200);
        if (q.length < 2) return new Set();
        if (Store._ticketSearch?.q === q && Date.now() - Store._ticketSearch.at < 15000) return Store._ticketSearch.ids;
        const ids = new Set();
        let cursor = null;
        do {
            const page = await Store.getTicketPage({ limit: 500, cursor, q });
            if (!page) return ids;
            page.tickets.forEach(ticket => ids.add(ticket.id));
            cursor = page.nextCursor;
        } while (cursor);
        Store._ticketSearch = { q, ids, at: Date.now() };
        return ids;
    },
    // Filtert die geladene Liste: Treffer in den angezeigten Feldern oder laut Server in der Beschreibung.
    filterTickets: async (tickets, query) => {
        if (!String(query || '').trim()) return tickets;
        const ids = await Store.searchTicketIds(query);
        return tickets.filter(ticket => ids.has(ticket.id) || Utils.matchesSearch(query, ticket));
    },
    // Einzelabruf mit Beschreibung und Zusatzfeldern, unabhaengig vom Archiv-Status. Die zuletzt geladene
    // Beschreibung merkt sich der Store, damit saveTickets nur echte Aenderungen sendet.
    _descriptions: new Map(),
    getTicketById: async (id) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        if (!res.ok) return null;
        const ticket = Store.mapApiTicketToLegacy((await res.json()).ticket);
        Store._descriptions.set(ticket.id, ticket.desc);
        return ticket;
    },
    // Eintrag aus der geladenen Liste, ergaenzt um Beschreibung und Zusatzfelder; sonst der Einzelabruf.
    getTicketDetails: async (id, tickets = []) => {
        const full = await Store.getTicketById(id);
        const listed = full && tickets.find(ticket => ticket.id === id);
        return listed ? Object.assign(listed, {
            desc: full.desc, customFieldValues: full.customFieldValues, retentionHold: full.retentionHold, anonymizedAt: full.anonymizedAt
        }) : full;
    },
    setRetentionHold: async (id, hold) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(id)}/retention-hold`, {
            method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hold })
        }).catch(() => null);
        return !!res?.ok;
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
                on_behalf_of_user_id: t.onBehalfOfUserId || undefined,
                location_id: t.locationId || undefined,
                device_id: t.deviceId || undefined
            })
        }).catch(() => null);
        if (!res || !res.ok) {
            const problem = await res?.json().catch(() => null);
            Store.lastError = ['custom_field_required', 'custom_field_invalid'].includes(problem?.error) && typeof problem.field === 'string'
                ? Lang.format(problem.error === 'custom_field_required' ? 'customFieldRequiredNamed' : 'customFieldInvalidNamed', { field: problem.field })
                : ['location_required', 'invalid_location', 'invalid_device'].includes(problem?.error) ? Store.moduleErrorMessage(problem.error)
                : Lang.t(res?.status === 429 ? 'tooManyRequestsWait' : 'ticketCreateFailed');
            return null;
        }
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
            if (t.desc !== undefined && t.desc !== Store._descriptions.get(t.id)) patch.description = t.desc;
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
                    Store.lastError = await Store.readResponseError(res, Lang.format('ticketSaveFailedId', { id: t.ticketNumber || t.id }));
                    console.error('Ticket speichern fehlgeschlagen:', Store.lastError, patch);
                    ok = false;
                } else if (patch.description !== undefined) Store._descriptions.set(t.id, t.desc);
            }
        }
        Store._ticketsCache = null;
        Store._ticketsSnapshot = null;
        if (ok) Store.lastError = null;
        return ok;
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
    // Wissensdatenbank-Loesungen, die einem Ticket zugeordnet sind (und umgekehrt).
    getActiveIncidents: async () => {
        const res = await fetch('/api/v2/incidents/active', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return ((await res.json()).incidents || []).map(i => ({ id: i.id, ticketNumber: i.ticket_number, title: i.title, incidentNotice: i.incident_notice || '' }));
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
    // Frist eines Tickets: manuell gesetzt oder vom Server berechnet (Geschaeftszeiten, Feiertage und
    // Zeitzone des zustaendigen Standorts). Hier wird nichts nachgerechnet.
    ticketSlaDueAt: (ticket) => {
        if (Store.modules.sla === false) return null;
        const dueAt = new Date(ticket?.customDueAt || ticket?.slaDueAt || NaN).getTime();
        return Number.isFinite(dueAt) ? dueAt : null;
    },
    // Solange auf eine Antwort gewartet wird, steht die Uhr: verglichen wird mit dem Beginn der Wartezeit.
    slaClock: (ticket, now = Date.now()) => {
        const pausedAt = ticket?.slaPausedSince && !ticket.customDueAt ? new Date(ticket.slaPausedSince).getTime() : NaN;
        return Number.isFinite(pausedAt) ? Math.min(pausedAt, now) : now;
    },
    isTicketOverdue: (ticket, settings, now = Date.now()) => {
        if (!ticket || ticket.archived || ticket.status === 'Geschlossen') return false;
        const dueAt = Store.ticketSlaDueAt(ticket, settings);
        return dueAt !== null && dueAt <= Store.slaClock(ticket, now);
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
    formatSlaCountdown: (ticket, settings, now = Date.now()) => {
        if (!ticket || ticket.archived || ticket.status === 'Geschlossen') return null;
        const dueAt = Store.ticketSlaDueAt(ticket, settings);
        const createdAt = new Date(ticket.createdAt).getTime();
        if (dueAt === null || !Number.isFinite(createdAt)) return null;
        const clock = Store.slaClock(ticket, now);
        const paused = clock < now;
        const diffMs = dueAt - clock;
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
            label: paused ? Lang.format('slaPaused', { time: duration }) : overdue ? Lang.format('overdueSince', { time: duration }) : `${Lang.t('dueIn')}${duration}`,
            // Das Datum verschiebt sich noch, solange gewartet wird.
            dueDateLabel: paused ? Lang.t('slaPausedShort') : Utils.fmtDate(new Date(dueAt).toISOString())
        };
    }
});
