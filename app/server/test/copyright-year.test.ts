/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Jahresangaben sollen sich nicht jedes Jahr von Hand nachziehen lassen muessen: Die Vermerke im Quelltext pflegt
// app/scripts/update-copyright.mjs, die Fusszeilen der Oberflaechen ergaenzen das laufende Jahr beim Anzeigen.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const script = await import('../../scripts/update-copyright.mjs' as string) as {
  COPYRIGHT_START_YEAR: number;
  copyrightYears: (year?: number) => string;
  updateCopyright: (text: string, year?: number) => string;
};
const { COPYRIGHT_START_YEAR, copyrightYears, updateCopyright } = script;

describe('Jahresangabe im Copyright', () => {
  it('nennt im Startjahr nur das Startjahr und danach die Spanne', () => {
    expect(copyrightYears(COPYRIGHT_START_YEAR)).toBe(String(COPYRIGHT_START_YEAR));
    expect(copyrightYears(COPYRIGHT_START_YEAR + 1)).toBe(`${COPYRIGHT_START_YEAR}-${COPYRIGHT_START_YEAR + 1}`);
    expect(copyrightYears(COPYRIGHT_START_YEAR + 5)).toBe(`${COPYRIGHT_START_YEAR}-${COPYRIGHT_START_YEAR + 5}`);
  });

  it('traegt die Spanne in allen eigenen Schreibweisen nach und bleibt wiederholbar', () => {
    const once = updateCopyright(`Copyright (c) ${COPYRIGHT_START_YEAR} U:Bodigat`, COPYRIGHT_START_YEAR + 2);
    expect(once).toBe(`Copyright (c) ${COPYRIGHT_START_YEAR}-${COPYRIGHT_START_YEAR + 2} U:Bodigat`);
    expect(updateCopyright(once, COPYRIGHT_START_YEAR + 2)).toBe(once);
    expect(updateCopyright(once, COPYRIGHT_START_YEAR + 3)).toBe(`Copyright (c) ${COPYRIGHT_START_YEAR}-${COPYRIGHT_START_YEAR + 3} U:Bodigat`);
    expect(updateCopyright(`© ${COPYRIGHT_START_YEAR} U:Bodigat`, COPYRIGHT_START_YEAR + 1))
      .toBe(`© ${COPYRIGHT_START_YEAR}-${COPYRIGHT_START_YEAR + 1} U:Bodigat`);
    expect(updateCopyright(`Copyright © ${COPYRIGHT_START_YEAR} U:Bodigat`, COPYRIGHT_START_YEAR + 1))
      .toBe(`Copyright © ${COPYRIGHT_START_YEAR}-${COPYRIGHT_START_YEAR + 1} U:Bodigat`);
  });

  it('laesst fremde Urheberrechtsvermerke unveraendert', () => {
    const foreign = 'Copyright (c) 2018 Daniel Miessler\nCopyright (c) 2026 Fremd GmbH';
    expect(updateCopyright(foreign, COPYRIGHT_START_YEAR + 4)).toBe(foreign);
    expect(read('NOTICE.md')).toContain('Copyright (c) 2018 Daniel Miessler');
  });

  it('haelt Lizenz, Exhibit-Dateien und alle Quelldateien aktuell', () => {
    // Zugleich die Gegenprobe zur CI: --check meldet jede Datei, in der die Jahresangabe nicht mehr stimmt.
    execFileSync(process.execPath, ['app/scripts/update-copyright.mjs', '--check'], { cwd: ROOT, stdio: 'pipe' });
    const years = copyrightYears();
    for (const path of ['LICENSE', 'NOTICE.md', 'app/COPYRIGHT-CPAL-EXHIBIT-A.txt', 'app/server/COPYRIGHT-CPAL-EXHIBIT-A.txt']) {
      expect(read(path)).toContain(`Copyright (c) ${years} U:Bodigat`);
    }
  });

  it('laesst die Fusszeilen das laufende Jahr beim Anzeigen ergaenzen', () => {
    // Im Markup steht nur das Startjahr: Eine lange laufende Installation zeigt sonst das Jahr ihrer Veroeffentlichung.
    const footers = ['app/web/admin.html', 'app/web/dashboard.html', 'app/web/index.html', 'app/web/inventar.html',
      'app/web/monitoring.html', 'app/server/src/http/assets/setupPage.ts',
      'demo.html', 'doku.html', 'funktionen.html', 'index.html', 'installation.html'];
    for (const path of footers) {
      expect(read(path)).toContain(`<span data-copyright-year="${COPYRIGHT_START_YEAR}">${COPYRIGHT_START_YEAR}</span> U:Bodigat`);
    }
    // Jede Seite mit Fusszeile laedt auch das Skript, das die Angabe ergaenzt.
    expect(read('app/web/js/utils.js')).toContain('[data-copyright-year]');
    expect(read('site/js/year.js')).toContain('[data-copyright-year]');
    expect(read('app/server/src/http/assets/setupPage.ts')).toContain('[data-copyright-year]');
    for (const page of ['demo.html', 'doku.html', 'funktionen.html', 'index.html', 'installation.html']) {
      expect(read(page)).toContain('<script src="site/js/year.js"></script>');
    }
  });
});
