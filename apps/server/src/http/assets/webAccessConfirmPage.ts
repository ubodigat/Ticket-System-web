/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Bestaetigung einer neuen Adresse (Domain & HTTPS bzw. Setup): Diese Seite wird UEBER DIE NEUE ADRESSE
// geoeffnet. Erst wenn sie dort laedt und der Code (nur im #-Fragment, nie an den Server gesendet ausser
// im POST) passt, bleibt die Umstellung bestehen -- sonst stellt der Server nach Ablauf der Frist zurueck.
// Kein Inline-Script/Style (CSP), deshalb eigene same-origin Endpunkte.

export const WEB_ACCESS_CONFIRM_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neue Adresse bestätigen</title>
<link rel="icon" type="image/png" href="/picture/favicon.png">
<link rel="stylesheet" href="/setup/setup.css">
<script type="module" src="/web-access/confirm.js"></script>
</head>
<body>
<main class="setup-card">
  <h1>Neue Adresse bestätigen</h1>
  <p id="wac-text" class="hint">Diese Seite ist über die neue Adresse erreichbar. Bitte bestätigen, damit die Umstellung bestehen bleibt.</p>
  <p id="wac-error" class="error" role="alert" hidden></p>
  <button id="wac-confirm" type="button">Adresse bestätigen</button>
  <p id="wac-done" class="setup-done" role="status" hidden>Bestätigt. Die neue Adresse bleibt bestehen. <a id="wac-login" href="/">Zur Anmeldung</a></p>
  <p class="hint">Ohne Bestätigung stellt der Server die vorherige Adresse nach Ablauf der Frist automatisch wieder her.</p>
</main>
</body>
</html>`;

export const WEB_ACCESS_CONFIRM_JS = `const code = decodeURIComponent((location.hash || '').slice(1));
history.replaceState(null, '', location.pathname);
const button = document.getElementById('wac-confirm');
const error = document.getElementById('wac-error');
const messages = {
  invalid_code: 'Der Bestätigungslink ist ungültig oder abgelaufen.',
  wrong_address: 'Bitte die Seite über die neue Adresse öffnen.',
  nothing_pending: 'Es gibt keine offene Umstellung (bereits bestätigt oder zurückgestellt).',
  web_service_unreachable: 'Der Server antwortet gerade nicht. Bitte erneut versuchen.'
};
if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) { error.textContent = messages.invalid_code; error.hidden = false; button.hidden = true; }
button.addEventListener('click', async () => {
  button.disabled = true; error.hidden = true;
  const res = await fetch('/api/v1/web-access/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) : {};
  if (res && res.ok) { button.hidden = true; document.getElementById('wac-done').hidden = false; return; }
  error.textContent = messages[body.error] || messages.web_service_unreachable; error.hidden = false; button.disabled = false;
});
`;
