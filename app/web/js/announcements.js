/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Modul Ankuendigungen: Banner im Dashboard, im Board und im Inventar. Ausgeblendete Hinweise merkt sich der
// Browser je Fassung -- wird eine Ankuendigung geaendert, erscheint sie wieder.
import { Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';

const STORAGE_KEY = 'dismissed-announcements';
const LEVEL_ICONS = { info: 'info', success: 'circle-check', warning: 'triangle-alert', maintenance: 'wrench' };

const dismissed = () => {
    try { return new Set(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')); } catch { return new Set(); }
};
const versionOf = item => `${item.id}:${item.updated_at || ''}`;

export const Announcements = {
    render: async (container) => {
        if (!container) return;
        const items = Store.modules.announcements ? await Store.getActiveAnnouncements() : [];
        const hidden = dismissed();
        const visible = items.filter(item => !hidden.has(versionOf(item)));
        container.hidden = !visible.length;
        container.innerHTML = visible.map(item => `
            <section class="announcement is-${Utils.esc(item.level)}" role="${item.level === 'warning' ? 'alert' : 'status'}" data-version="${Utils.esc(versionOf(item))}">
                <span class="announcement-icon">${Icon(LEVEL_ICONS[item.level] || 'info', 18)}</span>
                <div class="announcement-text">
                    <strong>${Utils.esc(item.title)}</strong>
                    <p>${Utils.esc(item.body)}</p>
                    ${item.ends_at ? `<span class="announcement-until">${Utils.esc(Lang.format('announcementUntil', { date: Utils.fmtDate(item.ends_at) }))}</span>` : ''}
                </div>
                <button type="button" class="btn-ghost btn-icon btn-sm" data-dismiss title="${Utils.esc(Lang.t('hideAnnouncement'))}" aria-label="${Utils.esc(Lang.t('hideAnnouncement'))}">${Icon('x', 15)}</button>
            </section>`).join('');
        container.querySelectorAll('[data-dismiss]').forEach(btn => btn.onclick = () => {
            const section = btn.closest('.announcement');
            const next = dismissed();
            next.add(section.dataset.version);
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...next].slice(-100))); } catch { /* Speicher ist optional. */ }
            section.remove();
            container.hidden = !container.querySelector('.announcement');
        });
        if (window.lucide) lucide.createIcons();
    }
};
