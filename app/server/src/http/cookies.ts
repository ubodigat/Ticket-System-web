/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { FastifyRequest } from 'fastify';

// Namen und Eigenschaften aller Cookies an einer Stelle.
// Ueber HTTPS zaehlen ausschliesslich die "__Host-"-Namen: Nur diese erzwingen im Browser Secure, Path=/ und keine
// Domain-Angabe -- eine andere Subdomain oder eine unverschluesselte Seite kann sie nicht setzen. Die einfachen Namen
// gibt es nur fuer die lokale Entwicklung ohne HTTPS und sie gelten ueber HTTPS nie.
// SameSite=Strict: Der Browser schickt die Anmeldung bei keiner Anfrage mit, die eine fremde Seite ausloest. Ein Link
// aus einer E-Mail oeffnet trotzdem die angemeldete Oberflaeche, weil deren Seiten ihre Daten danach selbst abrufen.
export function isHttpsRequest(req: Pick<FastifyRequest, 'protocol'>): boolean {
  return req.protocol === 'https';
}

const cookieName = (name: string) => (req: Pick<FastifyRequest, 'protocol'>): string => isHttpsRequest(req) ? `__Host-${name}` : name;
export const sessionCookieName = cookieName('ticket_session');
export const csrfCookieName = cookieName('csrf_token');
// Security-Audit R-11 (Rest): markiert einen Browser, der sich bereits einmal erfolgreich angemeldet hat -- nur
// BEKANNTE Geraete werden vom kontoweiten Backoff ausgenommen, die Sperre je Quellnetz (isSourceLocked) gilt
// unveraendert fuer alle. Ohne diese Ausnahme sperrte der kontoweite Backoff auch die echte Person aus.
export const deviceCookieName = cookieName('ticket_device');

const base = (req: Pick<FastifyRequest, 'protocol'>) => ({ path: '/', sameSite: 'strict' as const, secure: isHttpsRequest(req) });

// Das echte Zeitlimit prueft der Server bei jeder Anfrage; maxAge raeumt nur im Browser auf.
const sessionSeconds = (timeoutMinutes: number) => Math.max(1, timeoutMinutes) * 60;
export const sessionCookieOptions = (req: Pick<FastifyRequest, 'protocol'>, timeoutMinutes: number) =>
  ({ ...base(req), httpOnly: true, signed: true, maxAge: sessionSeconds(timeoutMinutes) });
// Bewusst NICHT httpOnly: Die Oberflaeche liest das Token und schickt es als Header mit (web/js/utils.js).
export const csrfCookieOptions = (req: Pick<FastifyRequest, 'protocol'>, timeoutMinutes: number) =>
  ({ ...base(req), httpOnly: false, maxAge: sessionSeconds(timeoutMinutes) });
export const deviceCookieOptions = (req: Pick<FastifyRequest, 'protocol'>) =>
  ({ ...base(req), httpOnly: true, signed: true, maxAge: 180 * 24 * 60 * 60 });
// "__Host-"-Cookies loescht der Browser nur, wenn auch die Loeschung Secure ist.
export const clearCookieOptions = (req: Pick<FastifyRequest, 'protocol'>, httpOnly = true) => ({ ...base(req), httpOnly });
