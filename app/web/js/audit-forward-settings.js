/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Aufbewahrung & Löschung (nur Superadmins): Regeln fuer Tickets, Anhaenge, Konten
// Systemeinstellungen > Aufbewahrung & Löschung: Systemprotokoll laufend an ein zentrales Protokollsystem (SIEM) uebertragen.
// Der Server prueft Zertifikat und Verbindung mit einer Testnachricht, bevor er speichert (domain/auditForward.ts).
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { UI } from './ui.js';

const t = (key, values) => Utils.esc(values ? Lang.format(key, values) : Lang.t(key));
const ERRORS = { wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode', totp_code_required: 'invalidMfaCode', rate_limited: 'backupRateLimited',
    invalid_host: 'siemErrorHost', invalid_certificate: 'siemErrorCa', certificate_untrusted: 'siemErrorCertificate', unreachable: 'siemErrorUnreachable' };

const request = async (method, body) => {
    const res = await fetch('/api/v2/system/audit-forward', {
        method, credentials: 'same-origin', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
    }).catch(() => null);
    const payload = await res?.json().catch(() => ({})) ?? {};
    return { ...payload, ok: !!res?.ok, error: res?.status === 429 ? 'rate_limited' : payload.error };
};

function showState({ config, state }) {
    const line = q('#siem-state');
    if (!line) return;
    if (!config.enabled) line.textContent = Lang.t('siemOff');
    else if (state?.error) line.textContent = `${Lang.t('siemFailing')} ${Lang.t(ERRORS[state.error] || 'siemErrorUnreachable')}`;
    else line.textContent = Lang.format('siemOn', { target: `${config.host}:${config.port}` })
        + (state?.lastSuccessAt ? ` ${Lang.format('siemLast', { date: Utils.fmtDate(state.lastSuccessAt) })}` : '');
}

export const AuditForwardSettings = {
    markup: () => `
        <div class="settings-section-title">${t('siemTitle')}</div>
        <div><p class="hint">${t('siemHint')}</p>
            <label class="check-row"><input type="checkbox" id="siem-enabled"><span>${t('siemEnable')}</span></label>
            <div class="form-grid" id="siem-fields">
                <div class="field"><label for="siem-host">${t('siemHost')}</label><input id="siem-host" type="text" maxlength="253" autocomplete="off" spellcheck="false" placeholder="siem.example.com"></div>
                <div class="field"><label for="siem-port">${t('siemPort')}</label><input id="siem-port" type="number" min="1" max="65535" step="1"></div>
                <div class="field siem-ca"><label for="siem-ca">${t('siemCa')}</label><textarea id="siem-ca" rows="3" maxlength="20000" class="mono" spellcheck="false" placeholder="-----BEGIN CERTIFICATE-----"></textarea><p class="hint">${t('siemCaHint')}</p></div></div>
            <div class="setting-row"><span class="hint" id="siem-state" role="status"></span>
                <button class="btn-secondary btn-sm" id="siem-save" type="button">${Icon('check', 15)}${t('siemSave')}</button></div></div>`,
    open: async confirmStepUp => {
        const result = await request('GET');
        if (!q('#siem-save')) return;
        if (!result.ok) { q('#siem-state').textContent = Lang.t('siemLoadFailed'); return; }
        const { config } = result;
        const sync = () => { q('#siem-fields').hidden = !q('#siem-enabled').checked; };
        q('#siem-enabled').checked = config.enabled;
        q('#siem-host').value = config.host;
        q('#siem-port').value = config.port;
        q('#siem-ca').value = config.caPem;
        q('#siem-enabled').onchange = sync;
        sync();
        showState(result);
        q('#siem-save').onclick = async () => {
            const next = { enabled: q('#siem-enabled').checked, host: q('#siem-host').value.trim(), port: Number(q('#siem-port').value) || 6514, caPem: q('#siem-ca').value.trim() };
            if (next.enabled && !next.host) return UI.toast(Lang.t('siemErrorHost'));
            const stepUp = await confirmStepUp(Lang.t(next.enabled ? 'siemConfirmOn' : 'siemConfirmOff'));
            if (!stepUp) return;
            const button = q('#siem-save');
            button.disabled = true;
            const saved = await request('PUT', { config: next, password: stepUp.password, totp_code: stepUp.totpCode || undefined });
            button.disabled = false;
            if (!saved.ok) return UI.toast(Lang.t(ERRORS[saved.error] || 'saveFailed'));
            UI.toast(Lang.t('siemSaved'));
            showState({ config: saved.config });
        };
    }
};
