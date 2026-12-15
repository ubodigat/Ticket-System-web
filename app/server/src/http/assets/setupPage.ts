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
</head>
<body>
<main class="setup-card">
  <h1>Erste Einrichtung</h1>
  <p class="hint">Diese Seite erscheint nur einmal. Danach meldest du dich mit dem hier angelegten Konto an.</p>
  <form id="setup-form">
    <fieldset>
      <legend>Setup-Token</legend>
      <label for="setupToken">Setup-Token (steht am Ende der Installation in der Konsole)</label>
      <input id="setupToken" name="setupToken" type="text" maxlength="256" autocomplete="off">
    </fieldset>
    <fieldset>
      <legend>Unternehmen</legend>
      <label for="companyName">Unternehmensname</label>
      <input id="companyName" name="companyName" type="text" required maxlength="255" autocomplete="organization">
      <label for="portalName">Name des Portals (z.&nbsp;B. in der Titelzeile)</label>
      <input id="portalName" name="portalName" type="text" required maxlength="255" autocomplete="off">
      <label for="privacyUrl">Adresse deiner Datenschutzhinweise (freiwillig, wird auf der Anmeldeseite verlinkt)</label>
      <input id="privacyUrl" name="privacyUrl" type="url" maxlength="500" pattern="https://.+" title="Vollständige Adresse, beginnend mit https://" placeholder="https://" autocomplete="off">
      <label for="imprintUrl">Adresse deines Impressums (freiwillig)</label>
      <input id="imprintUrl" name="imprintUrl" type="url" maxlength="500" pattern="https://.+" title="Vollständige Adresse, beginnend mit https://" placeholder="https://" autocomplete="off">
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
    <fieldset>
      <legend>Zwei-Faktor-Anmeldung</legend>
      <label class="setup-choice"><input type="radio" name="mfaPolicy" value="all" required>
        <span><strong>Pflicht für alle Konten</strong>Empfohlen, wenn in Tickets personenbezogene oder vertrauliche Daten stehen.</span></label>
      <label class="setup-choice"><input type="radio" name="mfaPolicy" value="admin" required checked>
        <span><strong>Pflicht für Admin-Konten</strong>Alle anderen entscheiden selbst.</span></label>
      <label class="setup-choice"><input type="radio" name="mfaPolicy" value="none" required>
        <span><strong>Keine Pflicht</strong>Jede Person entscheidet selbst, auch Admins. Dann genügt ein gestohlenes Passwort für den Zugriff.</span></label>
      <p class="hint setup-choice-hint">Lässt sich später unter Systemeinstellungen › Sicherheit ändern.</p>
    </fieldset>
    <fieldset id="setup-antivirus">
      <legend>Virenscanner</legend>
      <label class="setup-choice"><input type="checkbox" name="antivirus" value="on" checked>
        <span><strong>Anhänge auf Schadsoftware prüfen</strong><span id="setup-antivirus-text">Empfohlen. Jede hochgeladene Datei wird vor dem Speichern geprüft. Belegt etwa 2 GB Arbeitsspeicher und lädt die Signaturen aus dem Internet.</span></span></label>
    </fieldset>
    <fieldset id="setup-updates" hidden disabled>
      <legend>Updates</legend>
      <label class="setup-choice"><input type="radio" name="onlineUpdates" value="on" required>
        <span><strong>Online-Updates einschalten</strong><span id="setup-updates-text">Neue Versionen spielst du direkt in der Oberfläche ein. Vorher werden die Signatur des Herausgebers geprüft und die Datenbank gesichert.</span></span></label>
      <label class="setup-choice"><input type="radio" name="onlineUpdates" value="off" required>
        <span><strong>Online-Updates ausgeschaltet lassen</strong>Jedes Update muss zuerst als root auf dem Server freigegeben werden. Das ist die strengere Wahl.</span></label>
    </fieldset>
    <p id="setup-error" class="error" role="alert" hidden></p>
    <button type="submit" id="setup-submit">Einrichtung abschließen</button>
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
  background: #0a1a33 url('/picture/setup-background.webp') center / cover fixed;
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
  max-width: 560px;
  width: 100%;
}
[hidden] { display: none !important; }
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
.setup-choice { display: flex; gap: 12px; align-items: flex-start; margin: 10px 0 0; padding: 12px; border: 1px solid var(--border); border-radius: 8px; color: var(--muted); line-height: 1.45; cursor: pointer; }
.setup-choice-hint { margin: 10px 0 0; }
.setup-choice:has(input:checked) { border-color: var(--accent); }
.setup-choice:has(input:disabled) { opacity: .65; cursor: default; }
.setup-choice input { flex: none; width: auto; margin: 3px 0 0; }
.setup-choice strong { display: block; margin-bottom: 2px; color: var(--text); font-size: .95rem; }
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

export const SETUP_JS = `const password = document.getElementById('adminPassword');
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
const fail = message => { errorBox.textContent = message; errorBox.hidden = false; errorBox.scrollIntoView({ block: 'nearest' }); };
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };

// Die Wahl gibt es nur, wenn der Update-Dienst auf dem Server eingerichtet ist.
fetch('/api/v1/setup/status').then(res => res.json()).then(status => {
  const updates = document.getElementById('setup-updates');
  updates.hidden = updates.disabled = !status.updatesAvailable;
  if (status.updatesAvailable && !status.updatesSigned) {
    const [on, off] = updates.querySelectorAll('input');
    on.disabled = off.checked = true;
    document.getElementById('setup-updates-text').textContent = 'Nicht möglich: Dieser Version liegt kein Signaturschlüssel des Herausgebers bei, neue Versionen lassen sich deshalb nicht auf ihre Herkunft prüfen.';
  }
  const antivirus = form.elements.antivirus;
  if (status.antivirus === 'unavailable') document.getElementById('setup-antivirus').hidden = true;
  if (status.antivirus === 'no_memory') {
    antivirus.disabled = true;
    antivirus.checked = false;
    document.getElementById('setup-antivirus-text').textContent = 'Nicht möglich: Dafür müssen 2 GB Arbeitsspeicher frei sein. Nach einer Aufrüstung lässt er sich unter Systemeinstellungen › Adresse & HTTPS einschalten.';
  }
}).catch(() => {});
const UPDATE_RESULT = {
  on: 'Online-Updates sind eingeschaltet. Neue Versionen findest du unter Systemeinstellungen › Info & Updates.',
  off: 'Online-Updates sind ausgeschaltet. Unter Systemeinstellungen › Info & Updates steht, wie du ein Update freigibst.',
  failed: 'Die Wahl zu den Online-Updates konnte nicht gespeichert werden. Bitte nach der Anmeldung unter Systemeinstellungen › Info & Updates nachholen.'
};

const ANTIVIRUS_RESULT = {
  on: 'Der Virenscanner wird gerade vorbereitet und lädt seine Signaturen. Das dauert einige Minuten.',
  off: 'Der Virenscanner ist ausgeschaltet: Anhänge werden nicht auf Schadsoftware geprüft.',
  no_memory: 'Der Virenscanner ist ausgeschaltet, weil zu wenig Arbeitsspeicher frei ist.',
  failed: 'Der Virenscanner konnte nicht eingeschaltet werden. Bitte nach der Anmeldung unter Systemeinstellungen › Adresse & HTTPS nachholen.'
};

const completed = body => {
  const done = el('section', undefined, 'setup-done');
  const next = el('a', 'Weiter zur Anmeldung', 'setup-next');
  next.href = '/login';
  done.append(el('h2', 'Einrichtung abgeschlossen'));
  if (body.mfaEnrollCode) done.append(
    el('p', 'Für ' + (body.mfaPolicy === 'all' ? 'alle Konten' : 'Admin-Konten') + ' ist die Zwei-Faktor-Anmeldung Pflicht. Bei der ersten Anmeldung richtest du eine Authenticator-App oder einen Passkey ein und bestätigst das mit diesem einmaligen Code (24 Stunden gültig):'),
    el('code', body.mfaEnrollCode, 'setup-code'));
  else done.append(el('p', 'Die Zwei-Faktor-Anmeldung ist freiwillig. Richte sie für dein Superadmin-Konto trotzdem ein: nach der Anmeldung in deinen Einstellungen unter Sicherheit.'));
  done.append(el('p', 'Eigenen Namen, Zertifikat und Virenscanner stellst du danach unter Systemeinstellungen › Adresse & HTTPS ein.', 'hint'));
  if (UPDATE_RESULT[body.onlineUpdates]) done.append(el('p', UPDATE_RESULT[body.onlineUpdates], 'hint'));
  if (ANTIVIRUS_RESULT[body.antivirus]) done.append(el('p', ANTIVIRUS_RESULT[body.antivirus], 'hint'));
  done.append(next);
  form.replaceWith(done);
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  const { adminPasswordConfirm, ...data } = Object.fromEntries(new FormData(form).entries());
  if (data.adminPassword !== adminPasswordConfirm) return fail('Die Passwörter stimmen nicht überein.');
  data.setupToken = data.setupToken.trim();
  data.privacyUrl = data.privacyUrl.trim();
  data.imprintUrl = data.imprintUrl.trim();
  data.antivirus = form.elements.antivirus.checked ? 'on' : 'off';
  submitBtn.disabled = true;
  try {
    const res = await fetch('/api/v1/setup/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return completed(body);
    fail(body.detail || (res.status === 429 ? 'Zu viele Versuche. Bitte eine Minute warten.' : 'Einrichtung fehlgeschlagen.'));
  } catch {
    fail('Verbindung zum Server fehlgeschlagen.');
  }
  submitBtn.disabled = false;
});
`;
