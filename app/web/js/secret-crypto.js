/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Verschluesselung der geheimen Nachrichten -- ausschliesslich WebCrypto, keine Fremdbibliothek. Laeuft im Browser
// und in Node.js (Tests). Der Server sieht nie Klartext, Link-Schluessel oder Passwort.
//
//   Kennung   id   16 Zufallsbytes (base64url, 22 Zeichen), Teil des Pfads /s/<id>
//   Schluessel K   32 Zufallsbytes, nur im Link nach "#" (wird von Browsern nie an den Server geschickt)
//   Passwort  P  = PBKDF2-SHA-256(Passwort, salt, 1 000 000 Runden)                  (nur wenn gesetzt)
//   Zugang    Z  = HKDF-SHA-256(K, salt = id, info "secret-v1-access"); der Server kennt nur SHA-256(Z). Ohne den
//                  vollstaendigen Link gibt er nichts heraus -- wer nur die Kennung kennt (etwa aus einem
//                  Zugriffsprotokoll), kann die Nachricht weder abrufen noch verbrauchen noch Passwortversuche aufbrauchen.
//   Nachweis  A  = HKDF-SHA-256(P, salt = id, info "secret-v1-auth"); der Server kennt nur SHA-256(A)
//   Inhalt       = AES-256-GCM mit HKDF-SHA-256(K || P, salt, info "secret-v1-enc"), IV 12 Zufallsbytes,
//                  AAD "v2|<id>|<Ablauf>|<0/1 Passwort>|<0/1 einmalig>" -- Chiffretext und Angaben (auch "nach dem
//                  Oeffnen loeschen") lassen sich nicht austauschen.
export const PBKDF2_ROUNDS = 1_000_000;
export const EXPIRIES = ['10m', '1h', '1d', '7d'];
// Klartext hoechstens 64 000 Byte UTF-8 (der Server nimmt hoechstens 90 000 Zeichen Chiffretext an).
export const MAX_TEXT_BYTES = 64_000;

const subtle = () => globalThis.crypto.subtle;
const encoder = new TextEncoder();
const random = length => globalThis.crypto.getRandomValues(new Uint8Array(length));

export function toBase64Url(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromBase64Url(text, expectedLength) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('invalid_encoding');
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4));
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    if (expectedLength !== undefined && bytes.length !== expectedLength) throw new Error('invalid_length');
    return bytes;
}
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

export const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(id);
export const validLinkKey = key => typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key);

async function hkdf(material, salt, info, usage) {
    const base = await subtle().importKey('raw', material, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const params = { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(info) };
    if (usage === 'bits') return new Uint8Array(await subtle().deriveBits(params, base, 256));
    return subtle().deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, usage);
}
async function passwordBits(password, salt) {
    const base = await subtle().importKey('raw', encoder.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ROUNDS }, base, 256));
}
const aad = (id, expiry, hasPassword, once) => encoder.encode(`v2|${id}|${expiry}|${hasPassword ? 1 : 0}|${once ? 1 : 0}`);
async function contentKey(linkKey, passwordKey, salt, usage) {
    const material = new Uint8Array(linkKey.length + (passwordKey?.length ?? 0));
    material.set(linkKey);
    if (passwordKey) material.set(passwordKey, linkKey.length);
    try { return await hkdf(material, salt, 'secret-v1-enc', [usage]); } finally { material.fill(0); }
}

// Zugangsnachweis aus dem Link-Schluessel (Base64url, 43 Zeichen). Der Server vergleicht nur dessen SHA-256.
export async function accessProof(linkKey, id) {
    if (!validId(id) || !validLinkKey(linkKey)) throw new Error('invalid_link');
    const k = fromBase64Url(linkKey, 32);
    try { return toBase64Url(await hkdf(k, fromBase64Url(id, 16), 'secret-v1-access', 'bits')); } finally { k.fill(0); }
}

// Nachweis fuer das Zusatzpasswort (Base64url, 43 Zeichen). Der Server vergleicht nur dessen SHA-256.
export async function passwordProof(password, saltB64, id) {
    const p = await passwordBits(password, fromBase64Url(saltB64, 16));
    try { return toBase64Url(await hkdf(p, fromBase64Url(id, 16), 'secret-v1-auth', 'bits')); } finally { p.fill(0); }
}

// Verschluesselt einen Text. Ergebnis: Kennung, Link-Schluessel (nur fuer den Link) und die Daten fuer den Server.
export async function sealSecret(text, { expiry, password = '', once = true }) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('empty');
    if (!EXPIRIES.includes(expiry)) throw new Error('invalid_expiry');
    const plain = encoder.encode(text);
    if (plain.length > MAX_TEXT_BYTES) throw new Error('too_long');
    const idBytes = random(16), linkKey = random(32), salt = random(16), iv = random(12);
    const id = toBase64Url(idBytes);
    const hasPassword = password.length > 0;
    const p = hasPassword ? await passwordBits(password, salt) : null;
    try {
        const key = await contentKey(linkKey, p, salt, 'encrypt');
        const sealed = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad(id, expiry, hasPassword, !!once) }, key, plain));
        const access = await hkdf(linkKey, idBytes, 'secret-v1-access', 'bits');
        const accessHash = hex(new Uint8Array(await subtle().digest('SHA-256', access)));
        access.fill(0);
        let authHash = null;
        if (p) {
            const proof = await hkdf(p, idBytes, 'secret-v1-auth', 'bits');
            authHash = hex(new Uint8Array(await subtle().digest('SHA-256', proof)));
            proof.fill(0);
        }
        return {
            id, linkKey: toBase64Url(linkKey),
            payload: { id, ciphertext: toBase64Url(sealed), iv: toBase64Url(iv), salt: toBase64Url(salt), expiry, auth_hash: authHash, access_hash: accessHash, once: !!once }
        };
    } finally {
        plain.fill(0); linkKey.fill(0); p?.fill(0);
    }
}

// Entschluesselt, was der Server herausgegeben hat. Wirft, wenn Schluessel, Passwort oder Daten nicht passen.
export async function openSecret({ id, linkKey, password = '', data }) {
    if (!validId(id) || !validLinkKey(linkKey)) throw new Error('invalid_link');
    if (!EXPIRIES.includes(data?.expiry)) throw new Error('invalid_data');
    const salt = fromBase64Url(data.salt, 16);
    const p = data.has_password ? await passwordBits(password, salt) : null;
    const k = fromBase64Url(linkKey, 32);
    try {
        const key = await contentKey(k, p, salt, 'decrypt');
        const plain = await subtle().decrypt({ name: 'AES-GCM', iv: fromBase64Url(data.iv, 12), additionalData: aad(id, data.expiry, !!data.has_password, !!data.once) },
            key, fromBase64Url(data.ciphertext));
        return new TextDecoder('utf-8', { fatal: true }).decode(plain);
    } catch {
        throw new Error('decrypt_failed');
    } finally {
        k.fill(0); p?.fill(0);
    }
}
