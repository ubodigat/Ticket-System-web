/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Nachbildung der Server-API fuer die Demo: Anmeldung, Personen, Einstellungen, Tickets mit Chat, Notizen,
// Teilaufgaben und Zeiten, Wissensdatenbank, Benachrichtigungen. Die Antworten haben dieselbe Form wie beim Server.
/* exported DemoApi */
const DemoApi = (() => {
    const routes = [];
    const unknown = [];
    const DemoApiUnknown = () => unknown.slice();

    function on(method, pattern, fn) {
        const keys = [];
        const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; })}$`);
        routes.push({ method, re, keys, fn });
    }

    const ok = (body = { success: true }, status = 200) => ({ status, body });
    const fail = (status, error) => ({ status, body: { error } });
    const iso = ms => new Date(ms).toISOString();
    const newId = () => (self.crypto && crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);

    // --- Personen und Rechte ---
    const me = ctx => (ctx.state.session ? ctx.state.users.find(user => user.id === ctx.state.session.userId) || null : null);
    const isStaff = user => !!user && (user.role === 'admin' || user.role === 'superadmin');
    const publicUser = user => ({ ...user, ...Object.fromEntries(['canManageUsers', 'canManage2FA', 'canManageRequests', 'canViewLogs']
        .map(key => [key, user.role === 'superadmin' || !!user.permissions[key]])) });

    function guard(ctx, level) {
        const user = me(ctx);
        if (!user) return fail(401, 'unauthorized');
        if (level === 'staff' && !isStaff(user)) return fail(403, 'forbidden');
        if (level === 'super' && user.role !== 'superadmin') return fail(403, 'forbidden');
        return null;
    }

    // --- Tickets ---
    const visibleTickets = (ctx, user) => ctx.state.tickets.filter(ticket => isStaff(user) || ticket.created_by_user_id === user.id);
    const findTicket = (ctx, id) => {
        const user = me(ctx);
        return visibleTickets(ctx, user).find(ticket => ticket.id === id) || null;
    };
    const ticketOut = ticket => { const { devices, first_response_at, ...rest } = ticket; void devices; void first_response_at; return rest; };

    function logChange(ctx, ticket, field, from, to) {
        ctx.state.audit.push({ id: newId(), ticket_id: ticket.id, action: 'updated', field, old_value: from === null ? null : String(from), new_value: to === null ? null : String(to),
            actor_username: me(ctx).username, created_at: iso(ctx.now) });
    }

    function notify(ctx, userId, ticket, message, type) {
        const user = ctx.state.users.find(entry => entry.id === userId);
        if (!user || user.id === me(ctx).id) return;
        ctx.state.notifications.unshift({ id: newId(), recipient_user_id: user.id, recipient_username: user.username, ticket_id: ticket.id, ticket_number: ticket.ticket_number,
            message, type, created_at: iso(ctx.now), is_read: false });
    }

    const PRIORITY_RANK = { Niedrig: 1, Normal: 2, Hoch: 3, Kritisch: 4 };
    // Webhooks: Die Demo sendet nichts, fuehrt aber die Zustellungen wie der Server im Protokoll.
    function emit(ctx, event, priority) {
        ctx.state.webhooks.filter(hook => hook.active && hook.events.includes(event)
            && (!hook.min_priority || !priority || PRIORITY_RANK[priority] >= PRIORITY_RANK[hook.min_priority])).forEach(hook => {
            ctx.state.deliveries.unshift({ id: newId(), webhook_id: hook.id, event, attempts: 1, delivered_at: iso(ctx.now + 800), failed_at: null,
                status_code: hook.kind === 'discord' ? 204 : 202, error: null, created_at: iso(ctx.now) });
            hook.last_sent_at = iso(ctx.now + 800);
            hook.last_error = null;
        });
        ctx.state.deliveries.splice(40);
    }

    function applyTicketPatch(ctx, ticket, patch) {
        const user = me(ctx);
        const simple = { title: 'title', description: 'description', priority: 'priority', category: 'category', custom_due_at: 'custom_due_at', location_id: 'location_id' };
        Object.entries(simple).forEach(([key, field]) => {
            if (patch[key] !== undefined && patch[key] !== ticket[field]) {
                logChange(ctx, ticket, field, ticket[field], patch[key]);
                ticket[field] = patch[key];
            }
        });
        if (patch.assigned_to_user_id !== undefined || patch.assigned_to_username !== undefined) {
            const owner = ctx.state.users.find(entry => entry.id === patch.assigned_to_user_id || (patch.assigned_to_username && entry.username === patch.assigned_to_username)) || null;
            if ((owner && owner.id) !== ticket.assigned_to_user_id) {
                logChange(ctx, ticket, 'assigned_to_username', ticket.assigned_to_username, owner ? owner.username : null);
                ticket.assigned_to_user_id = owner ? owner.id : null;
                ticket.assigned_to_username = owner ? owner.username : null;
                if (owner) notify(ctx, owner.id, ticket, `Ticket zugewiesen: ${ticket.title}`, 'assigned');
                if (owner) emit(ctx, 'ticket.assigned', ticket.priority);
                if (owner && !ticket.first_response_at) ticket.first_response_at = iso(ctx.now);
            }
        }
        if (patch.assigned_group_id !== undefined) ticket.assigned_group_id = patch.assigned_group_id;
        if (patch.status && patch.status !== ticket.status) {
            logChange(ctx, ticket, 'status', ticket.status, patch.status);
            const from = ticket.status;
            ticket.status = patch.status;
            ticket.closed_at = patch.status === 'Geschlossen' ? iso(ctx.now) : null;
            ticket.waiting_since = patch.status.startsWith('Warten') ? iso(ctx.now) : null;
            ticket.waiting_message = patch.status.startsWith('Warten') ? (patch.waiting_message || ticket.waiting_message || null) : null;
            if (!ticket.first_response_at && isStaff(user)) ticket.first_response_at = iso(ctx.now);
            emit(ctx, patch.status === 'Geschlossen' ? 'ticket.closed' : 'ticket.status_changed', ticket.priority);
            if (ticket.created_by_user_id !== user.id) notify(ctx, ticket.created_by_user_id, ticket, `Status geändert: ${from} → ${patch.status}`, 'status');
        }
        if (patch.archived !== undefined) ticket.archived_at = patch.archived ? iso(ctx.now) : null;
    }

    // --- Anmeldung ---
    on('GET', '/api/v1/auth/session', ctx => ok({ authenticated: !!me(ctx) }));
    on('GET', '/api/v1/public-settings', ctx => ok({ portalName: ctx.state.settings.portalName, defaultTheme: 'dark' }));
    on('POST', '/api/v1/auth/login', ctx => {
        const name = String(ctx.body.username || '').trim().toLowerCase();
        const user = ctx.state.users.find(entry => entry.username === name);
        if (!user || ctx.body.password !== 'demo') return fail(401, 'invalid_credentials');
        ctx.state.session = { userId: user.id };
        return ok({ user: publicUser(user), mfaSetupRequired: false });
    });
    on('POST', '/api/v1/auth/logout', ctx => { ctx.state.session = null; return ok(); });
    on('POST', '/api/v1/auth/mfa-verify', () => fail(400, 'not_available_in_demo'));

    // --- Personen ---
    on('GET', '/api/v2/users/me', ctx => guard(ctx) || ok({ user: publicUser(me(ctx)) }));
    on('GET', '/api/v2/users/me/preferences', ctx => guard(ctx) || ok({ preferences: ctx.state.preferences[me(ctx).id] || {} }));
    on('PATCH', '/api/v2/users/me/preferences', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        const id = me(ctx).id;
        ctx.state.preferences[id] = { ...(ctx.state.preferences[id] || {}), ...(ctx.body || {}) };
        return ok({ preferences: ctx.state.preferences[id] });
    });
    on('GET', '/api/v2/users/directory', ctx => guard(ctx) || ok({ users: ctx.state.users.filter(user => !user.account_archived).map(publicUser) }));
    on('GET', '/api/v2/users', ctx => guard(ctx, 'staff') || ok({ users: ctx.state.users.map(publicUser) }));
    on('GET', '/api/v2/users/me/absences', ctx => guard(ctx) || ok({ absences: [] }));
    on('GET', '/api/v2/absences/overview', ctx => guard(ctx) || ok({ absences: [] }));
    on('GET', '/api/v2/users/:id/contact-card', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const user = ctx.state.users.find(entry => entry.id === p.id);
        if (!user) return fail(404, 'not_found');
        const group = ctx.state.groups.filter(entry => user.group_ids.includes(entry.id)).map(entry => entry.name);
        const fields = { email: user.email, phone: user.phone, mobile: user.mobile, department: user.department, jobTitle: user.job_title, officeLocation: user.office_location,
            ...(group.length ? { groups: group } : {}) };
        Object.keys(fields).forEach(key => { if (!fields[key] || (Array.isArray(fields[key]) && !fields[key].length)) delete fields[key]; });
        return ok({ user: { id: user.id, username: user.username, name: user.name, role: user.role, avatar: null, account_archived: false, fields }, visibleFields: Object.keys(fields) });
    });
    on('PATCH', '/api/v2/users/:id', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const user = ctx.state.users.find(entry => entry.id === p.id);
        if (!user) return fail(404, 'not_found');
        ['name', 'email', 'department', 'phone', 'mobile', 'job_title', 'office_location', 'role', 'group_ids', 'location_ids', 'account_archived']
            .forEach(key => { if (ctx.body[key] !== undefined) user[key] = ctx.body[key]; });
        if (ctx.body.permissions) user.permissions = { ...user.permissions, ...ctx.body.permissions };
        return ok({ user: publicUser(user) });
    });
    on('POST', '/api/v2/users', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const body = ctx.body || {};
        const user = { id: newId(), username: String(body.username || 'neu').toLowerCase(), name: body.name || body.username, email: body.email || '', role: body.role || 'user',
            group_ids: body.group_ids || [], location_ids: body.location_ids || [], avatar: null, department: body.department || '', phone: '', mobile: '', job_title: '',
            office_location: '', supervisor_user_id: null, account_archived: false, totp_enabled: false, permissions: body.permissions || {}, notif_prefs: {}, absence: null, profile: {} };
        ctx.state.users.push(user);
        return ok({ user: publicUser(user), id: user.id }, 201);
    });

    // --- Einstellungen, Gruppen, Kategorien, Standorte ---
    // Kein Prototype Pollution: __proto__/constructor/prototype werden nie uebernommen, und rekursiv gemischt
    // wird nur in eigene Eigenschaften des Ziels (nie in geerbte wie Object.prototype).
    const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    const merge = (target, patch) => {
        Object.entries(patch || {}).forEach(([key, value]) => {
            if (UNSAFE_KEYS.has(key)) return;
            const own = Object.prototype.hasOwnProperty.call(target, key);
            if (own && value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) merge(target[key], value);
            else target[key] = value;
        });
        return target;
    };
    on('GET', '/api/v2/settings', ctx => guard(ctx) || ok(ctx.state.settings));
    on('PATCH', '/api/v2/settings', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const { config, portalName, companyName } = ctx.body || {};
        if (portalName !== undefined) ctx.state.settings.portalName = portalName;
        if (companyName !== undefined) ctx.state.settings.companyName = companyName;
        if (config) merge(ctx.state.settings.config, config);
        if (ctx.body.deviceConfig) merge(ctx.state.settings.config, { deviceConfig: ctx.body.deviceConfig });
        ctx.state.deviceConfig = ctx.state.settings.config.deviceConfig;
        return ok(ctx.state.settings);
    });
    on('GET', '/api/v2/groups', ctx => guard(ctx) || ok({ groups: ctx.state.groups }));
    on('GET', '/api/v2/categories', ctx => guard(ctx) || ok({ categories: ctx.state.categories }));
    on('GET', '/api/v2/locations', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        const staff = isStaff(me(ctx));
        return ok({ locations: ctx.state.locations.map(location => ({
            id: location.id, name: location.name, parent_id: location.parent_id, kind: location.kind, code: location.code, archived: location.archived,
            member_count: ctx.state.users.filter(user => user.location_ids.includes(location.id)).length,
            device_count: ctx.state.devices.filter(device => device.location_id === location.id && !device.archived_at).length,
            ...(staff ? { has_plan: location.plan_width !== null } : {})
        })) });
    });
    on('POST', '/api/v2/locations', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const body = ctx.body || {};
        const location = { id: newId(), name: body.name || 'Neuer Standort', parent_id: body.parent_id || null, kind: body.kind || 'room', code: body.code || null, archived: false,
            plan_width: null, plan_height: null, plan_x: null, plan_y: null, plan_w: null, plan_h: null, plan_image: null };
        ctx.state.locations.push(location);
        return ok({ id: location.id, location }, 201);
    });
    on('PATCH', '/api/v2/locations/:id', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const location = ctx.state.locations.find(entry => entry.id === p.id);
        if (!location) return fail(404, 'not_found');
        ['name', 'parent_id', 'kind', 'code', 'archived'].forEach(key => { if (ctx.body[key] !== undefined) location[key] = ctx.body[key]; });
        return ok({ location });
    });
    on('DELETE', '/api/v2/locations/:id', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        if (ctx.state.locations.some(entry => entry.parent_id === p.id) || ctx.state.devices.some(device => device.location_id === p.id)) return fail(409, 'location_in_use');
        ctx.state.locations = ctx.state.locations.filter(entry => entry.id !== p.id);
        return ok();
    });
    on('PUT', '/api/v2/locations/:id/members', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const ids = ctx.body.user_ids || [];
        ctx.state.users.forEach(user => {
            const has = user.location_ids.includes(p.id);
            if (ids.includes(user.id) && !has) user.location_ids.push(p.id);
            if (!ids.includes(user.id) && has) user.location_ids = user.location_ids.filter(id => id !== p.id);
        });
        return ok();
    });

    // --- Tickets ---
    on('GET', '/api/v2/tickets', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        const q = (ctx.query.get('q') || '').toLowerCase();
        const list = visibleTickets(ctx, me(ctx)).filter(ticket => !ticket.archived_at)
            .filter(ticket => !q || `${ticket.ticket_number} ${ticket.title} ${ticket.description || ''}`.toLowerCase().includes(q));
        return ok({ tickets: list.map(ticketOut), next_cursor: null });
    });
    on('GET', '/api/v2/tickets/archived', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        return ok({ tickets: visibleTickets(ctx, me(ctx)).filter(ticket => ticket.archived_at).map(ticketOut), next_cursor: null });
    });
    on('POST', '/api/v2/tickets', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        const user = me(ctx);
        const body = ctx.body || {};
        if (!body.title) return fail(400, 'invalid_body');
        const author = body.on_behalf_of_user_id ? ctx.state.users.find(entry => entry.id === body.on_behalf_of_user_id) || user : user;
        const category = ctx.state.categories.find(entry => entry.name === body.category);
        const slaHours = ctx.state.settings.config.slaHoursByPriority[body.priority || 'Normal'] || 48;
        const number = 1040 + ctx.state.tickets.length + 1;
        const ticket = {
            id: newId(), ticket_number: `T-${new Date(ctx.now).getFullYear()}-${String(number).padStart(5, '0')}`, title: body.title, description: body.description || '',
            priority: body.priority || 'Normal', status: 'Neu', category: body.category || null, created_by_username: author.username, created_by_user_id: author.id,
            created_at: iso(ctx.now), assigned_to_username: null, assigned_to_user_id: null, assigned_group_id: category ? category.auto_assign_group_id : 'g-it',
            archived_at: null, closed_at: null, first_response_at: null, message_count: 0, note_count: 0, todo_count: 0, todo_done_count: 0, attachment_count: 0,
            last_message_role: null, type: body.type === 'incident' ? 'incident' : 'ticket', incident_notice: body.incident_notice || null, incident_id: null, custom_due_at: null,
            sla_due_at: iso(ctx.now + slaHours * 3600000), filed_by_username: author.id !== user.id ? user.username : null, waiting_message: null, waiting_since: null,
            retention_hold: false, anonymized_at: null, custom_fields_json: body.custom_fields ? JSON.stringify(body.custom_fields) : null, impact: body.impact || null,
            urgency: body.urgency || null, location_id: body.location_id || author.location_ids[0] || null, approval_status: null, devices: body.device_id ? [body.device_id] : []
        };
        ctx.state.tickets.unshift(ticket);
        ctx.state.audit.push({ id: newId(), ticket_id: ticket.id, action: 'created', field: null, old_value: null, new_value: null, actor_username: user.username, created_at: iso(ctx.now) });
        ctx.state.users.filter(isStaff).forEach(staff => notify(ctx, staff.id, ticket, `Neues Ticket: ${ticket.title}`, 'ticket_created'));
        emit(ctx, 'ticket.created', ticket.priority);
        return ok({ ticket: ticketOut(ticket) }, 201);
    });
    on('GET', '/api/v2/tickets/:id', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        return ticket ? ok({ ticket: ticketOut(ticket) }) : fail(404, 'not_found');
    });
    on('PATCH', '/api/v2/tickets/:id', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        if (!ticket) return fail(404, 'not_found');
        if (!isStaff(me(ctx))) {
            const allowed = {};
            ['status', 'archived_author_ack', 'location_id'].forEach(key => { if (ctx.body[key] !== undefined) allowed[key] = ctx.body[key]; });
            if (allowed.status && allowed.status !== 'Geschlossen' && allowed.status !== 'In Bearbeitung') delete allowed.status;
            applyTicketPatch(ctx, ticket, allowed);
        } else applyTicketPatch(ctx, ticket, ctx.body || {});
        return ok({ ticket: ticketOut(ticket) });
    });
    const sub = (name, list, out) => {
        on('GET', `/api/v2/tickets/:id/${name}`, (ctx, p) => {
            const denied = guard(ctx);
            if (denied) return denied;
            if (!findTicket(ctx, p.id)) return fail(404, 'not_found');
            return ok({ [out]: ctx.state[list].filter(entry => entry.ticket_id === p.id) });
        });
    };
    sub('messages', 'messages', 'messages');
    sub('todos', 'todos', 'todos');
    sub('time-entries', 'timeEntries', 'entries');
    on('GET', '/api/v2/tickets/:id/notes', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        return ok({ notes: ctx.state.notes.filter(note => note.ticket_id === p.id) });
    });
    on('GET', '/api/v2/tickets/:id/audit-log', (ctx, p) => guard(ctx) || ok({ log: ctx.state.audit.filter(entry => entry.ticket_id === p.id).slice().reverse() }));
    on('POST', '/api/v2/tickets/:id/messages', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        if (!ticket) return fail(404, 'not_found');
        const user = me(ctx);
        const message = { id: newId(), ticket_id: ticket.id, sender_user_id: user.id, sender_username: user.username, sender_name: user.name, sender_role: user.role,
            content: String(ctx.body.content || ''), created_at: iso(ctx.now), edited_at: null, attachments: [] };
        ctx.state.messages.push(message);
        ticket.message_count += 1;
        ticket.last_message_role = isStaff(user) ? 'admin' : 'user';
        if (isStaff(user) && !ticket.first_response_at) ticket.first_response_at = iso(ctx.now);
        if (isStaff(user)) notify(ctx, ticket.created_by_user_id, ticket, `${user.name} hat geantwortet.`, 'message');
        else if (ticket.assigned_to_user_id) notify(ctx, ticket.assigned_to_user_id, ticket, `${user.name} hat geantwortet.`, 'message');
        return ok({ message, id: message.id }, 201);
    });
    on('POST', '/api/v2/tickets/:id/notes', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        if (!ticket) return fail(404, 'not_found');
        const user = me(ctx);
        const note = { id: newId(), ticket_id: ticket.id, stream: ctx.body.stream || 'solution', note_type: ctx.body.note_type || 'Notiz', author_user_id: user.id,
            author_username: user.username, author_name: user.name, content: String(ctx.body.content || ''), created_at: iso(ctx.now), edited_at: null, is_pinned: false, attachments: [] };
        ctx.state.notes.push(note);
        ticket.note_count += 1;
        return ok({ note, id: note.id }, 201);
    });
    on('PATCH', '/api/v2/tickets/:id/notes/:noteId', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const note = ctx.state.notes.find(entry => entry.id === p.noteId && entry.ticket_id === p.id);
        if (!note) return fail(404, 'not_found');
        if (ctx.body.content !== undefined) { note.content = ctx.body.content; note.edited_at = iso(ctx.now); }
        if (ctx.body.is_pinned !== undefined) note.is_pinned = !!ctx.body.is_pinned;
        return ok({ note });
    });
    on('POST', '/api/v2/tickets/:id/todos', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        if (!ticket) return fail(404, 'not_found');
        const assignee = ctx.state.users.find(user => user.id === ctx.body.assignee_user_id || user.username === ctx.body.assignee_username);
        const todo = { id: newId(), ticket_id: ticket.id, content: String(ctx.body.content || ''), done: false, done_at: null, assignee_user_id: assignee ? assignee.id : null,
            assignee_username: assignee ? assignee.username : null, created_at: iso(ctx.now) };
        ctx.state.todos.push(todo);
        ticket.todo_count += 1;
        return ok({ todo, id: todo.id }, 201);
    });
    on('PATCH', '/api/v2/tickets/:id/todos/:todoId', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const todo = ctx.state.todos.find(entry => entry.id === p.todoId);
        const ticket = findTicket(ctx, p.id);
        if (!todo || !ticket) return fail(404, 'not_found');
        if (ctx.body.content !== undefined) todo.content = ctx.body.content;
        if (ctx.body.done !== undefined && !!ctx.body.done !== todo.done) {
            todo.done = !!ctx.body.done;
            todo.done_at = todo.done ? iso(ctx.now) : null;
            ticket.todo_done_count += todo.done ? 1 : -1;
        }
        if (ctx.body.assignee_user_id !== undefined || ctx.body.assignee_username !== undefined) {
            const assignee = ctx.state.users.find(user => user.id === ctx.body.assignee_user_id || (ctx.body.assignee_username && user.username === ctx.body.assignee_username));
            todo.assignee_user_id = assignee ? assignee.id : null;
            todo.assignee_username = assignee ? assignee.username : null;
        }
        return ok({ todo });
    });
    on('DELETE', '/api/v2/tickets/:id/todos/:todoId', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const todo = ctx.state.todos.find(entry => entry.id === p.todoId);
        const ticket = findTicket(ctx, p.id);
        if (todo && ticket) { ticket.todo_count -= 1; if (todo.done) ticket.todo_done_count -= 1; }
        ctx.state.todos = ctx.state.todos.filter(entry => entry.id !== p.todoId);
        return ok();
    });
    on('POST', '/api/v2/tickets/:id/time-entries', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const user = me(ctx);
        const minutes = Math.max(1, Number(ctx.body.minutes) || 15);
        const entry = { id: newId(), ticket_id: p.id, user_id: user.id, username: user.username, minutes, note: ctx.body.note || '', activity: ctx.body.note || '',
            started_at: iso(ctx.now - minutes * 60000), ended_at: iso(ctx.now), created_at: iso(ctx.now) };
        ctx.state.timeEntries.push(entry);
        return ok({ entry, id: entry.id }, 201);
    });
    on('DELETE', '/api/v2/tickets/:id/time-entries/:entryId', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        ctx.state.timeEntries = ctx.state.timeEntries.filter(entry => entry.id !== p.entryId);
        return ok();
    });
    on('GET', '/api/v2/tickets/:id/participants', ctx => guard(ctx) || ok({ participants: [] }));
    on('GET', '/api/v2/tickets/:id/related', ctx => guard(ctx) || ok({ relatedTicketIds: [] }));
    on('GET', '/api/v2/tickets/:id/attachments', ctx => guard(ctx) || ok({ attachments: [] }));
    on('GET', '/api/v2/tickets/:id/approvals', ctx => guard(ctx) || ok({ approvals: [] }));
    on('GET', '/api/v2/tickets/:id/kb-links', (ctx, p) => guard(ctx) || ok({ links: ctx.state.kbArticles.filter(article => article.source_ticket_id === p.id)
        .map(article => ({ article_id: article.id, title: article.title, category: article.categories[0] || null, linked_at: article.created_at })) }));
    on('GET', '/api/v2/tickets/:id/feedback', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        const entry = ctx.state.feedback.find(item => item.ticket_id === p.id);
        return ok({ feedback: entry ? { rating: entry.rating, comment: entry.comment, created_at: ticket ? ticket.closed_at : null } : null,
            can_rate: !!ticket && ticket.status === 'Geschlossen' && !entry && ticket.created_by_user_id === me(ctx).id });
    });
    on('POST', '/api/v2/tickets/:id/feedback', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        ctx.state.feedback.push({ ticket_id: p.id, rating: Number(ctx.body.rating) || 5, comment: ctx.body.comment || '' });
        return ok({ success: true }, 201);
    });
    on('GET', '/api/v2/tickets/:id/devices', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        if (!ticket) return fail(404, 'not_found');
        return ok({ devices: ctx.state.devices.filter(device => ticket.devices.includes(device.id))
            .map(device => ({ id: device.id, inventory_number: device.inventory_number, name: device.name, category_id: device.category_id, status: device.status })) });
    });
    on('PUT', '/api/v2/tickets/:id/devices', (ctx, p) => {
        const denied = guard(ctx);
        if (denied) return denied;
        const ticket = findTicket(ctx, p.id);
        if (!ticket) return fail(404, 'not_found');
        ticket.devices = (ctx.body.device_ids || []).slice(0, 20);
        return ok({ success: true });
    });

    // --- Wissen, Textbausteine, Ansichten, Hinweise ---
    on('GET', '/api/v2/kb/articles', ctx => guard(ctx) || ok({ articles: ctx.state.kbArticles }));
    on('POST', '/api/v2/kb/articles', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const user = me(ctx);
        const article = { id: newId(), title: ctx.body.title || 'Neuer Artikel', content: ctx.body.content || '', categories: ctx.body.categories || (ctx.body.category ? [ctx.body.category] : []),
            created_by_user_id: user.id, created_by_name: user.name, source_ticket_id: ctx.body.source_ticket_id || null, created_at: iso(ctx.now), updated_at: iso(ctx.now), linked_ticket_count: 0 };
        ctx.state.kbArticles.unshift(article);
        return ok({ id: article.id }, 201);
    });
    on('PATCH', '/api/v2/kb/articles/:id', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const article = ctx.state.kbArticles.find(entry => entry.id === p.id);
        if (!article) return fail(404, 'not_found');
        ['title', 'content', 'categories'].forEach(key => { if (ctx.body[key] !== undefined) article[key] = ctx.body[key]; });
        article.updated_at = iso(ctx.now);
        return ok({ success: true });
    });
    on('DELETE', '/api/v2/kb/articles/:id', (ctx, p) => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        ctx.state.kbArticles = ctx.state.kbArticles.filter(entry => entry.id !== p.id);
        return ok();
    });
    on('GET', '/api/v2/kb/articles/:id/tickets', (ctx, p) => guard(ctx) || ok({ tickets: ctx.state.tickets.filter(ticket => ctx.state.kbArticles
        .some(article => article.id === p.id && article.source_ticket_id === ticket.id)).map(ticket => ({ id: ticket.id, ticket_number: ticket.ticket_number,
        title: ticket.title, status: ticket.status, archived: !!ticket.archived_at, linked_at: ticket.created_at })) }));
    on('GET', '/api/v2/kb/articles/:id/attachments', ctx => guard(ctx) || ok({ attachments: [] }));
    on('GET', '/api/v2/kb/categories', ctx => guard(ctx) || ok({ categories: [...ctx.state.categories.map(category => ({ id: category.id, name: category.name, source: 'ticket' })),
        ...ctx.state.kbCategories.map(category => ({ ...category, source: 'kb' }))] }));
    on('GET', '/api/v2/text-blocks', ctx => guard(ctx, 'staff') || ok({ blocks: ctx.state.textBlocks }));
    on('POST', '/api/v2/text-blocks', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        ctx.state.textBlocks.push({ id: newId(), title: ctx.body.title || '', content: ctx.body.content || '' });
        return ok({ success: true }, 201);
    });
    on('PATCH', '/api/v2/text-blocks/:id', (ctx, p) => {
        const block = ctx.state.textBlocks.find(entry => entry.id === p.id);
        if (block) Object.assign(block, { title: ctx.body.title ?? block.title, content: ctx.body.content ?? block.content });
        return guard(ctx, 'staff') || ok();
    });
    on('DELETE', '/api/v2/text-blocks/:id', (ctx, p) => { ctx.state.textBlocks = ctx.state.textBlocks.filter(entry => entry.id !== p.id); return guard(ctx, 'staff') || ok(); });
    on('GET', '/api/v2/list-views', ctx => guard(ctx) || ok({ views: ctx.state.listViews }));
    on('POST', '/api/v2/list-views', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        ctx.state.listViews.push({ id: newId(), name: ctx.body.name, owner_user_id: me(ctx).id, filters: ctx.body.filters, is_shared: !!ctx.body.is_shared });
        return ok({ success: true }, 201);
    });
    on('DELETE', '/api/v2/list-views/:id', (ctx, p) => { ctx.state.listViews = ctx.state.listViews.filter(view => view.id !== p.id); return guard(ctx) || ok(); });
    on('GET', '/api/v2/incidents/active', ctx => guard(ctx) || ok({ incidents: ctx.state.tickets.filter(ticket => ticket.type === 'incident' && ticket.status !== 'Geschlossen' && !ticket.archived_at)
        .map(ticket => ({ id: ticket.id, ticket_number: ticket.ticket_number, title: ticket.title, incident_notice: ticket.incident_notice })) }));
    on('GET', '/api/v2/recurring-rules', ctx => guard(ctx, 'staff') || ok({ rules: ctx.state.recurring }));
    on('GET', '/api/v2/approvals', ctx => guard(ctx) || ok({ approvals: [] }));
    on('GET', '/api/v2/announcements/active', ctx => guard(ctx) || ok({ announcements: ctx.state.announcements.filter(entry => new Date(entry.ends_at).getTime() > ctx.now) }));
    on('GET', '/api/v2/announcements', ctx => guard(ctx, 'staff') || ok({ announcements: ctx.state.announcements }));
    on('POST', '/api/v2/announcements', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        ctx.state.announcements.unshift({ id: newId(), title: ctx.body.title || '', body: ctx.body.body || '', level: ctx.body.level || 'info', audience: ctx.body.audience || 'all',
            location_id: ctx.body.location_id || null, starts_at: ctx.body.starts_at || iso(ctx.now), ends_at: ctx.body.ends_at || iso(ctx.now + 7 * 86400000), updated_at: iso(ctx.now) });
        return ok({ success: true }, 201);
    });
    on('DELETE', '/api/v2/announcements/:id', (ctx, p) => { ctx.state.announcements = ctx.state.announcements.filter(entry => entry.id !== p.id); return guard(ctx, 'staff') || ok(); });
    on('GET', '/api/v2/notifications', ctx => guard(ctx) || ok({ notifications: ctx.state.notifications.filter(entry => entry.recipient_user_id === me(ctx).id) }));
    on('POST', '/api/v2/notifications/read-all', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        ctx.state.notifications.forEach(entry => { if (entry.recipient_user_id === me(ctx).id) entry.is_read = true; });
        return ok();
    });
    on('POST', '/api/v2/notifications/:id/read', (ctx, p) => {
        const entry = ctx.state.notifications.find(item => item.id === p.id);
        if (entry) entry.is_read = true;
        return guard(ctx) || ok();
    });
    on('DELETE', '/api/v2/notifications/:id', (ctx, p) => { ctx.state.notifications = ctx.state.notifications.filter(item => item.id !== p.id); return guard(ctx) || ok(); });
    on('DELETE', '/api/v2/notifications', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        ctx.state.notifications = ctx.state.notifications.filter(item => item.recipient_user_id !== me(ctx).id);
        return ok();
    });
    on('POST', '/api/v2/notifications', ctx => guard(ctx) || ok({ success: true }, 201));
    on('GET', '/api/v2/work-timer', ctx => guard(ctx) || ok({ timer: ctx.state.timer }));
    on('GET', '/api/v2/todos', ctx => guard(ctx) || ok({ todos: ctx.state.todos.filter(todo => todo.assignee_user_id === me(ctx).id).map(todo => {
        const ticket = ctx.state.tickets.find(entry => entry.id === todo.ticket_id);
        return { ...todo, kind: 'ticket', ticket_number: ticket ? ticket.ticket_number : null, ticket_title: ticket ? ticket.title : null };
    }).concat(ctx.state.personalTodos) }));
    on('GET', '/api/v2/audit-log', ctx => guard(ctx, 'staff') || ok({ log: [], hasMore: false }));
    on('GET', '/api/v2/account-requests', ctx => guard(ctx, 'staff') || ok({ requests: [] }));
    on('GET', '/api/v2/users/:id/absence/transferred-tickets', ctx => guard(ctx) || ok({ tickets: [] }));
    on('GET', '/api/__demo/unknown', () => ok({ unknown: DemoApiUnknown() }));
    on('GET', '/api/v2/system/info', ctx => guard(ctx) || ok({ version: 'Demo', node: '–', database: '–' }));
    on('GET', '/api/v2/update/status', ctx => guard(ctx, 'super') || ok({ state: 'idle', current: 'Demo', available: null }));

    // --- Auswertung ---
    function reportRange(ctx) {
        const range = ctx.query.get('range') || '30';
        const days = /^\d+$/.test(range) ? Number(range) : range === 'all' ? 3650 : 30;
        return { since: ctx.now - days * 86400000, until: ctx.now };
    }
    function reportSummary(ctx, since, until) {
        const tickets = ctx.state.tickets;
        const inRange = value => value && new Date(value).getTime() >= since && new Date(value).getTime() < until;
        const created = tickets.filter(ticket => inRange(ticket.created_at));
        const closed = tickets.filter(ticket => inRange(ticket.closed_at));
        const avg = values => (values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null);
        const responses = created.filter(ticket => ticket.first_response_at).map(ticket => (new Date(ticket.first_response_at) - new Date(ticket.created_at)) / 1000);
        const resolution = closed.map(ticket => (new Date(ticket.closed_at) - new Date(ticket.created_at)) / 1000);
        const withDeadline = closed.filter(ticket => ticket.sla_due_at);
        const open = tickets.filter(ticket => ticket.status !== 'Geschlossen' && !ticket.archived_at);
        return { created: created.length, closed: closed.length, avgFirstResponseSeconds: avg(responses), avgResolutionSeconds: avg(resolution),
            withDeadline: withDeadline.length, deadlineMet: withDeadline.filter(ticket => new Date(ticket.closed_at) <= new Date(ticket.sla_due_at)).length,
            open: open.length, overdue: open.filter(ticket => new Date(ticket.custom_due_at || ticket.sla_due_at).getTime() < ctx.now).length };
    }
    on('GET', '/api/v2/reports/summary', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const { since, until } = reportRange(ctx);
        return ok({ summary: reportSummary(ctx, since, until), period: { since: iso(since), until: iso(until), timeZone: 'Europe/Berlin' }, personal: true });
    });
    on('GET', '/api/v2/reports/groups', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const { since, until } = reportRange(ctx);
        const group = ctx.query.get('group');
        const tickets = ctx.state.tickets.filter(ticket => new Date(ticket.created_at).getTime() >= since && new Date(ticket.created_at).getTime() < until);
        const field = { status: 'status', priority: 'priority', category: 'category', staff: 'assigned_to_username' }[group] || 'status';
        const counts = new Map();
        tickets.forEach(ticket => { if (group === 'staff' && !ticket[field]) return; counts.set(ticket[field], (counts.get(ticket[field]) || 0) + 1); });
        const rows = [...counts].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count,
            closed: tickets.filter(ticket => ticket[field] === key && ticket.closed_at).length, avgFirstResponseSeconds: 1800 }));
        return ok({ rows, nextOffset: null });
    });
    on('GET', '/api/v2/feedback/summary', ctx => {
        const denied = guard(ctx, 'staff');
        if (denied) return denied;
        const ratings = ctx.state.feedback.map(entry => entry.rating);
        return ok({ count: ratings.length, average: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
            distribution: [1, 2, 3, 4, 5].map(rating => ({ rating, count: ratings.filter(value => value === rating).length })), comments: ctx.state.feedback.filter(entry => entry.comment) });
    });

    function handle(ctx) {
        for (const route of routes) {
            if (route.method !== ctx.method) continue;
            const match = route.re.exec(ctx.path);
            if (!match) continue;
            const params = Object.fromEntries(route.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]));
            return route.fn(ctx, params);
        }
        unknown.unshift(`${ctx.method} ${ctx.path}`);
        unknown.splice(50);
        if (!me(ctx)) return fail(401, 'unauthorized');
        if (ctx.method === 'GET') return ok({});
        // In der Demo nicht nachgebildete Aenderungen gelten als gespeichert.
        return ok({ success: true, demo: true });
    }

    return { on, ok, fail, guard, me, isStaff, newId, iso, emit, reportSummary, handle };
})();
