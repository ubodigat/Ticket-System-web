import { UI } from './ui.js';
import { Lang } from './lang.js';
import { Store } from './store.js';
import { Icon, Utils } from './utils.js';
const text = (de, en) => Lang.current === 'en' ? en : de;
const ERRORS = {
    too_many_attempts: ['Zu viele Fehlversuche. Bitte warte einen Moment und versuche es dann erneut.', 'Too many failed attempts. Please wait a moment and try again.'],
    invalid_code: ['Der Code ist falsch oder abgelaufen.', 'The code is wrong or has expired.'],
    invalid_recovery_code: ['Der Wiederherstellungscode ist ungültig.', 'The recovery code is invalid.'],
    invalid_enroll_code: ['Der Bestätigungs- bzw. Einrichtungscode ist falsch oder abgelaufen.', 'The confirmation or enrollment code is wrong or has expired.'],
    enroll_mail_unavailable: ['Es ist kein E-Mail-Versand eingerichtet. Bitte lass dir von deiner Admin-Person einen Einrichtungscode geben.', 'Email delivery is not configured. Please ask your administrator for an enrollment code.'],
    enroll_code_recently_sent: ['Ein Code wurde gerade erst verschickt. Bitte prüfe dein Postfach.', 'A code was sent just now. Please check your inbox.'],
    passkey_verification_failed: ['Der Passkey wurde nicht anerkannt. Bitte versuche es erneut.', 'The passkey was not accepted. Please try again.'],
    enrollment_verification_required: ['Bitte bestätige die Einrichtung zuerst mit einem Code.', 'Please confirm the setup with a code first.']
};
// Der Browser (oder ein Passwortmanager) meldet Passkey-Fehler auf Englisch und in Fachbegriffen.
function passkeyError(error, register) {
    const detail = String(error?.message || '');
    const name = error?.cause?.name || error?.name;
    if (/certificate|\bTLS\b/i.test(detail)) return text('Passkeys funktionieren erst, wenn der Browser dem Zertifikat dieser Seite vertraut. Solange er „Nicht sicher“ anzeigt, lehnt er sie ab.',
        'Passkeys only work once the browser trusts this site’s certificate. It rejects them while it shows “Not secure”.');
    if (name === 'SecurityError' || /rp\.?\s?id|relying party|invalid domain/i.test(detail)) return text('Passkeys sind unter dieser Adresse nicht möglich. Bitte öffne das Ticketsystem unter der eingestellten Adresse.',
        'Passkeys are not possible at this address. Please open the ticket system at its configured address.');
    if (name === 'InvalidStateError') return text('Für dieses Gerät ist bereits ein Passkey eingerichtet.', 'A passkey is already set up for this device.');
    if (name === 'NotAllowedError' || name === 'AbortError') return register
        ? text('Der Passkey wurde nicht eingerichtet: abgebrochen oder Zeit abgelaufen.', 'The passkey was not set up: cancelled or timed out.')
        : text(`Keine Bestätigung mit Passkey: abgebrochen, Zeit abgelaufen oder für ${location.hostname} gibt es auf diesem Gerät keinen Passkey. Passkeys gelten nur für die Adresse, unter der sie eingerichtet wurden.`,
            `Not verified with a passkey: cancelled, timed out, or this device has no passkey for ${location.hostname}. Passkeys only work at the address where they were set up.`);
    return text(`Der Passkey konnte nicht verwendet werden (${detail || name}).`, `The passkey could not be used (${detail || name}).`);
}
// Passkeys gelten genau fuer die eingestellte Adresse. Ueber die IP-Adresse des Servers ist die Oberflaeche
// auch erreichbar, der Browser laesst dort aber keine Passkeys zu. Liefert den passenden Hinweis oder null.
function passkeyAddressHint(origin) {
    if (origin === location.origin) return null;
    const hint = document.createElement('div'); hint.className = 'mfa-address-hint';
    const info = document.createElement('p'); hint.append(info);
    if (!origin) {
        info.textContent = text('Passkeys brauchen einen Namen mit vertrauenswürdigem HTTPS. Über eine IP-Adresse funktionieren sie nicht. Den Namen trägt die Administration unter Systemeinstellungen › Adresse & HTTPS ein.',
            'Passkeys need a host name with trusted HTTPS. They do not work with an IP address. Administrators set the name under System settings › Address & HTTPS.');
        return hint;
    }
    const target = new URL(origin);
    info.textContent = text(`Passkeys funktionieren nur unter ${target.host}. Du hast das Ticketsystem unter ${location.host} geöffnet.`,
        `Passkeys only work at ${target.host}. You opened the ticket system at ${location.host}.`);
    const link = document.createElement('a'); link.className = 'btn-primary'; link.href = target.origin + location.pathname;
    link.textContent = text(`${target.host} öffnen`, `Open ${target.host}`);
    hint.append(link);
    return hint;
}
async function api(path, body) {
    const response = await fetch('/api/v2/mfa/' + path, { method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        const known = ERRORS[result.error];
        const error = new Error(known ? text(...known) : (result.detail || result.message || result.error || text('MFA-Anfrage fehlgeschlagen', 'MFA request failed')));
        error.code = result.error;
        throw error;
    }
    return result;
}
async function browserLibrary() {
    if (!window.SimpleWebAuthnBrowser) await new Promise((resolve, reject) => {
        const script = document.createElement('script'); script.src = '/vendor/webauthn.js'; script.onload = resolve;
        script.onerror = () => { script.remove(); reject(new Error(text('Passkey-Bibliothek konnte nicht geladen werden.', 'The passkey library could not be loaded.'))); }; document.head.appendChild(script);
    });
    return window.SimpleWebAuthnBrowser;
}
export const MFA = {
    // Security-Audit R-25: vor der Ersteinrichtung ein Bestaetigungscode per E-Mail oder ein
    // Einrichtungscode der Admin-Person -- das Passwort allein reicht nicht.
    async verifyEnrollment(token, status) {
        let label = text('Zur Sicherheit brauchst du einen Einrichtungscode (Format XXXX-XXXX-XXXX). Deine Admin-Person erzeugt ihn unter Benutzerverwaltung über das Schlüssel-Symbol bei deinem Konto.', 'For security you need an enrollment code (format XXXX-XXXX-XXXX). Your administrator creates it in user management with the key icon next to your account.');
        if (status.enrollMailAvailable) {
            try {
                await api('login/enroll-code', { token });
                label = text('Wir haben dir einen Bestätigungscode per E-Mail geschickt. Alternativ funktioniert auch ein Einrichtungscode deiner Admin-Person.', 'We have emailed you a confirmation code. An enrollment code from your administrator works as well.');
            } catch (error) {
                if (error.code !== 'enroll_code_recently_sent') throw error;
                label = text('Ein Bestätigungscode wurde bereits per E-Mail verschickt. Alternativ funktioniert auch ein Einrichtungscode deiner Admin-Person.', 'A confirmation code has already been emailed. An enrollment code from your administrator works as well.');
            }
        }
        const code = await UI.promptText({ title: text('Einrichtung bestätigen', 'Confirm setup'), label, placeholder: status.enrollMailAvailable ? '12345678 / XXXX-XXXX-XXXX' : 'XXXX-XXXX-XXXX' });
        if (!code) throw new Error(text('Abgebrochen.', 'Cancelled.'));
        await api('login/enroll-verify', { token, code: code.trim() });
    },
    async passkey(token, register = false) {
        const library = await browserLibrary();
        const { options } = await api('passkeys/options', { token, register });
        let credential;
        try { credential = register ? await library.startRegistration({ optionsJSON: options }) : await library.startAuthentication({ optionsJSON: options }); }
        catch (error) { throw Object.assign(new Error(passkeyError(error, register)), { code: 'passkey_unusable' }); }
        const label = register ? await UI.promptText({ title: text('Passkey benennen', 'Name passkey'), label: text('Name des Geräts / Schlüssels', 'Device / key name'), placeholder: 'Passkey' }) : undefined;
        return api('passkeys/verify', { token, credential, ...(register ? { label: label?.trim() || 'Passkey' } : {}) });
    },
    async login(token) {
        return new Promise((resolve, reject) => {
            const overlay = document.createElement('div'); overlay.className = 'modal-overlay open';
            overlay.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="mfa-login-title"><div class="modal-header"><h3 id="mfa-login-title">${Utils.esc(text('Mehrstufige Anmeldung', 'Multi-factor authentication'))}</h3></div><div class="modal-body"><p data-status></p><div data-methods class="mfa-methods"></div><p role="alert"></p><button class="btn-secondary" data-cancel>${Utils.esc(text('Abbrechen', 'Cancel'))}</button></div></div>`;
            document.body.appendChild(overlay);
            overlay.querySelector('[data-cancel]').onclick = () => { overlay.remove(); resolve(null); };
            let passkeyFailed = false;
            const render = async () => {
                const status = await api('login/status', { token });
                if (status.satisfied) {
                    const result = await api('login/finish', { token }); Store._meCache = null; Store._usersCache = null;
                    overlay.remove(); resolve(result.user); return;
                }
                overlay.querySelector('[data-status]').textContent = text('Bestätige die benötigten Methoden. Deine Systemeinstellungen bestimmen die Kombination.', 'Verify the required methods. Your system policy determines the combination.');
                const methods = overlay.querySelector('[data-methods]'); methods.replaceChildren();
                const add = (label, callback) => {
                    const button = document.createElement('button'); button.type = 'button'; button.className = 'btn-primary'; button.textContent = label;
                    button.onclick = async () => { button.disabled = true; overlay.querySelector('[role="alert"]').textContent = ''; try { await callback(); await render(); } catch (error) { overlay.querySelector('[role="alert"]').textContent = error.message; } finally { button.disabled = false; } };
                    methods.appendChild(button);
                };
                add(text('Mit Wiederherstellungscode neu einrichten', 'Recover with a recovery code'), async () => {
                    const code = await UI.promptText({ title: text('MFA wiederherstellen', 'Recover MFA'), label: text('Einmaliger Code. Bisherige MFA-Methoden und Sitzungen werden zurückgesetzt.', 'One-time code. Existing MFA methods and sessions will be reset.') });
                    if (!code) throw new Error(text('Abgebrochen.', 'Cancelled.'));
                    const recovery = await api('login/recovery', { token, code }); token = recovery.token;
                });
                if (!status.proof.totp && (status.mode !== 'passkey' || status.forceTotp || !status.hasPasskey || passkeyFailed)) add(
                    status.hasTotp ? text('Authenticator-Code eingeben', 'Enter authenticator code') : text('Authenticator einrichten', 'Set up authenticator'), async () => {
                        let setup;
                        if (!status.hasTotp) {
                            if (status.enrollmentRequired) await MFA.verifyEnrollment(token, status);
                            setup = await api('login/totp-setup', { token });
                        }
                        const input = UI.promptText({ title: 'TOTP', label: text('Sechsstelliger Authenticator-Code', 'Six-digit authenticator code'), placeholder: '123456' });
                        if (setup) {
                            const image = document.createElement('img'); image.src = setup.qrDataUrl; image.alt = 'Authenticator QR code'; image.width = 200;
                            const secret = document.createElement('p'); secret.textContent = setup.secret; document.querySelector('#prompt-modal .modal-body').prepend(image, secret);
                        }
                        const code = await input;
                        if (!code) throw new Error(text('Code erforderlich.', 'Code required.'));
                        await api('login/totp', { token, code: code.trim() });
                    });
                if (!status.proof.passkey && status.mode !== 'totp') {
                    const addressHint = passkeyAddressHint(status.passkeyOrigin);
                    if (addressHint) methods.append(addressHint);
                    else {
                        add(status.hasPasskey ? text('Mit Passkey bestätigen', 'Verify with passkey') : text('Passkey einrichten', 'Set up passkey'), async () => {
                            try { await MFA.passkey(token, !status.hasPasskey); }
                            catch (error) { if (status.hasPasskey && error.code === 'passkey_unusable') { passkeyFailed = true; await render(); } throw error; }
                        });
                        // Nach einem Adresswechsel passt kein vorhandener Passkey mehr. Mit bestaetigtem Authenticator
                        // laesst der Server einen neuen zu -- sonst kaeme bei Passkey-Pflicht niemand mehr hinein.
                        if (passkeyFailed && status.proof.totp) add(text('Neuen Passkey für diese Adresse einrichten', 'Set up a new passkey for this address'), () => MFA.passkey(token, true));
                    }
                }
            };
            render().catch(error => { overlay.remove(); reject(error); });
        });
    },
    async manage() {
        // Ohne eingerichteten Authenticator gibt es keinen Code -- die Einrichtung laeuft ueber die 2FA-Einstellungen.
        if (!(await Store.currentUser())?.twoFactorEnabled) throw new Error(Lang.t('mfaSetupFirstHint'));
        const password = await UI.promptText({ title: 'MFA / Passkeys', label: text('Aktuelles Passwort', 'Current password'), type: 'password' });
        if (!password) return;
        const code = await UI.promptText({ title: 'TOTP', label: text('Aktueller Authenticator-Code', 'Current authenticator code'), placeholder: '123456' });
        if (!code) return;
        const { token } = await api('manage', { password, code: code.trim() });
        const response = await fetch('/api/v2/mfa/passkeys', { credentials: 'same-origin' });
        if (!response.ok) throw new Error(text('Passkeys konnten nicht geladen werden.', 'Could not load passkeys.'));
        const { keys, origin } = await response.json();
        const overlay = document.createElement('div'); overlay.className = 'modal-overlay open';
        const closeLabel = Lang.t('close');
        overlay.innerHTML = `<div class="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="mfa-manage-title">
            <div class="modal-header"><h3 id="mfa-manage-title">${Icon('key-round', 18)}MFA / Passkeys</h3>
                <div class="modal-actions"><button type="button" class="btn-ghost btn-icon" data-close title="${Utils.esc(closeLabel)}" aria-label="${Utils.esc(closeLabel)}">${Icon('x', 16)}</button></div></div>
            <div class="modal-body"><p class="hint">${Utils.esc(text('Handy, Computer oder Sicherheitsschlüssel. Weitere Geräte lassen sich über den Browserdialog auswählen.', 'Phone, computer or security key. Additional devices can be selected in the browser dialog.'))}</p>
                <div data-list class="mfa-passkey-list"></div>
                <div class="mfa-methods"><button type="button" class="btn-primary" data-add>${Icon('plus', 15)}${Utils.esc(text('Passkey hinzufügen', 'Add passkey'))}</button></div>
                <p role="alert"></p></div></div>`;
        document.body.appendChild(overlay);
        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = event => { if (event.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey);
        overlay.querySelector('[data-close]').onclick = close;
        overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
        const recoveryButton = document.createElement('button'); recoveryButton.type = 'button'; recoveryButton.className = 'btn-secondary';
        recoveryButton.innerHTML = `${Icon('life-buoy', 15)}${Utils.esc(text('10 Wiederherstellungscodes erzeugen', 'Generate 10 recovery codes'))}`;
        recoveryButton.onclick = async () => {
            try {
                const result = await api('recovery/generate', { token });
                overlay.querySelector('.mfa-methods').replaceChildren();
                const info = document.createElement('p'); info.textContent = text('Jetzt sicher offline aufbewahren. Nur einmal sichtbar. Vorherige Codes sind ungültig.', 'Store securely offline now. Shown once only. Previous codes are invalid.');
                const codes = document.createElement('pre'); codes.className = 'mfa-recovery-codes'; codes.textContent = result.codes.join('\n'); overlay.querySelector('[data-list]').replaceChildren(info, codes);
            } catch (error) { overlay.querySelector('[role="alert"]').textContent = error.message; }
        };
        overlay.querySelector('.mfa-methods').appendChild(recoveryButton);
        const addressHint = passkeyAddressHint(origin);
        if (addressHint) { overlay.querySelector('[data-add]').remove(); overlay.querySelector('[data-list]').after(addressHint); }
        else overlay.querySelector('[data-add]').onclick = async event => {
            event.currentTarget.disabled = true;
            try { await MFA.passkey(token, true); close(); UI.toast(text('Passkey gespeichert.', 'Passkey saved.')); }
            catch (error) { overlay.querySelector('[role="alert"]').textContent = error.message; event.target.disabled = false; }
        };
        for (const key of keys) {
            const row = document.createElement('div'); row.className = 'mfa-passkey-row';
            const label = document.createElement('span'); label.innerHTML = `${Icon('key-round', 14)}`; label.append(document.createTextNode(key.label));
            const removeLabel = text('Passkey entfernen', 'Remove passkey');
            const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-ghost btn-icon btn-sm btn-danger';
            remove.title = removeLabel; remove.setAttribute('aria-label', `${removeLabel}: ${key.label}`); remove.innerHTML = Icon('trash-2', 15);
            remove.onclick = () => UI.confirm(text('Passkey entfernen? Danach erneut anmelden.', 'Remove passkey? Sign in again afterwards.'), async () => {
                try { await api('passkeys/remove', { token, id: key.id }); location.href = '/'; }
                catch (error) { overlay.querySelector('[role="alert"]').textContent = error.message; }
            });
            row.append(label, remove); overlay.querySelector('[data-list]').appendChild(row);
        }
        if (window.lucide) lucide.createIcons();
    }
};
