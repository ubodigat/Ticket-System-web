/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Benachrichtigungen
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { AdminBoard } from '../admin-board.js';
import { UserDash } from '../user-dash.js';
import { BrowserNotifications } from '../browser-notifications.js';
import { Store } from './core.js';

Object.assign(Store, {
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
        newTicket: { get label() { return Lang.t('notifTypeNewTicket'); }, roles: ['admin'] },
        ticketAssigned: { get label() { return Lang.t('notifTypeTicketAssigned'); }, roles: ['admin'] },
        mention: { get label() { return Lang.t('notifTypeMention'); }, roles: ['admin'] },
        statusChange: { get label() { return Lang.t('notifTypeStatusChange'); }, roles: ['user'] },
        newMessage: { get label() { return Lang.t('notifTypeNewMessage'); }, roles: ['user', 'admin'] },
        ticketClosed: { get label() { return Lang.t('notifTypeTicketClosed'); }, roles: ['user'] },
        ticketEdited: { get label() { return Lang.t('notifTypeTicketEdited'); }, roles: ['user'] }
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
        if (!rule) return { app: true, email: false, mobile: true };
        const personal = user?.notifPrefs?.[type] || {};
        return {
            app: rule.appLocked ? rule.defaultApp : (typeof personal.app === 'boolean' ? personal.app : rule.defaultApp),
            email: rule.emailLocked ? rule.defaultEmail : (typeof personal.email === 'boolean' ? personal.email : rule.defaultEmail),
            mobile: rule.mobileLocked ? rule.defaultMobile !== false : (typeof personal.mobile === 'boolean' ? personal.mobile : rule.defaultMobile !== false)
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
            if (pref.app || pref.email || pref.mobile) allowed.push(person.id);
        }
        if (!allowed.length) return;
        await fetch('/api/v2/notifications', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ recipient_user_ids: allowed, type, ticket_id: ticket?.id, message })
        }).catch(() => {});
    },

    notificationUI: {
        init: async () => {
            const user = await Store.currentUser();
            if (!user) return;
            const button = q('#btn-notifications');
            if (button) button.onclick = Store.notificationUI.open;
            await Store.notificationUI.refresh();
            if (button && user) BrowserNotifications.start({
                user, load: () => Store.getNotifications(true),
                onBatch: items => {
                    const count = button.querySelector('.notification-count');
                    const unread = items.filter(item => !item.read).length;
                    if (count) { count.textContent = unread > 99 ? '99+' : String(unread); count.hidden = !unread; }
                },
                title: () => Lang.t('notifications'),
                onOpen: Store.notificationUI.openItem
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
            await Store.notificationUI.refresh();
            if (selected.type === 'todo_assigned') document.dispatchEvent(new Event('open-todos'));
            // Genehmigungsanfragen fuehren in die Genehmigungsansicht: die pruefende Person darf das
            // Ticket selbst oft nicht oeffnen (z.B. normale Konten als Vorgesetzte).
            if (selected.type === 'approvalRequested') return AdminBoard.openApprovals();
            if (selected.ticketId) {
                if (q('.kanban-board')) await AdminBoard.openModal(selected.ticketId);
                else if (q('#u-ticket-modal')) await UserDash.openModal(selected.ticketId);
                // Andere Seiten (z. B. Inventar): ins Board wechseln und das Ticket dort oeffnen.
                else window.location.href = `admin.html?ticket=${encodeURIComponent(selected.ticketId)}`;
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
                modal.querySelector('#notifications-mark-all').onclick = Store.notificationUI.markAllRead;
                modal.querySelector('#notifications-delete-all').onclick = Store.notificationUI.deleteAll;
                modal.onclick = event => {
                    if (event.target === modal) modal.classList.remove('open');
                };
            }
            await Store.notificationUI.render();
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
                    await Store.notificationUI.openItem(selected);
                };
                row.querySelector('.notification-delete').onclick = async () => {
                    await Store.deleteNotification(row.dataset.notificationId);
                    await Store.notificationUI.render();
                    await Store.notificationUI.refresh();
                };
            });
            if (window.lucide) lucide.createIcons();
        },

        markAllRead: async () => {
            await Store.markAllNotificationsRead();
            await Store.notificationUI.render();
            await Store.notificationUI.refresh();
        },

        deleteAll: async () => {
            const notifications = await Store.getNotifications();
            if (!notifications.length) return;
            UI.confirm(Lang.t('confirmDeleteNotifications'), async () => {
                await Store.deleteAllNotifications();
                await Store.notificationUI.render();
                await Store.notificationUI.refresh();
            });
        }
    }
});
