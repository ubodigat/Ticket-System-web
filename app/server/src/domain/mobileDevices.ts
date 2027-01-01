/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Geraetegebundene Mobil-Sitzungen. Die App erzeugt nach einer vollstaendigen Anmeldung (Passwort + MFA) im
// Android Keystore bzw. in der iOS Secure Enclave ein nicht exportierbares P-256-Schluesselpaar und meldet den
// oeffentlichen Teil an. Laeuft die Sitzung ab, bekommt die App eine neue nur gegen eine ECDSA-Signatur ueber eine
// einmalige, kurzlebige Challenge. Ein kopiertes Cookie allein reicht damit nicht mehr fuer eine Verlaengerung.
// Grenzen (bewusst, siehe MOBILE_API.md): Der Server prueft keine Hardware-Attestierung (Play Integrity / App Attest
// setzen Google- bzw. kostenpflichtige Apple-Dienste voraus); die Bindung an Hardware ist eine Zusage der App.
import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';

// Hoechstzahl aktiver Geraete je Person; Leerlauf (keine Verlaengerung) und absolute Lebensdauer eines Geraets.
export const MOBILE_DEVICE_LIMIT = 10;
export const MOBILE_DEVICE_IDLE_DAYS = 30;
export const MOBILE_DEVICE_MAX_DAYS = 180;
// Nur direkt nach der vollstaendigen Anmeldung darf ein Geraet gebunden werden (kein altes, ggf. kopiertes Cookie).
export const MOBILE_REGISTRATION_WINDOW_MS = 10 * 60 * 1000;
export const MOBILE_CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const MOBILE_PLATFORMS = ['android', 'ios'] as const;
export type MobilePlatform = typeof MOBILE_PLATFORMS[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const SIGNATURE_CONTEXT = 'ubodigat-ticket-mobile-session-v1';

export const sha256Hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

/** Passwortwechsel macht alle zuvor gebundenen Geraete ungueltig (Vergleich ohne den Hash selbst zu speichern). */
export const credentialVersion = (passwordHash: string | null | undefined) => sha256Hex(`mobile-device:${passwordHash ?? ''}`);

export class MobileKeyError extends Error {
  constructor(readonly code: 'invalid_public_key' | 'unsupported_key_type') { super(code); }
}

/** SPKI (DER, base64url) eines P-256-Schluessels; alles andere wird abgelehnt. */
export function parseDevicePublicKey(encoded: string): { key: KeyObject; der: Buffer; thumbprint: string } {
  if (!/^[A-Za-z0-9_-]{40,260}$/.test(encoded)) throw new MobileKeyError('invalid_public_key');
  const der = Buffer.from(encoded, 'base64url');
  let key: KeyObject;
  try { key = createPublicKey({ key: der, format: 'der', type: 'spki' }); } catch { throw new MobileKeyError('invalid_public_key'); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new MobileKeyError('unsupported_key_type');
  const normalized = key.export({ format: 'der', type: 'spki' }) as Buffer;
  return { key, der: normalized, thumbprint: sha256Hex(normalized) };
}

export const newChallenge = () => randomBytes(32).toString('base64url');

/**
 * Kennung dieser Installation fuer die Signatur. Abgeleitet (nicht die INSTALLATION_ID selbst, die auch als AAD der
 * Feldverschluesselung dient) und der App bei der angemeldeten Registrierung mitgeteilt; sie speichert sie zum Schluessel.
 */
export const signingContext = (installationId: string) => sha256Hex(`ubodigat-ticket-mobile-context:${installationId}`).slice(0, 32);

/** Signierte Nachricht: an Installation, Geraet und Challenge gebunden, damit eine Signatur nirgends sonst gilt. */
export function renewalMessage(installationId: string, deviceId: string, challenge: string): Buffer {
  return Buffer.from(`${SIGNATURE_CONTEXT}\n${signingContext(installationId)}\n${deviceId}\n${challenge}`, 'utf8');
}

/** ECDSA P-256/SHA-256, Signatur DER-kodiert (Android Signature "SHA256withECDSA", iOS ecdsaSignatureMessageX962SHA256). */
export function verifyRenewalSignature(publicKeyDer: Buffer, message: Buffer, signatureB64url: string): boolean {
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(signatureB64url)) return false;
  try {
    const key = createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
    return verify('sha256', message, { key, dsaEncoding: 'der' }, Buffer.from(signatureB64url, 'base64url'));
  } catch {
    return false;
  }
}

const millis = (value: Date | string | null | undefined) => value ? new Date(value).getTime() : 0;

/** Lebensdauer: Leerlauf seit der letzten Verlaengerung und absolute Hoechstdauer seit der Registrierung. */
export function deviceExpiresAt(device: { created_at: Date | string; last_renewed_at: Date | string }): Date {
  return new Date(Math.min(millis(device.last_renewed_at) + MOBILE_DEVICE_IDLE_DAYS * DAY_MS, millis(device.created_at) + MOBILE_DEVICE_MAX_DAYS * DAY_MS));
}

export function deviceUsable(device: { revoked_at: Date | string | null; created_at: Date | string; last_renewed_at: Date | string }, now = Date.now()): boolean {
  return !device.revoked_at && deviceExpiresAt(device).getTime() > now;
}

/** Oeffentliche Sicht auf ein Geraet -- ohne Schluessel, Challenge und Kennwortversion. */
export function deviceView(device: { id: string; platform: string; label: string; created_at: Date | string; last_renewed_at: Date | string; revoked_at: Date | string | null }, currentDeviceId?: string | null) {
  return {
    id: device.id, platform: device.platform, label: device.label, created_at: device.created_at,
    last_renewed_at: device.last_renewed_at, expires_at: deviceExpiresAt(device), revoked_at: device.revoked_at,
    current: !!currentDeviceId && currentDeviceId === device.id
  };
}

type Db = Pick<Kysely<Database>, 'updateTable' | 'deleteFrom'>;

/** Ein Geraet und alle daran gebundenen Sitzungen widerrufen. */
export async function revokeMobileDevice(db: Db, deviceId: string, at = new Date()): Promise<void> {
  await db.updateTable('mobile_devices').set({ revoked_at: at, challenge_hash: null, challenge_expires_at: null })
    .where('id', '=', deviceId).where('revoked_at', 'is', null).execute();
  await db.updateTable('sessions').set({ revoked_at: at }).where('mobile_device_id', '=', deviceId).where('revoked_at', 'is', null).execute();
  // Datensparsam: ein widerrufenes Geraet braucht kein Push-Abonnement mehr.
  await db.deleteFrom('mobile_push_endpoints').where('device_id', '=', deviceId).execute();
}

/** Bei Passwort-/MFA-Reset, Sperre, Ablauf: alle Geraete der Person widerrufen (Sitzungen widerruft der Aufrufer). */
export async function revokeUserMobileDevices(db: Db, userId: string, at = new Date()): Promise<void> {
  await db.updateTable('mobile_devices').set({ revoked_at: at, challenge_hash: null, challenge_expires_at: null })
    .where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
  await db.deleteFrom('mobile_push_endpoints').where('user_id', '=', userId).execute();
}
