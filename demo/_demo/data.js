/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Testdaten der Demo: eine erfundene Firma mit Personen, Tickets, Wissensdatenbank, Geraeten, Gebaeudeplaenen und
// Webhooks. Alle Zeiten werden relativ zum Start der Demo berechnet, damit die Daten immer aktuell wirken.
/* exported DemoData */
const DemoData = (() => {
    const VERSION = 7;
    const H = 3600 * 1000;

    function seed(now) {
        const iso = ms => new Date(ms).toISOString();
        const ago = hours => iso(now - hours * H);
        const ahead = hours => iso(now + hours * H);
        const day = offset => new Date(now + offset * 24 * H).toISOString().slice(0, 10);
        let counter = 0;
        const uid = prefix => `${prefix}${String(++counter).padStart(4, '0')}-0000-4000-8000-${String(counter).padStart(12, '0')}`;

        // --- Personen und Gruppen ---
        const groups = [
            { id: 'g-it', name: 'IT-Support', is_default: true, parent_id: null },
            { id: 'g-net', name: 'Netzwerk & Telefonie', is_default: false, parent_id: 'g-it' },
            { id: 'g-app', name: 'Anwendungen', is_default: false, parent_id: 'g-it' },
            { id: 'g-fac', name: 'Haustechnik', is_default: false, parent_id: null }
        ];
        const allRights = { canManageRequests: true, canManageUsers: true, canManage2FA: true, canViewLogs: true, textBlocks: true, reports: true, recurring: true,
            categoryFaq: true, approvals: true, settingsSla: true, settingsApprovals: true, devices: true, devicesLifecycle: true, deviceLabels: true, deviceAudits: true,
            deviceMaintenance: true, deviceContracts: true, settingsDevices: true, announcements: true, satisfactionReports: true, settingsGeneral: true,
            settingsTicketForm: true, settingsCategories: true, settingsCompany: true, settingsTicketNumbers: true, settingsNotifications: true, kb: 'edit' };
        const agentRights = { canManageRequests: true, canViewLogs: true, textBlocks: true, reports: true, recurring: true, categoryFaq: true, approvals: true,
            devices: true, devicesLifecycle: true, deviceLabels: true, deviceAudits: true, deviceMaintenance: true, deviceContracts: false, settingsDevices: true,
            announcements: true, satisfactionReports: true, kb: 'edit' };
        const person = (id, username, name, role, extra) => ({
            id, username, name, email: `${username}@musterfirma.example`, role, group_ids: [], location_ids: [], avatar: null,
            department: '', phone: '', mobile: '', job_title: '', office_location: '', supervisor_user_id: null, account_archived: false,
            totp_enabled: false, permissions: {}, notif_prefs: {}, absence: null, profile: {}, ldap_login_enabled: false, ...extra
        });
        const users = [
            person('u-admin', 'admin', 'Sabine Keller', 'superadmin', { group_ids: ['g-it'], location_ids: ['r-215'], department: 'IT', job_title: 'Leitung IT',
                phone: '+49 30 23125-100', permissions: allRights }),
            person('u-agent', 'agent', 'Jonas Becker', 'admin', { group_ids: ['g-it', 'g-app'], location_ids: ['r-215'], department: 'IT', job_title: 'IT-Support',
                phone: '+49 30 23125-110', permissions: agentRights }),
            person('u-lea', 'lwagner', 'Lea Wagner', 'admin', { group_ids: ['g-net'], location_ids: ['r-215'], department: 'IT', job_title: 'Netzwerkadministration',
                phone: '+49 30 23125-120', permissions: agentRights }),
            person('u-kai', 'kfischer', 'Kai Fischer', 'admin', { group_ids: ['g-fac'], location_ids: ['r-k01'], department: 'Haustechnik', job_title: 'Haustechnik',
                phone: '+49 30 23125-130', permissions: { devices: true, kb: 'read' } }),
            person('u-user', 'user', 'Mia Hoffmann', 'user', { location_ids: ['r-101'], department: 'Buchhaltung', job_title: 'Sachbearbeitung Buchhaltung',
                phone: '+49 30 23125-210', office_location: 'Büro 1.01', supervisor_user_id: 'u-anna' }),
            person('u-tim', 'tschulz', 'Tim Schulz', 'user', { location_ids: ['r-102'], department: 'Vertrieb', job_title: 'Außendienst', phone: '+49 30 23125-220',
                mobile: '+49 30 23125-901', office_location: 'Büro 1.02' }),
            person('u-anna', 'akrause', 'Anna Krause', 'user', { location_ids: ['r-101'], department: 'Buchhaltung', job_title: 'Leitung Buchhaltung',
                phone: '+49 30 23125-200', office_location: 'Büro 1.01' }),
            person('u-paul', 'pneumann', 'Paul Neumann', 'user', { location_ids: ['r-214'], department: 'Personal', job_title: 'Personalreferent', phone: '+49 30 23125-230',
                office_location: 'Büro 2.14' }),
            person('u-eva', 'ebraun', 'Eva Braun', 'user', { location_ids: ['r-102'], department: 'Vertrieb', job_title: 'Innendienst', phone: '+49 30 23125-240',
                office_location: 'Büro 1.02' }),
            person('u-ole', 'ozimmer', 'Ole Zimmermann', 'user', { location_ids: ['r-214'], department: 'Personal', job_title: 'Auszubildender', phone: '+49 30 23125-250',
                office_location: 'Büro 2.14' })
        ];
        const userById = id => users.find(user => user.id === id);

        const categories = [
            { id: 'c-hw', name: 'Hardware', auto_assign_group_id: 'g-it', custom_fields: [{ id: 'f-inv', label: 'Inventarnummer', type: 'text', required: false }],
                show_in_portal: true, faq: { intro: 'Bitte zuerst prüfen:', items: [{ question: 'Gerät startet nicht?', answer: 'Netzteil und Steckdosenleiste prüfen, dann 10 Sekunden die Ein-Taste halten.' }] },
                locked: false, archived: false },
            { id: 'c-sw', name: 'Software', auto_assign_group_id: 'g-app', custom_fields: [], show_in_portal: true, faq: { intro: '', items: [] }, locked: false, archived: false },
            { id: 'c-net', name: 'Netzwerk & Telefon', auto_assign_group_id: 'g-net', custom_fields: [], show_in_portal: true, faq: { intro: '', items: [] }, locked: false, archived: false },
            { id: 'c-acc', name: 'Zugang & Konten', auto_assign_group_id: 'g-it', custom_fields: [], show_in_portal: true, faq: { intro: '', items: [] }, locked: false, archived: false },
            { id: 'c-prt', name: 'Drucker', auto_assign_group_id: 'g-it', custom_fields: [], show_in_portal: true, faq: { intro: '', items: [] }, locked: false, archived: false },
            { id: 'c-fac', name: 'Gebäude & Räume', auto_assign_group_id: 'g-fac', custom_fields: [], show_in_portal: true, faq: { intro: '', items: [] }, locked: false, archived: false }
        ];

        // --- Standorte mit Gebaeudeplaenen (Plan-Einheiten 1200 x 800) ---
        const loc = (id, name, parent_id, kind, code, extra) => ({ id, name, parent_id, kind, code, archived: false, plan_width: null, plan_height: null,
            plan_x: null, plan_y: null, plan_w: null, plan_h: null, plan_image: null, ...extra });
        const locations = [
            loc('l-hq', 'Hauptsitz Musterstadt', null, 'site', 'HQ'),
            loc('l-a', 'Gebäude A', 'l-hq', 'building', 'A'),
            loc('f-1', '1. Obergeschoss', 'l-a', 'floor', 'A1', { plan_width: 1200, plan_height: 800, plan_image: now }),
            loc('f-2', '2. Obergeschoss', 'l-a', 'floor', 'A2', { plan_width: 1200, plan_height: 800 }),
            loc('r-101', 'Büro 1.01 Buchhaltung', 'f-1', 'room', 'A-1.01', { plan_x: 40, plan_y: 40, plan_w: 340, plan_h: 300 }),
            loc('r-102', 'Büro 1.02 Vertrieb', 'f-1', 'room', 'A-1.02', { plan_x: 400, plan_y: 40, plan_w: 380, plan_h: 300 }),
            loc('r-105', 'Besprechung 1.05', 'f-1', 'room', 'A-1.05', { plan_x: 800, plan_y: 40, plan_w: 360, plan_h: 300 }),
            loc('r-110', 'Serverraum 1.10', 'f-1', 'room', 'A-1.10', { plan_x: 40, plan_y: 460, plan_w: 260, plan_h: 300 }),
            loc('r-111', 'Druckerraum 1.11', 'f-1', 'room', 'A-1.11', { plan_x: 320, plan_y: 460, plan_w: 200, plan_h: 300 }),
            loc('r-112', 'Teeküche 1.12', 'f-1', 'room', 'A-1.12', { plan_x: 540, plan_y: 460, plan_w: 240, plan_h: 300 }),
            loc('r-214', 'Büro 2.14 Personal', 'f-2', 'room', 'A-2.14', { plan_x: 60, plan_y: 60, plan_w: 480, plan_h: 320 }),
            loc('r-215', 'Büro 2.15 IT', 'f-2', 'room', 'A-2.15', { plan_x: 580, plan_y: 60, plan_w: 560, plan_h: 320 }),
            loc('r-k01', 'Lager Keller', 'l-a', 'storage', 'A-K01'),
            loc('s-k01', 'Regal K01-3', 'r-k01', 'shelf', 'K01-3')
        ];

        // --- Geraete ---
        const statuses = [['ordered', 'info', 0, 0], ['received', 'info', 0, 0], ['in_stock', 'neutral', 0, 0], ['in_use', 'ok', 1, 0], ['loaned', 'ok', 1, 0],
            ['maintenance', 'warn', 1, 0], ['returned', 'neutral', 0, 0], ['retired', 'bad', 0, 1], ['disposed', 'bad', 0, 1], ['lost', 'bad', 0, 1]]
            .map(([key, tone, assignable, locked]) => ({ key, tone, assignable: !!assignable, locked: !!locked }));
        const deviceConfig = { inventoryPrefix: 'IT-', numberPadding: 5, showToUsers: true, sharedDefectReports: true, warrantyWarningDays: 60, currency: 'EUR',
            defectCategory: 'Hardware', statuses, transitions: { retired: ['disposed'] } };
        const assetCategories = [
            { id: 'ac-nb', name: 'Notebook', icon: 'laptop', inventory_prefix: 'NB-', fields: [
                { key: 'ram_gb', label: 'Arbeitsspeicher (GB)', type: 'number', required: true },
                { key: 'os', label: 'Betriebssystem', type: 'select', options: ['Windows 11', 'Ubuntu 24.04', 'macOS'] }] },
            { id: 'ac-mon', name: 'Monitor', icon: 'monitor', inventory_prefix: 'MO-', fields: [{ key: 'size', label: 'Diagonale (Zoll)', type: 'number' }] },
            { id: 'ac-dock', name: 'Dockingstation', icon: 'plug-zap', inventory_prefix: 'DS-', fields: [] },
            { id: 'ac-prt', name: 'Drucker', icon: 'printer', inventory_prefix: 'DR-', fields: [{ key: 'ip', label: 'IP-Adresse', type: 'text' }] },
            { id: 'ac-tel', name: 'Telefon', icon: 'phone', inventory_prefix: 'TE-', fields: [{ key: 'ext', label: 'Durchwahl', type: 'text' }] },
            { id: 'ac-mob', name: 'Smartphone', icon: 'smartphone', inventory_prefix: 'SP-', fields: [] },
            { id: 'ac-net', name: 'Netzwerk', icon: 'network', inventory_prefix: 'NW-', fields: [] },
            { id: 'ac-srv', name: 'Server', icon: 'server', inventory_prefix: 'SV-', fields: [] },
            { id: 'ac-av', name: 'Medientechnik', icon: 'projector', inventory_prefix: 'MT-', fields: [] }
        ].map((category, index) => ({ label_template_id: null, sort_order: index, archived: false, ...category }));
        const devices = [];
        const nextNumber = {};
        const device = (cat, name, man, model, status, locId, userId, x, y, extra = {}) => {
            const category = assetCategories.find(entry => entry.id === cat);
            nextNumber[cat] = (nextNumber[cat] || 0) + 1;
            const id = uid('d0');
            devices.push({
                id, inventory_number: `${category.inventory_prefix}${String(nextNumber[cat]).padStart(5, '0')}`, name, category_id: cat, manufacturer: man, model,
                serial_number: `SN${(counter * 7919).toString(36).toUpperCase()}`, status, asset_condition: extra.cond || 'good', location_id: locId,
                location_detail: extra.detail || null, assigned_user_id: userId, org_unit_id: 'o-it', cost_center: extra.cost || '4100', supplier: extra.supplier || 'Systemhaus Muster',
                purchase_date: extra.bought || day(-400), purchase_price: extra.price ?? 899, currency: 'EUR', warranty_until: extra.warranty || day(400),
                parent_device_id: extra.parent || null, custom: extra.custom || {}, archived_at: null, created_at: ago(9000), updated_at: ago(30),
                open_tickets: 0, plan_x: x, plan_y: y === null ? null : Math.round((0.28 + y * 0.62) * 1000) / 1000, notes: extra.notes || ''
            });
            return id;
        };
        const nbMia = device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 4', 'in_use', 'r-101', 'u-user', 0.25, 0.35, { detail: 'Platz 1', price: 1249, custom: { ram_gb: 32, os: 'Windows 11' } });
        device('ac-mon', 'Dell U2724D', 'Dell', 'U2724D', 'in_use', 'r-101', 'u-user', 0.25, 0.2, { detail: 'Platz 1', price: 389, parent: nbMia, custom: { size: 27 } });
        device('ac-dock', 'ThinkPad Universal Dock', 'Lenovo', '40AY', 'in_use', 'r-101', 'u-user', 0.12, 0.35, { detail: 'Platz 1', price: 219, parent: nbMia });
        device('ac-tel', 'Yealink T54W', 'Yealink', 'T54W', 'in_use', 'r-101', 'u-user', 0.38, 0.35, { detail: 'Platz 1', price: 189, custom: { ext: '210' } });
        device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 4', 'in_use', 'r-101', 'u-anna', 0.72, 0.35, { detail: 'Platz 2', price: 1249, custom: { ram_gb: 32, os: 'Windows 11' } });
        device('ac-mon', 'Dell U2724D', 'Dell', 'U2724D', 'maintenance', 'r-101', 'u-anna', 0.72, 0.2, { detail: 'Platz 2', price: 389, cond: 'defective',
            warranty: day(25), notes: 'Pixelfehler, Austausch über Garantie beantragt.' });
        device('ac-nb', 'MacBook Air 13', 'Apple', 'M3', 'in_use', 'r-102', 'u-tim', 0.2, 0.4, { detail: 'Platz 1', price: 1399, custom: { ram_gb: 16, os: 'macOS' } });
        device('ac-mob', 'iPhone 15', 'Apple', 'A3090', 'in_use', 'r-102', 'u-tim', 0.32, 0.55, { price: 849 });
        device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 3', 'in_use', 'r-102', 'u-eva', 0.62, 0.4, { detail: 'Platz 3', price: 1149, warranty: day(-20), custom: { ram_gb: 16, os: 'Windows 11' } });
        device('ac-mon', 'Dell P2422H', 'Dell', 'P2422H', 'in_use', 'r-102', 'u-eva', 0.62, 0.22, { detail: 'Platz 3', price: 229 });
        device('ac-prt', 'Multifunktionsdrucker 1. OG', 'Kyocera', 'TASKalfa 2554ci', 'in_use', 'r-111', null, 0.5, 0.45, { price: 3290, custom: { ip: '10.0.10.21' } });
        device('ac-av', 'Besprechungsbildschirm 65"', 'Samsung', 'QM65C', 'in_use', 'r-105', null, 0.5, 0.15, { price: 1690 });
        device('ac-av', 'Konferenzkamera', 'Logitech', 'Rally Bar', 'in_use', 'r-105', null, 0.5, 0.3, { price: 2890 });
        device('ac-net', 'Core-Switch', 'HPE Aruba', '6300M 48G', 'in_use', 'r-110', null, 0.3, 0.25, { price: 5400, cost: '4110' });
        device('ac-net', 'Firewall', 'Sophos', 'XGS 2300', 'in_use', 'r-110', null, 0.7, 0.25, { price: 3890, cost: '4110', warranty: day(40) });
        device('ac-srv', 'Virtualisierungshost 1', 'Dell', 'PowerEdge R660', 'in_use', 'r-110', null, 0.3, 0.6, { price: 8900, cost: '4110' });
        device('ac-srv', 'Sicherungsserver', 'Synology', 'RS2423+', 'in_use', 'r-110', null, 0.7, 0.6, { price: 2650, cost: '4110' });
        device('ac-net', 'Access Point Flur 1', 'HPE Aruba', 'AP-535', 'in_use', 'f-1', null, 0.55, 0.52, { price: 690 });
        device('ac-nb', 'ThinkPad X1 Carbon', 'Lenovo', 'X1 Gen 11', 'in_use', 'r-214', 'u-paul', 0.25, 0.4, { detail: 'Platz 1', price: 1890, custom: { ram_gb: 32, os: 'Windows 11' } });
        device('ac-nb', 'ThinkPad E14', 'Lenovo', 'E14 Gen 5', 'loaned', 'r-214', 'u-ole', 0.7, 0.4, { detail: 'Ausbildungsplatz', price: 849, custom: { ram_gb: 16, os: 'Windows 11' } });
        device('ac-nb', 'ThinkPad P16s', 'Lenovo', 'P16s Gen 2', 'in_use', 'r-215', 'u-admin', 0.15, 0.4, { price: 1790, custom: { ram_gb: 64, os: 'Ubuntu 24.04' } });
        device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 4', 'in_use', 'r-215', 'u-agent', 0.45, 0.4, { price: 1249, custom: { ram_gb: 32, os: 'Windows 11' } });
        device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 4', 'in_use', 'r-215', 'u-lea', 0.75, 0.4, { price: 1249, custom: { ram_gb: 32, os: 'Ubuntu 24.04' } });
        device('ac-prt', 'Etikettendrucker', 'Brother', 'QL-820NWB', 'in_use', 'r-215', null, 0.9, 0.8, { price: 199 });
        device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 4', 'in_stock', 'r-k01', null, null, null, { price: 1249, cond: 'new', detail: 'Regal K01-3', custom: { ram_gb: 16, os: 'Windows 11' } });
        device('ac-nb', 'ThinkPad T14', 'Lenovo', 'T14 Gen 4', 'in_stock', 'r-k01', null, null, null, { price: 1249, cond: 'new', detail: 'Regal K01-3', custom: { ram_gb: 16, os: 'Windows 11' } });
        device('ac-mon', 'Dell U2724D', 'Dell', 'U2724D', 'in_stock', 'r-k01', null, null, null, { price: 389, cond: 'new' });
        device('ac-nb', 'ThinkPad T480', 'Lenovo', 'T480', 'retired', 'r-k01', null, null, null, { price: 1090, cond: 'poor', bought: day(-2200), warranty: day(-1100) });
        device('ac-mob', 'iPhone 15', 'Apple', 'A3090', 'ordered', null, null, null, null, { price: 849, cond: 'new' });

        devices.find(entry => entry.name === 'Access Point Flur 1').plan_y = 0.52;

        // --- Tickets ---
        const tickets = [];
        const messages = [];
        const notes = [];
        const todos = [];
        const timeEntries = [];
        const audit = [];
        let ticketNo = 1040;
        const slaHours = { Niedrig: 72, Normal: 48, Hoch: 24, Kritisch: 4 };
        const ticket = (t) => {
            const id = uid('t0');
            const created = now - t.age * H;
            const author = userById(t.author);
            const owner = t.owner ? userById(t.owner) : null;
            const closed = t.status === 'Geschlossen' ? created + (t.took || 20) * H : null;
            const row = {
                id, ticket_number: `T-${new Date(created).getFullYear()}-${String(++ticketNo).padStart(5, '0')}`, title: t.title, description: t.desc,
                priority: t.prio, status: t.status, category: t.cat, created_by_username: author.username, created_by_user_id: author.id, created_at: iso(created),
                assigned_to_username: owner ? owner.username : null, assigned_to_user_id: owner ? owner.id : null, assigned_group_id: t.group || 'g-it',
                archived_at: null, closed_at: closed ? iso(closed) : null, first_response_at: owner ? iso(created + (t.resp || 0.6) * H) : null,
                message_count: 0, note_count: 0, todo_count: 0, todo_done_count: 0, attachment_count: 0, last_message_role: null, type: t.incident ? 'incident' : 'ticket',
                incident_notice: t.incident || null, incident_id: null, custom_due_at: null, sla_due_at: iso(created + slaHours[t.prio] * H), filed_by_username: null,
                waiting_message: t.status.startsWith('Warten') ? (t.waiting || 'Bitte kurz Rückmeldung geben.') : null,
                waiting_since: t.status.startsWith('Warten') ? iso(now - 3 * H) : null, retention_hold: false, anonymized_at: null, custom_fields_json: null,
                impact: t.impact || 2, urgency: t.urgency || 2, location_id: t.loc || (author.location_ids[0] || null), approval_status: null, devices: t.devices || []
            };
            tickets.push(row);
            (t.chat || []).forEach(([who, hoursAfter, text]) => {
                const sender = userById(who);
                messages.push({ id: uid('m0'), ticket_id: id, sender_user_id: sender.id, sender_username: sender.username, sender_name: sender.name, sender_role: sender.role,
                    content: text, created_at: iso(created + hoursAfter * H), edited_at: null, attachments: [] });
                row.message_count += 1;
                row.last_message_role = sender.role === 'user' ? 'user' : 'admin';
            });
            (t.notes || []).forEach(([who, hoursAfter, type, text, stream]) => {
                const author2 = userById(who);
                notes.push({ id: uid('n0'), ticket_id: id, stream: stream || 'solution', note_type: type, author_user_id: author2.id, author_username: author2.username,
                    author_name: author2.name, content: text, created_at: iso(created + hoursAfter * H), edited_at: null, is_pinned: false, attachments: [] });
                row.note_count += 1;
            });
            (t.todos || []).forEach(([text, done, who]) => {
                const assignee = who ? userById(who) : null;
                todos.push({ id: uid('o0'), ticket_id: id, content: text, done, done_at: done ? iso(created + 2 * H) : null,
                    assignee_user_id: assignee ? assignee.id : null, assignee_username: assignee ? assignee.username : null, created_at: iso(created + H) });
                row.todo_count += 1;
                if (done) row.todo_done_count += 1;
            });
            (t.time || []).forEach(([who, minutes, text]) => {
                const worker = userById(who);
                const start = created + H;
                timeEntries.push({ id: uid('w0'), ticket_id: id, user_id: worker.id, username: worker.username, minutes, note: text, activity: text,
                    started_at: iso(start), ended_at: iso(start + minutes * 60000), created_at: iso(start + minutes * 60000) });
            });
            audit.push({ id: uid('a0'), ticket_id: id, action: 'created', field: null, old_value: null, new_value: null, actor_username: author.username, created_at: iso(created) });
            if (owner) audit.push({ id: uid('a0'), ticket_id: id, action: 'updated', field: 'assigned_to_username', old_value: null, new_value: owner.username,
                actor_username: owner.username, created_at: iso(created + 0.5 * H) });
            if (t.status !== 'Neu') audit.push({ id: uid('a0'), ticket_id: id, action: 'updated', field: 'status', old_value: 'Neu', new_value: t.status,
                actor_username: owner ? owner.username : 'admin', created_at: iso(created + 0.6 * H) });
            return row;
        };

        const vpn = ticket({ title: 'VPN-Verbindung bricht im Homeoffice ab', prio: 'Hoch', status: 'In Bearbeitung', cat: 'Netzwerk & Telefon', author: 'u-tim', owner: 'u-lea',
            group: 'g-net', age: 20, resp: 0.4, devices: [devices[6].id],
            desc: 'Seit dem Update gestern bricht die VPN-Verbindung etwa alle 10 Minuten ab. Danach muss ich mich neu anmelden. Im Büro funktioniert alles.\n\nGerät: MacBook Air, Netz: Glasfaser mit dem Router vom Anbieter.',
            chat: [['u-tim', 0.1, 'Kurze Ergänzung: Es passiert auch über den Hotspot vom Diensthandy.'],
                ['u-lea', 0.4, 'Danke, ich schaue mir die Protokolle der Firewall an. Können Sie mir sagen, wann der letzte Abbruch war?'],
                ['u-tim', 1.2, 'Heute um 9:42 Uhr.']],
            notes: [['u-lea', 1.5, 'Ursache', 'Firewall-Protokoll: DPD-Timeout nach Client-Update 7.2. Betrifft nur macOS-Clients.'],
                ['u-lea', 2.5, 'Maßnahme', 'DPD-Intervall testweise für die Gruppe „Außendienst“ von 30 auf 60 Sekunden erhöht.'],
                ['u-agent', 3, 'Notiz', 'Gleiches Fehlerbild bei zwei weiteren Personen im Vertrieb gemeldet.', 'admin-chat']],
            todos: [['Firewall-Protokoll auswerten', true, 'u-lea'], ['DPD-Intervall anpassen', true, 'u-lea'], ['Rückmeldung nach 24 Stunden einholen', false, 'u-lea']],
            time: [['u-lea', 45, 'Analyse Firewall-Protokoll'], ['u-lea', 20, 'Konfiguration angepasst']] });
        ticket({ title: 'Monitor flackert und zeigt Streifen', prio: 'Normal', status: 'Warten auf Dritte', cat: 'Hardware', author: 'u-anna', owner: 'u-agent', age: 52,
            waiting: 'Austauschgerät ist beim Hersteller angefordert.', devices: [devices[5].id],
            desc: 'Mein rechter Monitor flackert seit Montag und zeigt senkrechte Streifen. Kabel habe ich schon getauscht.',
            chat: [['u-agent', 1, 'Danke für die Meldung. Ich habe einen Garantieaustausch beim Hersteller beantragt. Bis dahin stelle ich Ihnen ein Ersatzgerät hin.'],
                ['u-anna', 2, 'Super, vielen Dank!']],
            notes: [['u-agent', 1, 'Ursache', 'Panel defekt (Pixelfehler-Muster). Garantie bis Ende nächsten Monats.']] });
        ticket({ title: 'Zugang zum Buchhaltungsprogramm für neue Kollegin', prio: 'Normal', status: 'Neu', cat: 'Zugang & Konten', author: 'u-anna', owner: null, age: 3,
            desc: 'Ab dem 1. kommt eine neue Kollegin in die Buchhaltung. Bitte ein Konto für das Buchhaltungsprogramm mit den gleichen Rechten wie Mia Hoffmann anlegen.' });
        ticket({ title: 'Drucker im 1. OG druckt nur noch leere Seiten', prio: 'Hoch', status: 'Neu', cat: 'Drucker', author: 'u-eva', owner: null, age: 1.5, loc: 'r-111',
            desc: 'Der große Drucker im Druckerraum gibt nur leere Seiten aus. Toner ist laut Anzeige voll.', devices: [devices[10].id] });
        ticket({ title: 'Outlook fragt ständig nach dem Passwort', prio: 'Normal', status: 'In Bearbeitung', cat: 'Software', author: 'u-user', owner: 'u-agent', group: 'g-app',
            age: 6, resp: 0.3, desc: 'Outlook fragt seit heute Morgen mehrmals pro Stunde nach meinem Passwort. Das Passwort ist richtig.',
            chat: [['u-agent', 0.3, 'Ich melde mich gleich per Fernwartung. Bitte Outlook geöffnet lassen.']],
            todos: [['Anmeldeinformationen in der Windows-Anmeldeinformationsverwaltung prüfen', true, 'u-agent'], ['Outlook-Profil neu anlegen', false, 'u-agent']],
            time: [['u-agent', 15, 'Fernwartung']] });
        ticket({ title: 'Neuer Arbeitsplatz für Auszubildenden', prio: 'Niedrig', status: 'In Bearbeitung', cat: 'Hardware', author: 'u-paul', owner: 'u-agent', age: 96,
            desc: 'Für Ole Zimmermann wird ab nächster Woche ein vollständiger Arbeitsplatz in Büro 2.14 benötigt (Notebook, Monitor, Telefon).',
            todos: [['Notebook aus dem Lager vorbereiten', true, 'u-agent'], ['Monitor und Dockingstation aufbauen', false, 'u-kai'], ['Telefon einrichten', false, 'u-lea'],
                ['Einweisung durchführen', false, 'u-agent']] });
        ticket({ title: 'WLAN im Besprechungsraum sehr langsam', prio: 'Normal', status: 'Warten auf Benutzer', cat: 'Netzwerk & Telefon', author: 'u-tim', owner: 'u-lea',
            group: 'g-net', age: 30, loc: 'r-105', waiting: 'Bitte morgen während des Termins einen Geschwindigkeitstest machen und das Ergebnis schicken.',
            desc: 'In Besprechung 1.05 bricht die Videokonferenz ständig ab. Im Flur ist das WLAN gut.',
            chat: [['u-lea', 2, 'Ich habe den Access Point neu gestartet. Bitte morgen während des Termins einen Geschwindigkeitstest machen und das Ergebnis schicken.']] });
        ticket({ title: 'Heizung in Büro 2.14 bleibt kalt', prio: 'Normal', status: 'In Bearbeitung', cat: 'Gebäude & Räume', author: 'u-paul', owner: 'u-kai', group: 'g-fac',
            age: 26, loc: 'r-214', desc: 'Die Heizkörper unter dem Fenster werden nicht mehr warm.' });
        ticket({ title: 'Software für Bildbearbeitung benötigt', prio: 'Niedrig', status: 'Neu', cat: 'Software', author: 'u-eva', owner: null, age: 50,
            desc: 'Für Produktfotos im Shop bräuchte ich ein Bildbearbeitungsprogramm. Eine kostenlose Lösung reicht.' });
        ticket({ title: 'Mailserver nicht erreichbar', prio: 'Kritisch', status: 'Geschlossen', cat: 'Software', author: 'u-anna', owner: 'u-admin', age: 70, took: 2.5, resp: 0.1,
            incident: 'Der Mailserver ist gerade nicht erreichbar. Wir arbeiten an der Lösung.',
            desc: 'Seit 8:15 Uhr können keine E-Mails gesendet oder empfangen werden.',
            notes: [['u-admin', 0.5, 'Ursache', 'Speicherplatz auf dem Datenträger des Mailservers voll.'],
                ['u-admin', 1, 'Lösung', 'Alte Protokolldateien entfernt, Überwachung für freien Speicher auf 15 % gesetzt.']] });
        ticket({ title: 'Kennwort zurücksetzen', prio: 'Normal', status: 'Geschlossen', cat: 'Zugang & Konten', author: 'u-ole', owner: 'u-agent', age: 120, took: 0.5 });
        ticket({ title: 'Headset knackt bei Telefonaten', prio: 'Niedrig', status: 'Geschlossen', cat: 'Hardware', author: 'u-user', owner: 'u-agent', age: 200, took: 30 });
        ticket({ title: 'Zugriff auf Ordner „Vertrieb/Angebote“', prio: 'Normal', status: 'Geschlossen', cat: 'Zugang & Konten', author: 'u-eva', owner: 'u-agent', age: 150, took: 3 });
        ticket({ title: 'Bildschirm im Besprechungsraum zeigt kein Bild', prio: 'Hoch', status: 'Geschlossen', cat: 'Hardware', author: 'u-tim', owner: 'u-kai', age: 90, took: 4,
            group: 'g-fac', loc: 'r-105' });
        ticket({ title: 'Diensthandy einrichten', prio: 'Normal', status: 'Geschlossen', cat: 'Hardware', author: 'u-tim', owner: 'u-lea', age: 260, took: 26, group: 'g-net' });
        ticket({ title: 'Excel stürzt beim Öffnen großer Dateien ab', prio: 'Normal', status: 'Geschlossen', cat: 'Software', author: 'u-anna', owner: 'u-agent', age: 300, took: 50, group: 'g-app' });
        ticket({ title: 'Telefon zeigt „Kein Dienst“', prio: 'Hoch', status: 'Geschlossen', cat: 'Netzwerk & Telefon', author: 'u-user', owner: 'u-lea', age: 40, took: 1.5, group: 'g-net' });
        ticket({ title: 'Freigabe Lizenz für Statistiksoftware', prio: 'Niedrig', status: 'Geschlossen', cat: 'Software', author: 'u-paul', owner: 'u-agent', age: 330, took: 70, group: 'g-app' });
        ticket({ title: 'Scanner speichert nicht mehr im Netzwerkordner', prio: 'Normal', status: 'In Bearbeitung', cat: 'Drucker', author: 'u-user', owner: 'u-agent', age: 60,
            desc: 'Scans landen nicht mehr in \\\\fileserver\\scans\\buchhaltung. Am Gerät erscheint „Übertragungsfehler“.' });
        // Weitere geschlossene Tickets der letzten zwei Wochen fuer Auswertung und Monitoring.
        [['Druckauftrag hängt in der Warteschlange', 'Drucker', 'u-eva', 'u-agent'], ['Teams-Kamera wird nicht erkannt', 'Hardware', 'u-tim', 'u-agent'],
            ['Konto gesperrt nach Urlaub', 'Zugang & Konten', 'u-paul', 'u-agent'], ['Netzlaufwerk fehlt nach Neustart', 'Netzwerk & Telefon', 'u-user', 'u-lea'],
            ['PDF-Programm aktualisieren', 'Software', 'u-anna', 'u-agent'], ['Tastatur ersetzt', 'Hardware', 'u-ole', 'u-kai'],
            ['Signatur in E-Mails anpassen', 'Software', 'u-eva', 'u-agent'], ['Steckdose am Platz ohne Strom', 'Gebäude & Räume', 'u-user', 'u-kai']]
            .forEach(([title, cat, author, owner], index) => ticket({ title, prio: index % 3 === 0 ? 'Hoch' : 'Normal', status: 'Geschlossen', cat, author, owner,
                age: 18 + index * 37, took: 1 + (index % 4) * 5, resp: 0.2 + index * 0.1 }));
        devices[6].open_tickets = 1;
        devices[5].open_tickets = 1;
        devices[10].open_tickets = 1;

        // --- Wissensdatenbank, Textbausteine, Ankuendigungen, Benachrichtigungen ---
        const kbArticles = [
            { id: 'kb-1', title: 'VPN unter macOS: Verbindung bricht ab', categories: ['Netzwerk & Telefon'], created_by_user_id: 'u-lea', created_by_name: 'Lea Wagner',
                content: '## Fehlerbild\nDie Verbindung bricht nach einigen Minuten ab.\n\n## Lösung\n1. Client auf Version 7.2.1 aktualisieren.\n2. In den Einstellungen „Verbindung halten“ aktivieren.\n3. Bei Bedarf IT kontaktieren, damit das DPD-Intervall angepasst wird.',
                source_ticket_id: vpn.id, created_at: ago(15), updated_at: ago(10), linked_ticket_count: 1 },
            { id: 'kb-2', title: 'Drucker im Netzwerk hinzufügen', categories: ['Drucker'], created_by_user_id: 'u-agent', created_by_name: 'Jonas Becker',
                content: '1. Start > Einstellungen > Drucker & Scanner öffnen.\n2. „Gerät hinzufügen“ wählen.\n3. Den Drucker **Multifunktionsdrucker 1. OG** auswählen.',
                source_ticket_id: null, created_at: ago(900), updated_at: ago(300), linked_ticket_count: 3 },
            { id: 'kb-3', title: 'Kennwort selbst zurücksetzen', categories: ['Zugang & Konten'], created_by_user_id: 'u-admin', created_by_name: 'Sabine Keller',
                content: 'Ein neues Kennwort muss mindestens 12 Zeichen lang sein. Nach drei falschen Versuchen wird das Konto für 15 Minuten gesperrt.',
                source_ticket_id: null, created_at: ago(2000), updated_at: ago(800), linked_ticket_count: 5 },
            { id: 'kb-4', title: 'Videokonferenz im Besprechungsraum starten', categories: ['Hardware'], created_by_user_id: 'u-kai', created_by_name: 'Kai Fischer',
                content: 'Die Konferenzkamera startet automatisch, sobald der Bildschirm eingeschaltet ist. Das Notebook per USB-C-Kabel am Tisch anschließen.',
                source_ticket_id: null, created_at: ago(500), updated_at: ago(500), linked_ticket_count: 1 }
        ];
        const textBlocks = [
            { id: 'tb-1', title: 'Fernwartung ankündigen', content: 'Ich melde mich gleich per Fernwartung. Bitte lassen Sie den Rechner eingeschaltet.' },
            { id: 'tb-2', title: 'Rückmeldung erbeten', content: 'Ist das Problem damit gelöst? Wenn ich nichts Gegenteiliges höre, schließe ich das Ticket in drei Tagen.' },
            { id: 'tb-3', title: 'Austausch beantragt', content: 'Der Austausch ist beim Hersteller beantragt. Ich melde mich, sobald das Gerät da ist.' }
        ];
        const announcements = [
            { id: 'an-1', title: 'Wartung am Samstag', body: 'Am Samstag zwischen 8 und 12 Uhr werden die Server aktualisiert. E-Mail und Dateiablage sind in dieser Zeit nicht erreichbar.',
                level: 'info', audience: 'all', location_id: null, starts_at: ago(24), ends_at: ahead(96), updated_at: ago(24) }
        ];
        const notifications = [
            { id: uid('x0'), recipient_user_id: 'u-agent', recipient_username: 'agent', ticket_id: tickets[3].id, ticket_number: tickets[3].ticket_number,
                message: `Neues Ticket: ${tickets[3].title}`, type: 'ticket_created', created_at: ago(1.5), is_read: false },
            { id: uid('x0'), recipient_user_id: 'u-agent', recipient_username: 'agent', ticket_id: tickets[4].id, ticket_number: tickets[4].ticket_number,
                message: 'Mia Hoffmann hat geantwortet.', type: 'message', created_at: ago(5), is_read: false },
            { id: uid('x0'), recipient_user_id: 'u-admin', recipient_username: 'admin', ticket_id: tickets[3].id, ticket_number: tickets[3].ticket_number,
                message: `Neues Ticket: ${tickets[3].title}`, type: 'ticket_created', created_at: ago(1.5), is_read: false },
            { id: uid('x0'), recipient_user_id: 'u-user', recipient_username: 'user', ticket_id: tickets[4].id, ticket_number: tickets[4].ticket_number,
                message: 'Jonas Becker hat geantwortet.', type: 'message', created_at: ago(5.7), is_read: false }
        ];

        // --- Webhooks ---
        const webhooks = [
            { id: 'wh-1', name: 'Discord #it-support', kind: 'discord', url_hint: 'discord.com/api/webhooks/…/••••', events: ['ticket.created', 'ticket.sla_breached', 'system.alert', 'daily.summary'],
                min_priority: null, include_details: false, allow_internal: false, daily_hour: 8, language: 'de', active: true, has_secret: false,
                last_sent_at: ago(1.5), last_status: 204, last_error: null, failures: 0, created_by_username: 'admin', created_at: ago(700) },
            { id: 'wh-2', name: 'Teams Leitstand', kind: 'teams', url_hint: 'prod-12.westeurope.logic.azure.com/…/••••', events: ['ticket.created', 'ticket.closed'],
                min_priority: 'Hoch', include_details: true, allow_internal: false, daily_hour: null, language: 'de', active: true, has_secret: false,
                last_sent_at: ago(20), last_status: 202, last_error: null, failures: 0, created_by_username: 'admin', created_at: ago(400) },
            { id: 'wh-3', name: 'Eigenes Monitoring (JSON)', kind: 'generic', url_hint: 'monitoring.musterfirma.example/…', events: ['system.alert'],
                min_priority: null, include_details: false, allow_internal: true, daily_hour: null, language: 'en', active: false, has_secret: true,
                last_sent_at: ago(300), last_status: 503, last_error: 'HTTP 503', failures: 3, created_by_username: 'admin', created_at: ago(900) }
        ];
        const deliveries = [
            { id: uid('y0'), webhook_id: 'wh-1', event: 'ticket.created', attempts: 1, delivered_at: ago(1.5), failed_at: null, status_code: 204, error: null, created_at: ago(1.5) },
            { id: uid('y0'), webhook_id: 'wh-1', event: 'daily.summary', attempts: 1, delivered_at: ago(10), failed_at: null, status_code: 204, error: null, created_at: ago(10) },
            { id: uid('y0'), webhook_id: 'wh-2', event: 'ticket.created', attempts: 1, delivered_at: ago(20), failed_at: null, status_code: 202, error: null, created_at: ago(20) },
            { id: uid('y0'), webhook_id: 'wh-1', event: 'ticket.sla_breached', attempts: 2, delivered_at: ago(26), failed_at: null, status_code: 204, error: null, created_at: ago(26.2) },
            { id: uid('y0'), webhook_id: 'wh-3', event: 'system.alert', attempts: 6, delivered_at: null, failed_at: ago(290), status_code: 503, error: 'HTTP 503', created_at: ago(300) }
        ];

        // --- Wartung, Vertraege, Etikett, Inventur ---
        const byNumber = number => devices.find(entry => entry.inventory_number === number) || devices[0];
        const plan = (dev, kind, title, months, due, extra = {}) => ({ id: uid('p0'), device_id: dev.id, kind, title, interval_months: months, next_due: due,
            last_done: day(-months * 30), responsible_user_id: 'u-kai', reminder_days: 14, active: true, checklist: [{ label: 'Sichtprüfung' }, { label: 'Funktionstest' }],
            inventory_number: dev.inventory_number, device_name: dev.name, ...extra });
        const maintenancePlans = [
            plan(byNumber('DR-00001'), 'inspection', 'Prüfung ortsveränderlicher Geräte (DGUV V3)', 24, day(-6)),
            plan(byNumber('SV-00001'), 'maintenance', 'Firmware und Lüfter prüfen', 6, day(12), { responsible_user_id: 'u-lea' }),
            plan(byNumber('MT-00001'), 'cleaning', 'Reinigung Bildschirm und Kamera', 3, day(30)),
            plan(byNumber('NW-00002'), 'maintenance', 'Firewall-Lizenz und Regeln prüfen', 12, day(40), { responsible_user_id: 'u-lea' })
        ];
        const maintenanceRecords = [
            { id: uid('q0'), device_id: byNumber('DR-00001').id, plan_id: maintenancePlans[0].id, kind: 'inspection', title: 'Prüfung ortsveränderlicher Geräte (DGUV V3)',
                performed_on: day(-736), result: 'passed', cost: 45, performed_by: 'Elektro Muster', created_by_username: 'kfischer',
                checklist: [{ label: 'Sichtprüfung', ok: true }, { label: 'Funktionstest', ok: true }], notes: 'Ohne Befund.', ticket_id: null,
                inventory_number: 'DR-00001', device_name: 'Multifunktionsdrucker 1. OG' },
            { id: uid('q0'), device_id: byNumber('MO-00002').id, plan_id: null, kind: 'repair', title: 'Garantieaustausch angefordert', performed_on: day(-2), result: 'open', cost: 0,
                performed_by: 'Dell', created_by_username: 'agent', checklist: [], notes: 'Pixelfehler, Austausch über Garantie.', ticket_id: tickets[1].id,
                inventory_number: 'MO-00002', device_name: 'Dell U2724D' }
        ];
        // Jahreszahlen in den Beispielvertraegen kommen aus ihrem eigenen Beginn, damit die Demo nicht veraltet.
        const leasingStart = day(-300), licenseStart = day(-200);
        const contracts = [
            { id: 'k1', kind: 'leasing', title: `Leasing Notebooks ${leasingStart.slice(0, 4)}`, contract_number: `LV-${leasingStart.slice(0, 4)}-17`, supplier: 'Leasing AG', starts_on: leasingStart, ends_on: day(800),
                notice_days: 90, cost: 420, cost_interval: 'monthly', currency: 'EUR', archived: false, yearly_cost: 5040, device_count: 6 },
            { id: 'k2', kind: 'support', title: 'Herstellersupport Server', contract_number: 'PS-88812', supplier: 'Dell', starts_on: day(-500), ends_on: day(45), notice_days: 30,
                cost: 790, cost_interval: 'yearly', currency: 'EUR', archived: false, yearly_cost: 790, device_count: 1 },
            { id: 'k3', kind: 'license', title: 'Firewall-Lizenz', contract_number: `FW-${licenseStart.slice(0, 4)}`, supplier: 'Systemhaus Muster', starts_on: licenseStart, ends_on: day(165), notice_days: 60,
                cost: 1290, cost_interval: 'yearly', currency: 'EUR', archived: false, yearly_cost: 1290, device_count: 1 }
        ];
        const text = (id, x, y, w, h, value, size, weight) => ({ id, type: 'text', x, y, w, h, text: value, fontSize: size, fontFamily: 'Arial', fontWeight: weight, align: 'left', valign: 'top', color: '#000000' });
        const labelTemplate = { id: 'lt-1', name: 'Inventaretikett 60×30', kind: 'asset', version: 1, is_default: true, archived: false, updated_by: 'admin', updated_at: ago(400),
            design: { version: 1, width: 60, height: 30, background: '#ffffff', grid: 1, elements: [
                { id: 'e1', type: 'qr', x: 2, y: 2, w: 26, h: 26, content: '{{asset.url}}', ecc: 'M', color: '#000000' },
                text('e2', 31, 3, 27, 3, '{{company.name}}', 6, 400), text('e3', 31, 7, 27, 5, '{{asset.inventory_id}}', 11, 700), text('e4', 31, 14, 27, 3, '{{asset.name}}', 7, 400),
                { id: 'e5', type: 'barcode', x: 31, y: 21, w: 27, h: 7, content: '{{asset.inventory_id}}', showText: false, color: '#000000' }] } };
        const inventoryAudit = { id: 'au-1', title: `Inventur ${new Date(now).getFullYear()} · 1. OG`, location_id: 'f-1', category_id: null, status: 'open', created_by_username: 'agent',
            created_at: ago(30), closed_at: null, closed_by_username: null, expected: 0, found: 0, missing: 0, unexpected: 0 };
        const deviceHistory = [
            { id: uid('h0'), device_id: byNumber('MO-00002').id, action: 'device.updated', actor_username: 'agent', created_at: ago(50),
                detail: { status: { from: 'in_use', to: 'maintenance' }, asset_condition: { from: 'good', to: 'defective' } } },
            { id: uid('h0'), device_id: byNumber('NB-00006').id, action: 'device.updated', actor_username: 'agent', created_at: ago(80),
                detail: { status: { from: 'in_stock', to: 'loaned' }, assigned_user_id: { from: null, to: 'u-ole' }, location_id: { from: 'r-k01', to: 'r-214' } } },
            { id: uid('h0'), device_id: nbMia, action: 'device.updated', actor_username: 'agent', created_at: ago(700), detail: { 'custom.ram_gb': { from: 16, to: 32 } } }
        ];

        return {
            version: VERSION, startedAt: now, session: null, maintenancePlans, maintenanceRecords, contracts, labelTemplate, inventoryAudit, deviceHistory, planImages: {}, users, groups, categories, locations, assetCategories, deviceConfig, devices, tickets, messages, notes,
            todos, timeEntries, audit, kbArticles, kbCategories: [{ id: 'kbc-1', name: 'Anleitungen' }], textBlocks, announcements, notifications, webhooks, deliveries,
            monitoringShare: false, preferences: { 'u-admin': { mfaHintDismissed: true, privacyHintDismissed: true } }, listViews: [], recurring: [
                { id: 'rr-1', title: 'Monatliche Sicherungsprüfung', description: 'Wiederherstellung einer Stichprobe testen und dokumentieren.', category: 'Software',
                    priority: 'Normal', interval_unit: 'month', interval_count: 1, next_run_at: ahead(240), active: true }],
            personalTodos: [], timer: null, feedback: [{ ticket_id: tickets[9].id, rating: 5, comment: 'Schnell gelöst, danke!' }, { ticket_id: tickets[10].id, rating: 4, comment: '' }],
            settings: {
                portalName: 'IT-Service Musterfirma', companyName: 'Musterfirma GmbH',
                config: {
                    modules: { sla: true, approvals: true, devices: true, satisfaction: true, announcements: true },
                    slaHoursByPriority: slaHours, defaultPrio: 'Normal', waitingReminderDays: 2, waitingAutoCloseDays: 7, waitingAfterAction: 'close',
                    ticketFormConfig: { priorityMode: 'impact', showServiceBar: true }, ticketNumberFormat: { format: '{prefix}-{year}-{number}', prefix: 'T', padding: 5 },
                    businessHours: { enabled: true, start: '08:00', end: '17:00', days: [1, 2, 3, 4, 5], perDay: {}, holidays: [] },
                    approvalWorkflow: { enabled: false, priorities: [] }, timeTrackingConfig: { requireActivity: false }, deviceConfig,
                    satisfactionConfig: { enabled: true }, appearanceConfig: { defaultTheme: 'dark' }, avatarConfig: { enabled: true },
                    uploadLimitBytes: 25 * 1024 * 1024, contactVisibility: null
                }
            }
        };
    }

    return { VERSION, seed };
})();
