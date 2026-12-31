// Pflege der Jahresangaben: traegt in jedem Urheberrechtsvermerk von U:Bodigat die Spanne vom Startjahr bis zum
// laufenden Jahr ein, damit zum Jahreswechsel keine Handarbeit anfaellt. Wie die Pruefsummen vor dem Veroeffentlichen
// ausfuehren; die CI prueft mit --check.
//   node app/scripts/update-copyright.mjs [--check]
// Fremde Vermerke bleiben unberuehrt: Das Muster verlangt U:Bodigat als Rechteinhaber und das eigene Startjahr,
// also bleibt z. B. "Copyright (c) 2018 Daniel Miessler" in NOTICE.md stehen.
// Die Fusszeilen in den Oberflaechen stehen nicht hier: Sie tragen das Startjahr als data-copyright-year und
// ergaenzen das laufende Jahr beim Anzeigen, damit auch eine lange laufende Installation es richtig zeigt.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COPYRIGHT_START_YEAR = 2026;
// Erfasst "Copyright (c) JJJJ U:Bodigat", mit und ohne Spanne "JJJJ-JJJJ", ebenso mit © statt (c) und ohne das
// Wort Copyright. Kein Beispiel mit echter Jahreszahl hier: Das Muster wuerde sich selbst erfassen.
const NOTICE_RE = /((?:Copyright )?(?:\(c\)|©) )(\d{4})(?:\s*[-–]\s*\d{4})?( U:Bodigat)/g;

/** Jahresangabe fuer das Startjahr: ein Jahr, solange das Startjahr laeuft, danach die Spanne. */
export const copyrightYears = (year = new Date().getFullYear()) =>
  year > COPYRIGHT_START_YEAR ? `${COPYRIGHT_START_YEAR}-${year}` : String(COPYRIGHT_START_YEAR);

/** Ersetzt die Jahresangabe in allen eigenen Vermerken; laesst Zeilenenden und alles uebrige unveraendert. */
export const updateCopyright = (text, year) => text.replace(NOTICE_RE, (match, prefix, start, suffix) =>
  Number(start) === COPYRIGHT_START_YEAR ? `${prefix}${copyrightYears(year)}${suffix}` : match);

function main() {
  process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
  const check = process.argv.includes('--check');
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(path => path && existsSync(path)); // ohne geloeschte, noch indizierte Dateien
  const stale = [];
  for (const path of [...new Set(files)].sort()) {
    let text;
    try {
      // ignoreBOM: false laesst eine Byte-Reihenfolge-Marke im Text, damit sie beim Schreiben erhalten bleibt.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(readFileSync(path));
    } catch { continue; } // Binaerdateien
    const updated = updateCopyright(text);
    if (updated === text) continue;
    stale.push(path);
    if (!check) writeFileSync(path, updated);
  }
  if (check && stale.length) {
    throw new Error(`Jahresangabe im Copyright ist veraltet (${copyrightYears()}): node app/scripts/update-copyright.mjs\n  ${stale.join('\n  ')}`);
  }
  console.log(`COPYRIGHT_YEARS=${copyrightYears()} ${check ? 'geprueft' : `aktualisiert, ${stale.length} Datei(en) geaendert`}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
