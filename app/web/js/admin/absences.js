/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Abwesenheit und Vertretung
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store, Notifications } from '../store.js';
import { UI } from '../ui.js';
import { Settings } from '../settings.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Vertretung/Abwesenheit: offene Tickets eines abwesenden Agenten gehen an eine Vertretung
    // oder zurück ins Team (Owner wird geleert), damit nichts liegen bleibt.
    openAbsenceModal: async (username) => {
        const users = await Store.getUsers();
        const target = users.find(u => u.username === username);
        if (!target) return;
        const substitutes = users.filter(u => u.username !== username && (u.role === 'admin' || u.role === 'superadmin') && !u.accountArchived);
        q('#absence-modal')?.remove();
        const modal = AdminBoard.createGenericModal();
        modal.id = 'absence-modal';
        modal.querySelector('.modal').classList.replace('modal-sm', 'modal-md');
        modal.querySelector('.modal-header h3').textContent = Lang.format('absenceOf', { name: target.name || target.username });
        modal.querySelector('.modal-body').innerHTML = `
            <label class="check-row"><input type="checkbox" id="abs-active" ${target.absence?.active ? 'checked' : ''}>${Lang.t('markAsAbsent')}</label>
            ${Settings.absencePeriodMarkup(target.absence, 'abm')}
            <label class="check-row"><input type="checkbox" id="abs-visible" ${target.absence?.visible ? 'checked' : ''}>${Lang.t('showOtherAdminsAbsent')}</label>
            <div class="field">
                <label for="abs-substitute">${Lang.t('substitute')}</label>
                <select id="abs-substitute">
                    <option value="">${Lang.t('noneTicketsBackToTeam')}</option>
                    ${substitutes.map(u => `<option value="${Utils.esc(u.username)}" ${target.absence?.substitute === u.username ? 'selected' : ''}>${Utils.esc(u.name || u.username)}</option>`).join('')}
                </select>
            </div>
            <p class="hint">${Lang.format('absenceActivateHint', { name: Utils.esc(target.name || target.username) })}</p>`;
        Settings.bindAbsencePeriod('abm', target.absence || {});
        modal.querySelector('.modal-footer .btn-primary').onclick = async () => {
            const active = q('#abs-active').checked;
            const substitute = q('#abs-substitute').value || null;
            let period;
            try { period = Settings.readAbsencePeriod('abm'); } catch (error) { return UI.toast(error.message); }
            await AdminBoard.setAbsence(username, active, substitute, q('#abs-visible').checked, period.fromMs, period.untilMs);
            modal.classList.remove('open');
            AdminBoard.renderUserManager('admins');
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    // Setzt/plant/aktualisiert die Abwesenheit einer Person über die echten Server-Endpunkte
    // (POST /users/:id/absence bzw. /users/me/absence) -- vorher mutierte diese Funktion nur
    // ein lokales JS-Objekt und "speicherte" es über Store.saveUsers, das das absence-Feld gar
    // nicht kennt; Abwesenheiten für ANDERE Personen wurden dadurch nie wirklich gespeichert.
    setAbsence: async (username, active, substituteUsername, visible = false, fromMs = null, untilMs = null) => {
        const users = await Store.getUsers();
        const target = users.find(u => u.username === username);
        if (!target) return;
        if (!active) {
            await AdminBoard.endAbsence(target, users);
            await AdminBoard.render();
            return;
        }
        const now = Date.now();
        const substitute = substituteUsername ? users.find(u => u.username === substituteUsername) : null;
        const fmt = ms => Utils.fmtDateOnly(ms);
        const me = await Store.currentUser();
        // VOR dem Server-Aufruf abfragen: applyUserAbsence haengt die Tickets server-seitig
        // sofort um, danach zeigt t.owner bereits die Vertretung, nicht mehr "username".
        const openTickets = (await Store.getTickets()).filter(t => t.owner === username && t.status !== 'Geschlossen' && !t.archived);
        const payload = {
            active: true,
            from_at: fromMs ? new Date(fromMs).toISOString() : undefined,
            until_at: untilMs ? new Date(untilMs).toISOString() : undefined,
            substitute_user_id: substitute?.id || undefined,
            visible: !!visible
        };
        const isSelf = me?.id === target.id;
        const result = await Store.setUserAbsence(isSelf ? null : target.id, payload);
        if (!result) {
            UI.toast(Lang.t('absenceSaveFailed'));
            return;
        }
        if (fromMs && fromMs > now) {
            await Store.addGlobalLog('Abwesenheit geplant', `Benutzer: ${target.name || username}, von ${fmt(fromMs)} bis ${untilMs ? fmt(untilMs) : 'offen'}, Vertretung: ${substitute ? (substitute.name || substitute.username) : 'keine'}, Anzeige für andere Admins: ${visible ? 'ja' : 'nein'}`);
            UI.toast(Lang.format('absenceScheduledFrom', { date: fmt(fromMs) }));
            await AdminBoard.render();
            return;
        }
        // Server hat bereits umgehaengt (applyUserAbsence) -- openTickets ist der Stand davor,
        // genau fuer die Protokoll-/Benachrichtigungsmeldung. Die Vertretung zusaetzlich als
        // Beteiligte eintragen (macht applyUserAbsence serverseitig bewusst nicht, da dort nur
        // der Hauptverantwortliche gewechselt wird) -- eigener API-Aufruf pro Ticket.
        const addedAsParticipant = [];
        if (substitute && openTickets.length) {
            for (const t of openTickets) {
                const existingParticipants = await Store.getTicketParticipants(t.id);
                const wasParticipant = existingParticipants.some(p => p.userId === substitute.id);
                if (!wasParticipant) {
                    await Store.setTicketParticipants(t.id, [...existingParticipants.map(p => p.userId), substitute.id]);
                    addedAsParticipant.push(t);
                }
            }
        }
        if (openTickets.length) {
            const ticketLines = openTickets.map(t => `${t.ticketNumber || t.id} „${t.title}“: Hauptverantwortlicher ${target.name || username} → ${substitute ? (substitute.name || substitute.username) : 'Team (keiner)'}`);
            await Store.addGlobalLog('Abwesenheit aktiviert', `Benutzer: ${target.name || username}, Vertretung: ${substitute ? (substitute.name || substitute.username) : 'keine'}, bis ${untilMs ? fmt(untilMs) : 'offen'}, ${openTickets.length} Ticket(s)\n${ticketLines.join('\n')}`);
        } else {
            await Store.addGlobalLog('Abwesenheit aktiviert', `Benutzer: ${target.name || username}, Vertretung: ${substitute ? (substitute.name || substitute.username) : 'keine'}, bis ${untilMs ? fmt(untilMs) : 'offen'}, keine offenen Tickets`);
        }
        if (substitute && openTickets.length) await AdminBoard.notifySubstituteAbsence(substitute, target, openTickets, addedAsParticipant);
        UI.toast(openTickets.length ? Lang.format('ticketsHandedOver', { count: openTickets.length }) : Lang.t('absenceActivatedToast'));
        await AdminBoard.render();
    },

    endAbsence: async (target, users) => {
        const me = await Store.currentUser();
        const isSelf = me?.id === target.id;
        const result = await Store.setUserAbsence(isSelf ? null : target.id, { active: false });
        if (!result) {
            UI.toast(Lang.t('absenceEndFailed'));
            return;
        }
        await Store.addGlobalLog('Abwesenheit beendet', `Benutzer: ${target.name || target.username}`);
        UI.toast(Lang.t('absenceEndedToast'));
    },

    processAbsences: async () => {
        const now = Date.now();
        const users = await Store.getUsers();
        for (const u of users) {
            const a = u.absence || {};
            if (a.pending && a.fromMs && a.fromMs <= now) {
                await AdminBoard.setAbsence(u.username, true, a.substitute, a.visible, a.fromMs, a.untilMs);
            } else if (a.active && a.untilMs && a.untilMs < now) {
                const fresh = await Store.getUsers();
                await AdminBoard.endAbsence(fresh.find(x => x.username === u.username), fresh);
            }
        }
    },

    // Holt ausgewählte, waehrend einer Abwesenheit an die Vertretung übergebene Tickets zurück.
    // "returnPending" gibt es im normalisierten Schema nicht mehr als gespeicherte Liste -- ein
    // zurückgeholtes Ticket taucht einfach nicht mehr in Store.getTransferredTickets auf, sobald
    // assigned_to_user_id wieder die abwesende Person selbst ist.
    returnTickets: async (absentUsername, ticketIds) => {
        const users = await Store.getUsers();
        const absent = users.find(u => u.username === absentUsername);
        const tickets = await Store.getTickets();
        const byFrom = new Map();
        for (const id of ticketIds) {
            const t = tickets.find(x => x.id === id);
            if (!t || t.archived || t.owner === absentUsername) continue;
            const fromUser = t.owner;
            t.owner = absentUsername;
            t.ownerUserId = absent?.id || null;
            await Store.addLog(t, `Ticket von ${absent?.name || absentUsername} zurückgeholt (vorher Vertretung: ${fromUser || '–'})`);
            if (fromUser) byFrom.set(fromUser, [...(byFrom.get(fromUser) || []), t]);
        }
        if (ticketIds.length) await Store.saveTickets(tickets);
        for (const [fromUser, list] of byFrom) {
            const message = Lang.format('ticketsReclaimedNotification', { name: absent?.name || absentUsername, count: list.length }) + '\n' + list.map(t => Lang.format('ticketLineStatus', { num: t.ticketNumber || t.id, title: t.title, status: Lang.status(t.status) })).join('\n');
            await Store.addNotifications([fromUser], { id: null }, message, null, 'absence');
        }
        await Notifications.refresh();
        if (ticketIds.length) UI.toast(Lang.format('ticketsReclaimedToast', { count: ticketIds.length }));
    },

    openAbsenceReturnPopup: async (user) => {
        if (!user) return;
        q('#absence-return-popup')?.remove();
        const ids = await Store.getTransferredTickets(user.id);
        if (!ids.length) return;
        const users = await Store.getUsers();
        const tickets = (await Store.getTickets()).filter(t => ids.includes(t.id) && !t.archived);
        if (!tickets.length) {
            await AdminBoard.returnTickets(user.username, []);
            return;
        }
        const modal = document.createElement('div');
        modal.id = 'absence-return-popup';
        modal.className = 'modal-overlay modal-top';
        modal.innerHTML = `
            <div class="modal modal-md substitute-popup">
                <div class="modal-header">
                    <h3>${Icon('plane', 20)}${Lang.t('absenceEndedReclaimTickets')}</h3>
                </div>
                <div class="modal-body">
                    <p class="hint">${Lang.t('absenceReturnHint')}</p>
                    <div class="checkbox-list">${tickets.map(t => {
                        const owner = users.find(u => u.username === t.owner);
                        return `<label class="check-row"><input type="checkbox" value="${Utils.esc(t.id)}" checked>
                            <span class="check-text"><strong>${Utils.esc(t.ticketNumber || t.id)} · ${Utils.esc(t.title)}</strong><span>${Lang.format('statusCurrentlyWith', { status: Utils.esc(Lang.status(t.status)), owner: Utils.esc(owner?.name || t.owner || Lang.t('nobody')) })}</span></span>
                        </label>`;
                    }).join('')}</div>
                </div>
                <div class="modal-footer modal-footer-visible">
                    <button class="btn-secondary" id="arp-keep">${Lang.t('doNotReclaim')}</button>
                    <button class="btn-primary" id="arp-return">${Icon('undo-2', 16)}${Lang.t('reclaimSelected')}</button>
                </div>
            </div>`;
        document.body.appendChild(modal);
        const highest = Math.max(100, ...[...document.querySelectorAll('.modal-overlay.open')].map(el => Number(getComputedStyle(el).zIndex) || 100));
        modal.style.zIndex = String(highest + 1);
        modal.querySelector('#arp-keep').onclick = async () => {
            modal.remove();
            await AdminBoard.returnTickets(user.username, []);
        };
        modal.querySelector('#arp-return').onclick = async () => {
            const chosen = [...modal.querySelectorAll('input[type="checkbox"]:checked')].map(cb => cb.value);
            modal.remove();
            await AdminBoard.returnTickets(user.username, chosen);
            await AdminBoard.render();
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    sectionsFromMessage: message => {
        const [, ...lines] = String(message || '').split('\n');
        return lines.map(line => {
            const head = line.match(/^(.*?):\s(.*)$/);
            if (!head) return null;
            const items = head[2].split('; ').filter(Boolean).map(entry => {
                const parts = entry.match(/^(\S+?):?\s+(.*)$/);
                return parts ? { ticket: parts[1], text: parts[2] } : { ticket: '', text: entry };
            });
            return { title: head[1], items, checklist: /^Offene Teilaufgaben/.test(head[1]) };
        }).filter(section => section && section.items.length);
    },

    absenceInfoText: absence => {
        const fmt = ms => Utils.fmtDateOnly(ms);
        const period = absence.fromMs && absence.untilMs ? Lang.format('periodFromTo', { from: fmt(absence.fromMs), until: fmt(absence.untilMs) })
            : absence.untilMs ? Lang.format('periodUntil', { until: fmt(absence.untilMs) })
            : absence.fromMs ? Lang.format('periodFromIndefinite', { from: fmt(absence.fromMs) })
            : Lang.t('indefinite');
        const visibility = absence.visible ? Lang.t('visibleToOtherAdmins') : Lang.t('onlyVisibleToYou');
        return `${period} · ${visibility}`;
    },

    // Wird eine abwesende Person einem Ticket zugewiesen/markiert, bekommen sowohl sie als auch ihre
    // Vertretung sofort einen Hinweis, damit nichts liegen bleibt, bis die Person zurück ist.
    notifyIfAbsentAssignee: async (ticket, username, actorUsername) => {
        if (!username || username === actorUsername) return;
        const users = await Store.getUsers();
        const person = users.find(u => u.username === username);
        if (!person?.absence?.active) return false;
        UI.toast(person.absence.substitute
            ? Lang.format('personCurrentlyAbsentSubstitute', { name: person.name || person.username, substitute: users.find(u => u.username === person.absence.substitute)?.name || person.absence.substitute })
            : Lang.format('personCurrentlyAbsentNoSubstitute', { name: person.name || person.username }));
        if (person.absence.substitute) {
            await Store.addNotifications([person.absence.substitute], ticket, Lang.format('absentPersonGotNewTicket', { name: person.name || person.username, title: ticket.title }), actorUsername, 'newTicket');
        }
        await Notifications.refresh();
        return true;
    },

    openSubstituteNoticePopups: async (user) => {
        if (!user) return;
        const all = await Store.getNotifications();
        const pending = all.filter(n => n.recipientUserId === user.id && n.type === 'absence' && !n.read);
        q('#substitute-popup')?.remove();
        if (!pending.length) return;
        const users = await Store.getUsers();
        const absentUsers = users.filter(u => u.absence && (u.absence.active || u.absence.pending) && u.absence.substitute === user.username);
        const nameOf = u => u.name || u.username;
        const belongs = (n, u) => n.absentUsername
            ? n.absentUsername === u.username
            : (n.message || '').startsWith(`${nameOf(u)} hat dich`) || (n.message || '').startsWith(`${nameOf(u)} has set you`) || (n.title || '').startsWith(`${nameOf(u)} ·`);
        const groups = absentUsers.map(u => ({ user: u, items: pending.filter(n => belongs(n, u)) }));
        const orphans = pending.filter(n => !groups.some(g => g.items.includes(n)));
        if (orphans.length || !groups.length) groups.push({ user: null, items: orphans.length ? orphans : pending });
        const panel = g => `
            ${g.user ? `<div class="substitute-absence"><span>${Utils.esc(Lang.format('substituteAbsentInfo', { name: nameOf(g.user), info: AdminBoard.absenceInfoText(g.user.absence) }))}</span></div>` : ''}
            ${g.items.map(AdminBoard.renderSubstituteNotice).join('')}`;
        const body = groups.length > 1
            ? `<div class="tabs substitute-tabs">${groups.map((g, i) => `<button type="button" class="tab-btn${i === 0 ? ' active' : ''}" data-idx="${i}">${Utils.esc(g.user ? nameOf(g.user) : Lang.t('substituteMore'))}</button>`).join('')}</div>
               ${groups.map((g, i) => `<div class="substitute-panel" data-idx="${i}"${i ? ' hidden' : ''}>${panel(g)}</div>`).join('')}`
            : panel(groups[0]);
        const modal = document.createElement('div');
        modal.id = 'substitute-popup';
        modal.className = 'modal-overlay modal-top';
        modal.innerHTML = `
            <div class="modal modal-md substitute-popup">
                <div class="modal-header">
                    <h3>${Icon('plane', 20)}${Utils.esc(Lang.t('substitutePopupTitle'))}</h3>
                </div>
                <div class="modal-body substitute-popup-body">${body}</div>
                <div class="modal-footer modal-footer-visible">
                    <button class="btn-primary" id="substitute-popup-ok">${Icon('check', 16)}${Utils.esc(Lang.t('understood'))}</button>
                </div>
            </div>`;
        document.body.appendChild(modal);
        modal.querySelectorAll('.substitute-tabs .tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                modal.querySelectorAll('.substitute-tabs .tab-btn').forEach(b => b.classList.toggle('active', b === btn));
                modal.querySelectorAll('.substitute-panel').forEach(p => { p.hidden = p.dataset.idx !== btn.dataset.idx; });
            });
        });
        modal.querySelector('#substitute-popup-ok').onclick = async () => {
            for (const n of pending) await Store.markNotificationRead(n.id);
            modal.remove();
            await Notifications.refresh();
        };
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    renderAbsenceBanner: async (user) => {
        q('#absence-banner')?.remove();
        if (!user || !(user.role === 'admin' || user.role === 'superadmin')) return;
        const me = (await Store.getUsers()).find(u => u.id === user.id);
        if (!me?.absence?.active) return;
        const users = await Store.getUsers();
        const sub = me.absence.substitute ? users.find(u => u.username === me.absence.substitute) : null;
        const banner = document.createElement('div');
        banner.id = 'absence-banner';
        banner.className = 'absence-banner';
        banner.innerHTML = `
            <div class="absence-banner-text">
                <strong>${Icon('plane', 14)}${Lang.t('youAreMarkedAbsent')}</strong>
                <span>${sub ? Lang.format('substituteLabel', { name: Utils.esc(sub.name || sub.username) }) : Lang.t('noneTicketsStayInTeam')}</span>
                <span>${Utils.esc(AdminBoard.absenceInfoText(me.absence))}</span>
            </div>
            <button class="btn-secondary btn-sm" id="absence-banner-end">${Lang.t('endAbsenceButton')}</button>`;
        document.body.appendChild(banner);
        banner.querySelector('#absence-banner-end').onclick = async () => {
            await AdminBoard.setAbsence(me.username, false, null, false);
            await AdminBoard.openAbsenceReturnPopup(user);
        };
        if (window.lucide) lucide.createIcons();
    },

    // Zahl der aktuell (sichtbar) abwesenden Personen -- das Symbol erscheint nur, wenn es welche gibt.
    refreshAbsenceBadge: async () => {
        const btn = q('#btn-absence-overview');
        if (!btn) return [];
        const absences = await Store.getCurrentAbsences();
        const label = absences.length ? Lang.format('absentCountLabel', { count: absences.length }) : Lang.t('absencesTitle');
        btn.hidden = !absences.length;
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.querySelector('.notification-count').textContent = String(absences.length);
        return absences;
    },

    // Aus /absences/overview (fuer alle Admin-Konten lesbar), nicht aus der Benutzerliste: Admins ohne
    // Benutzerverwaltung bekommen dort nur das Verzeichnis ohne Abwesenheiten.
    openAbsenceOverview: async () => {
        const [current, directory] = await Promise.all([AdminBoard.refreshAbsenceBadge(), Store.getUserDirectory().catch(() => [])]);
        const users = directory;
        const absent = current.map(a => {
            const person = directory.find(u => u.id === a.userId);
            const substitute = directory.find(u => u.id === a.substituteUserId);
            return { name: person?.name, username: a.username, absence: { fromMs: a.fromMs, untilMs: a.untilMs, visible: true, substitute: substitute?.username || null } };
        });
        q('#absence-overview-modal')?.remove();
        const modal = AdminBoard.createGenericModal();
        modal.id = 'absence-overview-modal';
        modal.querySelector('.modal').classList.replace('modal-sm', 'modal-md');
        modal.querySelector('.modal-header h3').textContent = Lang.t('absencesTitle');
        modal.querySelector('#generic-save-head')?.remove();
        modal.querySelector('.modal-body').innerHTML = absent.length ? absent.map(u => {
            const sub = u.absence.substitute ? users.find(x => x.username === u.absence.substitute) : null;
            return `<div class="absence-overview-row"><div><strong>${Utils.esc(u.name || u.username)}</strong><span class="hint">${Utils.esc(AdminBoard.absenceInfoText(u.absence))}</span></div><span>${sub ? Lang.format('substituteLabel', { name: Utils.esc(sub.name || sub.username) }) : Lang.t('noneTeam')}</span></div>`;
        }).join('') : `<div class="empty-state compact">${Lang.t('noOneCurrentlyAbsent')}</div>`;
        modal.querySelector('.modal-body').insertAdjacentHTML('beforeend', `
            <div class="setting-row mt-3">
                <button type="button" class="btn-primary btn-sm" id="abs-overview-own">${Icon('plane', 15)}${Lang.t('setMyAbsence')}</button>
            </div>`);
        modal.querySelector('#abs-overview-own').onclick = () => {
            modal.classList.remove('open');
            Settings.openModal();
        };
        modal.querySelector('.modal-footer')?.remove();
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    },

    notifySubstituteAbsence: async (substitute, absentUser, transferred, addedAsParticipant) => {
        const absentName = absentUser.name || absentUser.username;
        const lines = [];
        if (transferred.length) {
            lines.push(Lang.format('takenOverAsMainResponsible', { count: transferred.length }) + transferred.map(t => `${t.ticketNumber || t.id} ${t.title}`).join('; '));
        }
        if (addedAsParticipant.length) {
            lines.push(Lang.format('addedAsParticipantLabel', { count: addedAsParticipant.length }) + addedAsParticipant.map(t => `${t.ticketNumber || t.id} ${t.title}`).join('; '));
        }
        const todos = transferred.flatMap(t => (t.todos || []).filter(todo => !todo.done).map(todo => `${t.ticketNumber || t.id}: ${todo.title}`));
        if (todos.length) lines.push(Lang.t('substituteOpenTodos') + todos.join('; '));
        const message = `${Lang.format('substituteMessage', { name: absentName })}\n` + (lines.length ? lines.join('\n') : Lang.t('substituteNoTickets'));
        await Store.addNotifications([substitute.username], { id: null }, message, null, 'absence');
        await Notifications.refresh();
    }
});
