/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Asset-Verwaltung (Modul Geraeteverwaltung): Grundeinstellungen, Lebenszyklus-Status, frei definierbare Felder
// je Kategorie, Inventarnummern und Baumstrukturen (Standorte, Organisationseinheiten).
import { z } from 'zod';

export const ASSET_CONDITIONS = ['new', 'good', 'fair', 'poor', 'defective'] as const;
export const LOCATION_KINDS = ['site', 'building', 'floor', 'room', 'storage', 'shelf'] as const;
export const ORG_UNIT_KINDS = ['company', 'department', 'team'] as const;
export const STATUS_TONES = ['neutral', 'info', 'ok', 'warn', 'bad'] as const;
export const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'datetime', 'checkbox', 'select', 'multiselect',
  'user', 'location', 'device', 'url', 'email', 'auto'] as const;
export type FieldType = typeof FIELD_TYPES[number];

// Lebenszyklus von der Bestellung bis zur Entsorgung. "assignable": das Geraet darf einer Person zugewiesen sein;
// "locked": verlassen darf den Status nur, wer das Recht "Gesperrte Status aendern" hat (devicesLifecycle).
export interface AssetStatus { key: string; label?: string; tone: typeof STATUS_TONES[number]; assignable: boolean; locked: boolean }
export const DEFAULT_STATUSES: readonly AssetStatus[] = [
  { key: 'ordered', tone: 'info', assignable: false, locked: false },
  { key: 'received', tone: 'info', assignable: false, locked: false },
  { key: 'in_stock', tone: 'neutral', assignable: false, locked: false },
  { key: 'in_use', tone: 'ok', assignable: true, locked: false },
  { key: 'loaned', tone: 'ok', assignable: true, locked: false },
  { key: 'maintenance', tone: 'warn', assignable: true, locked: false },
  { key: 'returned', tone: 'neutral', assignable: false, locked: false },
  { key: 'retired', tone: 'bad', assignable: false, locked: true },
  { key: 'disposed', tone: 'bad', assignable: false, locked: true },
  { key: 'lost', tone: 'bad', assignable: false, locked: true }
];

export interface DeviceConfig {
  inventoryPrefix: string;
  numberPadding: number;
  showToUsers: boolean;
  sharedDefectReports: boolean;
  warrantyWarningDays: number;
  currency: string;
  defectCategory: string;
  statuses: AssetStatus[];
  transitions: Record<string, string[]>;
}

const statusKey = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export const statusSchema = z.object({
  key: statusKey,
  label: z.string().trim().max(64).optional(),
  tone: z.enum(STATUS_TONES),
  assignable: z.boolean(),
  locked: z.boolean()
}).strict();
export const statusListSchema = z.array(statusSchema).min(1).max(30)
  .refine(list => new Set(list.map(status => status.key)).size === list.length, 'duplicate_status')
  .refine(list => list.every(status => status.label || DEFAULT_STATUSES.some(known => known.key === status.key)), 'status_label_missing');
export const transitionsSchema = z.record(statusKey, z.array(statusKey).max(30));

export function deviceConfigFrom(config: Record<string, any> | null | undefined): DeviceConfig {
  const stored = config?.deviceConfig ?? {};
  const statuses = statusListSchema.safeParse(stored.statuses);
  const transitions = transitionsSchema.safeParse(stored.transitions);
  return {
    inventoryPrefix: typeof stored.inventoryPrefix === 'string' ? stored.inventoryPrefix : 'IT-',
    numberPadding: Number.isInteger(stored.numberPadding) ? stored.numberPadding : 6,
    showToUsers: stored.showToUsers !== false,
    sharedDefectReports: stored.sharedDefectReports !== false,
    warrantyWarningDays: Number.isInteger(stored.warrantyWarningDays) ? stored.warrantyWarningDays : 30,
    currency: typeof stored.currency === 'string' && /^[A-Z]{3}$/.test(stored.currency) ? stored.currency : 'EUR',
    defectCategory: typeof stored.defectCategory === 'string' ? stored.defectCategory : '',
    statuses: statuses.success ? statuses.data.map(({ label, ...status }) => label === undefined ? status : { ...status, label })
      : DEFAULT_STATUSES.map(status => ({ ...status })),
    transitions: transitions.success ? transitions.data : {}
  };
}

export const statusOf = (config: DeviceConfig, key: string): AssetStatus | undefined => config.statuses.find(status => status.key === key);

// Statuswechsel: unbekannte Ziele sind nie erlaubt; ein gesperrter Status laesst sich nur mit dem Recht
// devicesLifecycle verlassen; ist fuer den Ausgangsstatus eine Liste erlaubter Ziele hinterlegt, gilt sie.
export function statusChangeProblem(config: DeviceConfig, from: string | null, to: string, canLifecycle: boolean): string | null {
  if (!statusOf(config, to)) return 'invalid_status';
  if (from === null || from === to) return null;
  const current = statusOf(config, from);
  if (current?.locked && !canLifecycle) return 'status_locked';
  const allowed = config.transitions[from];
  if (allowed?.length && !allowed.includes(to) && !canLifecycle) return 'status_transition_not_allowed';
  return null;
}

// --- Frei definierbare Felder je Kategorie ---------------------------------------------------------------

const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const fieldValue = z.union([z.string().max(5000), z.number().finite(), z.boolean(), z.array(z.string().max(200)).max(100), z.null()]);
export const fieldDefinitionSchema = z.object({
  key: fieldKey,
  label: z.string().trim().min(1).max(80),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional(),
  default: fieldValue.optional(),
  options: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  min: z.number().finite().nullable().optional(),
  max: z.number().finite().nullable().optional(),
  pattern: z.string().max(200).nullable().optional(),
  help: z.string().trim().max(200).optional(),
  // "admins": Benutzer sehen das Feld bei ihren eigenen Geraeten nicht.
  visibility: z.enum(['all', 'admins']).optional(),
  // Wer den Wert aendern darf: alle mit "Geraete verwalten" oder nur mit "Geraete-Grundeinstellungen".
  editPermission: z.enum(['devices', 'settingsDevices']).optional(),
  // Fuer type "auto": Vorlage mit {seq}, {seq:4}, {year}, {inventory}, {category}.
  autoTemplate: z.string().max(64).optional()
}).strict().superRefine((field, ctx) => {
  if (['select', 'multiselect'].includes(field.type) && !field.options?.length) ctx.addIssue({ code: 'custom', message: 'options_missing' });
  if (field.pattern) {
    try { new RegExp(field.pattern); } catch { ctx.addIssue({ code: 'custom', message: 'invalid_pattern' }); }
  }
  if (field.min != null && field.max != null && field.min > field.max) ctx.addIssue({ code: 'custom', message: 'invalid_range' });
  if (field.type === 'auto' && !field.autoTemplate?.includes('{seq')) ctx.addIssue({ code: 'custom', message: 'auto_template_missing_seq' });
});
export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;
export const fieldListSchema = z.array(fieldDefinitionSchema).max(60)
  .refine(list => new Set(list.map(field => field.key)).size === list.length, 'duplicate_field');

export function fieldsFromJson(json: string | null | undefined): FieldDefinition[] {
  try {
    const parsed = fieldListSchema.safeParse(json ? JSON.parse(json) : []);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function customFromJson(json: string | null | undefined): Record<string, unknown> {
  try {
    const parsed = json ? JSON.parse(json) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface FieldProblem { key: string; problem: string }
export interface CustomValidation { values: Record<string, unknown>; references: { users: string[]; locations: string[]; devices: string[] }; problems: FieldProblem[] }

// Prueft die eingegebenen Werte gegen die Felddefinitionen der Kategorie. "previous" sind die gespeicherten Werte:
// Felder ohne Eingabe behalten sie, automatische Werte aendern sich nach der Anlage nie. Verweise (Person, Standort,
// Geraet) prueft der Aufrufer gegen die Datenbank.
export function validateCustomValues(fields: readonly FieldDefinition[], input: Record<string, unknown> | undefined,
  previous: Record<string, unknown>, options: { creating: boolean; canEditRestricted: boolean }): CustomValidation {
  const values: Record<string, unknown> = {};
  const references = { users: [] as string[], locations: [] as string[], devices: [] as string[] };
  const problems: FieldProblem[] = [];
  const given = input ?? {};
  for (const field of fields) {
    const has = Object.prototype.hasOwnProperty.call(given, field.key);
    if (field.type === 'auto') {
      if (previous[field.key] !== undefined) values[field.key] = previous[field.key];
      continue;
    }
    let value: unknown = has ? given[field.key] : previous[field.key];
    if (options.creating && !has && isEmpty(value) && field.default !== undefined) value = field.default;
    if (has && field.editPermission === 'settingsDevices' && !options.canEditRestricted
      && JSON.stringify(given[field.key] ?? null) !== JSON.stringify(previous[field.key] ?? null)) {
      problems.push({ key: field.key, problem: 'field_not_editable' });
      continue;
    }
    if (isEmpty(value)) {
      if (field.required && field.type !== 'checkbox') problems.push({ key: field.key, problem: 'required' });
      continue;
    }
    const problem = valueProblem(field, value);
    if (problem) { problems.push({ key: field.key, problem }); continue; }
    if (field.type === 'number' || field.type === 'currency') value = Number(value);
    if (field.type === 'user') references.users.push(String(value));
    if (field.type === 'location') references.locations.push(String(value));
    if (field.type === 'device') references.devices.push(String(value));
    values[field.key] = value;
  }
  return { values, references, problems };
}

function valueProblem(field: FieldDefinition, value: unknown): string | null {
  const inRange = (n: number) => (field.min == null || n >= field.min) && (field.max == null || n <= field.max);
  switch (field.type) {
    case 'text':
    case 'textarea': {
      if (typeof value !== 'string') return 'invalid_value';
      if (value.length > (field.type === 'text' ? 500 : 5000)) return 'too_long';
      if (!inRange(value.length)) return 'invalid_length';
      if (field.pattern && !new RegExp(field.pattern).test(value)) return 'pattern_mismatch';
      return null;
    }
    case 'number':
    case 'currency': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      if (!Number.isFinite(n)) return 'invalid_number';
      if (field.type === 'currency' && Math.round(n * 100) !== n * 100) return 'invalid_number';
      return inRange(n) ? null : 'out_of_range';
    }
    case 'date': return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? null : 'invalid_date';
    case 'datetime': return typeof value === 'string' && DATETIME.test(value) && !Number.isNaN(Date.parse(`${value}:00Z`)) ? null : 'invalid_date';
    case 'checkbox': return typeof value === 'boolean' ? null : 'invalid_value';
    case 'select': return typeof value === 'string' && field.options?.includes(value) ? null : 'invalid_option';
    case 'multiselect': return Array.isArray(value) && value.every(item => typeof item === 'string' && field.options?.includes(item)) ? null : 'invalid_option';
    case 'user':
    case 'location':
    case 'device': return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? null : 'invalid_reference';
    case 'url': {
      if (typeof value !== 'string' || value.length > 500) return 'invalid_url';
      try { return ['http:', 'https:'].includes(new URL(value).protocol) ? null : 'invalid_url'; } catch { return 'invalid_url'; }
    }
    case 'email': return typeof value === 'string' && value.length <= 254 && EMAIL.test(value) ? null : 'invalid_email';
    default: return 'invalid_value';
  }
}

// Automatisch erzeugter Wert, z. B. "{category}-{year}-{seq:4}" -> "NB-2026-0007".
export function autoFieldValue(template: string, values: { seq: number; year: number; inventory: string; category: string }): string {
  return template
    .replace(/\{seq(?::(\d{1,2}))?\}/g, (_match, width?: string) => String(values.seq).padStart(Number(width || 0), '0'))
    .replace(/\{year\}/g, String(values.year))
    .replace(/\{inventory\}/g, values.inventory)
    .replace(/\{category\}/g, values.category)
    .slice(0, 200);
}

// --- Inventarnummern und Datumswerte -----------------------------------------------------------------

// Naechste freie Inventarnummer: hoechste vorhandene Zahl mit derselben Vorsilbe plus eins. Nummern mit anderer
// Vorsilbe oder von Hand vergebene Texte zaehlen nicht mit.
export function nextInventoryNumber(existing: readonly string[], prefix: string, padding: number): string {
  let highest = 0;
  for (const value of existing) {
    if (!value.startsWith(prefix)) continue;
    const rest = value.slice(prefix.length);
    if (/^\d+$/.test(rest)) highest = Math.max(highest, Number(rest));
  }
  return `${prefix}${String(highest + 1).padStart(padding, '0')}`;
}

// "YYYY-MM-DD" einer DATE-Spalte (die Verbindung liefert sie als UTC-Mitternacht).
export function dateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

// Datum + Monate (fuer Wartungsintervalle), am Monatsende auf den letzten Tag begrenzt: 31.01. + 1 = 28./29.02.
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

// --- Baeume (Standorte, Organisationseinheiten) -------------------------------------------------------

export interface TreeNode { id: string; parent_id: string | null }

// Der Knoten selbst und alle Nachfahren.
export function descendantIds(nodes: readonly TreeNode[], rootId: string): string[] {
  const children = new Map<string, string[]>();
  for (const node of nodes) if (node.parent_id) children.set(node.parent_id, [...(children.get(node.parent_id) ?? []), node.id]);
  const result: string[] = [];
  const queue = [rootId];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    queue.push(...(children.get(id) ?? []));
  }
  return result;
}

// Ein neuer Elternknoten darf weder der Knoten selbst noch einer seiner Nachfahren sein (sonst entstuende ein Kreis).
export function treeParentProblem(nodes: readonly TreeNode[], id: string | null, parentId: string | null): string | null {
  if (!parentId) return null;
  if (!nodes.some(node => node.id === parentId)) return 'invalid_parent';
  if (id && descendantIds(nodes, id).includes(parentId)) return 'parent_cycle';
  return null;
}

// Vollstaendiger Pfad, z. B. "Zentrale > Gebaeude A > Raum 204".
export function pathOf<T extends TreeNode & { name: string }>(nodes: readonly T[], id: string | null, separator = ' › '): string {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const parts: string[] = [];
  const seen = new Set<string>();
  let current = id ? byId.get(id) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    parts.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return parts.join(separator);
}
