/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
// Security-Audit R-11: Rettungsanker fuer den Fall, dass ein Konto (z.B. der letzte verbleibende
// Superadmin) gesperrt ist und sich niemand mehr ueber die Oberflaeche anmelden kann, um es zu
// entsperren -- setzt die manuelle Admin-Sperre, den kontoweiten Backoff-Zaehler und alle
// automatischen Pro-Quellnetz-Sperren (login_failure_sources) fuer das angegebene Konto zurueck.
// Aufruf auf dem Host/im Container: node dist/cli/unlock.js <benutzername>
// Rettungsanker auf dem Server (cli/unlock.ts), wenn sich niemand mehr ueber die Oberflaeche anmelden kann: Sperren aufheben,
// auf Wunsch den zweiten Faktor zuruecksetzen. Typischer Fall: Nach dem Einspielen einer Sicherung gilt deren 2FA, und der
// Authenticator mit dem passenden Eintrag fehlt. Wer den Befehl ausfuehren kann, ist root auf dem Server.
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { ADMIN_CODE_TTL_MS, enrollCodeHash, generateAdminEnrollCode } from './mfaEnrollment.js';
import { revokeUserMobileDevices } from './mobileDevices.js';

export interface RescueResult { enrollCode: string | null; expiresAt: Date | null }

export async function rescueAccount(db: Kysely<Database>, cookieSecret: string, username: string, options: { resetMfa: boolean; actor: string }): Promise<RescueResult | null> {
  const user = await db.selectFrom('users').select(['id']).where('username', '=', username).executeTakeFirst();
  if (!user) return null;
  // Bei einer 2FA-Pflicht verlangt die Neueinrichtung einen Bestaetigungscode (Security-Audit R-25). Ohne Mailversand und
  // ohne weiteren Superadmin gaebe es sonst keinen: deshalb hier einen einmaligen Einrichtungscode wie im Setup.
  const enrollCode = options.resetMfa ? generateAdminEnrollCode() : null;
  const expiresAt = enrollCode ? new Date(Date.now() + ADMIN_CODE_TTL_MS) : null;
  await db.transaction().execute(async trx => {
    await trx.updateTable('users').set({ locked_permanent: false, locked_until: null, failed_login_count: 0, failed_login_last_at: null })
      .where('id', '=', user.id).execute();
    await trx.deleteFrom('login_failure_sources').where('user_id', '=', user.id).execute();
    if (enrollCode) {
      await trx.updateTable('users').set({ totp_enabled: false, totp_secret_enc: null, totp_pending_secret_enc: null, totp_last_step: null,
        mfa_failed_count: 0, mfa_failed_last_at: null, mfa_enroll_code_hash: enrollCodeHash(cookieSecret, user.id, enrollCode, 'admin'),
        mfa_enroll_code_expires_at: expiresAt }).where('id', '=', user.id).execute();
      for (const table of ['user_passkeys', 'mfa_flows', 'mfa_devices', 'mfa_recovery_codes'] as const) {
        await trx.deleteFrom(table).where('user_id', '=', user.id).execute();
      }
      await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', user.id).execute();
      await revokeUserMobileDevices(trx, user.id);
    }
    await trx.insertInto('global_audit_log').values({
      id: randomUUID(), actor_user_id: null, actor_username: `cli:${options.actor}`,
      action: enrollCode ? 'account.mfa_reset_via_cli' : 'account.unlocked_via_cli', target_type: 'user', target_id: user.id, detail_json: null
    }).execute();
  });
  return { enrollCode, expiresAt };
}
