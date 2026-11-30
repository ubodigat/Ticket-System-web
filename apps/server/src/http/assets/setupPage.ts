/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Statische Assets der Einrichtungsseite als TS-Konstanten statt separater Dateien im Build-
// Output -- Phase-1-Vereinfachung. Sobald apps/web über Vite eingebunden wird (
// Phase 4/5), zieht diese Seite dorthin um. Kein Inline-<script>/<style>, da die CSP aus
// die CSP (http/app.ts) weder 'unsafe-inline' noch 'unsafe-eval' erlaubt -- CSS/JS
// werden als eigene, same-origin Endpunkte ausgeliefert.

export const SETUP_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Einrichtung</title>
<link rel="icon" type="image/png" href="/picture/favicon.png">
<link rel="stylesheet" href="/setup/setup.css">
<link rel="stylesheet" href="/js/web-access-form.css">
</head>
<body>
<main class="setup-card">
  <h1>Erste Einrichtung</h1>
  <p class="hint">Diese Seite erscheint nur einmal. Danach meldest du dich mit dem hier angelegten Konto an.</p>
  <ol class="setup-steps" aria-label="Schritte">
    <li data-step="1" class="is-active">Konto</li>
    <li data-step="2">Erreichbarkeit</li>
    <li data-step="3">Abschluss</li>
  </ol>
  <form id="setup-form">
  <section data-step-panel="1">
    <fieldset>
      <legend>Setup-Token</legend>
      <label for="setupToken">Setup-Token (aus der Konsolenausgabe von install.sh bzw. ops/docker/.env)</label>
      <input id="setupToken" name="setupToken" type="text" maxlength="256" autocomplete="off">
    </fieldset>
    <fieldset>
      <legend>Unternehmen</legend>
      <label for="companyName">Unternehmensname</label>
      <input id="companyName" name="companyName" type="text" required maxlength="255" autocomplete="organization">
      <label for="portalName">Name des Portals (z.&nbsp;B. in der Titelzeile)</label>
      <input id="portalName" name="portalName" type="text" required maxlength="255" autocomplete="off">
    </fieldset>
    <fieldset>
      <legend>Erstes Administrator-Konto</legend>
      <label for="adminUsername">Benutzername</label>
      <input id="adminUsername" name="adminUsername" type="text" required minlength="3" maxlength="64" autocomplete="username">
      <label for="adminEmail">E-Mail-Adresse</label>
      <input id="adminEmail" name="adminEmail" type="email" required maxlength="255" autocomplete="email">
      <label for="adminName">Vollständiger Name</label>
      <input id="adminName" name="adminName" type="text" required maxlength="255" autocomplete="name">
      <div class="setup-password-field">
      <label for="adminPassword">Passwort (mindestens 14 Zeichen)</label>
      <input id="adminPassword" name="adminPassword" type="password" required minlength="14" autocomplete="new-password">
      <div id="setup-password-requirements" class="password-requirements" role="status" hidden>
        <strong>Passwortanforderungen</strong>
        <span id="setup-password-length">Mindestens 14 Zeichen</span>
        <span>Maximal 256 Zeichen. Verwende ein einmaliges, langes Passwort.</span>
      </div>
      </div>
      <label for="adminPasswordConfirm">Passwort wiederholen</label>
      <input id="adminPasswordConfirm" name="adminPasswordConfirm" type="password" required minlength="14" autocomplete="new-password">
    </fieldset>
  </section>
  <section data-step-panel="2" hidden>
    <p class="hint">Wähle, wie Arbeitsplätze das Ticketsystem erreichen. Der Server stellt nach dem Abschluss selbst um. Alles lässt sich später unter Systemeinstellungen › Domain &amp; HTTPS ändern.</p>
    <div id="setup-web-access"></div>
    <p id="setup-web-unavailable" class="hint" hidden>Die Erreichbarkeit kann auf diesem Server nicht aus dem Browser umgestellt werden. Das Ticketsystem bleibt unter der aktuellen Adresse erreichbar; ändern lässt sie sich später in den Systemeinstellungen.</p>
    <label class="wa-option setup-keep"><input type="checkbox" id="setup-web-keep"><span>Aktuelle Adresse vorerst beibehalten</span></label>
  </section>
  <section data-step-panel="3" hidden>
    <div id="setup-summary" class="setup-summary"></div>
  </section>
    <p id="setup-error" class="error" role="alert" hidden></p>
    <div class="setup-nav">
      <button type="button" id="setup-back" class="secondary" hidden>Zurück</button>
      <button type="submit" id="setup-submit">Weiter</button>
    </div>
  </form>
</main>
<script type="module" src="/setup/setup.js"></script>
<aside class="cpal-origin" role="note" aria-label="Ursprung des Ticket-Systems">
  <span class="cpal-origin__phrase">Originalprojekt Ticket-System-web von <strong>U:Bodigat</strong></span>
  <span class="cpal-origin__meta"><a href="https://github.com/ubodigat/Ticket-System-web" target="_blank" rel="noopener noreferrer">github.com/ubodigat/Ticket-System-web</a> · Copyright © 2026 U:Bodigat · CPAL-1.0</span>
</aside>
</body>
</html>`;

export const SETUP_CSS = `
:root {
  --bg: #0f1117;
  --card: #1a1d27;
  --text: #e5e7eb;
  --muted: #9ca3af;
  --accent: #6366f1;
  --error: #ef4444;
  --border: #2a2e3a;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  gap: 20px;
  align-items: center;
  justify-content: flex-start;
  background: linear-gradient(rgba(10,14,22,.5), rgba(10,14,22,.65)), url('/picture/setup-background.png') center / cover fixed;
  color: var(--text);
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  padding: 24px;
}
.setup-card {
  backdrop-filter: blur(16px);
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 32px;
  max-width: 820px;
  width: 100%;
}
[hidden] { display: none !important; }
.setup-steps { display: flex; gap: 8px; list-style: none; padding: 0; margin: 0 0 20px; counter-reset: step; flex-wrap: wrap; }
.setup-steps li { counter-increment: step; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); font-size: .85rem; }
.setup-steps li::before { content: counter(step) ". "; }
.setup-steps li.is-active { border-color: var(--accent); color: var(--text); }
.setup-nav { display: flex; gap: 10px; }
.setup-nav button { flex: 1 1 0; }
button.secondary { background: transparent; border: 1px solid var(--border); color: var(--text); }
select { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: #11131a; color: var(--text); font-size: .95rem; }
.setup-keep { margin-top: 14px; }
.setup-summary { display: grid; gap: 8px; margin-bottom: 18px; font-size: .9rem; }
.setup-summary dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 14px; margin: 0; }
.setup-summary dt { color: var(--muted); }
.setup-summary dd { margin: 0; overflow-wrap: anywhere; }
.setup-web { display: grid; gap: 10px; padding: 14px; border: 1px solid var(--border); border-radius: 10px; }
.setup-web pre { max-height: 220px; overflow: auto; font-size: 12px; white-space: pre-wrap; margin: 0; }
.setup-fingerprint { overflow-wrap: anywhere; user-select: all; font-size: 12px; }
h1 { margin: 0 0 8px; font-size: 1.5rem; }
.hint { color: var(--muted); margin: 0 0 24px; font-size: 0.9rem; }
fieldset { border: 1px solid var(--border); border-radius: 8px; margin: 0 0 20px; padding: 16px; }
legend { color: var(--muted); font-size: 0.85rem; padding: 0 6px; }
label { display: block; font-size: 0.85rem; margin: 12px 0 4px; }
input {
  width: 100%;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: #11131a;
  color: var(--text);
  font-size: 0.95rem;
}
input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
button {
  width: 100%;
  padding: 12px;
  border-radius: 8px;
  border: none;
  background: var(--accent);
  color: white;
  font-size: 1rem;
  cursor: pointer;
}
button:disabled { opacity: 0.6; cursor: default; }
.error {
  color: var(--error);
  font-size: 0.85rem;
  margin: 0 0 12px;
}

/* CPAL-1.0: sichtbare Herkunftskennzeichnung */
.setup-password-field { position: relative; }
.password-requirements { position: absolute; z-index: 20; top: 100%; left: 0; right: 0; margin: 6px 0 0; padding: 12px; background: #202c36; border: 1px solid #64748b; border-radius: 6px; font-size: .85rem; box-shadow: 0 8px 24px rgba(0,0,0,.3); }
.password-requirements[hidden] { display: none; }
.password-requirements span { display: block; margin-top: 6px; }
.password-requirements .is-met { color: #6ee7b7; }
.cpal-origin {
  position: relative; display: flex; flex-direction: column; gap: 1px;
  box-sizing: border-box; max-width: calc(100vw - 32px); margin: 16px auto 0;
  padding: 5px 10px; border: 1px solid rgba(148,163,184,.25); border-radius: 10px;
  background: rgba(15,23,42,.55); color: #a7b0c4;
  font: 11px/1.45 system-ui, sans-serif; text-align: center; opacity: .8;
}
.setup-done { display: grid; gap: 14px; }
.setup-code { display: block; padding: 14px; border-radius: 10px; background: rgba(255,255,255,.08); font-size: 22px; letter-spacing: .12em; text-align: center; user-select: all; }
.setup-next { display: inline-block; justify-self: start; padding: 10px 18px; border-radius: 10px; background: #2f6fed; color: #fff; text-decoration: none; font-weight: 600; }
.cpal-origin:hover, .cpal-origin:focus-within { opacity: 1; }
.cpal-origin strong { color: #e8ecf1; font-weight: 600; }
.cpal-origin__meta { font-size: 10.5px; }
.cpal-origin a { color: inherit; text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
`;

export const SETUP_JS = `import { createWebAccessForm, webAccessText } from '/js/web-access-form.js';

const password = document.getElementById('adminPassword');
const passwordRequirements = document.getElementById('setup-password-requirements');
password.setAttribute('aria-describedby', 'setup-password-requirements');
const updatePasswordRequirements = () => {
  const met = password.value.length >= 14;
  const line = document.getElementById('setup-password-length');
  line.textContent = (met ? 'Erfüllt: ' : 'Noch erforderlich: ') + 'mindestens 14 Zeichen (' + password.value.length + '/14)';
  line.classList.toggle('is-met', met);
};
password.addEventListener('focus', () => { passwordRequirements.hidden = false; updatePasswordRequirements(); });
password.addEventListener('input', updatePasswordRequirements);
password.addEventListener('blur', () => { passwordRequirements.hidden = true; });

const form = document.getElementById('setup-form');
const errorBox = document.getElementById('setup-error');
const submitBtn = document.getElementById('setup-submit');
const backBtn = document.getElementById('setup-back');
const keep = document.getElementById('setup-web-keep');
const t = webAccessText('de');
let step = 1;
let webForm = null;
let webState = null;
let webConfig = null;
const fail = message => { errorBox.textContent = message; errorBox.hidden = false; };
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
const token = () => document.getElementById('setupToken').value.trim();

const loadWebState = async () => {
  const res = await fetch('/api/v1/setup/web-access-status', { headers: { 'x-setup-token': token() } }).catch(() => null);
  if (res && res.status === 403) return { error: 'token' };
  if (!res || !res.ok) return { available: false };
  return res.json().catch(() => ({ available: false }));
};

const show = next => {
  step = next;
  document.querySelectorAll('[data-step-panel]').forEach(panel => { panel.hidden = Number(panel.dataset.stepPanel) !== step; });
  document.querySelectorAll('.setup-steps li').forEach(item => item.classList.toggle('is-active', Number(item.dataset.step) === step));
  backBtn.hidden = step === 1;
  submitBtn.textContent = step === 3 ? 'Einrichtung abschließen' : 'Weiter';
  errorBox.hidden = true;
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

const describe = config => {
  if (!config) return 'Aktuelle Adresse beibehalten';
  const names = { ip: t.ip, dns: t.dns, 'dns-custom': t.dnsCustom, mdns: t.mdns, 'company-nat': t.company + ': ' + t.companyNat,
    'company-proxy': t.company + ': ' + t.companyProxy, 'company-tunnel': t.company + ': ' + t.companyTunnel, internet: t.internet };
  return names[config.variant] || config.variant;
};
const renderSummary = data => {
  const box = document.getElementById('setup-summary');
  const list = el('dl');
  const add = (label, value) => { list.append(el('dt', label), el('dd', value)); };
  add('Unternehmen', data.companyName);
  add('Portal', data.portalName);
  add('Administrator', data.adminUsername + ' (' + data.adminEmail + ')');
  add('Erreichbarkeit', describe(webConfig));
  if (webConfig) {
    add('Adresse', webConfig.address || webConfig.domain || '');
    if (webConfig.httpsPort) add('HTTPS-Port', String(webConfig.httpsPort));
    add('Office-Ansicht', webConfig.office?.enabled ? (webConfig.office.mode === 'port' ? 'ja, Port ' + webConfig.office.port : 'ja, ' + webConfig.office.domain) : 'nein');
    add('Virenscan', webConfig.antivirus ? 'ja' : 'nein');
  }
  box.replaceChildren(list, el('p', webConfig ? 'Nach dem Abschluss stellt der Server um. Die neue Adresse öffnest du danach und bestätigst sie dort.' : 'Die Erreichbarkeit lässt sich später in den Systemeinstellungen ändern.', 'hint'));
};

backBtn.addEventListener('click', () => show(step - 1));
keep.addEventListener('change', () => { document.getElementById('setup-web-access').hidden = keep.checked; });

const completed = (body) => {
  const done = el('section', undefined, 'setup-done');
  const text = el('p', 'Für Admin-Konten ist die Zwei-Faktor-Anmeldung Pflicht. Bei der ersten Anmeldung richtest du eine Authenticator-App oder einen Passkey ein und bestätigst das mit diesem einmaligen Code (24 Stunden gültig):');
  const code = el('code', body.mfaEnrollCode || '', 'setup-code');
  done.append(el('h2', 'Einrichtung abgeschlossen'), text, code);
  if (body.webAccess && body.webAccess.error) {
    done.append(el('p', 'Die Erreichbarkeit konnte nicht umgestellt werden (' + body.webAccess.error + '). Das Ticketsystem bleibt unter der aktuellen Adresse erreichbar; ändern lässt sie sich in den Systemeinstellungen.', 'error'));
  }
  const next = el('a', 'Weiter zur Anmeldung', 'setup-next');
  next.href = '/login';
  if (body.webAccess && body.webAccess.confirmUrl) {
    const web = el('div', undefined, 'setup-web');
    const status = el('p', 'Der Server stellt jetzt um. Das dauert meist eine bis wenige Minuten (mit Office länger) …');
    const log = el('pre');
    const confirm = el('a', 'Neue Adresse öffnen und bestätigen', 'setup-next');
    confirm.href = body.webAccess.confirmUrl; confirm.target = '_blank'; confirm.rel = 'noopener'; confirm.hidden = true;
    const ca = el('div'); ca.hidden = true;
    web.append(el('strong', 'Erreichbarkeit'), status, confirm, ca, log);
    done.append(web);
    next.href = body.webAccess.url + '/login';
    next.hidden = true;
    const poll = async () => {
      const state = await loadWebState();
      const apply = state && state.apply;
      log.textContent = (state && state.log || []).join('\\n');
      if (apply && apply.status === 'pending') {
        status.textContent = 'Umgestellt auf ' + (apply.url || body.webAccess.url) + '. Bitte die neue Adresse öffnen und dort bestätigen – sonst stellt der Server nach 10 Minuten zurück. Erscheint eine Zertifikatswarnung, zuerst das CA-Zertifikat einrichten.';
        confirm.hidden = false; next.hidden = false;
        const fingerprint = state.current && state.current.caFingerprint;
        if (fingerprint) {
          const link = el('a', 'CA-Zertifikat herunterladen', 'setup-next');
          link.href = (apply.url || body.webAccess.url) + '/ticket-system-ca.crt';
          ca.replaceChildren(el('p', 'Zertifikat der internen CA (einmal auf den Arbeitsplätzen als vertrauenswürdige Stammzertifizierungsstelle einrichten). Fingerabdruck (SHA-256):'), el('code', fingerprint, 'setup-fingerprint'), link);
          ca.hidden = false;
        }
      } else if (apply && (apply.status === 'ok')) {
        status.textContent = 'Die neue Adresse ist bestätigt.'; confirm.hidden = true; next.hidden = false; return;
      } else if (apply && (apply.status === 'failed' || apply.status === 'reverted')) {
        status.textContent = apply.status === 'failed' ? 'Die Umstellung ist fehlgeschlagen; die bisherige Adresse bleibt. Details siehe Protokoll. Ändern lässt sie sich in den Systemeinstellungen.' : 'Die neue Adresse wurde nicht bestätigt; die bisherige Adresse gilt wieder.';
        confirm.hidden = true; next.href = '/login'; next.hidden = false; return;
      }
      setTimeout(poll, 3000);
    };
    setTimeout(poll, 2000);
  }
  done.append(next);
  form.replaceWith(done);
  document.querySelector('.setup-steps').hidden = true;
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  const data = Object.fromEntries(new FormData(form).entries());
  if (step === 1) {
    if (data.adminPassword !== data.adminPasswordConfirm) return fail('Die Passwörter stimmen nicht überein.');
    submitBtn.disabled = true;
    const state = await loadWebState();
    submitBtn.disabled = false;
    if (state.error === 'token') return fail('Das Setup-Token ist falsch. Es steht in der Ausgabe des Installers.');
    webState = state;
    const unavailable = !state.available || !state.current;
    document.getElementById('setup-web-unavailable').hidden = !unavailable;
    keep.closest('label').hidden = unavailable;
    if (!unavailable && !webForm) webForm = createWebAccessForm(document.getElementById('setup-web-access'), { lang: 'de', state: state.current, idPrefix: 'setup-wa' });
    document.getElementById('setup-web-access').hidden = unavailable || keep.checked;
    return show(2);
  }
  if (step === 2) {
    webConfig = null;
    if (webForm && !keep.checked && webState && webState.available) {
      const read = await webForm.read();
      if (read.errors) return fail('Bitte die markierten Angaben zur Erreichbarkeit prüfen.');
      webConfig = read.config;
    }
    renderSummary(data);
    return show(3);
  }
  delete data.adminPasswordConfirm;
  for (const key of Object.keys(data)) if (key.startsWith('setup-wa')) delete data[key];
  const payload = { companyName: data.companyName, portalName: data.portalName, adminUsername: data.adminUsername, adminEmail: data.adminEmail,
    adminName: data.adminName, adminPassword: data.adminPassword, setupToken: data.setupToken, ...(webConfig ? { webAccess: webConfig } : {}) };
  submitBtn.disabled = true;
  try {
    const res = await fetch('/api/v1/setup/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const certificateErrors = { certificate_invalid: 'Das Zertifikat ist keine gültige PEM-Datei.', certificate_expired: 'Das Zertifikat ist abgelaufen oder noch nicht gültig.',
        certificate_host_mismatch: 'Das Zertifikat passt nicht zum eingegebenen Namen.', key_invalid: 'Der private Schlüssel ist ungültig.',
        key_encrypted: 'Der private Schlüssel ist mit einem Passwort geschützt. Bitte unverschlüsselt hochladen.', key_mismatch: 'Der private Schlüssel gehört nicht zu diesem Zertifikat.' };
      fail(certificateErrors[body.error] || body.detail || 'Einrichtung fehlgeschlagen.');
      submitBtn.disabled = false;
      return;
    }
    completed(body);
  } catch (err) {
    fail('Verbindung zum Server fehlgeschlagen.');
    submitBtn.disabled = false;
  }
});
`;
