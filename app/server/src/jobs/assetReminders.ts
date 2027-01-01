/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Erinnerungen der Geraeteverwaltung (stuendlich aus jobs/maintenance.ts): ablaufende Garantien, faellige Wartungen
// und Pruefungen, auslaufende Vertraege. Jede Erinnerung geht genau einmal je Termin raus (reminded_for merkt sich
// den Termin); wird der Termin verschoben, kommt die Erinnerung fuer den neuen Termin erneut.
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { parsePermissions } from '../domain/adminPermissions.js';
import { deviceConfigFrom, dateOnly } from '../domain/devices.js';
import { modulesFromConfig } from '../domain/modules.js';
import { notifyUser } from '../domain/notifications.js';
import { bilingual } from '../domain/userLanguage.js';
import { emitWebhookEvent } from './webhooks.js';

interface ReminderDeps { db: Kysely<Database>; env: Env; keyProvider: KeyProvider }
const NOTIFICATION_TYPE = 'assetReminder';
const LIST_LIMIT = 5;

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const listed = (names: string[]) => names.slice(0, LIST_LIMIT).join(', ') + (names.length > LIST_LIMIT ? ` (+${names.length - LIST_LIMIT})` : '');

// Admin-Konten mit dem Recht (Superadmins immer), die nicht archiviert oder gesperrt sind.
async function holdersOf(db: Kysely<Database>, permission: string): Promise<string[]> {
  const admins = await db.selectFrom('users').select(['id', 'role', 'permissions_json']).where('role', 'in', ['admin', 'superadmin'])
    .where('account_archived', '=', false).execute();
  return admins.filter(user => user.role === 'superadmin' || parsePermissions(user.permissions_json)[permission] === true).map(user => user.id);
}

export async function runAssetReminders(deps: ReminderDeps): Promise<Record<string, number>> {
  const row = await deps.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  let config: Record<string, any> = {};
  try { config = row?.config_json ? JSON.parse(row.config_json) : {}; } catch { config = {}; }
  if (!modulesFromConfig(config).devices) return {};
  const deviceConfig = deviceConfigFrom(config);
  const today = isoDay();
  const result = { warranty: 0, maintenance: 0, contracts: 0 };

  // Garantien, die innerhalb der eingestellten Vorwarnzeit enden.
  const warranties = await deps.db.selectFrom('devices').select(['id', 'inventory_number', 'warranty_until'])
    .where('archived_at', 'is', null).where('warranty_until', '>=', new Date(today)).where('warranty_until', '<=', new Date(isoDay(deviceConfig.warrantyWarningDays)))
    .where(eb => eb.or([eb('warranty_reminded_for', 'is', null), eb('warranty_reminded_for', '!=', eb.ref('warranty_until'))]))
    .orderBy('warranty_until', 'asc').limit(500).execute();
  if (warranties.length) {
    const names = warranties.map(device => `${device.inventory_number} (${dateOnly(device.warranty_until)})`);
    for (const userId of await holdersOf(deps.db, 'devices')) {
      await notifyUser(deps, { recipientUserId: userId, type: NOTIFICATION_TYPE, message: bilingual(
        `Garantie endet bald bei ${warranties.length} Gerät(en): ${listed(names)}`,
        `Warranty ends soon for ${warranties.length} device(s): ${listed(names)}`) });
    }
    for (const device of warranties) {
      await deps.db.updateTable('devices').set({ warranty_reminded_for: device.warranty_until }).where('id', '=', device.id).execute();
    }
    result.warranty = warranties.length;
  }

  // Wartungen und Pruefungen: Erinnerung "reminder_days" vor dem Termin an die verantwortliche Person, sonst an alle
  // mit dem Recht "Wartung und Pruefungen".
  const plans = await deps.db.selectFrom('asset_maintenance_plans').innerJoin('devices', 'devices.id', 'asset_maintenance_plans.device_id')
    .select(['asset_maintenance_plans.id', 'asset_maintenance_plans.title', 'asset_maintenance_plans.next_due', 'asset_maintenance_plans.responsible_user_id',
      'devices.inventory_number'])
    .where('asset_maintenance_plans.active', '=', true).where('devices.archived_at', 'is', null)
    .where(sql<boolean>`asset_maintenance_plans.next_due <= DATE_ADD(${today}, INTERVAL asset_maintenance_plans.reminder_days DAY)`)
    .where(eb => eb.or([eb('asset_maintenance_plans.reminded_for', 'is', null), eb('asset_maintenance_plans.reminded_for', '!=', eb.ref('asset_maintenance_plans.next_due'))]))
    .orderBy('asset_maintenance_plans.next_due', 'asc').limit(500).execute();
  if (plans.length) {
    const fallback = plans.some(plan => !plan.responsible_user_id) ? await holdersOf(deps.db, 'deviceMaintenance') : [];
    const byRecipient = new Map<string, string[]>();
    for (const plan of plans) {
      const label = `${plan.inventory_number}: ${plan.title} (${dateOnly(plan.next_due)})`;
      for (const userId of plan.responsible_user_id ? [plan.responsible_user_id] : fallback) byRecipient.set(userId, [...(byRecipient.get(userId) ?? []), label]);
    }
    for (const [userId, labels] of byRecipient) {
      await notifyUser(deps, { recipientUserId: userId, type: NOTIFICATION_TYPE, message: bilingual(
        `Fällige Wartungen/Prüfungen (${labels.length}): ${listed(labels)}`,
        `Maintenance/inspections due (${labels.length}): ${listed(labels)}`) });
    }
    for (const plan of plans) {
      await deps.db.updateTable('asset_maintenance_plans').set({ reminded_for: plan.next_due }).where('id', '=', plan.id).execute();
    }
    result.maintenance = plans.length;
  }

  // Vertraege: 30 Tage vor Ende der Kuendigungsfrist (bzw. vor Vertragsende, wenn keine Frist eingetragen ist).
  const contracts = await deps.db.selectFrom('asset_contracts').select(['id', 'title', 'ends_on', 'notice_days'])
    .where('archived', '=', false).where('ends_on', 'is not', null).where('ends_on', '>=', new Date(today))
    .where(sql<boolean>`DATE_SUB(ends_on, INTERVAL (COALESCE(notice_days, 0) + 30) DAY) <= ${today}`)
    .where(eb => eb.or([eb('reminded_for', 'is', null), eb('reminded_for', '!=', eb.ref('ends_on'))]))
    .orderBy('ends_on', 'asc').limit(200).execute();
  if (contracts.length) {
    const names = contracts.map(contract => `${contract.title} (${dateOnly(contract.ends_on)}${contract.notice_days ? `, ${contract.notice_days} d` : ''})`);
    for (const userId of await holdersOf(deps.db, 'deviceContracts')) {
      await notifyUser(deps, { recipientUserId: userId, type: NOTIFICATION_TYPE, message: bilingual(
        `Verträge laufen aus oder die Kündigungsfrist endet bald (${contracts.length}): ${listed(names)}`,
        `Contracts are ending or their notice period ends soon (${contracts.length}): ${listed(names)}`) });
    }
    for (const contract of contracts) {
      await deps.db.updateTable('asset_contracts').set({ reminded_for: contract.ends_on }).where('id', '=', contract.id).execute();
    }
    result.contracts = contracts.length;
  }
  if (result.warranty || result.maintenance || result.contracts) await emitWebhookEvent(deps.db, 'asset.reminder', { ...result });
  return result;
}
