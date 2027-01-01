/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Einrichtungsseite als TS-Konstanten. Kein Inline-<script>/<style>: die CSP (http/app.ts) erlaubt
// weder 'unsafe-inline' noch 'unsafe-eval', CSS und JS kommen als eigene same-origin Endpunkte.
// Die Seite ist zweisprachig: das HTML steht auf Deutsch (gilt auch ohne JavaScript), setup.js
// uebernimmt die Sprache des Browsers und tauscht alle Elemente mit data-t aus.

export const SETUP_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title data-t="pageTitle">Einrichtung</title>
<link rel="icon" type="image/png" href="/picture/favicon.png">
<link rel="stylesheet" href="/setup/setup.css">
</head>
<body>
<main class="setup-card">
  <div class="setup-top">
    <h1 data-t="heading">Erste Einrichtung</h1>
    <button type="button" id="setup-lang" class="setup-lang" lang="en" hidden>English</button>
  </div>
  <p class="hint" data-t="intro">Diese Seite erscheint nur einmal. Danach meldest du dich mit dem hier angelegten Konto an.</p>
  <form id="setup-form">
    <fieldset>
      <legend data-t="tokenLegend">Setup-Token</legend>
      <label for="setupToken" data-t="tokenLabel">Setup-Token (steht am Ende der Installation in der Konsole)</label>
      <input id="setupToken" name="setupToken" type="text" maxlength="256" autocomplete="off">
    </fieldset>
    <fieldset>
      <legend data-t="companyLegend">Unternehmen</legend>
      <label for="companyName" data-t="companyName">Unternehmensname</label>
      <input id="companyName" name="companyName" type="text" required maxlength="255" autocomplete="organization">
      <label for="portalName" data-t="portalName">Name des Portals (z.&nbsp;B. in der Titelzeile)</label>
      <input id="portalName" name="portalName" type="text" required maxlength="255" autocomplete="off">
      <label for="privacyUrl" data-t="privacyUrl">Adresse deiner Datenschutzhinweise (freiwillig, wird auf der Anmeldeseite verlinkt)</label>
      <input id="privacyUrl" name="privacyUrl" type="url" maxlength="500" pattern="https://.+" title="Vollständige Adresse, beginnend mit https://" data-t-title="httpsTitle" placeholder="https://" autocomplete="off">
      <label for="imprintUrl" data-t="imprintUrl">Adresse deines Impressums (freiwillig)</label>
      <input id="imprintUrl" name="imprintUrl" type="url" maxlength="500" pattern="https://.+" title="Vollständige Adresse, beginnend mit https://" data-t-title="httpsTitle" placeholder="https://" autocomplete="off">
    </fieldset>
    <fieldset>
      <legend data-t="adminLegend">Erstes Administrator-Konto</legend>
      <label for="adminUsername" data-t="adminUsername">Benutzername</label>
      <input id="adminUsername" name="adminUsername" type="text" required minlength="3" maxlength="64" autocomplete="username">
      <label for="adminEmail" data-t="adminEmail">E-Mail-Adresse</label>
      <input id="adminEmail" name="adminEmail" type="email" required maxlength="255" autocomplete="email">
      <label for="adminName" data-t="adminName">Vollständiger Name</label>
      <input id="adminName" name="adminName" type="text" required maxlength="255" autocomplete="name">
      <div class="setup-password-field">
      <label for="adminPassword" data-t="adminPassword">Passwort (mindestens 14 Zeichen)</label>
      <input id="adminPassword" name="adminPassword" type="password" required minlength="14" autocomplete="new-password">
      <div id="setup-password-requirements" class="password-requirements" role="status" hidden>
        <strong data-t="passwordRules">Passwortanforderungen</strong>
        <span id="setup-password-length" data-t="passwordMinLength">Mindestens 14 Zeichen</span>
        <span data-t="passwordMax">Maximal 256 Zeichen. Verwende ein einmaliges, langes Passwort.</span>
      </div>
      </div>
      <label for="adminPasswordConfirm" data-t="adminPasswordConfirm">Passwort wiederholen</label>
      <input id="adminPasswordConfirm" name="adminPasswordConfirm" type="password" required minlength="14" autocomplete="new-password">
    </fieldset>
    <fieldset>
      <legend data-t="mfaLegend">Zwei-Faktor-Anmeldung</legend>
      <label class="setup-choice"><input type="radio" name="mfaPolicy" value="all" required checked>
        <span><strong data-t="mfaAllTitle">Pflicht für alle Konten (empfohlen)</strong><span data-t="mfaAllText">Nötig, wenn in Tickets personenbezogene oder vertrauliche Daten stehen und du keinen anderen gleichwertigen Schutz hast.</span></span></label>
      <label class="setup-choice"><input type="radio" name="mfaPolicy" value="admin" required>
        <span><strong data-t="mfaAdminTitle">Pflicht für Admin-Konten</strong><span data-t="mfaAdminText">Alle anderen entscheiden selbst.</span></span></label>
      <label class="setup-choice"><input type="radio" name="mfaPolicy" value="none" required>
        <span><strong data-t="mfaNoneTitle">Keine Pflicht</strong><span data-t="mfaNoneText">Jede Person entscheidet selbst, auch Admins. Dann genügt ein gestohlenes Passwort für den Zugriff auf alle Daten. Bei personenbezogenen Daten musst du diese Wahl begründen können (Art. 32 DSGVO).</span></span></label>
      <p class="hint setup-choice-hint" data-t="mfaHint">Lässt sich später unter Systemeinstellungen › Sicherheit ändern.</p>
    </fieldset>
    <fieldset id="setup-antivirus">
      <legend data-t="antivirusLegend">Virenscanner</legend>
      <label class="setup-choice"><input type="checkbox" name="antivirus" value="on" checked>
        <span><strong data-t="antivirusTitle">Anhänge auf Schadsoftware prüfen</strong><span id="setup-antivirus-text" data-t="antivirusText">Empfohlen. Jede hochgeladene Datei wird vor dem Speichern geprüft. Belegt etwa 2 GB Arbeitsspeicher und lädt die Signaturen aus dem Internet.</span></span></label>
    </fieldset>
    <fieldset id="setup-updates" hidden disabled>
      <legend data-t="updatesLegend">Updates</legend>
      <label class="setup-choice"><input type="radio" name="onlineUpdates" value="on" required>
        <span><strong data-t="updatesOnTitle">Online-Updates einschalten</strong><span id="setup-updates-text" data-t="updatesOnText">Neue Versionen spielst du direkt in der Oberfläche ein. Vorher werden alle Dateien geprüft und die Datenbank gesichert.</span></span></label>
      <label class="setup-choice"><input type="radio" name="onlineUpdates" value="off" required>
        <span><strong data-t="updatesOffTitle">Online-Updates ausgeschaltet lassen</strong><span data-t="updatesOffText">Jedes Update muss zuerst als root auf dem Server freigegeben werden. Das ist die strengere Wahl.</span></span></label>
    </fieldset>
    <p id="setup-error" class="error" role="alert" hidden></p>
    <button type="submit" id="setup-submit" data-t="submit">Einrichtung abschließen</button>
  </form>
</main>
<script type="module" src="/setup/setup.js"></script>
<aside class="cpal-origin" role="note" aria-label="Ursprung des Ticket-Systems">
  <span class="cpal-origin__phrase">Originalprojekt Ticket-System-web von <strong>U:Bodigat</strong></span>
  <span class="cpal-origin__meta"><a href="https://github.com/ubodigat/Ticket-System-web" target="_blank" rel="noopener noreferrer">github.com/ubodigat/Ticket-System-web</a> · Copyright © <span data-copyright-year="2026">2026</span> U:Bodigat · CPAL-1.0</span>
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
.setup-top { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; }
.setup-top h1 { flex: 1; }
.setup-lang { width: auto; flex: none; padding: 6px 12px; border: 1px solid var(--border); background: transparent; color: var(--muted); font-size: .85rem; }
.setup-lang:hover, .setup-lang:focus-visible { color: var(--text); border-color: var(--accent); }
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

export const SETUP_JS = `const TEXT = {
  de: {
    pageTitle: 'Einrichtung',
    heading: 'Erste Einrichtung',
    intro: 'Diese Seite erscheint nur einmal. Danach meldest du dich mit dem hier angelegten Konto an.',
    tokenLegend: 'Setup-Token',
    tokenLabel: 'Setup-Token (steht am Ende der Installation in der Konsole)',
    companyLegend: 'Unternehmen',
    companyName: 'Unternehmensname',
    portalName: 'Name des Portals (z. B. in der Titelzeile)',
    privacyUrl: 'Adresse deiner Datenschutzhinweise (freiwillig, wird auf der Anmeldeseite verlinkt)',
    imprintUrl: 'Adresse deines Impressums (freiwillig)',
    httpsTitle: 'Vollständige Adresse, beginnend mit https://',
    adminLegend: 'Erstes Administrator-Konto',
    adminUsername: 'Benutzername',
    adminEmail: 'E-Mail-Adresse',
    adminName: 'Vollständiger Name',
    adminPassword: 'Passwort (mindestens 14 Zeichen)',
    passwordRules: 'Passwortanforderungen',
    passwordMax: 'Maximal 256 Zeichen. Verwende ein einmaliges, langes Passwort.',
    passwordMinLength: 'Mindestens 14 Zeichen',
    passwordMet: 'Erfüllt: mindestens 14 Zeichen',
    passwordMissing: 'Noch erforderlich: mindestens 14 Zeichen',
    adminPasswordConfirm: 'Passwort wiederholen',
    mfaLegend: 'Zwei-Faktor-Anmeldung',
    mfaAllTitle: 'Pflicht für alle Konten (empfohlen)',
    mfaAllText: 'Nötig, wenn in Tickets personenbezogene oder vertrauliche Daten stehen und du keinen anderen gleichwertigen Schutz hast.',
    mfaAdminTitle: 'Pflicht für Admin-Konten',
    mfaAdminText: 'Alle anderen entscheiden selbst.',
    mfaNoneTitle: 'Keine Pflicht',
    mfaNoneText: 'Jede Person entscheidet selbst, auch Admins. Dann genügt ein gestohlenes Passwort für den Zugriff auf alle Daten. Bei personenbezogenen Daten musst du diese Wahl begründen können (Art. 32 DSGVO).',
    mfaHint: 'Lässt sich später unter Systemeinstellungen › Sicherheit ändern.',
    antivirusLegend: 'Virenscanner',
    antivirusTitle: 'Anhänge auf Schadsoftware prüfen',
    antivirusText: 'Empfohlen. Jede hochgeladene Datei wird vor dem Speichern geprüft. Belegt etwa 2 GB Arbeitsspeicher und lädt die Signaturen aus dem Internet.',
    antivirusNoMemory: 'Nicht möglich: Dafür müssen 2 GB Arbeitsspeicher frei sein. Nach einer Aufrüstung lässt er sich unter Systemeinstellungen › Adresse & HTTPS einschalten.',
    updatesLegend: 'Updates',
    updatesOnTitle: 'Online-Updates einschalten',
    updatesOnText: 'Neue Versionen spielst du direkt in der Oberfläche ein. Vorher werden alle Dateien geprüft und die Datenbank gesichert.',
    updatesOffTitle: 'Online-Updates ausgeschaltet lassen',
    updatesOffText: 'Jedes Update muss zuerst als root auf dem Server freigegeben werden. Das ist die strengere Wahl.',
    updatesUnsigned: 'Nicht möglich: Auf diesem Server ist kein Signaturschlüssel des Herausgebers hinterlegt. Neue Versionen lassen sich deshalb nicht auf ihre Herkunft prüfen, und jedes Update braucht eine Freigabe durch root.',
    submit: 'Einrichtung abschließen',
    otherLanguage: 'English',
    passwordsDiffer: 'Die Passwörter stimmen nicht überein.',
    invalidInput: 'Bitte diese Angaben prüfen: ',
    setup_token_not_configured: 'SETUP_TOKEN ist nicht gesetzt. Ohne dieses Token ist die Einrichtung aus Sicherheitsgründen gesperrt. Es steht in app/config/.env.',
    setup_token_invalid: 'Das Setup-Token ist falsch oder fehlt. Es steht in der Konsolenausgabe von install.sh bzw. in app/config/.env.',
    password_guessable: 'Dieses Passwort ist zu leicht zu erraten (häufig verwendet, wiederholt sich oder besteht aus deinen Angaben). Nimm zum Beispiel vier zufällige Wörter.',
    setup_already_completed: 'Die Einrichtung wurde bereits abgeschlossen.',
    setup_failed: 'Die Einrichtung konnte nicht abgeschlossen werden.',
    tooManyAttempts: 'Zu viele Versuche. Bitte eine Minute warten.',
    failed: 'Einrichtung fehlgeschlagen.',
    network: 'Verbindung zum Server fehlgeschlagen.',
    doneTitle: 'Einrichtung abgeschlossen',
    next: 'Weiter zur Anmeldung',
    mfaRequiredAll: 'Für alle Konten ist die Zwei-Faktor-Anmeldung Pflicht. Bei der ersten Anmeldung richtest du eine Authenticator-App oder einen Passkey ein und bestätigst das mit diesem einmaligen Code (24 Stunden gültig):',
    mfaRequiredAdmin: 'Für Admin-Konten ist die Zwei-Faktor-Anmeldung Pflicht. Bei der ersten Anmeldung richtest du eine Authenticator-App oder einen Passkey ein und bestätigst das mit diesem einmaligen Code (24 Stunden gültig):',
    mfaOptional: 'Die Zwei-Faktor-Anmeldung ist freiwillig. Richte sie für dein Superadmin-Konto trotzdem ein: nach der Anmeldung in deinen Einstellungen unter Sicherheit.',
    afterSetup: 'Eigenen Namen, Zertifikat und Virenscanner stellst du danach unter Systemeinstellungen › Adresse & HTTPS ein.',
    updates_on: 'Online-Updates sind eingeschaltet. Neue Versionen findest du unter Systemeinstellungen › Info & Updates.',
    updates_off: 'Online-Updates sind ausgeschaltet. Unter Systemeinstellungen › Info & Updates steht, wie du ein Update freigibst.',
    updates_failed: 'Die Wahl zu den Online-Updates konnte nicht gespeichert werden. Bitte nach der Anmeldung unter Systemeinstellungen › Info & Updates nachholen.',
    antivirus_on: 'Der Virenscanner wird gerade vorbereitet und lädt seine Signaturen. Das dauert einige Minuten.',
    antivirus_off: 'Der Virenscanner ist ausgeschaltet: Anhänge werden nicht auf Schadsoftware geprüft.',
    antivirus_no_memory: 'Der Virenscanner ist ausgeschaltet, weil zu wenig Arbeitsspeicher frei ist.',
    antivirus_failed: 'Der Virenscanner konnte nicht eingeschaltet werden. Bitte nach der Anmeldung unter Systemeinstellungen › Adresse & HTTPS nachholen.'
  },
  en: {
    pageTitle: 'Setup',
    heading: 'Initial setup',
    intro: 'This page appears only once. Afterwards you sign in with the account you create here.',
    tokenLegend: 'Setup token',
    tokenLabel: 'Setup token (shown in the console at the end of the installation)',
    companyLegend: 'Company',
    companyName: 'Company name',
    portalName: 'Portal name (e.g. in the title bar)',
    privacyUrl: 'Address of your privacy notice (optional, linked on the sign-in page)',
    imprintUrl: 'Address of your legal notice (optional)',
    httpsTitle: 'Complete address starting with https://',
    adminLegend: 'First administrator account',
    adminUsername: 'Username',
    adminEmail: 'Email address',
    adminName: 'Full name',
    adminPassword: 'Password (at least 14 characters)',
    passwordRules: 'Password requirements',
    passwordMax: 'At most 256 characters. Use a unique, long password.',
    passwordMinLength: 'At least 14 characters',
    passwordMet: 'Met: at least 14 characters',
    passwordMissing: 'Still required: at least 14 characters',
    adminPasswordConfirm: 'Repeat password',
    mfaLegend: 'Two-factor authentication',
    mfaAllTitle: 'Required for all accounts (recommended)',
    mfaAllText: 'Needed if tickets contain personal or confidential data and you have no other equivalent protection.',
    mfaAdminTitle: 'Required for admin accounts',
    mfaAdminText: 'Everyone else decides for themselves.',
    mfaNoneTitle: 'Not required',
    mfaNoneText: 'Everyone decides for themselves, admins included. A stolen password is then enough to access all data. With personal data you must be able to justify this choice (Art. 32 GDPR).',
    mfaHint: 'Can be changed later under System Settings › Security.',
    antivirusLegend: 'Virus scanner',
    antivirusTitle: 'Scan attachments for malware',
    antivirusText: 'Recommended. Every uploaded file is scanned before it is stored. Uses about 2 GB of memory and downloads its signatures from the internet.',
    antivirusNoMemory: 'Not possible: 2 GB of free memory are required. After an upgrade you can switch it on under System Settings › Address & HTTPS.',
    updatesLegend: 'Updates',
    updatesOnTitle: 'Turn on online updates',
    updatesOnText: 'You install new versions directly in the interface. All files are verified and the database is backed up first.',
    updatesOffTitle: 'Leave online updates off',
    updatesOffText: 'Every update must first be approved as root on the server. This is the stricter choice.',
    updatesUnsigned: 'Not possible: no publisher signing key is stored on this server. New versions cannot be checked for their origin, so every update needs approval by root.',
    submit: 'Complete setup',
    otherLanguage: 'Deutsch',
    passwordsDiffer: 'The passwords do not match.',
    invalidInput: 'Please check these entries: ',
    setup_token_not_configured: 'SETUP_TOKEN is not set. For security reasons setup is locked without this token. It is stored in app/config/.env.',
    setup_token_invalid: 'The setup token is wrong or missing. It is shown in the console output of install.sh and stored in app/config/.env.',
    password_guessable: 'This password is too easy to guess (common, repetitive or made of your own details). For example, use four random words.',
    setup_already_completed: 'Setup has already been completed.',
    setup_failed: 'Setup could not be completed.',
    tooManyAttempts: 'Too many attempts. Please wait a minute.',
    failed: 'Setup failed.',
    network: 'Connection to the server failed.',
    doneTitle: 'Setup complete',
    next: 'Continue to sign-in',
    mfaRequiredAll: 'Two-factor authentication is required for all accounts. At your first sign-in you set up an authenticator app or a passkey and confirm it with this one-time code (valid for 24 hours):',
    mfaRequiredAdmin: 'Two-factor authentication is required for admin accounts. At your first sign-in you set up an authenticator app or a passkey and confirm it with this one-time code (valid for 24 hours):',
    mfaOptional: 'Two-factor authentication is optional. Set it up for your superadmin account anyway: after signing in, in your settings under Security.',
    afterSetup: 'Afterwards you set your own name, certificate and virus scanner under System Settings › Address & HTTPS.',
    updates_on: 'Online updates are on. You find new versions under System Settings › Info & updates.',
    updates_off: 'Online updates are off. System Settings › Info & updates explains how to approve an update.',
    updates_failed: 'The online update choice could not be saved. Please set it after signing in under System Settings › Info & updates.',
    antivirus_on: 'The virus scanner is being prepared and is downloading its signatures. This takes a few minutes.',
    antivirus_off: 'The virus scanner is off: attachments are not scanned for malware.',
    antivirus_no_memory: 'The virus scanner is off because there is not enough free memory.',
    antivirus_failed: 'The virus scanner could not be switched on. Please do this after signing in under System Settings › Address & HTTPS.'
  }
};

// Sprache des Browsers: Deutsch fuer de-*, sonst Englisch. Umschalten nur fuer diese Seite.
const browserLang = String((navigator.languages && navigator.languages[0]) || navigator.language || 'de').toLowerCase();
let lang = browserLang.startsWith('de') ? 'de' : 'en';
const t = key => TEXT[lang][key] || TEXT.de[key] || key;
let antivirusState = null;
let updatesUnsigned = false;

// Jahresangabe im Lizenzhinweis: Die Seite traegt in data-copyright-year nur das Startjahr, das laufende Jahr kommt
// beim Anzeigen dazu. Dieselbe Ergaenzung wie in app/web/js/utils.js, nur ohne Import, weil diese Seite allein steht.
document.querySelectorAll('[data-copyright-year]').forEach(el => {
  const start = Number(el.dataset.copyrightYear);
  const now = new Date().getFullYear();
  if (Number.isInteger(start)) el.textContent = now > start ? start + '–' + now : String(start);
});

const password = document.getElementById('adminPassword');
const passwordRequirements = document.getElementById('setup-password-requirements');
password.setAttribute('aria-describedby', 'setup-password-requirements');
const updatePasswordRequirements = () => {
  const met = password.value.length >= 14;
  const line = document.getElementById('setup-password-length');
  line.textContent = t(met ? 'passwordMet' : 'passwordMissing') + ' (' + password.value.length + '/14)';
  line.classList.toggle('is-met', met);
};
password.addEventListener('focus', () => { passwordRequirements.hidden = false; updatePasswordRequirements(); });
password.addEventListener('input', updatePasswordRequirements);
password.addEventListener('blur', () => { passwordRequirements.hidden = true; });

const applyLanguage = () => {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-t]').forEach(node => { node.textContent = t(node.dataset.t); });
  document.querySelectorAll('[data-t-title]').forEach(node => { node.title = t(node.dataset.tTitle); });
  if (antivirusState === 'no_memory') document.getElementById('setup-antivirus-text').textContent = t('antivirusNoMemory');
  if (updatesUnsigned) document.getElementById('setup-updates-text').textContent = t('updatesUnsigned');
  const toggle = document.getElementById('setup-lang');
  toggle.textContent = t('otherLanguage');
  toggle.lang = lang === 'de' ? 'en' : 'de';
  toggle.hidden = false;
};
document.getElementById('setup-lang').addEventListener('click', () => {
  lang = lang === 'de' ? 'en' : 'de';
  applyLanguage();
  document.getElementById('setup-error').hidden = true;
});
applyLanguage();

const form = document.getElementById('setup-form');
const errorBox = document.getElementById('setup-error');
const submitBtn = document.getElementById('setup-submit');
const fail = message => { errorBox.textContent = message; errorBox.hidden = false; errorBox.scrollIntoView({ block: 'nearest' }); };
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };

// Die Wahl gibt es nur, wenn der Update-Dienst auf dem Server eingerichtet ist.
fetch('/api/v1/setup/status').then(res => res.json()).then(status => {
  const updates = document.getElementById('setup-updates');
  updates.hidden = updates.disabled = !status.updatesAvailable;
  // Dauerhafte Online-Updates nur mit Signaturschluessel des Herausgebers (Security-Audit R-38).
  if (status.updatesAvailable && !status.updatesSigned) {
    const [on, off] = updates.querySelectorAll('input');
    on.disabled = off.checked = true;
    updatesUnsigned = true;
    document.getElementById('setup-updates-text').textContent = t('updatesUnsigned');
  }
  const antivirus = form.elements.antivirus;
  antivirusState = status.antivirus;
  if (status.antivirus === 'unavailable') document.getElementById('setup-antivirus').hidden = true;
  if (status.antivirus === 'no_memory') {
    antivirus.disabled = true;
    antivirus.checked = false;
    document.getElementById('setup-antivirus-text').textContent = t('antivirusNoMemory');
  }
}).catch(() => {});

const problemText = (res, body) => {
  if (body.error === 'invalid_input' && Array.isArray(body.fields) && body.fields.length) {
    const names = body.fields.map(field => {
      const label = document.querySelector('label[for="' + String(field).replace(/[^A-Za-z]/g, '') + '"]');
      return label ? label.textContent : String(field);
    });
    return t('invalidInput') + names.join(', ');
  }
  if (body.error && TEXT[lang][body.error]) return t(body.error);
  if (res.status === 429) return t('tooManyAttempts');
  return lang === 'de' && body.detail ? body.detail : t('failed');
};

const completed = body => {
  const done = el('section', undefined, 'setup-done');
  const next = el('a', t('next'), 'setup-next');
  next.href = '/login';
  done.append(el('h2', t('doneTitle')));
  if (body.mfaEnrollCode) done.append(
    el('p', t(body.mfaPolicy === 'all' ? 'mfaRequiredAll' : 'mfaRequiredAdmin')),
    el('code', body.mfaEnrollCode, 'setup-code'));
  else done.append(el('p', t('mfaOptional')));
  done.append(el('p', t('afterSetup'), 'hint'));
  if (TEXT.de['updates_' + body.onlineUpdates]) done.append(el('p', t('updates_' + body.onlineUpdates), 'hint'));
  if (TEXT.de['antivirus_' + body.antivirus]) done.append(el('p', t('antivirus_' + body.antivirus), 'hint'));
  done.append(next);
  form.replaceWith(done);
  document.getElementById('setup-lang').hidden = true;
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  const { adminPasswordConfirm, ...data } = Object.fromEntries(new FormData(form).entries());
  if (data.adminPassword !== adminPasswordConfirm) return fail(t('passwordsDiffer'));
  data.setupToken = data.setupToken.trim();
  data.privacyUrl = data.privacyUrl.trim();
  data.imprintUrl = data.imprintUrl.trim();
  data.antivirus = form.elements.antivirus.checked ? 'on' : 'off';
  submitBtn.disabled = true;
  try {
    const res = await fetch('/api/v1/setup/complete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return completed(body);
    fail(problemText(res, body));
  } catch {
    fail(t('network'));
  }
  submitBtn.disabled = false;
});
`;
