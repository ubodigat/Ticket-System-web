/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Symbole fuer Geraete und Plan-Objekte: entweder ein Name aus der Symbolbibliothek der Oberflaeche ("printer") oder
// ein eigenes hochgeladenes Bild ("img:<id>" aus asset_icons). Bilder nur als PNG, JPEG oder WebP mit passender
// Signatur (kein SVG -- es koennte Skripte enthalten), ausgeliefert mit eigener, leerer Inhaltsrichtlinie.
import { z } from 'zod';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';

export const ICON_MAX_BYTES = 256 * 1024;
export const MAX_CUSTOM_ICONS = 300;
const ICON_NAME = /^[a-z0-9-]{1,40}$/;
const CUSTOM_ICON = /^img:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const iconRefSchema = z.string().trim().max(64).refine(value => ICON_NAME.test(value) || CUSTOM_ICON.test(value), 'invalid_icon');

// Kennung des hochgeladenen Bilds, sonst null (Symbolname).
export const customIconId = (ref: string | null | undefined): string | null => ref && CUSTOM_ICON.test(ref) ? ref.slice(4) : null;

// Ein eigenes Bild muss es geben; ein Symbolname wird nur im Format geprueft.
export async function iconMissing(db: Kysely<Database>, ref: string | null | undefined): Promise<boolean> {
  const id = customIconId(ref);
  if (!id) return false;
  return !await db.selectFrom('asset_icons').select('id').where('id', '=', id).executeTakeFirst();
}
