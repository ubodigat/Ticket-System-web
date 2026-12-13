import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_RELEASE, compareRelease, isRelease } from '../src/version.js';

describe('Release-Stand', () => {
  it('entspricht der obersten Ueberschrift in CHANGES.md', () => {
    const changes = readFileSync(fileURLToPath(new URL('../../docs/CHANGES.md', import.meta.url)), 'utf8');
    const heading = /^## (\d{2})\.(\d{2})\.(\d{4})/m.exec(changes);
    expect(heading).not.toBeNull();
    const [, day, month, year] = heading!;
    expect(APP_RELEASE.startsWith(`${year}.${month}.${day}`)).toBe(true);
    expect(isRelease(APP_RELEASE)).toBe(true);
  });

  it('vergleicht Staende numerisch', () => {
    expect(compareRelease('2026.11.30', '2026.11.30')).toBe('same');
    expect(compareRelease('2026.11.29', '2026.11.30')).toBe('older');
    expect(compareRelease('2026.12.01', '2026.11.30')).toBe('newer');
    expect(compareRelease('2026.11.30.2', '2026.11.30')).toBe('newer');
    expect(compareRelease('2026.11.30', '2026.11.30.1')).toBe('older');
    expect(compareRelease('2027.01.01', '2026.12.31')).toBe('newer');
    expect(compareRelease(undefined, '2026.11.30')).toBe('unknown');
    expect(compareRelease('1.0.0', '2026.11.30')).toBe('unknown');
    expect(compareRelease('2026.11.30<script>', '2026.11.30')).toBe('unknown');
  });
});
