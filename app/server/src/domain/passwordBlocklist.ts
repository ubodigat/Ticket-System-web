// Leicht zu erratende Passwoerter ablehnen (NIST SP 800-63B, BSI TR-03161). Die Laenge allein schuetzt nicht:
// "passwortpasswort" hat 16 Zeichen und steht in jeder Angriffsliste.
import { brotliDecompressSync } from 'node:zlib';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { COMMON_PASSWORDS } from './commonPasswords.js';
import { loadPasswordPolicy, passwordFailures } from './passwordPolicy.js';

let common: Set<string> | undefined;
const isCommon = (value: string) =>
  (common ??= new Set(brotliDecompressSync(Buffer.from(COMMON_PASSWORDS, 'base64')).toString('utf8').split('\n'))).has(value);

// Woerter, aus denen schwache Passwoerter typischerweise bestehen. Abgelehnt wird nur, was nach dem Entfernen von Ziffern
// und Sonderzeichen VOLLSTAENDIG aus ihnen besteht ("Willkommen2026!!"), nicht jede Passphrase, die eines enthaelt.
const WEAK_WORDS = ['passwort', 'password', 'kennwort', 'willkommen', 'welcome', 'geheim', 'secret', 'hallo', 'hello', 'ticketsystem', 'ticket', 'system',
  'support', 'helpdesk', 'administrator', 'admin', 'root', 'user', 'benutzer', 'login', 'anmeldung', 'test', 'changeme', 'letmein', 'iloveyou',
  'fruehling', 'frühling', 'sommer', 'herbst', 'winter', 'spring', 'summer', 'autumn',
  'januar', 'februar', 'maerz', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember',
  'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag', 'firma', 'company', 'deutschland',
  'qwertzuiop', 'qwertyuiop', 'qwertz', 'qwerty', 'asdfghjkl', 'asdfgh', 'asdf', 'yxcvbnm', 'zxcvbnm', 'abcdefgh', 'abcdef', 'abcd', 'abc'];
const ONLY_WEAK_WORDS = new RegExp(`^(?:${WEAK_WORDS.join('|')})+$`);
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };
const letters = (value: string) => value.replace(/[^\p{L}]/gu, '');

// Weniger als sechs verschiedene Zeichen oder ein kurzer, wiederholter Abschnitt ("abc123abc123abc123").
function isRepetitive(value: string): boolean {
  if (new Set(value).size < 6) return true;
  for (let unit = 1; unit <= Math.min(12, value.length / 2); unit++) {
    let same = unit;
    while (same < value.length && value[same] === value[same - unit]) same++;
    if (same >= value.length - 2) return true;
  }
  return false;
}

// Aufeinander folgende Zeichen ("abcdefghijklmnop", "98765432109876"): fast jeder Schritt ist +1 oder -1.
function isSequence(value: string): boolean {
  let steps = 0;
  for (let i = 1; i < value.length; i++) if (Math.abs(value.charCodeAt(i) - value.charCodeAt(i - 1)) === 1) steps++;
  return steps >= (value.length - 1) * 0.8;
}

// context: Angaben, die jeder ueber das Konto weiss (Benutzername, Name, E-Mail, Firma, Portal).
export function isGuessablePassword(password: string, context: readonly (string | null | undefined)[] = []): boolean {
  const value = password.normalize('NFKC').toLowerCase();
  if (isCommon(value) || isRepetitive(value) || isSequence(value)) return true;
  const leet = letters([...value.replace(/[^\p{L}]+$/u, '')].map(char => LEET[char] ?? char).join(''));
  if ([letters(value), leet].some(text => text && ONLY_WEAK_WORDS.test(text))) return true;
  // Was nach dem Streichen der bekannten Angaben uebrig bleibt, muss fuer sich noch lang genug sein.
  const known = context.flatMap(entry => (entry ?? '').normalize('NFKC').toLowerCase().split(/[\s@._-]+/)).filter(part => part.length >= 4)
    .sort((a, b) => b.length - a.length);
  const rest = known.reduce((text, part) => text.split(part).join(''), value);
  return rest !== value && rest.length < 8;
}

// Alle Regeln fuer ein neu vergebenes Passwort; leeres Ergebnis = in Ordnung. Geprueft wird nur lokal: Es gibt bewusst keine
// Abfrage bei einem fremden Dienst.
export async function newPasswordFailures(db: Kysely<Database>, password: string, context: readonly (string | null | undefined)[] = []): Promise<string[]> {
  const failures = passwordFailures(password, await loadPasswordPolicy(db));
  const row = await db.selectFrom('app_settings').select(['company_name', 'portal_name']).where('id', '=', 1).executeTakeFirst();
  return isGuessablePassword(password, [...context, row?.company_name, row?.portal_name]) ? [...failures, 'commonPassword'] : failures;
}
