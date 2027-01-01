/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Adresse & HTTPS (nur Superadmins): Adresse, Zertifikat, vorgeschalteter Proxy und
// Virenscanner. Uebernommen wird sofort und ohne Neustart; ueber die IP-Adresse des Servers bleibt die
// Oberflaeche immer erreichbar, ein Tippfehler sperrt also niemanden aus.
import { q, Icon, Utils } from './utils.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { UI } from './ui.js';
import { AdminBoard } from './admin-board.js';
import { CertificateGuide, cleanAddress } from './certificate-guide.js';

const ERROR_KEYS = {
    wrong_password: 'wrongPassword', invalid_totp_code: 'invalidMfaCode',
    web_config_rejected: 'serverErrorRejected', web_server_unreachable: 'serverErrorUnreachable', web_change_in_progress: 'serverErrorBusy',
    acme_needs_443: 'serverErrorAcmePort', server_settings_unavailable: 'serverUnavailable', antivirus_not_enough_memory: 'serverErrorMemory',
    certificate_invalid: 'serverErrorCertInvalid', certificate_expired: 'serverErrorCertExpired', certificate_host_mismatch: 'serverErrorCertHost',
    key_invalid: 'serverErrorKeyInvalid', key_encrypted: 'serverErrorKeyEncrypted', key_mismatch: 'serverErrorKeyMismatch',
    certificate_not_served: 'serverErrorNotServed',
    dns_token_required: 'serverErrorDnsTokenRequired', dns_token_invalid: 'serverErrorDnsTokenInvalid', dns_token_rejected: 'serverErrorDnsTokenRejected',
    dns_token_no_access: 'serverErrorDnsTokenAccess', dns_zone_not_found: 'serverErrorDnsZone', dns_provider_unreachable: 'serverErrorDnsUnreachable'
};
const FIELD_KEYS = {
    invalid_address: 'serverFieldAddress', domain_required: 'serverFieldDomainRequired', domain_not_public: 'serverFieldDomainNotPublic',
    address_required: 'serverFieldAddressRequired', email_required: 'serverFieldEmail', invalid_email: 'serverFieldEmail', invalid_proxy: 'serverFieldProxy'
};

let timer;
// Nach einem Adresswechsel: das bisherige Stammzertifikat gilt fuer die neue Adresse nicht.
let caReplaced = false;
let confirmStepUp = async () => null;
const t = (key, values) => Utils.esc(values ? Lang.format(key, values) : Lang.t(key));
const active = () => q('#sys-domain.active');
const schedule = ms => { clearTimeout(timer); timer = setTimeout(() => { if (active()) refresh(); }, ms); };
const ipUrl = web => `https://${web.serverAddresses[0] || '–'}${web.httpsPort === 443 ? '' : `:${web.httpsPort}`}`;
const isAcme = kind => kind === 'letsencrypt' || kind === 'letsencrypt_dns';
const icons = () => { if (window.lucide) lucide.createIcons(); };

function renderStatus(web) {
    const area = q('#sys-domain-status');
    const served = web.served;
    const trusted = served && web.certificate !== 'internal' && web.address;
    const waiting = isAcme(web.certificate) && !served;
    const notes = [];
    // Eigenes Zertifikat: nicht nur anzeigen, was hochgeladen wurde, sondern was beim Browser ankommt.
    const daysLeft = served ? (new Date(served.validTo) - Date.now()) / 86400000 : null;
    const own = web.certificate === 'custom' && served;
    const expired = own && daysLeft <= 0;
    const delivery = waiting ? t('serverCertPending') : isAcme(web.certificate) ? t('serverDeliveryActive')
        : !own ? '' : expired ? t('serverCertExpiredShort') : web.delivery ? t(web.delivery.active ? 'serverDeliveryActive' : 'serverDeliveryInactive') : '';
    if (expired) notes.push(['danger', t('serverCertExpired', { address: ipUrl(web) })]);
    else {
        if (own && web.delivery && !web.delivery.active) notes.push(['danger', t('serverDeliveryInactiveText', { name: web.address })]);
        if (own && web.delivery?.active && !web.delivery.trusted) notes.push(['warning', t('serverCertUntrusted')]);
        if (own && daysLeft < 21) notes.push(['warning', t('serverCertExpires', { date: Utils.fmtDate(served.validTo) })]);
    }
    if (web.error && isAcme(web.certificate) && web.error !== 'web_config_rejected') notes.push(['danger', `${t(web.certificate === 'letsencrypt' ? 'serverCertFailed' : 'serverCertFailedDns')}<br><code>${Utils.esc(web.error)}</code>`]);
    else if (web.error) notes.push(['danger', t('serverStartedWithDefaults')]);
    else if (waiting) notes.push(['info', t(web.certificate === 'letsencrypt' ? 'serverCertWaiting' : 'serverCertWaitingDns')]);
    if (Array.isArray(web.dns) && !web.proxy) {
        if (!web.dns.length) notes.push(['warning', t('serverDnsMissing', { name: web.address })]);
        else if (web.certificate !== 'letsencrypt' && !web.dns.some(address => web.serverAddresses.includes(address))) {
            notes.push(['warning', t('serverDnsOther', { name: web.address, address: web.dns.join(', ') })]);
        }
    }
    const certificate = waiting ? t('serverCertPending') : trusted
        ? t('serverCertIssued', { issuer: served.issuer || '–', date: Utils.fmtDate(served.validTo) }) : t('serverCertInternal');
    area.innerHTML = `<dl class="sys-info-list">
            <div class="sys-info-row"><dt>${t('serverReachable')}</dt><dd><a href="${Utils.esc(web.url)}" target="_blank" rel="noopener">${Utils.esc(web.url)}</a></dd></div>
            <div class="sys-info-row"><dt>${t('serverCertificate')}</dt><dd>${certificate}</dd></div>
            ${delivery ? `<div class="sys-info-row"><dt>${t('serverDelivery')}</dt><dd>${delivery}</dd></div>` : ''}
            <div class="sys-info-row"><dt>${t('serverRenewal')}</dt><dd>${own ? t('serverRenewalManual', { date: Utils.fmtDate(served.validTo) }) : t('serverRenewalAuto')}</dd></div>
        </dl>
        ${notes.map(([kind, html]) => `<div class="callout callout-${kind}">${html}</div>`).join('')}`;
    if (waiting) schedule(5000);
}

function renderForm(web) {
    const box = q('#sys-domain-form');
    const serverAddress = web.serverAddresses[0] || '';
    const options = [['internal', 'serverCertOptionInternal'], ['letsencrypt_dns', 'serverCertOptionDns'], ['letsencrypt', 'serverCertOptionLetsEncrypt'], ['custom', 'serverCertOptionCustom']];
    box.innerHTML = `
        <div class="field"><label for="srv-address">${t('serverAddress')}</label>
            <input id="srv-address" type="text" maxlength="300" autocomplete="off" spellcheck="false" placeholder="helpdesk.example.com" value="${Utils.esc(web.address || '')}">
            <p class="hint">${t('serverAddressHint', { address: serverAddress || '–' })}</p></div>
        <div class="field"><label for="srv-certificate">${t('serverCertificate')}</label>
            <select id="srv-certificate">${options.map(([value, key]) => `<option value="${value}"${web.certificate === value ? ' selected' : ''}>${t(key)}</option>`).join('')}</select>
            <p class="hint" id="srv-certificate-hint"></p></div>
        <div class="srv-guides">
            <button class="btn-secondary btn-sm" id="srv-guide-cloudflare" type="button">${Icon('book-open', 15)}${t('cloudflareGuideButton')}</button>
            <button class="btn-secondary btn-sm" id="srv-guide-certbot" type="button">${Icon('book-open', 15)}${t('certbotGuideButton')}</button></div>
        <div data-for="letsencrypt_dns" class="field"><label for="srv-dns-token">${t('serverDnsToken')}</label>
            <input id="srv-dns-token" type="password" maxlength="300" autocomplete="off" spellcheck="false"${web.dnsToken ? ` placeholder="${t('serverDnsTokenStored')}"` : ''}>
            <p class="hint">${t('serverDnsTokenHint')}</p></div>
        <div data-for="letsencrypt letsencrypt_dns" class="field"><label for="srv-email">${t('serverEmail')}</label>
            <input id="srv-email" type="email" maxlength="254" autocomplete="off" placeholder="it@example.com" value="${Utils.esc(web.email || '')}">
            <p class="hint">${t('serverEmailHint')}</p></div>
        <div data-for="custom" class="form-grid">
            <div class="field"><label for="srv-cert-file">${t('serverCertFile')}</label><input id="srv-cert-file" class="file-input-visible" type="file" accept=".pem,.crt,.cer,application/x-pem-file"></div>
            <div class="field"><label for="srv-key-file">${t('serverKeyFile')}</label><input id="srv-key-file" class="file-input-visible" type="file" accept=".pem,.key,application/x-pem-file"></div>
        </div>
        <label class="check-row"><input type="checkbox" id="srv-behind-proxy"${web.proxy ? ' checked' : ''}><span><strong>${t('serverBehindProxy')}</strong><small>${t('serverBehindProxyHint')}</small></span></label>
        <div class="field" id="srv-proxy-field"><label for="srv-proxy">${t('serverProxy')}</label>
            <input id="srv-proxy" type="text" maxlength="20" autocomplete="off" spellcheck="false" placeholder="127.0.0.1" value="${Utils.esc(web.proxy || '')}">
            <p class="hint">${t('serverProxyHint', { port: web.httpsPort })}</p></div>
        <label class="check-row"><input type="checkbox" id="srv-pq-only"${web.pqOnly ? ' checked' : ''}><span><strong>${t('serverPqOnly')}</strong><small>${t('serverPqOnlyHint')}</small></span></label>
        <p class="callout callout-danger" id="srv-error" role="alert" hidden></p>`;
    const update = () => {
        const kind = q('#srv-certificate').value;
        q('#srv-certificate-hint').textContent = Lang.t({ internal: 'serverCertHintInternal', letsencrypt: 'serverCertHintLetsEncrypt', letsencrypt_dns: 'serverCertHintDns', custom: 'serverCertHintCustom' }[kind]);
        box.querySelectorAll('[data-for]').forEach(element => { element.hidden = !element.dataset.for.split(' ').includes(kind); });
        q('#srv-proxy-field').hidden = !q('#srv-behind-proxy').checked;
    };
    q('#srv-certificate').onchange = update;
    q('#srv-behind-proxy').onchange = update;
    q('#srv-guide-certbot').onclick = () => CertificateGuide.certbot(serverAddress, web.httpsPort);
    q('#srv-guide-cloudflare').onclick = () => CertificateGuide.cloudflare(serverAddress, web.httpsPort);
    update();
}

function renderCa(web) {
    q('#sys-domain-ca').innerHTML = web.caFingerprint ? `${caReplaced ? `<div class="callout callout-warning" role="status">${t('serverCaReplaced')}</div>` : ''}<details class="srv-ca"${caReplaced ? ' open' : ''}><summary>${t('serverCaTitle')}</summary>
        <p>${t('serverCaText')}</p>
        <p class="hint">${t('serverCaScope')}</p>
        <p><a class="btn-secondary btn-sm" href="/ticket-system-ca.crt" download>${Icon('download', 15)}${t('serverCaDownload')}</a></p>
        <p class="hint">${t('serverCaFingerprint')} <code>${Utils.esc(web.caFingerprint)}</code></p></details>` : '';
}

function renderAntivirus(antivirus) {
    const states = { off: ['serverAvOff', ''], preparing: ['serverAvPreparing', 'info'], ready: ['serverAvReady', 'success'], failed: ['serverAvFailed', 'danger'] };
    const [key, kind] = states[antivirus.state] || states.off;
    const tooSmall = !antivirus.enabled && antivirus.freeMb !== null && antivirus.freeMb < antivirus.requiredMb;
    q('#sys-domain-antivirus').innerHTML = `
        <p class="hint">${t('serverAvHint')}</p>
        ${kind ? `<div class="callout callout-${kind}">${t(key)}</div>` : ''}
        ${tooSmall ? `<div class="callout callout-warning">${t('serverAvMemory', { required: (antivirus.requiredMb / 1024).toLocaleString(Lang.current), free: (antivirus.freeMb / 1024).toLocaleString(Lang.current, { maximumFractionDigits: 1 }) })}</div>` : ''}
        <div class="setting-row"><span>${t(antivirus.enabled ? 'serverAvOn' : 'serverAvOff')}</span>
            <button class="btn-secondary btn-sm" id="srv-antivirus" type="button"${tooSmall ? ' disabled' : ''}>${t(antivirus.enabled ? 'serverAvDisable' : 'serverAvEnable')}</button></div>`;
    q('#srv-antivirus').onclick = () => toggleAntivirus(!antivirus.enabled);
    if (antivirus.enabled && antivirus.state !== 'ready') schedule(5000);
    if (antivirus.enabled && antivirus.state === 'ready') {
        q('#sys-domain-antivirus').insertAdjacentHTML('beforeend', '<div id="srv-av-report" class="av-report"></div>');
        renderAntivirusReport();
    }
}

// Signaturen aelter als zwei Tage gelten als veraltet (freshclam aktualisiert normalerweise mehrmals taeglich).
const SIGNATURES_STALE_MS = 2 * 86400000;
async function renderAntivirusReport() {
    const box = q('#srv-av-report');
    if (!box) return;
    const report = await Store.getAntivirusReport();
    if (!q('#srv-av-report')) return;
    if (!report) { box.innerHTML = `<div class="callout callout-warning">${t('serverAvReportFailed')}</div>`; return; }
    const scanner = report.scanner || {};
    const stats = report.stats || {};
    const date = value => (value ? Utils.esc(Utils.fmtDate(value)) : '–');
    const age = scanner.signaturesDate ? Date.now() - new Date(scanner.signaturesDate).getTime() : null;
    const stale = age !== null && age > SIGNATURES_STALE_MS;
    const card = (label, value, small = '', tone = '') => `<div class="summary-card${tone ? ` is-${tone}` : ''}"><span>${t(label)}</span><strong>${value}</strong><small>${small}</small></div>`;
    box.innerHTML = `
        ${!scanner.reachable ? `<div class="callout callout-danger">${t('serverAvUnreachable')}</div>` : ''}
        ${stale ? `<div class="callout callout-warning">${t('serverAvSignaturesStale', { date: Utils.fmtDate(scanner.signaturesDate) })}</div>` : ''}
        <div class="settings-summary-grid">
            ${card('serverAvScanned', Utils.esc(String(stats.scanned ?? 0)), t('serverAvSince', { date: Utils.fmtDate(stats.since) }))}
            ${card('serverAvClean', Utils.esc(String(stats.clean ?? 0)), '', 'success')}
            ${card('serverAvBlocked', Utils.esc(String(stats.infected ?? 0)), '', stats.infected ? 'danger' : '')}
            ${card('serverAvErrors', Utils.esc(String(stats.failed ?? 0)), '', stats.failed ? 'warning' : '')}
        </div>
        <dl class="sys-info-list">
            <div class="sys-info-row"><dt>${t('serverAvEngine')}</dt><dd>${Utils.esc(scanner.engine ? `ClamAV ${scanner.engine}` : '–')}</dd></div>
            <div class="sys-info-row"><dt>${t('serverAvSignatures')}</dt><dd>${Utils.esc(scanner.signatures || '–')}${scanner.signaturesDate ? ` · ${date(scanner.signaturesDate)}` : ''}</dd></div>
            <div class="sys-info-row"><dt>${t('serverAvLastScan')}</dt><dd>${date(stats.lastScanAt)}</dd></div>
            <div class="sys-info-row"><dt>${t('serverAvRecent')}</dt><dd>${(stats.recentDetections || []).length
                ? `<ul class="av-detections">${stats.recentDetections.map(item => `<li><code>${Utils.esc(item.signature)}</code><span>${date(item.at)}</span></li>`).join('')}</ul>`
                : t('serverAvNoDetections')}</dd></div>
        </dl>
        <div class="setting-row"><span class="hint" id="srv-av-test-result">${t('serverAvSelfTestHint')}</span>
            <button class="btn-secondary btn-sm" id="srv-av-test" type="button"${scanner.reachable ? '' : ' disabled'}>${Icon('shield-check', 15)}${t('serverAvSelfTest')}</button></div>`;
    q('#srv-av-test').onclick = async () => {
        const button = q('#srv-av-test');
        const result = q('#srv-av-test-result');
        button.disabled = true;
        result.textContent = Lang.t('serverAvSelfTestRunning');
        const outcome = await Store.runAntivirusSelfTest();
        button.disabled = false;
        if (outcome.httpStatus !== 200) { result.textContent = Lang.t('serverAvSelfTestFailed'); result.className = 'hint is-danger'; return; }
        result.textContent = Lang.format(outcome.detected ? 'serverAvSelfTestOk' : 'serverAvSelfTestMissed', { ms: outcome.ms });
        result.className = `hint ${outcome.detected ? 'is-success' : 'is-danger'}`;
    };
    icons();
}

// Formular nur beim Oeffnen und nach dem Speichern neu fuellen, nie waehrend jemand tippt.
async function refresh(withForm = false) {
    const status = await Store.getServerSettings();
    const area = q('#sys-domain-status');
    if (!area) return;
    const usable = status.httpStatus === 200 && status.available;
    q('#sys-domain-edit').hidden = !usable;
    if (!usable) {
        clearTimeout(timer);
        area.innerHTML = `<div class="callout callout-${status.httpStatus === 200 ? 'warning' : 'danger'}">${t(status.httpStatus === 200 ? 'serverUnavailable' : 'sysInfoLoadFailed')}</div>`;
        return;
    }
    // Fuer die Befehle in der Anleitung: das tatsaechliche Installationsverzeichnis.
    AdminBoard.setHostDir(status.installDir);
    renderStatus(status.web);
    if (withForm) renderForm(status.web);
    renderCa(status.web);
    renderAntivirus(status.antivirus);
    icons();
}

const showError = message => { const box = q('#srv-error'); box.textContent = message; box.hidden = !message; if (message) box.scrollIntoView({ block: 'nearest' }); };
const errorMessage = result => {
    const field = FIELD_KEYS[result.fields?.[0]?.code];
    return Lang.t(field || ERROR_KEYS[result.error] || 'serverErrorUnknown');
};

async function save() {
    showError('');
    const certificate = q('#srv-certificate').value;
    const config = { certificate, address: cleanAddress(q('#srv-address').value) };
    if (isAcme(certificate)) config.email = q('#srv-email').value.trim();
    if (q('#srv-behind-proxy').checked) {
        config.proxy = q('#srv-proxy').value.trim();
        if (!config.proxy) return showError(Lang.t('serverFieldProxy'));
    }
    if (q('#srv-pq-only').checked) config.pqOnly = true;
    const body = { config };
    if (certificate === 'letsencrypt_dns') body.dnsToken = q('#srv-dns-token').value.trim() || undefined;
    if (certificate === 'custom') {
        const [cert, key] = [q('#srv-cert-file').files[0], q('#srv-key-file').files[0]];
        if (!!cert !== !!key) return showError(Lang.t('serverBothFiles'));
        if (cert && (cert.size > 65536 || key.size > 16384)) return showError(Lang.t('serverErrorCertInvalid'));
        if (cert) { body.certificatePem = await cert.text(); body.privateKeyPem = await key.text(); }
    }
    const stepUp = await confirmStepUp([Lang.t('serverConfirm'), ...(config.pqOnly ? [Lang.t('serverPqOnlyConfirm')] : [])].join(' '));
    if (!stepUp) return;
    const button = q('#sys-domain-apply');
    button.disabled = true;
    const result = await Store.saveServerWeb(body, stepUp);
    button.disabled = false;
    if (result.httpStatus !== 200) return showError(errorMessage(result));
    caReplaced ||= result.newCa === true;
    UI.toast(Lang.t('serverSaved'));
    await refresh(true);
}

async function toggleAntivirus(enabled) {
    const stepUp = await confirmStepUp(Lang.t(enabled ? 'serverAvEnableConfirm' : 'serverAvDisableConfirm'));
    if (!stepUp) return;
    const result = await Store.saveServerAntivirus(enabled, stepUp);
    if (result.httpStatus !== 200) UI.toast(errorMessage(result));
    await refresh();
}

export const ServerSettings = {
    // Ueberschriften stehen fest im Markup, damit die Suche in den Systemeinstellungen sie findet.
    markup: () => `
        <div class="settings-section-title">${t('serverTitle')}</div>
        <div id="sys-domain-status"><div class="empty-state compact">${t('notCheckedYet')}</div></div>
        <div id="sys-domain-edit" hidden>
            <div id="sys-domain-form"></div>
            <div class="setting-row"><span class="hint">${t('serverApplyHint')}</span>
                <button class="btn-primary btn-sm" id="sys-domain-apply" type="button">${Icon('check', 15)}${t('serverApply')}</button></div>
            <div id="sys-domain-ca"></div>
            <div class="settings-section-title">${t('serverAvTitle')}</div>
            <div id="sys-domain-antivirus"></div>
        </div>`,
    open: async askStepUp => {
        confirmStepUp = askStepUp;
        q('#sys-domain-apply').onclick = save;
        await refresh(true);
    },
    stop: () => clearTimeout(timer)
};
