/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { z } from 'zod';

// Eigene Felder je Kategorie (Systemeinstellungen > Kategorien). Die Oberflaeche prueft Pflichtfelder und Auswahl
// nur zur Bequemlichkeit; verbindlich ist diese Pruefung hier.
export interface CustomFieldDefinition { id: string; label: string; type: 'text' | 'number' | 'select'; required?: boolean; options?: string[] }

export const customFieldValuesSchema = z.record(z.string().max(64), z.union([z.string().max(2000), z.number().finite(), z.boolean()]))
  .refine(values => Object.keys(values).length <= 50, 'too_many_fields');
type Values = z.infer<typeof customFieldValuesSchema>;

export function parseCustomFieldDefinitions(json: string | null | undefined): CustomFieldDefinition[] {
  try {
    const parsed: unknown = JSON.parse(json || '[]');
    return Array.isArray(parsed) ? parsed.filter((field): field is CustomFieldDefinition => !!field && typeof (field as CustomFieldDefinition).id === 'string') : [];
  } catch { return []; }
}

export type CustomFieldResult = { values: Values } | { problem: 'custom_field_required' | 'custom_field_invalid'; field: string };

// Uebernimmt nur Felder, die die Kategorie kennt. Fuer Tickets, die der Support anlegt, duerfen Pflichtfelder fehlen.
export function checkCustomFields(definitions: CustomFieldDefinition[], input: Values, requireAll: boolean): CustomFieldResult {
  const values: Values = {};
  for (const field of definitions) {
    const raw = Object.hasOwn(input, field.id) ? input[field.id]! : '';
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (value === '') {
      if (field.required && requireAll) return { problem: 'custom_field_required', field: field.label };
      continue;
    }
    const valid = field.type === 'select' ? (field.options ?? []).includes(String(value))
      : field.type === 'number' ? typeof value !== 'boolean' && Number.isFinite(Number(String(value).replace(',', '.')))
        : true;
    if (!valid) return { problem: 'custom_field_invalid', field: field.label };
    values[field.id] = value;
  }
  return { values };
}
