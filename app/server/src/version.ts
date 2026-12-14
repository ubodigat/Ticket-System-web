// Release-Stand der Anwendung im Format JJJJ.MM.TT (bei mehreren Releases am selben Tag mit
// angehaengter laufender Nummer, z. B. 2026.11.30.2). Er entspricht der obersten Ueberschrift in
// CHANGES.md -- test/version.test.ts prueft das, damit er bei keinem Release vergessen wird.
// Verwendet fuer Sicherungen: eine Sicherung merkt sich den Stand, mit dem sie erstellt wurde, und
// das Einspielen warnt bei abweichendem Stand.
export const APP_RELEASE = '2026.12.14.4';

export type ReleaseRelation = 'same' | 'older' | 'newer' | 'unknown';

const RELEASE_PATTERN = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d{1,3}))?$/;

export function isRelease(value: unknown): value is string {
  return typeof value === 'string' && RELEASE_PATTERN.test(value);
}

// Liegt "other" vor, gleich oder nach dem laufenden Stand? Ohne gueltige Angabe: unknown.
export function compareRelease(other: unknown, current: string = APP_RELEASE): ReleaseRelation {
  if (!isRelease(other) || !isRelease(current)) return 'unknown';
  const parts = (value: string) => RELEASE_PATTERN.exec(value)!.slice(1).map(part => Number(part ?? 0));
  const a = parts(other);
  const b = parts(current);
  for (let i = 0; i < a.length; i++) {
    if (a[i]! < b[i]!) return 'older';
    if (a[i]! > b[i]!) return 'newer';
  }
  return 'same';
}
