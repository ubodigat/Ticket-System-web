/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { z } from 'zod';

// Bausteine fuer Eingaben, die in vielen Routen vorkommen: ueberall dieselbe Form und dieselbe Obergrenze.
// Kennung eines Datensatzes (UUID oder kurzer Schluessel) -- nie Pfade, Anfuehrungszeichen oder Steuerzeichen.
export const idField = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid_id');
// Wie idField, aber "" bedeutet "keine Auswahl" (so schickt es die Oberflaeche bei leeren Auswahlfeldern).
export const optionalIdField = z.string().regex(/^[A-Za-z0-9_-]{0,64}$/, 'invalid_id');
export const usernameField = z.string().max(64);
// Aktuelles Passwort zur Bestaetigung: nur begrenzen, nichts ueber die Regeln verraten.
export const passwordField = z.string().min(1).max(512);
// Eine einzelne Zeile ohne Steuerzeichen, z. B. fuer Werte in E-Mail-Kopfzeilen.
export const singleLine = (max: number) => z.string().trim().max(max).regex(/^[^\x00-\x1f\x7f]*$/, 'control_characters');
