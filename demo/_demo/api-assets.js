/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Demo-API der Geraeteverwaltung (Inventar, Gebaeudeplan, Wartung, Vertraege, Etiketten), der Webhooks und des Monitorings.
/* global DemoApi */
(() => {
    const { on, ok, fail, guard, me, isStaff, newId, iso, emit, reportSummary } = DemoApi;
    const staffOnly = ctx => guard(ctx, 'staff');
    const can = user => {
        const rights = user.role === 'superadmin' ? null : user.permissions || {};
        const has = key => !rights || !!rights[key];
        return { edit: has('devices'), lifecycle: has('devicesLifecycle'), labels: has('deviceLabels'), audits: has('deviceAudits'), maintenance: has('deviceMaintenance'),
            contracts: has('deviceContracts'), settings: has('settingsDevices') };
    };
    const live = ctx => ctx.state.devices.filter(device => !device.archived_at);
    const deviceOut = (ctx, device) => {
        const { notes, ...rest } = device;
        void notes;
        return { ...rest, open_tickets: ctx.state.tickets.filter(ticket => ticket.devices.includes(device.id) && ticket.status !== 'Geschlossen').length };
    };
    const descendants = (ctx, id) => {
        const ids = new Set([id]);
        let grew = true;
        while (grew) {
            grew = false;
            ctx.state.locations.forEach(location => { if (location.parent_id && ids.has(location.parent_id) && !ids.has(location.id)) { ids.add(location.id); grew = true; } });
        }
        return ids;
    };

    // --- Geraete ---
    on('GET', '/api/v2/devices', ctx => {
        const denied = guard(ctx);
        if (denied) return denied;
        const user = me(ctx);
        if (!isStaff(user)) return fail(403, 'forbidden');
        const q = ctx.query;
        const archived = q.get('archived') || '0';
        let list = ctx.state.devices.filter(device => (archived === 'all' ? true : archived === '1' ? !!device.archived_at : !device.archived_at));
        const text = (q.get('q') || '').toLowerCase();
        if (text) list = list.filter(device => `${device.inventory_number} ${device.name} ${device.serial_number} ${device.manufacturer} ${device.model}`.toLowerCase().includes(text));
        if (q.get('status')) list = list.filter(device => device.status === q.get('status'));
        if (q.get('category')) list = list.filter(device => device.category_id === q.get('category'));
        if (q.get('condition')) list = list.filter(device => device.asset_condition === q.get('condition'));
        if (q.get('location')) { const ids = descendants(ctx, q.get('location')); list = list.filter(device => ids.has(device.location_id)); }
        if (q.get('user')) list = list.filter(device => (q.get('user') === 'none' ? !device.assigned_user_id : device.assigned_user_id === q.get('user')));
        if (q.get('parent')) list = list.filter(device => device.parent_device_id === q.get('parent'));
        if (q.get('ids')) { const ids = q.get('ids').split(','); list = list.filter(device => ids.includes(device.id)); }
        if (q.get('warranty')) {
            const soon = ctx.now + 60 * 86400000;
            list = list.filter(device => device.warranty_until && (q.get('warranty') === 'expired' ? new Date(device.warranty_until) < ctx.now
                : new Date(device.warranty_until) >= ctx.now && new Date(device.warranty_until) <= soon));
        }
        const sort = q.get('sort') || 'inventory_number';
        const dir = q.get('dir') === 'desc' ? -1 : 1;
        list = list.slice().sort((a, b) => String(a[sort] ?? '').localeCompare(String(b[sort] ?? ''), 'de', { numeric: true }) * dir);
        const offset = Number(q.get('offset')) || 0;
        const limit = Number(q.get('limit')) || 100;
        return ok({ devices: list.slice(offset, offset + limit).map(device => deviceOut(ctx, device)), total: list.length, can: can(user), config: ctx.state.deviceConfig });
    });
    on('GET', '/api/v2/devices/mine', ctx => guard(ctx) || ok({ devices: live(ctx).filter(device => device.assigned_user_id === me(ctx).id).map(device => deviceOut(ctx, device)) }));
    on('GET', '/api/v2/devices/summary', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const list = live(ctx);
        const group = field => {
            const map = new Map();
            list.forEach(device => { const key = device[field] || null; const entry = map.get(key) || { key, count: 0, value: 0 }; entry.count += 1; entry.value += device.purchase_price || 0; map.set(key, entry); });
            return [...map.values()].sort((a, b) => b.count - a.count);
        };
        const soon = ctx.now + 60 * 86400000;
        return ok({
            total: list.length, archived: ctx.state.devices.length - list.length, unassigned: list.filter(device => !device.assigned_user_id).length,
            warranty_expiring: list.filter(device => device.warranty_until && new Date(device.warranty_until) >= ctx.now && new Date(device.warranty_until) <= soon).length,
            warranty_expired: list.filter(device => device.warranty_until && new Date(device.warranty_until) < ctx.now).length,
            maintenance_overdue: ctx.state.maintenancePlans.filter(plan => new Date(plan.next_due) < ctx.now).length, open_audits: 1, currency: 'EUR',
            by_status: group('status'), by_category: group('category_id'), by_location: group('location_id'), by_cost_center: group('cost_center'),
            by_condition: group('asset_condition'), by_org_unit: group('org_unit_id'),
            maintenance_costs: [{ month: iso(ctx.now - 150 * 86400000).slice(0, 7), cost: 45, count: 1 }, { month: iso(ctx.now - 30 * 86400000).slice(0, 7), cost: 280, count: 1 }],
            maintenance_by_category: [{ key: 'ac-mon', cost: 280 }, { key: 'ac-nb', cost: 45 }]
        });
    });
    on('GET', '/api/v2/devices/lookup', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const code = (ctx.query.get('code') || '').trim();
        const device = ctx.state.devices.find(entry => entry.inventory_number === code || entry.serial_number === code || entry.id === code || code.endsWith(entry.id));
        return device ? ok({ device: deviceOut(ctx, device) }) : fail(404, 'not_found');
    });
    on('POST', '/api/v2/devices', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const body = ctx.body || {};
        const category = ctx.state.assetCategories.find(entry => entry.id === body.category_id);
        const prefix = (category && category.inventory_prefix) || ctx.state.deviceConfig.inventoryPrefix;
        const count = ctx.state.devices.filter(device => device.inventory_number.startsWith(prefix)).length + 1;
        const device = { id: newId(), inventory_number: body.inventory_number || `${prefix}${String(count).padStart(5, '0')}`, name: body.name || 'Neues Gerät',
            category_id: body.category_id || null, manufacturer: body.manufacturer || null, model: body.model || null, serial_number: body.serial_number || null,
            status: body.status || 'in_stock', asset_condition: body.asset_condition || 'new', location_id: body.location_id || null, location_detail: body.location_detail || null,
            assigned_user_id: body.assigned_user_id || null, org_unit_id: body.org_unit_id || null, cost_center: body.cost_center || null, supplier: body.supplier || null,
            purchase_date: body.purchase_date || null, purchase_price: body.purchase_price ?? null, currency: 'EUR', warranty_until: body.warranty_until || null,
            parent_device_id: body.parent_device_id || null, custom: body.custom || {}, archived_at: null, created_at: iso(ctx.now), updated_at: iso(ctx.now),
            open_tickets: 0, plan_x: null, plan_y: null, notes: body.notes || '' };
        ctx.state.devices.push(device);
        history(ctx, device, 'device.created', { inventory_number: device.inventory_number });
        return ok({ id: device.id, inventory_number: device.inventory_number, device }, 201);
    });
    function history(ctx, device, action, detail) {
        ctx.state.deviceHistory.unshift({ id: newId(), device_id: device.id, action, actor_username: me(ctx).username, created_at: iso(ctx.now), detail });
    }
    function updateDevice(ctx, device, body) {
        const detail = {};
        ['name', 'category_id', 'manufacturer', 'model', 'serial_number', 'status', 'asset_condition', 'location_id', 'location_detail', 'assigned_user_id', 'org_unit_id',
            'cost_center', 'supplier', 'purchase_date', 'purchase_price', 'warranty_until', 'parent_device_id', 'notes', 'inventory_number'].forEach(key => {
            if (body[key] !== undefined && body[key] !== device[key]) { detail[key] = { from: device[key] ?? null, to: body[key] }; device[key] = body[key]; }
        });
        if (body.custom) Object.entries(body.custom).forEach(([key, value]) => {
            if (device.custom[key] !== value) { detail[`custom.${key}`] = { from: device.custom[key] ?? null, to: value }; device.custom[key] = value; }
        });
        if ('location_id' in detail) { device.plan_x = null; device.plan_y = null; }
        if (body.archived !== undefined) device.archived_at = body.archived ? iso(ctx.now) : null;
        device.updated_at = iso(ctx.now);
        if (Object.keys(detail).length) history(ctx, device, 'device.updated', detail);
    }
    on('POST', '/api/v2/devices/bulk', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const ids = ctx.body.ids || [];
        ctx.state.devices.filter(device => ids.includes(device.id)).forEach(device => updateDevice(ctx, device, ctx.body.changes || {}));
        return ok({ updated: ids.length, skipped: [] });
    });
    on('PUT', '/api/v2/devices/:id/placement', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const device = ctx.state.devices.find(entry => entry.id === p.id);
        if (!device) return fail(404, 'not_found');
        if (ctx.body.location_id !== undefined && ctx.body.location_id !== device.location_id) updateDevice(ctx, device, { location_id: ctx.body.location_id });
        device.plan_x = ctx.body.plan_x ?? null;
        device.plan_y = ctx.body.plan_y ?? null;
        return ok({ success: true, location_id: device.location_id, plan_x: device.plan_x, plan_y: device.plan_y });
    });
    on('GET', '/api/v2/devices/:id', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const device = ctx.state.devices.find(entry => entry.id === p.id);
        if (!device) return fail(404, 'not_found');
        return ok({ device: { ...deviceOut(ctx, device), notes: device.notes }, children: ctx.state.devices.filter(entry => entry.parent_device_id === device.id).map(entry => deviceOut(ctx, entry)),
            parent: device.parent_device_id ? deviceOut(ctx, ctx.state.devices.find(entry => entry.id === device.parent_device_id)) : null });
    });
    on('PATCH', '/api/v2/devices/:id', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const device = ctx.state.devices.find(entry => entry.id === p.id);
        if (!device) return fail(404, 'not_found');
        updateDevice(ctx, device, ctx.body || {});
        return ok({ success: true, id: device.id, inventory_number: device.inventory_number, device: deviceOut(ctx, device) });
    });
    on('GET', '/api/v2/devices/:id/history', (ctx, p) => staffOnly(ctx) || ok({ entries: ctx.state.deviceHistory.filter(entry => entry.device_id === p.id).concat([
        { id: `h-${p.id}`, action: 'device.created', actor_username: 'admin', created_at: (ctx.state.devices.find(d => d.id === p.id) || {}).created_at, detail: {} }]) }));
    on('GET', '/api/v2/devices/:id/tickets', (ctx, p) => staffOnly(ctx) || ok({ tickets: ctx.state.tickets.filter(ticket => ticket.devices.includes(p.id))
        .map(ticket => ({ id: ticket.id, ticket_number: ticket.ticket_number, title: ticket.title, status: ticket.status, created_at: ticket.created_at })) }));
    on('GET', '/api/v2/devices/:id/files', (ctx, p) => staffOnly(ctx) || ok({ files: ctx.state.devices[0].id === p.id
        ? [{ id: 'f1', kind: 'invoice', filename: 'Rechnung-Notebooks.pdf', mime_type: 'application/pdf', size_bytes: 182000, uploaded_by_username: 'admin', created_at: ctx.state.devices[0].created_at }] : [] }));
    on('GET', '/api/v2/devices/:id/maintenance', (ctx, p) => staffOnly(ctx) || ok({ plans: ctx.state.maintenancePlans.filter(plan => plan.device_id === p.id),
        records: ctx.state.maintenanceRecords.filter(record => record.device_id === p.id) }));

    // --- Stammdaten, Etiketten, Inventur, Wartung, Vertraege ---
    on('GET', '/api/v2/asset-categories', ctx => guard(ctx) || ok({ categories: ctx.state.assetCategories.map(category => ({ ...category,
        device_count: live(ctx).filter(device => device.category_id === category.id).length })) }));
    on('GET', '/api/v2/org-units', ctx => guard(ctx) || ok({ org_units: [
        { id: 'o-co', name: 'Musterfirma GmbH', parent_id: null, kind: 'company', cost_center: null, archived: false },
        { id: 'o-it', name: 'IT', parent_id: 'o-co', kind: 'department', cost_center: '4100', archived: false },
        { id: 'o-fin', name: 'Buchhaltung', parent_id: 'o-co', kind: 'department', cost_center: '4200', archived: false },
        { id: 'o-sales', name: 'Vertrieb', parent_id: 'o-co', kind: 'department', cost_center: '4300', archived: false }] }));
    on('GET', '/api/v2/assets/activity', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const entries = ctx.state.deviceHistory.slice(0, 30).map(entry => {
            const device = ctx.state.devices.find(item => item.id === entry.device_id) || {};
            return { id: entry.id, actor: entry.actor_username, action: entry.action, target_type: 'device', target_id: entry.device_id,
                target_label: `${device.inventory_number} · ${device.name}`, detail: entry.detail, created_at: entry.created_at };
        });
        return ok({ entries, more: false });
    });
    on('GET', '/api/v2/label-templates', ctx => staffOnly(ctx) || ok({ templates: [ctx.state.labelTemplate] }));
    on('GET', '/api/v2/label-templates/:id/versions', ctx => staffOnly(ctx) || ok({ versions: [{ version: 1, created_by_username: 'admin', created_at: ctx.state.labelTemplate.updated_at }] }));
    on('POST', '/api/v2/labels/qr', ctx => {
        // Platzhalter-Muster (kein echter QR-Code): reicht fuer die Vorschau in der Demo.
        const n = 25;
        const pattern = () => {
            let bits = '';
            for (let i = 0; i < n * n; i += 1) {
                const r = Math.floor(i / n); const c = i % n;
                const finder = (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
                const on = finder
                    ? (r % 6 === 0 || c % 6 === 0 || (r > 1 && r < 5 && ((c > 1 && c < 5) || (c > n - 6 && c < n - 2)))) || (r > n - 6 && r < n - 2 && c > 1 && c < 5)
                    : !((r * 7 + c * 13 + r * c) % 3);
                bits += on ? '1' : '0';
            }
            return { size: n, bits };
        };
        return ok({ codes: (ctx.body.texts || []).map(pattern) });
    });
    on('GET', '/api/v2/labels/print-jobs', ctx => staffOnly(ctx) || ok({ jobs: [{ id: 'j1', template_id: 'lt-1', template_name: 'Inventaretikett 60×30', template_version: 1,
        target_type: 'device', item_count: 12, output: 'print', printed_by_username: 'agent', created_at: iso(ctx.now - 5 * 86400000) }] }));
    on('GET', '/api/v2/inventory-audits', ctx => staffOnly(ctx) || ok({ audits: [ctx.state.inventoryAudit] }));
    on('GET', '/api/v2/inventory-audits/:id', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const items = ctx.state.devices.filter(device => device.location_id && descendants(ctx, 'f-1').has(device.location_id)).map((device, index) => ({
            id: `i-${device.id}`, device_id: device.id, scanned_code: null, expected: true, expected_location_id: device.location_id,
            found_at: index % 3 ? iso(ctx.now - 2 * 3600000) : null, found_by_username: index % 3 ? 'agent' : null, found_location_id: index % 3 ? device.location_id : null,
            asset_condition: null, note: null, inventory_number: device.inventory_number, name: device.name, status: device.status, current_location_id: device.location_id }));
        return ok({ audit: { ...ctx.state.inventoryAudit, expected: items.length, found: items.filter(item => item.found_at).length, missing: items.filter(item => !item.found_at).length }, items });
    });
    on('GET', '/api/v2/maintenance/due', ctx => staffOnly(ctx) || ok({ plans: ctx.state.maintenancePlans, today: iso(ctx.now).slice(0, 10) }));
    on('GET', '/api/v2/maintenance/records', ctx => staffOnly(ctx) || ok({ records: ctx.state.maintenanceRecords }));
    on('GET', '/api/v2/contracts', ctx => staffOnly(ctx) || ok({ contracts: ctx.state.contracts }));
    on('GET', '/api/v2/contracts/:id', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const contract = ctx.state.contracts.find(entry => entry.id === p.id);
        if (!contract) return fail(404, 'not_found');
        return ok({ contract: { ...contract, notes: 'Rückgabe in Originalverpackung.' }, devices: live(ctx).filter(device => device.category_id === 'ac-nb').slice(0, contract.device_count).map(d => deviceOut(ctx, d)) });
    });

    // --- Gebaeudeplan ---
    const num = value => (value === null || value === undefined ? null : Number(value));
    function areaOf(ctx, locationId, planId) {
        let current = ctx.state.locations.find(entry => entry.id === locationId);
        while (current && current.parent_id !== planId) {
            if (current.id === planId) return null;
            current = ctx.state.locations.find(entry => entry.id === current.parent_id);
        }
        return current ? current.id : null;
    }
    on('GET', '/api/v2/floor-plans/:id', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const location = ctx.state.locations.find(entry => entry.id === p.id);
        if (!location) return fail(404, 'not_found');
        const subtree = descendants(ctx, p.id);
        return ok({
            location: { id: location.id, name: location.name, kind: location.kind, parent_id: location.parent_id },
            plan: location.plan_width === null ? null : { width: location.plan_width, height: location.plan_height, image: location.plan_image },
            areas: ctx.state.locations.filter(entry => entry.parent_id === p.id && !entry.archived).sort((a, b) => a.name.localeCompare(b.name, 'de')).map(area => ({
                id: area.id, name: area.name, kind: area.kind, code: area.code, has_plan: area.plan_width !== null,
                rect: area.plan_x === null || area.plan_w === null ? null : { x: num(area.plan_x), y: num(area.plan_y), w: num(area.plan_w), h: num(area.plan_h) } })),
            devices: live(ctx).filter(device => device.location_id && subtree.has(device.location_id)).map(device => ({
                id: device.id, inventory_number: device.inventory_number, name: device.name, category_id: device.category_id,
                icon: (ctx.state.assetCategories.find(category => category.id === device.category_id) || {}).icon || 'box', status: device.status, asset_condition: device.asset_condition,
                assigned_user_id: device.assigned_user_id, location_id: device.location_id, location_detail: device.location_detail,
                area_id: areaOf(ctx, device.location_id, p.id), plan_x: num(device.plan_x), plan_y: num(device.plan_y) })),
            members: ctx.state.users.flatMap(user => user.location_ids.filter(id => subtree.has(id)).map(id => ({ user_id: user.id, location_id: id, area_id: areaOf(ctx, id, p.id) }))),
            can: { edit: can(me(ctx)).edit, settings: can(me(ctx)).settings }
        });
    });
    on('PUT', '/api/v2/floor-plans/:id', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const location = ctx.state.locations.find(entry => entry.id === p.id);
        if (!location) return fail(404, 'not_found');
        location.plan_width = Math.round(Number(ctx.body.width) || 1200);
        location.plan_height = Math.round(Number(ctx.body.height) || 800);
        return ok({ success: true });
    });
    on('DELETE', '/api/v2/floor-plans/:id', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const location = ctx.state.locations.find(entry => entry.id === p.id);
        if (!location) return fail(404, 'not_found');
        Object.assign(location, { plan_width: null, plan_height: null, plan_image: null });
        ctx.state.locations.filter(entry => entry.parent_id === p.id).forEach(area => Object.assign(area, { plan_x: null, plan_y: null, plan_w: null, plan_h: null }));
        return ok();
    });
    on('PUT', '/api/v2/floor-plans/:id/areas/:areaId', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const plan = ctx.state.locations.find(entry => entry.id === p.id);
        const area = ctx.state.locations.find(entry => entry.id === p.areaId && entry.parent_id === p.id);
        if (!plan || !area) return fail(404, 'not_found');
        if (ctx.body.remove) Object.assign(area, { plan_x: null, plan_y: null, plan_w: null, plan_h: null });
        else {
            const w = Math.min(Math.max(Number(ctx.body.w) || 100, 20), plan.plan_width);
            const h = Math.min(Math.max(Number(ctx.body.h) || 100, 20), plan.plan_height);
            Object.assign(area, { plan_w: w, plan_h: h, plan_x: Math.min(Math.max(Number(ctx.body.x) || 0, 0), plan.plan_width - w),
                plan_y: Math.min(Math.max(Number(ctx.body.y) || 0, 0), plan.plan_height - h) });
        }
        return ok({ success: true, rect: area.plan_w === null ? null : { x: area.plan_x, y: area.plan_y, w: area.plan_w, h: area.plan_h } });
    });
    on('PUT', '/api/v2/floor-plans/:id/image', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const location = ctx.state.locations.find(entry => entry.id === p.id);
        if (!location) return fail(404, 'not_found');
        const data = String(ctx.body.data || '');
        const head = atob(data.slice(0, 24));
        const mime = head.startsWith('\x89PNG') ? 'image/png' : head.startsWith('\xff\xd8\xff') ? 'image/jpeg' : head.slice(8, 12) === 'WEBP' ? 'image/webp' : null;
        if (!mime) return fail(415, 'invalid_image');
        if (data.length > 5600000) return fail(413, 'too_large');
        ctx.state.planImages[p.id] = { mime, data };
        location.plan_image = ctx.now;
        if (location.plan_width === null) {
            const ratio = Number(ctx.body.width) > 0 && Number(ctx.body.height) > 0 ? Number(ctx.body.height) / Number(ctx.body.width) : 2 / 3;
            location.plan_width = 1200; location.plan_height = Math.round(1200 * ratio);
        }
        return ok({ success: true, image: ctx.now });
    });
    on('DELETE', '/api/v2/floor-plans/:id/image', (ctx, p) => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const location = ctx.state.locations.find(entry => entry.id === p.id);
        if (location) location.plan_image = null;
        delete ctx.state.planImages[p.id];
        return ok();
    });
    on('GET', '/api/v2/floor-plans/:id/image', (ctx, p) => {
        const uploaded = ctx.state.planImages[p.id];
        if (uploaded && uploaded.data) {
            const bytes = Uint8Array.from(atob(uploaded.data), char => char.charCodeAt(0));
            return { raw: new Response(bytes, { headers: { 'content-type': uploaded.mime } }) };
        }
        return { raw: new Response(floorSvg(ctx, p.id), { headers: { 'content-type': 'image/svg+xml' } }) };
    });
    // Ein gezeichneter Grundriss fuer die Demo: Aussenwand, Fenster, Raeume mit Tuer und ein Flur.
    function floorSvg(ctx, id) {
        const plan = ctx.state.locations.find(entry => entry.id === id) || { plan_width: 1200, plan_height: 800 };
        const W = plan.plan_width || 1200; const Hh = plan.plan_height || 800;
        const rooms = ctx.state.locations.filter(entry => entry.parent_id === id && entry.plan_w !== null);
        const windows = [];
        for (let x = 80; x < W - 80; x += 120) windows.push(`<line x1="${x}" y1="12" x2="${x + 60}" y2="12" class="win"/><line x1="${x}" y1="${Hh - 12}" x2="${x + 60}" y2="${Hh - 12}" class="win"/>`);
        const doors = rooms.map(room => {
            const bottom = room.plan_y + room.plan_h < Hh / 2 + 40;
            const dx = room.plan_x + room.plan_w / 2 - 22;
            const dy = bottom ? room.plan_y + room.plan_h : room.plan_y;
            return `<line x1="${dx}" y1="${dy}" x2="${dx + 44}" y2="${dy}" class="door"/><path d="M${dx} ${dy} A44 44 0 0 ${bottom ? 0 : 1} ${dx + 44} ${dy + (bottom ? 44 : -44)}" class="swing"/>`;
        }).join('');
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${Hh}" width="${W}" height="${Hh}">
<style>.wall{fill:none;stroke:#4b5563;stroke-width:10}.inner{fill:#f8fafc;stroke:#6b7280;stroke-width:6}.win{stroke:#93c5fd;stroke-width:8}.door{stroke:#f8fafc;stroke-width:9}.swing{fill:none;stroke:#9ca3af;stroke-width:2;stroke-dasharray:4 4}.hall{fill:#eef2f7}.stairs line{stroke:#9ca3af;stroke-width:2}</style>
<rect width="${W}" height="${Hh}" fill="#e5e7eb"/><rect x="10" y="10" width="${W - 20}" height="${Hh - 20}" class="hall"/>
${rooms.map(room => `<rect x="${room.plan_x}" y="${room.plan_y}" width="${room.plan_w}" height="${room.plan_h}" class="inner"/>`).join('')}
<g class="stairs">${Array.from({ length: 9 }, (_, i) => `<line x1="${W - 150}" y1="${Hh - 300 + i * 30}" x2="${W - 40}" y2="${Hh - 300 + i * 30}"/>`).join('')}</g>
${doors}<rect x="10" y="10" width="${W - 20}" height="${Hh - 20}" class="wall"/>${windows.join('')}</svg>`;
    }

    // --- Webhooks und Monitoring ---
    const monitoringDisplay = ctx => ({ background: 'portal', imageUploadId: null, refreshSeconds: 60, ...(ctx.state.monitoringDisplay || {}) });
    const stepUp = ctx => (ctx.body && ctx.body.password === 'demo' ? null : fail(403, 'wrong_password'));
    const hookOut = hook => hook;
    on('GET', '/api/v2/webhooks', ctx => guard(ctx, 'super') || ok({ webhooks: ctx.state.webhooks.map(hookOut), deliveries: ctx.state.deliveries.slice(0, 40),
        monitoring: { public_enabled: !!ctx.state.monitoringShare, display: monitoringDisplay(ctx) } }));
    const hostHint = url => { try { const parsed = new URL(url); return `${parsed.host}/…/••••`; } catch { return '–'; } };
    on('POST', '/api/v2/webhooks', ctx => {
        const denied = guard(ctx, 'super') || stepUp(ctx);
        if (denied) return denied;
        const input = ctx.body.webhook || {};
        if (!/^https:\/\//.test(input.url || '') && !(input.allow_internal && /^http:\/\//.test(input.url || ''))) return fail(400, 'invalid_url');
        if (input.kind === 'discord' && !/^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\//.test(input.url)) return fail(400, 'invalid_discord_url');
        const hook = { id: newId(), name: input.name, kind: input.kind, url_hint: hostHint(input.url), events: input.events || [], min_priority: input.min_priority || null,
            include_details: !!input.include_details, allow_internal: !!input.allow_internal, daily_hour: input.daily_hour ?? null, language: input.language || 'de',
            active: input.active !== false, has_secret: input.kind === 'generic', last_sent_at: null, last_status: null, last_error: null, failures: 0,
            created_by_username: me(ctx).username, created_at: iso(ctx.now) };
        ctx.state.webhooks.push(hook);
        const secret = input.kind === 'generic' ? (input.secret || Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('')) : null;
        return ok({ webhook: hook, ...(secret && !input.secret ? { secret } : {}) }, 201);
    });
    on('PATCH', '/api/v2/webhooks/:id', (ctx, p) => {
        const denied = guard(ctx, 'super');
        if (denied) return denied;
        const hook = ctx.state.webhooks.find(entry => entry.id === p.id);
        if (!hook) return fail(404, 'not_found');
        const input = ctx.body.webhook || {};
        if ((input.url || input.secret || (input.kind && input.kind !== hook.kind) || (input.include_details && !hook.include_details)) && stepUp(ctx)) return stepUp(ctx);
        ['name', 'kind', 'events', 'min_priority', 'include_details', 'allow_internal', 'daily_hour', 'language', 'active'].forEach(key => { if (input[key] !== undefined) hook[key] = input[key]; });
        if (input.url) hook.url_hint = hostHint(input.url);
        if (input.active) { hook.failures = 0; hook.last_error = null; }
        return ok({ webhook: hook });
    });
    on('DELETE', '/api/v2/webhooks/:id', (ctx, p) => {
        const denied = guard(ctx, 'super');
        if (denied) return denied;
        ctx.state.webhooks = ctx.state.webhooks.filter(entry => entry.id !== p.id);
        ctx.state.deliveries = ctx.state.deliveries.filter(entry => entry.webhook_id !== p.id);
        return ok();
    });
    on('POST', '/api/v2/webhooks/:id/test', (ctx, p) => {
        const denied = guard(ctx, 'super');
        if (denied) return denied;
        const hook = ctx.state.webhooks.find(entry => entry.id === p.id);
        if (!hook) return fail(404, 'not_found');
        const delivery = { id: newId(), webhook_id: hook.id, event: 'webhook.test', attempts: 1, delivered_at: iso(ctx.now), failed_at: null, status_code: 204, error: null, created_at: iso(ctx.now) };
        ctx.state.deliveries.unshift(delivery);
        hook.last_sent_at = iso(ctx.now);
        hook.last_error = null;
        return ok({ ok: true, status: 204, demo: true });
    });
    on('POST', '/api/v2/webhook-deliveries/:id/retry', (ctx, p) => {
        const denied = guard(ctx, 'super');
        if (denied) return denied;
        const delivery = ctx.state.deliveries.find(entry => entry.id === p.id);
        if (!delivery) return fail(404, 'not_found');
        Object.assign(delivery, { failed_at: null, delivered_at: iso(ctx.now), attempts: delivery.attempts + 1, error: null, status_code: 200 });
        return ok();
    });

    function snapshot(ctx, personal, includeSystem) {
        const tickets = ctx.state.tickets.filter(ticket => !ticket.archived_at);
        const open = tickets.filter(ticket => ticket.status !== 'Geschlossen');
        const today = new Date(ctx.now); today.setHours(0, 0, 0, 0);
        const ageOf = ticket => (ctx.now - new Date(ticket.created_at).getTime()) / 1000;
        const count = (list, keyOf, order) => {
            const map = new Map();
            list.forEach(item => { const key = keyOf(item); map.set(key, (map.get(key) || 0) + 1); });
            const rows = [...map].map(([key, value]) => ({ key, count: value }));
            return order ? order.filter(key => map.has(key)).map(key => ({ key, count: map.get(key) })) : rows.sort((a, b) => b.count - a.count);
        };
        const daily = Array.from({ length: 14 }, (_, index) => {
            const start = today.getTime() - (13 - index) * 86400000;
            const inDay = value => value && new Date(value).getTime() >= start && new Date(value).getTime() < start + 86400000;
            return { day: iso(start + 12 * 3600000).slice(0, 10), created: tickets.filter(ticket => inDay(ticket.created_at)).length, closed: tickets.filter(ticket => inDay(ticket.closed_at)).length };
        });
        const ratings = ctx.state.feedback.map(entry => entry.rating);
        return {
            generatedAt: iso(ctx.now),
            tickets: {
                open: open.length, unassigned: open.filter(ticket => !ticket.assigned_to_user_id).length, waiting: open.filter(ticket => ticket.status.startsWith('Warten')).length,
                overdue: open.filter(ticket => new Date(ticket.custom_due_at || ticket.sla_due_at).getTime() < ctx.now && !ticket.status.startsWith('Warten')).length,
                createdToday: tickets.filter(ticket => new Date(ticket.created_at) >= today).length, closedToday: tickets.filter(ticket => ticket.closed_at && new Date(ticket.closed_at) >= today).length,
                oldestOpenSeconds: open.length ? Math.max(...open.map(ageOf)) : null,
                age: { day: open.filter(t => ageOf(t) < 86400).length, week: open.filter(t => ageOf(t) >= 86400 && ageOf(t) < 7 * 86400).length,
                    month: open.filter(t => ageOf(t) >= 7 * 86400 && ageOf(t) < 30 * 86400).length, older: open.filter(t => ageOf(t) >= 30 * 86400).length },
                byStatus: count(open, ticket => ticket.status, ['Neu', 'In Bearbeitung', 'Warten auf Benutzer', 'Warten auf Dritte', 'Warten auf Genehmigung']),
                byPriority: count(open, ticket => ticket.priority, ['Kritisch', 'Hoch', 'Normal', 'Niedrig']),
                byCategory: count(open, ticket => ticket.category), byGroup: count(open, ticket => (ctx.state.groups.find(group => group.id === ticket.assigned_group_id) || {}).name || null),
                last30: reportSummary(ctx, ctx.now - 30 * 86400000, ctx.now), daily
            },
            staff: personal ? count(open.filter(ticket => ticket.assigned_to_username), ticket => (ctx.state.users.find(user => user.id === ticket.assigned_to_user_id) || {}).name) : null,
            devices: { maintenance: live(ctx).filter(device => device.status === 'maintenance').length, defective: live(ctx).filter(device => device.asset_condition === 'defective').length,
                maintenanceOverdue: ctx.state.maintenancePlans.filter(plan => new Date(plan.next_due) < ctx.now).length },
            satisfaction: { average: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null, count: ratings.length },
            system: includeSystem ? { uptimeSeconds: Math.round((ctx.now - ctx.state.startedAt) / 1000) + 9 * 86400, mailQueued: 0, mailFailed: 0, jobFailures24h: 0,
                webhooksActive: ctx.state.webhooks.filter(hook => hook.active).length, webhooksFailing: ctx.state.webhooks.filter(hook => hook.last_error).length } : null
        };
    }
    on('GET', '/api/v2/monitoring', ctx => {
        const denied = staffOnly(ctx);
        if (denied) return denied;
        const user = me(ctx);
        if (user.role !== 'superadmin' && !user.permissions.reports) return fail(403, 'forbidden');
        return ok({ mode: 'staff', portal: ctx.state.settings.portalName, display: monitoringDisplay(ctx), snapshot: snapshot(ctx, true, user.role === 'superadmin') });
    });
    on('GET', '/api/v2/monitoring/public', ctx => {
        if (!ctx.state.monitoringShare || ctx.headers.get('x-monitoring-key') !== ctx.state.monitoringShare) return fail(401, 'invalid_key');
        return ok({ mode: 'public', portal: ctx.state.settings.portalName, display: monitoringDisplay(ctx), snapshot: snapshot(ctx, false, false) });
    });
    on('PUT', '/api/v2/monitoring/display', ctx => {
        const denied = guard(ctx, 'super');
        if (denied) return denied;
        ctx.state.monitoringDisplay = { background: ctx.body.background, imageUploadId: null, refreshSeconds: ctx.body.refreshSeconds || monitoringDisplay(ctx).refreshSeconds };
        return ok({ display: monitoringDisplay(ctx) });
    });
    on('PUT', '/api/v2/monitoring/share', ctx => {
        const denied = guard(ctx, 'super') || stepUp(ctx);
        if (denied) return denied;
        ctx.state.monitoringShare = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
        return ok({ token: ctx.state.monitoringShare });
    });
    on('DELETE', '/api/v2/monitoring/share', ctx => {
        const denied = guard(ctx, 'super');
        if (denied) return denied;
        ctx.state.monitoringShare = false;
        return ok();
    });
    void emit;
})();
