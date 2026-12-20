import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Security-Audit R-47: Ein Dependabot-Update hatte MariaDB von 12.3 (Langzeitpflege) auf 13.1 gehoben. Ein Wechsel der Reihe
// schreibt die Datenbankdateien um und laesst sich nicht zuruecknehmen. Diese Tests halten Image, CI und Updater beieinander.
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const dockerfile = read('app/docker/mariadb/Dockerfile');
const from = /^FROM mariadb:(\d+\.\d+)@sha256:([0-9a-f]{64})\s*$/m.exec(dockerfile);

describe('MariaDB-Image (Security-Audit R-47)', () => {
  it('bleibt auf der Reihe mit Langzeitpflege und per Digest fixiert', () => {
    expect(from, 'FROM mariadb:<reihe>@sha256:<digest> in app/docker/mariadb/Dockerfile').not.toBeNull();
    expect(from![1]).toBe('12.3');
  });

  it('nutzt in der CI genau dasselbe Image', () => {
    const ci = read('.github/workflows/ci.yml');
    const images = [...ci.matchAll(/image:\s*mariadb:(\S+)/g)].map(match => match[1]);
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) expect(image).toBe(`${from![1]}@sha256:${from![2]}`);
  });

  it('prueft im Image und im Container-Test dieselbe glibc-Mindestversion', () => {
    const version = /libc6\)"\s+ge\s+'([^']+)'/.exec(dockerfile)?.[1];
    expect(version).toMatch(/^2\.39-0ubuntu/); // Ubuntu 24.04, Grundlage von mariadb:12.3
    expect(read('app/tests/container.sh')).toContain(`ge ${version}`);
  });

  it('laesst Dependabot keine neue Haupt- oder Nebenversion vorschlagen', () => {
    const block = read('.github/dependabot.yml').split(/\n(?=  - package-ecosystem)/).find(part => part.includes('/app/docker/mariadb'));
    expect(block).toBeDefined();
    expect(block).toMatch(/dependency-name: ["']?mariadb/);
    expect(block).toContain('version-update:semver-major');
    expect(block).toContain('version-update:semver-minor');
  });

  it('Updater und manuelles Update wechseln die Reihe nur mit Freigabe durch root, Zuruecksetzen nie', () => {
    const updater = read('app/scripts/updater/ticket-system-updater.sh');
    const runUpdate = updater.slice(updater.indexOf('\nrun_update() {'), updater.indexOf('\n}', updater.indexOf('\nrun_update() {')));
    expect(runUpdate.indexOf('db_series_allowed')).toBeGreaterThan(0);
    expect(runUpdate.indexOf('db_series_allowed')).toBeLessThan(runUpdate.indexOf('preflight "$TARGET"'));
    const rollback = updater.slice(updater.indexOf('\nrun_rollback() {'), updater.indexOf('\n}', updater.indexOf('\nrun_rollback() {')));
    expect(rollback).toContain('db_series_allowed "$REPO_DIR" HEAD "$previous" /nonexistent');
    expect(rollback.indexOf('db_series_allowed')).toBeLessThan(rollback.indexOf('step download'));
    expect(read('app/scripts/verify-and-pull.sh')).toContain('db_series_allowed "$REPO_DIR" "$CURRENT_HEAD" "$NEW_HEAD"');
    // Dieselbe Erkennung wie im Updater: die Reihe aus der FROM-Zeile.
    expect(updater).toContain("sed -n 's/^FROM mariadb:\\([0-9][0-9]*\\.[0-9][0-9]*\\)[@:].*/\\1/p'");
  });
});
