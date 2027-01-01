/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Genehmigungen
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store, Notifications } from '../store.js';
import { UI } from '../ui.js';
import { UserDash } from '../user-dash.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // approval_status/approval_reviewer_id/... sind keine flachen Store.saveTickets-Felder --
    // Entscheidung l&auml;uft direkt über den dedizierten Endpunkt, der auch die Prüfer-Autorisierung
    // (IDOR-Schutz: nur die eingetragene Person oder Superadmin) serverseitig durchsetzt.
    decideApproval: async (ticketId, status, reason) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/approval-decision`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ decision: status, reason: reason || undefined })
        }).catch(() => null);
        if (!res || !res.ok) {
            UI.toast(res && res.status === 403 ? Lang.t('noPermissionForDecision') : Lang.t('decisionFailed'));
            return false;
        }
        Store._ticketsCache = null;
        await Notifications.refresh();
        await UserDash.refreshApprovalBadge();
        if (q('#user-tickets')) await UserDash.renderList();
        return true;
    },

    // Offene Genehmigungen der angemeldeten Person (jede Rolle) -- eigener Endpunkt: er liefert nur,
    // was fuer die Entscheidung noetig ist, und ob das volle Ticket geoeffnet werden darf.
    openApprovals: async () => {
        if (Store.modules.approvals === false) return;
        const settings = await Store.getSettings();
        const modal = AdminBoard.openDialog({ id: 'approvals-modal', title: Lang.t('approvals'), icon: 'badge-check', size: 'lg', body: '<div id="apr-list"></div>' });
        const render = async () => {
            const approvals = await Store.getPendingApprovals();
            const box = modal.querySelector('#apr-list');
            box.innerHTML = approvals.length ? approvals.map(a => `
                <details class="kb-article apr-row" open data-id="${Utils.esc(a.ticket_id)}">
                    <summary>
                        <strong>${Utils.esc(a.ticket_number || a.ticket_id)} · ${Utils.esc(a.title)}</strong>
                        <span class="hint">${Utils.esc(Lang.format('requestedBy', { name: a.requested_by || '-' }))}${a.requested_at ? ` · ${Utils.esc(Utils.fmtDate(a.requested_at))}` : ''}</span>
                    </summary>
                    ${a.request_text ? `<div class="approval-request-text"><strong>${Utils.esc(Lang.t('approvalRequestText'))}</strong><p>${Utils.esc(a.request_text)}</p></div>` : ''}
                    <div class="meta-grid">
                        <div class="meta-item"><strong>${Lang.t('priority')}</strong><span class="meta-value">${Utils.esc(Lang.prio(a.priority))}</span></div>
                        <div class="meta-item"><strong>${Lang.t('category')}</strong><span class="meta-value">${Utils.esc(a.category || '-')}</span></div>
                        <div class="meta-item"><strong>${Lang.t('approvalTicketAuthor')}</strong><span class="meta-value">${Utils.esc(a.author || '-')}</span></div>
                    </div>
                    <h4 class="section-title">${Lang.t('description')}</h4>
                    <p class="desc-text">${Utils.esc(a.description || '-')}</p>
                    <div class="apr-fields"></div>
                    ${(a.attachments || []).length ? `<div class="file-preview apr-attachments">${a.attachments.map(file => `<button type="button" class="file-chip apr-att" data-id="${Utils.esc(file.id)}" data-name="${Utils.esc(file.name)}" data-size="${Number(file.size) || 0}">${Icon('paperclip', 13)}<span>${Utils.esc(file.name)}</span></button>`).join('')}</div>` : ''}
                    <div class="field approval-comment"><label>${Lang.t('decisionCommentLabel')}</label><textarea class="apr-comment" rows="3" maxlength="5000" placeholder="${Lang.t('decisionCommentPlaceholder')}"></textarea></div>
                    ${a.can_open ? '' : `<p class="hint">${Utils.esc(Lang.t('approvalNoTicketAccess'))}</p>`}
                    <div class="aa-actions">
                        ${a.can_open ? `<button class="btn-secondary btn-sm apr-open" type="button">${Icon('external-link', 14)}${Lang.t('openTicket')}</button>` : ''}
                        <button class="btn-primary btn-sm apr-yes" type="button">${Icon('check', 14)}${Lang.t('approve')}</button>
                        <button class="btn-secondary btn-sm btn-danger apr-no" type="button">${Icon('x', 14)}${Lang.t('decline')}</button>
                    </div></details>`).join('') : `<div class="empty-state compact">${Lang.t('noOpenApprovalsHint')}</div>`;
            box.querySelectorAll('.apr-row').forEach(row => {
                const a = approvals.find(x => x.ticket_id === row.dataset.id);
                let values = {};
                try { values = a.custom_fields_json ? JSON.parse(a.custom_fields_json) : {}; } catch { values = {}; }
                const fields = Store.getCustomFieldsForCategories(a.category ? [a.category] : [], settings.customFields || {});
                if (fields.length) UI.renderCustomFieldsDisplay(row.querySelector('.apr-fields'), fields, values);
                row.querySelectorAll('.apr-att').forEach(btn => btn.onclick = () =>
                    AdminBoard.openAttachmentPreview({ attachmentId: btn.dataset.id, name: btn.dataset.name, size: Number(btn.dataset.size) || 0 }));
                const open = row.querySelector('.apr-open');
                if (open) open.onclick = async () => {
                    modal.remove();
                    await AdminBoard.openTicketForCurrentPage(a.ticket_id);
                };
                const decide = async (status, reason) => {
                    if (!(await AdminBoard.decideApproval(a.ticket_id, status, reason))) return;
                    UI.toast(Lang.t(status === 'approved' ? 'approvalGrantedToast' : 'approvalDeclinedToast'));
                    await render();
                    if (q('.kanban-board')) await AdminBoard.render();
                };
                row.querySelector('.apr-yes').onclick = () => decide('approved', row.querySelector('.apr-comment').value.trim());
                row.querySelector('.apr-no').onclick = async () => {
                    const reason = row.querySelector('.apr-comment').value.trim();
                    if (!reason) return UI.toast(Lang.t('enterAReason'));
                    await decide('rejected', reason);
                };
            });
            if (window.lucide) lucide.createIcons();
        };
        await render();
    },

    // Genehmigungsverlauf eines Tickets: Anfrage (wer, bei wem, Begruendung) und Entscheidung
    // (genehmigt/abgelehnt, von wem, Kommentar). Liefert die Eintraege (neueste zuerst).
    renderApprovalHistory: async (ticket, selector) => {
        const box = q(selector);
        if (!box) return [];
        const history = Store.modules.approvals === false ? [] : await Store.getTicketApprovals(ticket.id);
        box.hidden = !history.length;
        const status = {
            pending: ['approvalStatusPending', 'hourglass'],
            approved: ['approvalStatusApproved', 'circle-check'],
            rejected: ['approvalStatusRejected', 'circle-x']
        };
        box.innerHTML = history.length ? `
            <h4 class="section-title">${Icon('badge-check', 15)}${Utils.esc(Lang.t('approvalHistory'))}</h4>
            <ol class="approval-history-list">${history.map(entry => {
                const [labelKey, icon] = status[entry.status] || status.pending;
                return `<li class="approval-entry is-${Utils.esc(entry.status)}">
                    <div class="approval-entry-head">
                        <span class="approval-status-pill is-${Utils.esc(entry.status)}">${Icon(icon, 13)}${Utils.esc(Lang.t(labelKey))}</span>
                        <span class="hint">${Utils.esc(Lang.format('approvalRequestedLine', { by: entry.requested_by || '-', approver: entry.approver || '-', date: Utils.fmtDate(entry.requested_at) }))}</span>
                    </div>
                    ${entry.request_text ? `<div class="approval-text"><strong>${Utils.esc(Lang.t('approvalRequestText'))}</strong><p>${Utils.esc(entry.request_text)}</p></div>` : ''}
                    ${entry.decided_at && entry.status !== 'pending' ? `<p class="hint">${Utils.esc(Lang.format('approvalDecidedLine', { by: entry.decided_by || entry.approver || '-', date: Utils.fmtDate(entry.decided_at) }))}</p>` : ''}
                    ${entry.decision_text ? `<div class="approval-text"><strong>${Utils.esc(Lang.t('approvalDecisionText'))}</strong><p>${Utils.esc(entry.decision_text)}</p></div>` : ''}
                </li>`;
            }).join('')}</ol>` : '';
        if (window.lucide) lucide.createIcons();
        return history;
    },

    // Pruefen darf jedes aktive Konto (auch normale Benutzer, z.B. Vorgesetzte) -- nicht die eigene
    // Person und nicht das erstellende Konto. Normale Konten sehen dabei nur die Angaben zur
    // Genehmigung, nicht das ganze Ticket (siehe GET /api/v2/approvals).
    requestApproval: async (t) => {
        const me = await Store.currentUser();
        if (!AdminBoard.can(me, 'approvals')) return UI.toast(Lang.current === 'en' ? 'The approvals permission is required.' : 'Das Recht „Genehmigungen“ muss für dein Admin-Konto freigegeben sein.');
        if (Store.modules.approvals === false) return UI.toast(Lang.current === 'en' ? 'Approvals are disabled.' : 'Der Genehmigungsworkflow ist deaktiviert.');
        const approvers = (await Store.getUsers())
            .filter(u => u.id !== me.id && u.id !== t.authorUserId && !u.accountArchived)
            .sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username, Lang.current === 'en' ? 'en' : 'de'));
        if (!approvers.length) return UI.toast(Lang.t('noOtherApproversAvailable'));
        const modal = AdminBoard.openDialog({
            id: 'approval-request-modal',
            title: Lang.t('requestApprovalTitle'),
            icon: 'badge-check',
            size: 'sm',
            body: `<div class="field"><label>${Lang.t('approvingPerson')}</label><div id="apr-approver"></div><p class="hint">${Lang.t('approverAnyAccountHint')}</p></div>
                   <div class="field"><label for="apr-note">${Lang.t('noteLabel')}</label><textarea id="apr-note" rows="3" maxlength="5000" placeholder="${Lang.t('whatShouldBeApprovedPlaceholder')}"></textarea></div>`,
            onSave: async (m) => {
                const approverId = approverPicker.getValue();
                const note = m.querySelector('#apr-note').value.trim();
                if (!approverId) return UI.toast(Lang.t('selectApprovingPerson'));
                const res = await fetch(`/api/v2/tickets/${encodeURIComponent(t.id)}/request-approval`, {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ approver_user_id: approverId, text: note || undefined })
                }).catch(() => null);
                if (!res || !res.ok) {
                    const error = await res?.json().catch(() => ({}));
                    return UI.toast(error?.error === 'forbidden'
                        ? (Lang.current === 'en' ? 'You do not have approval permission for this ticket.' : 'Dein Konto hat keine Genehmigungsberechtigung für dieses Ticket.') : Lang.t('requestApprovalFailed'));
                }
                Store._ticketsCache = null;
                await Notifications.refresh();
                m.remove();
                UI.toast(Lang.t('approvalRequestedToast'));
                await AdminBoard.openModal(t.id);
                await AdminBoard.render();
            }
        });
        const roleLabel = u => u.role === 'user' ? '' : ` · ${u.role === 'superadmin' ? 'Superadmin' : 'Admin'}`;
        const owner = (await Store.getUsers()).find(u => u.username === t.author);
        const preselect = (owner?.supervisor && approvers.some(u => u.username === owner.supervisor))
            ? approvers.find(u => u.username === owner.supervisor)?.id
            : (approvers.find(u => u.id === owner?.supervisorUserId)?.id || '');
        const approverPicker = UI.createMultiSelect(modal.querySelector('#apr-approver'), approvers.map(u => ({ value: u.id, label: `${u.name || u.username}${roleLabel(u)}` })), preselect, null, { single: true, emptyLabel: Lang.t('pleaseChoose') });
        return modal;
    }
});
