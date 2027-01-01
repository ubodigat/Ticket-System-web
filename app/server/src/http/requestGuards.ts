/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { derivedKey } from '../crypto/derivedKeys.js';

// Pruefungen, die JEDE Anfrage durchlaeuft, bevor eine Route sie sieht (app.ts). Sie ersetzen keine Pruefung der
// einzelnen Route, sondern gelten auch dann, wenn dort eine vergessen wurde.

export const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const sameToken = (a: string, b: string): boolean => {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

// --- CSRF ---
// Das Token gehoert fest zur Sitzung (HMAC ueber die Sitzungs-ID). Ein reiner Vergleich von Cookie und Header liesse
// sich umgehen, wenn jemand dem Browser ein eigenes Cookie unterschiebt: Dann passten beide zusammen.
export const csrfTokenFor = (cookieSecret: string, sessionId: string): string =>
  createHmac('sha256', derivedKey(cookieSecret, 'csrf-token')).update(sessionId).digest('base64url');

export function csrfTokenValid(req: FastifyRequest, expected: string, cookieToken: string | undefined): boolean {
  const header = req.headers['x-csrf-token'];
  return typeof header === 'string' && !!cookieToken && sameToken(header, expected) && sameToken(cookieToken, expected);
}

// Herkunft veraendernder Anfragen, auch OHNE Anmeldung (Login, Einrichtung, Kontoanfrage) -- dort gibt es noch kein
// Token. Browser schicken Sec-Fetch-Site selbst mit, eine Webseite kann den Wert nicht faelschen. Aeltere Browser
// schicken nur Origin. Fehlt beides, ist es kein Browser (z. B. der Installer) und damit kein CSRF.
export function foreignOrigin(req: Pick<FastifyRequest, 'method' | 'headers'> & { host?: string }): boolean {
  if (!MUTATING_METHODS.has(req.method)) return false;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined) return site !== 'same-origin' && site !== 'none';
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  try { return new URL(origin).host.toLowerCase() !== String(req.host ?? req.headers.host ?? '').toLowerCase(); }
  catch { return true; }
}

// --- Werte aus der Adresse ---
// Kennungen in der Adresse sind UUIDs oder kurze Schluessel, "part" eine Teilstuecknummer. Alles andere (Pfade,
// Anfuehrungszeichen, Steuerzeichen, ueberlange Werte) kann keine gueltige Kennung sein und endet hier.
const ID_PARAM = /^[A-Za-z0-9_-]{1,64}$/;
const NUMBER_PARAM = /^\d{1,9}$/;
export function invalidRouteParam(params: unknown): string | null {
  if (!params || typeof params !== 'object') return null;
  for (const [name, value] of Object.entries(params)) {
    if (typeof value !== 'string' || !(name === 'part' ? NUMBER_PARAM : ID_PARAM).test(value)) return name;
  }
  return null;
}

// --- Antwort-Header ---
// Geraetefunktionen, die die Oberflaeche nicht braucht, sind aus -- auch fuer eingeschleusten Code. Passkeys,
// Vollbild, "In die Zwischenablage kopieren" und die Kamera (Code-Scan in der Geraeteverwaltung) bleiben der
// eigenen Seite erlaubt.
export const PERMISSIONS_POLICY = [
  ...['accelerometer', 'autoplay', 'bluetooth', 'browsing-topics', 'display-capture', 'encrypted-media', 'gamepad', 'geolocation',
    'gyroscope', 'hid', 'idle-detection', 'local-fonts', 'magnetometer', 'microphone', 'midi', 'otp-credentials', 'payment',
    'picture-in-picture', 'screen-wake-lock', 'serial', 'storage-access', 'usb', 'window-management', 'xr-spatial-tracking'].map(name => `${name}=()`),
  ...['camera', 'clipboard-write', 'fullscreen', 'publickey-credentials-create', 'publickey-credentials-get'].map(name => `${name}=(self)`)
].join(', ');

// Antworten der API enthalten personenbezogene Daten: nirgends zwischenspeichern, ausser eine Route erlaubt es
// ausdruecklich (Logo, Profilbild).
export function addResponseHeaders(req: Pick<FastifyRequest, 'url'>, reply: FastifyReply): void {
  reply.header('permissions-policy', PERMISSIONS_POLICY);
  if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
}
