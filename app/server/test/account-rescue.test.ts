/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
// Security-Audit R-11: Rettungsanker fuer den Fall, dass ein Konto (z.B. der letzte verbleibende
// Superadmin) gesperrt ist und sich niemand mehr ueber die Oberflaeche anmelden kann, um es zu
// entsperren -- setzt die manuelle Admin-Sperre, den kontoweiten Backoff-Zaehler und alle
// automatischen Pro-Quellnetz-Sperren (login_failure_sources) fuer das angegebene Konto zurueck.
// Aufruf auf dem Host/im Container: node dist/cli/unlock.js <benutzername>
import { describe, expect, it } from 'vitest';
import { rescueAccount } from '../src/domain/accountRescue.js';
import { enrollCodeHash, enrollCodeMatches } from '../src/domain/mfaEnrollment.js';
import { memoryDb } from './helpers/memoryDb.js';

const SECRET = 'c'.repeat(32);
function state() {
  const other = { id: 'u2', username: 'kollege', totp_enabled: true, totp_secret_enc: Buffer.from('x') };
  return {
    users: [{ id: 'u1', username: 'admin', locked_permanent: true, locked_until: new Date(), failed_login_count: 7, totp_enabled: true,
      totp_secret_enc: Buffer.from('alt'), totp_last_step: 5, mfa_failed_count: 3, mfa_enroll_code_hash: null, mfa_enroll_code_expires_at: null }, other],
    login_failure_sources: [{ user_id: 'u1' }, { user_id: 'u2' }],
    user_passkeys: [{ user_id: 'u1' }, { user_id: 'u2' }], mfa_flows: [{ user_id: 'u1' }], mfa_devices: [{ user_id: 'u1' }],
    mfa_recovery_codes: [{ user_id: 'u1' }, { user_id: 'u2' }], sessions: [{ user_id: 'u1', revoked_at: null }, { user_id: 'u2', revoked_at: null }],
    global_audit_log: [] as any[]
  } as Record<string, any[]>;
}

describe('Notfallbefehl unlock.js (z.B. nach dem Einspielen einer Sicherung)', () => {
  it('setzt den zweiten Faktor zurueck und gibt einen einmaligen Einrichtungscode aus', async () => {
    const tables = state();
    const result = await rescueAccount(memoryDb(tables), SECRET, 'admin', { resetMfa: true, actor: 'root' });
    expect(result!.enrollCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(result!.expiresAt!.getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    const [admin, other] = tables.users;
    expect(admin).toMatchObject({ locked_permanent: false, failed_login_count: 0, totp_enabled: false, totp_secret_enc: null, mfa_failed_count: 0 });
    // Gespeichert nur als HMAC; genau dieser Code besteht die Pruefung bei der Anmeldung (routes/passkeys.ts, enroll-verify).
    expect(admin.mfa_enroll_code_hash).not.toContain(result!.enrollCode!.replaceAll('-', ''));
    expect(enrollCodeMatches(admin.mfa_enroll_code_hash, enrollCodeHash(SECRET, 'u1', result!.enrollCode!.toLowerCase(), 'admin'))).toBe(true);
    expect(enrollCodeMatches(admin.mfa_enroll_code_hash, enrollCodeHash(SECRET, 'u2', result!.enrollCode!, 'admin'))).toBe(false);
    for (const table of ['user_passkeys', 'mfa_recovery_codes', 'login_failure_sources']) expect(tables[table], table).toEqual([{ user_id: 'u2' }]);
    expect([tables.mfa_flows, tables.mfa_devices]).toEqual([[], []]);
    expect(tables.sessions.map(s => [s.user_id, s.revoked_at instanceof Date])).toEqual([['u1', true], ['u2', false]]);
    expect(other).toMatchObject({ totp_enabled: true });
    expect(tables.global_audit_log).toMatchObject([{ action: 'account.mfa_reset_via_cli', actor_username: 'cli:root', target_id: 'u1' }]);
  });
  it('entsperrt ohne --reset-mfa nur und laesst den zweiten Faktor bestehen', async () => {
    const tables = state();
    expect(await rescueAccount(memoryDb(tables), SECRET, 'admin', { resetMfa: false, actor: 'root' })).toEqual({ enrollCode: null, expiresAt: null });
    expect(tables.users[0]).toMatchObject({ locked_permanent: false, totp_enabled: true, mfa_enroll_code_hash: null });
    expect(tables.user_passkeys).toHaveLength(2);
    expect(tables.global_audit_log).toMatchObject([{ action: 'account.unlocked_via_cli' }]);
  });
  it('meldet unbekannte Konten, ohne etwas zu aendern', async () => {
    const tables = state();
    expect(await rescueAccount(memoryDb(tables), SECRET, 'niemand', { resetMfa: true, actor: 'root' })).toBeNull();
    expect(tables.global_audit_log).toEqual([]);
  });
});
