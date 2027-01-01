/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Leseseite /s/<kennung>#<schluessel> -- ohne Anmeldung, ohne Cookies, ohne Speicher im Browser. Der Schluessel
// verschwindet sofort aus der Adresszeile; der Klartext erscheint nur als Text (nie als HTML) und wird beim
// Ausblenden und Verlassen der Seite geleert. Erst ein Klick holt die Daten: Link-Vorschauen in Chats, die Seiten
// automatisch oeffnen, bekommen so nichts zu sehen.
import { accessProof, openSecret, passwordProof, validId, validLinkKey } from './secret-crypto.js';

const TEXT = {
    de: {
        title: 'PassLink', subtitle: 'Ende-zu-Ende verschlüsselt. Der Schlüssel steht nur in deinem Link.',
        ready: 'Jemand hat dir eine vertrauliche Nachricht geschickt. Sie kann nach dem Anzeigen gelöscht werden – kopiere sie dann sofort.', reveal: 'Nachricht anzeigen',
        password: 'Passwort', passwordHint: 'Diese Nachricht ist zusätzlich mit einem Passwort geschützt.', open: 'Öffnen',
        wrong: n => `Passwort falsch. Noch ${n} Versuch${n === 1 ? '' : 'e'}, danach wird die Nachricht gelöscht.`,
        deleted: 'Zu viele Fehlversuche. Die Nachricht wurde gelöscht.',
        incomplete: 'Der Link ist unvollständig. Bitte kopiere ihn vollständig (mit dem Teil nach „#“).',
        gone: 'Diese Nachricht gibt es nicht (mehr). Sie ist abgelaufen oder wurde gelöscht.',
        broken: 'Die Nachricht lässt sich mit diesem Link nicht entschlüsseln.',
        failed: 'Der Server ist gerade nicht erreichbar. Bitte später erneut versuchen.', busy: 'Wird entschlüsselt …',
        copy: 'Kopieren', copied: 'Kopiert', hide: 'Ausblenden', hidden: 'Die Nachricht ist ausgeblendet. Öffne den Link erneut, um sie wieder anzuzeigen.',
        expires: when => `Verfügbar bis ${when}. Danach wird sie endgültig gelöscht.`,
        burned: 'Diese Nachricht wurde beim Öffnen gelöscht und lässt sich nicht noch einmal anzeigen. Kopiere sie jetzt, wenn du sie brauchst.',
        burnedHidden: 'Die Nachricht ist ausgeblendet. Sie wurde beim Öffnen gelöscht und lässt sich nicht noch einmal anzeigen.'
    },
    en: {
        title: 'PassLink', subtitle: 'End-to-end encrypted. The key is only in your link.',
        ready: 'Someone has sent you a confidential message. It may be deleted once shown, so copy it right away.', reveal: 'Show message',
        password: 'Password', passwordHint: 'This message is additionally protected by a password.', open: 'Open',
        wrong: n => `Wrong password. ${n} attempt${n === 1 ? '' : 's'} left, then the message will be deleted.`,
        deleted: 'Too many failed attempts. The message has been deleted.',
        incomplete: 'The link is incomplete. Please copy all of it (including the part after "#").',
        gone: 'This message does not exist (any more). It has expired or was deleted.',
        broken: 'The message cannot be decrypted with this link.',
        failed: 'The server cannot be reached right now. Please try again later.', busy: 'Decrypting …',
        copy: 'Copy', copied: 'Copied', hide: 'Hide', hidden: 'The message is hidden. Open the link again to show it once more.',
        expires: when => `Available until ${when}. It will then be deleted for good.`,
        burned: 'This message was deleted when it was opened and cannot be shown again. Copy it now if you need it.',
        burnedHidden: 'The message is hidden. It was deleted when it was opened and cannot be shown again.'
    }
};
const lang = /^de\b/i.test(navigator.language || '') ? 'de' : 'en';
const t = TEXT[lang];
const $ = id => document.getElementById(id);

// Schluessel aus dem Link lesen und sofort aus Adresszeile und Verlauf entfernen.
const id = location.pathname.split('/')[2] || '';
let linkKey = location.hash.slice(1);
history.replaceState(null, '', location.pathname);

const show = (...visible) => { for (const name of ['secret-start', 'secret-password-form', 'secret-result']) $(name).hidden = !visible.includes(name); };
const status = text => { $('secret-status').textContent = text; $('secret-status').hidden = !text; };
let salt = null;
let burned = false;

function clear() {
    $('secret-text').textContent = '';
    $('secret-password').value = '';
    linkKey = '';
}

async function request(access, auth) {
    // credentials: 'omit' -- die Anfrage traegt nie ein Sitzungs-Cookie, auch wenn jemand angemeldet ist.
    const response = await fetch(`/api/v2/secrets/${encodeURIComponent(id)}/open`, {
        method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(auth ? { access, auth } : { access })
    });
    let body = {};
    try { body = await response.json(); } catch { /* leer */ }
    return { status: response.status, body };
}

async function reveal(password = '') {
    status(t.busy);
    show();
    try {
        const auth = password && salt ? await passwordProof(password, salt, id) : undefined;
        const { status: code, body } = await request(await accessProof(linkKey, id), auth);
        if (code === 404) { clear(); return status(t.gone); }
        if (code === 401) {
            salt = typeof body.salt === 'string' ? body.salt : null;
            $('secret-password').value = '';
            if (body.error === 'wrong_password' && !(body.remaining > 0)) { clear(); return status(t.deleted); }
            status(body.error === 'wrong_password' ? t.wrong(Number(body.remaining) || 0) : t.passwordHint);
            show('secret-password-form');
            return $('secret-password').focus();
        }
        if (code !== 200) { show('secret-start'); return status(t.failed); }
        const text = await openSecret({ id, linkKey, password, data: body });
        $('secret-text').textContent = text;
        burned = body.once === true;
        $('secret-expiry').textContent = burned ? t.burned : t.expires(new Date(body.expires_at).toLocaleString(lang === 'de' ? 'de-DE' : 'en-GB'));
        status('');
        show('secret-result');
    } catch (err) {
        if (err instanceof TypeError) { show('secret-start'); return status(t.failed); }
        clear();
        status(t.broken);
    }
}

document.title = t.title;
document.documentElement.lang = lang;
$('secret-title').textContent = t.title;
$('secret-subtitle').textContent = t.subtitle;
$('secret-reveal').textContent = t.reveal;
$('secret-password-label').textContent = t.password;
$('secret-password-submit').textContent = t.open;
$('secret-copy').textContent = t.copy;
$('secret-hide').textContent = t.hide;

$('secret-reveal').addEventListener('click', () => reveal());
$('secret-password-form').addEventListener('submit', event => {
    event.preventDefault();
    const password = $('secret-password').value;
    if (password) reveal(password);
});
$('secret-copy').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText($('secret-text').textContent);
        $('secret-copy').textContent = t.copied;
        setTimeout(() => { $('secret-copy').textContent = t.copy; }, 2000);
    } catch { /* Zwischenablage nicht erlaubt: Text bleibt markierbar. */ }
});
$('secret-hide').addEventListener('click', () => { clear(); show(); status(burned ? t.burnedHidden : t.hidden); });
window.addEventListener('pagehide', clear);

if (!validId(id) || !validLinkKey(linkKey)) { clear(); status(t.incomplete); show(); }
else { status(t.ready); show('secret-start'); }
