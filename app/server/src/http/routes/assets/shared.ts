/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gemeinsame Bausteine der Asset-Verwaltung: Rechte, Grundeinstellungen, Protokoll und das Aufloesen gescannter Codes.
// Lesen duerfen alle Admin-Konten, sobald das Modul an ist; jede Aenderung verlangt ein eigenes Recht.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Database } from '../../../db/types.js';
import { loadPermissions } from '../../../domain/adminPermissions.js';
import { requireModule } from '../../../domain/modules.js';
import { deviceConfigFrom, type DeviceConfig } from '../../../domain/devices.js';
import { singleLine } from '../../../domain/inputFields.js';
import { requireAdmin } from '../session.js';

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'invalid_date').refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'invalid_date');
export const optionalText = (max: number) => singleLine(max).nullable().optional();
export const money = z.number().min(0).max(9_999_999_999).transform(value => Math.round(value * 100) / 100);
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'invalid_currency');
export const isDuplicate = (e: unknown) => (e as { code?: string })?.code === 'ER_DUP_ENTRY';
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');
export const todayIso = () => new Date().toISOString().slice(0, 10);
export const moneyOut = (value: string | number | null | undefined) => value === null || value === undefined ? null : Number(value);

export type AssetRight = 'edit' | 'lifecycle' | 'labels' | 'audits' | 'maintenance' | 'contracts' | 'settings';
const RIGHT_KEYS: Record<AssetRight, string> = {
  edit: 'devices', lifecycle: 'devicesLifecycle', labels: 'deviceLabels', audits: 'deviceAudits',
  maintenance: 'deviceMaintenance', contracts: 'deviceContracts', settings: 'settingsDevices'
};
export interface AssetAccess { session: ReturnType<typeof requireAdmin>; can: Record<AssetRight, boolean> }

// Admin-Konto, Modul an, Rechte geladen. requireAdmin zuerst: ohne Anmeldung kommt es nie zu einer Datenbankabfrage.
export async function assetAccess(app: FastifyInstance, req: FastifyRequest, needed?: AssetRight): Promise<AssetAccess> {
  const session = requireAdmin(req);
  await requireModule(app.db, 'devices');
  const permissions = await loadPermissions(app.db, session);
  const can = Object.fromEntries(Object.entries(RIGHT_KEYS).map(([right, key]) => [right, session.role === 'superadmin' || permissions[key] === true])) as Record<AssetRight, boolean>;
  if (needed && !can[needed]) throw { statusCode: 403, message: 'forbidden' };
  return { session, can };
}

export async function loadDeviceConfig(db: Kysely<Database>): Promise<DeviceConfig> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  try { return deviceConfigFrom(row?.config_json ? JSON.parse(row.config_json) : {}); } catch { return deviceConfigFrom({}); }
}

// Jede Aenderung steht im Systemprotokoll; Eintraege mit target_type "device" bilden zugleich den Geraeteverlauf.
export function auditAsset(db: Kysely<Database>, session: { uid: string; username: string }, action: string, targetType: string,
  targetId: string | null, detail: Record<string, unknown> | null) {
  return db.insertInto('global_audit_log').values({
    id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
    action, target_type: targetType, target_id: targetId, detail_json: detail ? JSON.stringify(detail) : null
  }).execute();
}

// Gescannter oder eingetippter Code -> Geraet: Etiketten-Link (/a/<id>), Geraete-ID, Inventarnummer oder Seriennummer.
// Was ein Scanner liefert, ist nicht immer exakt der Code: Handscanner mit US-Tastaturbelegung an einem deutschen
// Rechner tippen "-" als "ß", "/" als "-", ":" als "Ö" und vertauschen Y und Z; manche senden Steuerzeichen oder
// Kennungen wie "]Q1" voran. Liefert die Geraete-ID (falls erkennbar) und die zu pruefenden Varianten.
export function scanCandidates(raw: string): { id: string | null; codes: string[] } {
  const code = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\][A-Za-z]\d/, '').trim().slice(0, 500);
  if (!code) return { id: null, codes: [] };
  const hex = '[0-9a-fA-F]';
  const sep = '[-ß_]?';
  const uuid = new RegExp(`(${hex}{8})${sep}(${hex}{4})${sep}(${hex}{4})${sep}(${hex}{4})${sep}(${hex}{12})(?![0-9a-fA-F])`).exec(code);
  const id = uuid ? uuid.slice(1, 6).join('-').toLowerCase() : null;
  const swapYZ = (value: string) => value.replace(/[yzYZ]/g, c => ({ y: 'z', z: 'y', Y: 'Z', Z: 'Y' })[c]!);
  const dashed = code.replace(/ß/g, '-');
  const codes = [...new Set([code, dashed, swapYZ(code), swapYZ(dashed)].map(value => value.slice(0, 128)))];
  return { id, codes };
}

export async function findDeviceByCode(db: Kysely<Database>, raw: string) {
  const { id, codes } = scanCandidates(raw);
  if (!codes.length) return undefined;
  const columns = ['id', 'inventory_number', 'name', 'category_id', 'status', 'assigned_user_id', 'location_id', 'archived_at'] as const;
  if (id) {
    const byId = await db.selectFrom('devices').select(columns).where('id', '=', id).executeTakeFirst();
    if (byId) return byId;
  }
  for (const short of codes) {
    const found = await db.selectFrom('devices').select(columns).where('inventory_number', '=', short).executeTakeFirst()
      ?? await db.selectFrom('devices').select(columns).where('serial_number', '=', short).orderBy('archived_at', 'asc').executeTakeFirst();
    if (found) return found;
  }
  return undefined;
}
