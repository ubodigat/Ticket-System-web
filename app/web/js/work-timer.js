import { Store } from './store.js';
import { AdminBoard } from './admin-board.js';
import { UI } from './ui.js';
import { Icon, Utils, q } from './utils.js';
import { Lang } from './lang.js';
import { insertMarkdownText, insertMarkdownList } from './ticket-helpers.js';
const t = (de, en) => Lang.current === 'en' ? en : de;
async function request(path = '', body) {
    const response = await fetch('/api/v2/work-timer' + path, { credentials: 'same-origin',
        ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || t('Zeiterfassung fehlgeschlagen.', 'Time tracking failed.'));
    return value;
}
const pad = value => String(value).padStart(2, '0');
const stamp = value => `${Utils.fmtDateOnly(value)} ${Utils.fmtTimeOnly(value)}`;
// Eintragsarten wie im Loesungs-Tab des Tickets.
const SOLUTION_TYPES = [['Ursache', 'noteTypeCause', 'search', 'cause'], ['Maßnahme', 'noteTypeMeasure', 'wrench', 'measure'], ['Lösung', 'noteTypeSolution', 'lightbulb', 'solution']];
export const WorkTimer = {
    timer: null,
    ticket: null,
    activityTimerId: null,
    activityRequired: true,
    activityCleanup: null,
    indicatorTick: null,
    closeActivity() {
        WorkTimer.activityCleanup?.(); WorkTimer.activityCleanup = null; WorkTimer.activityTimerId = null;
    },
    async init() {
        const user = await Store.currentUser();
        if (!['admin', 'superadmin'].includes(user?.role)) return;
        WorkTimer.activityRequired = (await Store.getSettings()).timeTrackingConfig?.requireActivity !== false;
        await WorkTimer.refresh();
        // Refresh across tabs without trusting client timestamps for billing.
        window.addEventListener('focus', () => WorkTimer.refresh().catch(error => UI.toast(error.message)));
    },
    // Ticketnummer/Titel fuer Navbar-Anzeige und Dokumentationsdialog.
    async loadTicket() {
        const id = WorkTimer.timer?.ticket_id;
        if (!id) { WorkTimer.ticket = null; return null; }
        if (WorkTimer.ticket?.id !== id) WorkTimer.ticket = await Store.getTicketById(id).catch(() => null);
        return WorkTimer.ticket;
    },
    ticketLabel() {
        if (WorkTimer.timer?.todo_id) return t('Eigene Aufgabe', 'Personal task');
        const ticket = WorkTimer.ticket;
        if (!ticket) return t('Ticket wird geladen …', 'Loading ticket …');
        return [ticket.ticketNumber, ticket.title].filter(Boolean).join(' · ');
    },
    async refresh() {
        WorkTimer.timer = (await request()).timer;
        if (WorkTimer.activityTimerId && WorkTimer.timer?.id !== WorkTimer.activityTimerId) WorkTimer.closeActivity();
        await WorkTimer.loadTicket();
        WorkTimer.renderButton();
        WorkTimer.renderIndicator();
        document.dispatchEvent(new Event('work-timer-changed'));
        if (WorkTimer.timer?.stopped_at) WorkTimer.requireActivity();
    },
    // Rote, gut sichtbare Anzeige in der Navigationsleiste, solange eine Zeiterfassung laeuft oder
    // noch dokumentiert werden muss -- damit sie nicht vergessen wird.
    renderIndicator() {
        clearInterval(WorkTimer.indicatorTick);
        WorkTimer.indicatorTick = null;
        const host = q('.topbar-right');
        const timer = WorkTimer.timer;
        AdminBoard.activeTimer = timer ? { ticketId: timer.ticket_id, stopped: !!timer.stopped_at } : null;
        AdminBoard.syncTimerBadges();
        let pill = q('#topbar-work-timer');
        if (!host || !timer) { pill?.remove(); return; }
        if (!pill) {
            pill = document.createElement('button');
            pill.type = 'button'; pill.id = 'topbar-work-timer'; pill.className = 'work-timer-indicator';
            pill.innerHTML = '<span class="work-timer-dot" aria-hidden="true"></span><span class="work-timer-time"></span><span class="work-timer-ticket"></span>';
            host.insertBefore(pill, host.firstChild);
        }
        const stopped = !!timer.stopped_at;
        pill.classList.toggle('is-pending', stopped);
        const ticketEl = pill.querySelector('.work-timer-ticket');
        ticketEl.textContent = WorkTimer.ticket?.ticketNumber || '';
        ticketEl.hidden = !ticketEl.textContent;
        const timeEl = pill.querySelector('.work-timer-time');
        const update = () => {
            if (stopped) { timeEl.textContent = t('Tätigkeit dokumentieren', 'Document activity'); return; }
            const seconds = Math.max(0, Math.floor((Date.now() - new Date(timer.started_at).getTime()) / 1000));
            timeEl.textContent = `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
        };
        update();
        const label = stopped
            ? t(`Zeiterfassung gestoppt – Tätigkeit dokumentieren (${WorkTimer.ticketLabel()})`, `Timer stopped – document activity (${WorkTimer.ticketLabel()})`)
            : t(`Zeiterfassung läuft seit ${stamp(timer.started_at)} – ${WorkTimer.ticketLabel()}`, `Timer running since ${stamp(timer.started_at)} – ${WorkTimer.ticketLabel()}`);
        pill.title = label;
        pill.setAttribute('aria-label', label);
        // Auf dem Benutzer-Dashboard gibt es kein Admin-Ticketfenster -- dann zum Admin-Board wechseln.
        pill.onclick = () => stopped ? WorkTimer.requireActivity() : timer.todo_id ? WorkTimer.toggleTarget({ todoId: timer.todo_id })
            : q('#ticket-modal') ? AdminBoard.openModal(timer.ticket_id) : window.location.assign('admin.html');
        if (!stopped) WorkTimer.indicatorTick = setInterval(update, 1000);
    },
    async toggleTarget(target) {
        await WorkTimer.refresh();
        if (WorkTimer.timer?.stopped_at) return WorkTimer.requireActivity();
        const matches = WorkTimer.timer && (target.ticketId ? WorkTimer.timer.ticket_id === target.ticketId : WorkTimer.timer.todo_id === target.todoId);
        if (WorkTimer.timer && !matches) return UI.toast(t('Beende zuerst die laufende Zeiterfassung.', 'Finish the running timer first.'));
        WorkTimer.timer = matches ? (await request(`/${WorkTimer.timer.id}/stop`, {})).timer : (await request('', target)).timer;
        await WorkTimer.loadTicket(); WorkTimer.renderButton(); WorkTimer.renderIndicator();
        document.dispatchEvent(new Event('work-timer-changed'));
        if (WorkTimer.timer.stopped_at) WorkTimer.requireActivity();
        else UI.toast(t('Zeiterfassung läuft.', 'Timer started.'));
    },
    renderButton(ticketId = AdminBoard.currentTicketId) {
        const print = document.querySelector('#m-print');
        if (!print) return;
        let button = document.querySelector('#m-work-timer');
        if (!button) {
            button = document.createElement('button'); button.id = 'm-work-timer'; button.type = 'button'; button.className = 'btn-ghost btn-icon';
            print.before(button);
        }
        const timer = WorkTimer.timer;
        button.classList.toggle('is-timer-running', !!timer && !timer.stopped_at);
        button.classList.toggle('is-timer-pending', !!timer?.stopped_at);
        button.innerHTML = Icon(timer ? 'square' : 'play', 18);
        const label = timer ? t('Zeiterfassung beenden und Tätigkeit dokumentieren', 'Stop timer and document activity') : t('Zeiterfassung starten', 'Start timer');
        button.title = label; button.setAttribute('aria-label', label);
        button.onclick = async () => {
            button.disabled = true;
            try {
                if (WorkTimer.timer?.stopped_at) return WorkTimer.requireActivity();
                await WorkTimer.toggleTarget({ ticketId });
            } catch (error) { UI.toast(error.message); await WorkTimer.refresh(); }
            finally { button.disabled = false; }
        };
        if (window.lucide) window.lucide.createIcons();
    },
    requireActivity() {
        if (document.querySelector('#work-timer-required')) return;
        const timer = WorkTimer.timer;
        const overlay = document.createElement('div'); overlay.id = 'work-timer-required'; overlay.className = 'modal-overlay open work-timer-dialog';
        const start = new Date(timer.started_at);
        const end = new Date(timer.stopped_at);
        const minutes = Math.max(1, Math.ceil((end - start) / 60000));
        const period = Utils.fmtPeriod(start, end);
        overlay.innerHTML = `<form class="modal" role="dialog" aria-modal="true" aria-labelledby="work-timer-title">
            <div class="modal-header"><h3 id="work-timer-title">${Utils.esc(t('Tätigkeit dokumentieren', 'Document activity'))}</h3></div>
            <div class="modal-body">
            <dl class="work-timer-summary">
                <div><dt>${Utils.esc(t('Ticket', 'Ticket'))}</dt><dd id="work-timer-ticket"></dd></div>
                <div><dt>${Utils.esc(t('Zeitraum', 'Period'))}</dt><dd>${Utils.esc(period)}</dd></div>
                <div><dt>${Utils.esc(t('Gemessen', 'Measured'))}</dt><dd>${minutes} ${Utils.esc(t(minutes === 1 ? 'Minute' : 'Minuten', minutes === 1 ? 'minute' : 'minutes'))}</dd></div>
            </dl>
            <label for="work-minutes">${Utils.esc(t('Erfasste Zeit (Minuten)', 'Recorded time (minutes)'))}</label>
            <input id="work-minutes" type="number" min="1" max="20160" step="1" required value="${minutes}" aria-describedby="work-minutes-hint">
            <p class="hint" id="work-minutes-hint">${Utils.esc(t('Bei Bedarf anpassen, z. B. wenn das Stoppen vergessen wurde. Eine Änderung wird im Ticket-Protokoll vermerkt.', 'Adjust if needed, e.g. if you forgot to stop the timer. Changes are recorded in the ticket log.'))}</p>
            <p>${Utils.esc(WorkTimer.activityRequired ? t('Bitte beschreibe deine Tätigkeit, um die Zeiterfassung abzuschließen.', 'Describe your activity to finish tracking.') : t('Optional: kurz beschreiben, was du gemacht hast.', 'Optional: briefly describe what you did.'))}</p>
            <label for="work-activity">${Utils.esc(WorkTimer.activityRequired ? t('Tätigkeit (Pflichtfeld)', 'Activity (required)') : t('Tätigkeit (optional)', 'Activity (optional)'))}</label><textarea id="work-activity"${WorkTimer.activityRequired ? ' required' : ''} maxlength="4000"></textarea>
            <fieldset class="work-solution">
                <legend>${Utils.esc(t('Lösungsdokumentation (optional)', 'Solution documentation (optional)'))}</legend>
                <div class="solution-type-picker" role="radiogroup" aria-label="${Utils.esc(Lang.t('entryTypeTitle'))}">${SOLUTION_TYPES.map(([value, key, icon, tone]) =>
                    `<label class="solution-type-option type-${tone}"><input type="radio" name="work-solution-type" value="${value}"${value === 'Maßnahme' ? ' checked' : ''}>${Icon(icon, 14)}<span>${Utils.esc(Lang.t(key))}</span></label>`).join('')}</div>
                <div class="note-toolbar">${[['bold', 'bold', t('Fett', 'Bold')], ['italic', 'italic', t('Kursiv', 'Italic')], ['list', 'list', t('Liste', 'List')], ['numbered', 'list-ordered', t('Nummerierte Liste', 'Numbered list')]].map(([kind, icon, label]) =>
                    `<button type="button" class="btn-ghost btn-icon btn-sm" data-format="${kind}" title="${Utils.esc(label)}" aria-label="${Utils.esc(label)}">${Icon(icon, 15)}</button>`).join('')}</div>
                <textarea id="work-solution" maxlength="10000" aria-label="${Utils.esc(t('Lösungsschritt', 'Solution step'))}" placeholder="${Utils.esc(Lang.t('solutionComposerPlaceholder'))}"></textarea>
                <label class="check-row" id="work-solution-final-row" hidden><input type="checkbox" id="work-solution-final"><span>${Utils.esc(Lang.t('markAsFinalSolution'))}</span></label>
            </fieldset><p role="alert"></p>
            <div class="modal-footer"><button class="btn-primary" type="submit">${Utils.esc(t('Zeit und Dokumentation speichern', 'Save time and documentation'))}</button></div></div></form>`;
        const solutionInput = overlay.querySelector('#work-solution');
        if (timer.todo_id) overlay.querySelector('.work-solution').hidden = true;
        overlay.querySelectorAll('[data-format]').forEach(btn => btn.onclick = () => {
            if (btn.dataset.format === 'bold') insertMarkdownText(solutionInput, '**');
            else if (btn.dataset.format === 'italic') insertMarkdownText(solutionInput, '*');
            else insertMarkdownList(solutionInput, btn.dataset.format === 'numbered');
        });
        UI.bindListContinuation(solutionInput);
        const solutionType = () => overlay.querySelector('input[name="work-solution-type"]:checked')?.value || 'Maßnahme';
        const syncSolutionType = () => {
            const isSolution = solutionType() === 'Lösung';
            overlay.querySelector('#work-solution-final-row').hidden = !isSolution;
            if (!isSolution) overlay.querySelector('#work-solution-final').checked = false;
        };
        overlay.querySelectorAll('input[name="work-solution-type"]').forEach(radio => radio.onchange = syncSolutionType);
        const ticketEl = overlay.querySelector('#work-timer-ticket');
        ticketEl.textContent = WorkTimer.ticketLabel();
        if (!WorkTimer.ticket) WorkTimer.loadTicket().then(() => { ticketEl.textContent = WorkTimer.ticketLabel(); }).catch(() => {});
        const guard = event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); }
            if (event.key === 'Tab') {
                const controls = [...overlay.querySelectorAll('input,textarea,button')].filter(control => !control.disabled);
                const first = controls[0], last = controls.at(-1);
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        };
        document.addEventListener('keydown', guard, true);
        const background = [...document.body.children].filter(node => node instanceof HTMLElement && !node.inert && node.tagName !== 'SCRIPT');
        background.forEach(node => { node.inert = true; });
        document.body.appendChild(overlay);
        if (window.lucide) window.lucide.createIcons();
        WorkTimer.activityTimerId = timer.id;
        WorkTimer.activityCleanup = () => { overlay.remove(); document.removeEventListener('keydown', guard, true); background.forEach(node => { node.inert = false; }); };
        overlay.querySelector('form').onsubmit = async event => {
            event.preventDefault(); const activity = overlay.querySelector('#work-activity').value.trim();
            if (!activity && WorkTimer.activityRequired) { overlay.querySelector('#work-activity').focus(); return; }
            const minutesInput = overlay.querySelector('#work-minutes');
            const recorded = Number(minutesInput.value);
            if (!Number.isInteger(recorded) || recorded < 1 || recorded > 20160) { minutesInput.focus(); minutesInput.reportValidity(); return; }
            const button = overlay.querySelector('button[type="submit"]'); button.disabled = true;
            try {
                const result = await request(`/${timer.id}/complete`, { activity, minutes: recorded, solution: solutionInput.value.trim(),
                    solution_type: solutionType(), solution_final: overlay.querySelector('#work-solution-final').checked });
                WorkTimer.closeActivity();
                WorkTimer.timer = null; WorkTimer.ticket = null;
                WorkTimer.renderButton();
                WorkTimer.renderIndicator();
                document.dispatchEvent(new Event('work-timer-changed'));
                if (result.ticketId && q('#ticket-modal')) await AdminBoard.openModal(result.ticketId);
                UI.toast(t('Zeit und Dokumentation gespeichert.', 'Time and documentation saved.'));
            } catch (error) {
                if (error.message === 'timer_not_stopped') await WorkTimer.refresh().catch(() => {});
                if (overlay.isConnected) overlay.querySelector('[role="alert"]').textContent = error.message;
            }
            finally { button.disabled = false; }
        };
        overlay.querySelector('#work-activity').focus();
    }
};
