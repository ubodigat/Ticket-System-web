/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
// Security-Audit R-11: Rettungsanker fuer den Fall, dass ein Konto (z.B. der letzte verbleibende
// Superadmin) gesperrt ist und sich niemand mehr ueber die Oberflaeche anmelden kann, um es zu
// entsperren -- setzt die manuelle Admin-Sperre, den kontoweiten Backoff-Zaehler und alle
// automatischen Pro-Quellnetz-Sperren (login_failure_sources) fuer das angegebene Konto zurueck.
// Aufruf auf dem Host/im Container: node dist/cli/unlock.js <benutzername>
// Rettungsanker, wenn ein Konto (z.B. der letzte Superadmin) gesperrt ist oder sein zweiter Faktor fehlt -- etwa nach dem
// Einspielen einer Sicherung ohne den passenden Authenticator-Eintrag (Security-Audit R-11). Logik: domain/accountRescue.ts.
// Aufruf: docker compose ... exec --user 10001:10001 app node dist/cli/unlock.js <benutzername> [--reset-mfa]
import { loadEnv } from '../config/env.js';
import { createDb } from '../db/connection.js';
import { rescueAccount } from '../domain/accountRescue.js';

async function main(): Promise<void> {
  const username = process.argv[2];
  const resetMfa = process.argv.includes('--reset-mfa');
  if (!username || username.startsWith('-')) {
    console.error('Verwendung: node dist/cli/unlock.js <benutzername> [--reset-mfa]');
    process.exit(1);
  }

  const env = loadEnv();
  const db = createDb(env, env.DB_RUNTIME_USER ? 'runtime' : 'schema');
  try {
    const result = await rescueAccount(db, env.COOKIE_SECRET, username, { resetMfa, actor: process.env.USER || process.env.USERNAME || 'unknown' });
    if (!result) {
      console.error(`Kein Konto mit Benutzername "${username}" gefunden.`);
      process.exit(1);
    }
    console.log(`Konto "${username}" entsperrt (manuelle Sperre, Backoff und alle Pro-Quellnetz-Sperren zurückgesetzt).`);
    if (result.enrollCode) {
      console.log([
        'Zweiter Faktor zurückgesetzt: Authenticator, Passkeys, Wiederherstellungscodes, gemerkte Geräte und Sitzungen.',
        '',
        `Einmaliger Einrichtungscode: ${result.enrollCode}`,
        `Gültig bis ${result.expiresAt!.toISOString()} (24 Stunden), nur jetzt sichtbar.`,
        '',
        'Mit Benutzername und Passwort anmelden. Verlangt das Ticketsystem einen zweiten Faktor, diesen Code eingeben',
        'und den Authenticator neu einrichten. Danach neue Wiederherstellungscodes erzeugen und getrennt aufbewahren.',
        '',
        // Security-Audit I-26: der Code steht im Klartext auf der Konsole.
        'Wurde diese Sitzung aufgezeichnet (Fernwartung, Terminal-Mitschnitt), den Befehl erneut ausführen:',
        'Das macht diesen Code ungültig.'
      ].join('\n'));
    }
  } finally {
    await db.destroy();
  }
}

main().catch(err => {
  console.error('Entsperren fehlgeschlagen:', err);
  process.exit(1);
});
