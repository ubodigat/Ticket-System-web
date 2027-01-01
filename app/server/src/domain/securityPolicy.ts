/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';

export interface SecurityPolicy {
  force2FA: 'none' | 'all' | 'admin' | 'user';
  // Minuten; Werte <= 0 fallen aus Sicherheitsgruenden auf den sicheren Default zurueck.
  sessionTimeoutMinutes: number;
  // Idle-Timeout (Minuten seit der letzten Anfrage dieser Sitzung, unabhaengig von der
  // absoluten Laufzeit oben) -- Werte <= 0 fallen ebenfalls auf den sicheren Default zurueck
  // (kein "Idle-Timeout deaktivieren" ueber 0, das war genau der im Audit bemaengelte Zustand).
  idleTimeoutMinutes: number;
  // Werte <= 0 fallen aus Sicherheitsgruenden auf den sicheren Default zurueck.
  maxLoginAttempts: number;
  lockoutAction: 'lock' | 'temp' | 'none';
  lockoutMinutes: number;
}

// Sichere Vorgaben, die exakt dem bisherigen, fest einprogrammierten Verhalten entsprechen --
// solange eine frische Installation securityConfig nie explizit gespeichert hat, bleibt das
// Verhalten unveraendert (5 Fehlversuche/15 Minuten Sperre/8h Sitzung). Unsichere
// Deaktivierungswerte (0/negativ) werden nicht uebernommen, sondern auf diese Defaults abgebildet.
// Zwei-Faktor-Pflicht (TOTP oder Passkey), die das Setup fuer jede neue Installation speichert. Bestehende Installationen werden bewusst nicht stillschweigend
// umgestellt (Admins ohne zweiten Faktor koennten sich aussperren) -- die Oberflaeche weist
// Superadmins stattdessen auf die fehlende Pflicht hin.
// Wahl im Setup: fuer wen der zweite Faktor Pflicht ist. Voreingestellt ist "all" (Security-Audit R-41). "none" bleibt
// bewusst moeglich und nimmt die Pflicht auch Admins; das Setup nennt die Folgen, die Wahl steht im Systemprotokoll.
export const SETUP_MFA_CHOICES = {
  all: { mfaMode: 'either', mfaRoles: 'all' },
  admin: { mfaMode: 'either', mfaRoles: 'admin' },
  none: { mfaMode: 'disabled', mfaRoles: 'all' }
} as const;

// Staerke der Zwei-Faktor-Pflicht je Kontoart (0 keine, 1 ein Verfahren, 2 beide) -- um beim Speichern eine Abschwaechung zu erkennen.
export function mfaStrength(sec: Record<string, any> | undefined): { user: number; admin: number } {
  const strength = (role: 'user' | 'admin') => {
    const applies = !sec?.mfaRoles || sec.mfaRoles === 'all' || sec.mfaRoles === role;
    const byMode = !applies ? 0 : sec?.mfaMode === 'both' ? 2 : ['totp', 'passkey', 'either'].includes(sec?.mfaMode) ? 1 : 0;
    return Math.max(byMode, sec?.force2FA === 'all' || sec?.force2FA === role ? 1 : 0);
  };
  return { user: strength('user'), admin: strength('admin') };
}
const SAFE_DEFAULTS: SecurityPolicy = {
  force2FA: 'none',
  sessionTimeoutMinutes: 480,
  idleTimeoutMinutes: 60,
  maxLoginAttempts: 5,
  lockoutAction: 'temp',
  lockoutMinutes: 15
};

function parseSettingsConfig(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function loadSecurityPolicy(db: Kysely<Database>): Promise<SecurityPolicy> {
  const row = await db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
  const config = parseSettingsConfig(row?.config_json);
  const sec = config.securityConfig ?? {};
  return {
    force2FA: ['none', 'all', 'admin', 'user'].includes(sec.force2FA) ? sec.force2FA : SAFE_DEFAULTS.force2FA,
    sessionTimeoutMinutes: typeof sec.sessionTimeout === 'number' && sec.sessionTimeout > 0 ? sec.sessionTimeout : SAFE_DEFAULTS.sessionTimeoutMinutes,
    idleTimeoutMinutes: typeof sec.idleTimeoutMinutes === 'number' && sec.idleTimeoutMinutes > 0 ? sec.idleTimeoutMinutes : SAFE_DEFAULTS.idleTimeoutMinutes,
    maxLoginAttempts: typeof sec.maxLoginAttempts === 'number' && sec.maxLoginAttempts > 0 ? sec.maxLoginAttempts : SAFE_DEFAULTS.maxLoginAttempts,
    lockoutAction: ['lock', 'temp', 'none'].includes(sec.lockoutAction) ? sec.lockoutAction : SAFE_DEFAULTS.lockoutAction,
    lockoutMinutes: typeof sec.lockoutMinutes === 'number' && sec.lockoutMinutes > 0 ? sec.lockoutMinutes : SAFE_DEFAULTS.lockoutMinutes
  };
}


export function force2faAppliesToRole(policy: SecurityPolicy, role: 'user' | 'admin' | 'superadmin'): boolean {
  if (policy.force2FA === 'all') return true;
  if (policy.force2FA === 'admin') return role === 'admin' || role === 'superadmin';
  if (policy.force2FA === 'user') return role === 'user';
  return false;
}
