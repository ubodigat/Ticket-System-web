import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Die Wissensdatenbank-Listen nutzen die Klasse .file-preview, die standardmaessig ausgeblendet ist
// (andere Stellen blenden sie per style.display ein). Ohne eigene Regel blieben Anhaenge im Editor und
// die einem Ticket zugeordneten Loesungen unsichtbar.
const styles = new URL('../../web/css/', import.meta.url);
const css = readdirSync(styles).sort().map(name => readFileSync(new URL(name, styles), 'utf8')).join('').replace(/\r/g, '');
const ruleFor = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|[},])\\s*(?:[^{}]*,\\s*)?${escaped}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`, 'm'));
  return match?.[1] ?? '';
};

describe('Wissensdatenbank: sichtbare Listen', () => {
  it('blendet Anhaenge im Editor, Kategorienliste und zugeordnete Loesungen ein', () => {
    expect(ruleFor('.file-preview')).toContain('display: none');
    for (const selector of ['.kb-linked-list', '.kb-editor-attachments .file-preview:not(:empty)', '#kbc-list', '.apr-attachments']) {
      expect(ruleFor(selector), selector).toMatch(/display:\s*flex/);
    }
    expect(css.indexOf('.kb-linked-list,')).toBeGreaterThan(css.indexOf('.file-preview {'));
  });
  it('zentriert das Abzeichen "Neu" in derselben Hoehe wie die Kategorie', () => {
    const badge = ruleFor('.kb-badge');
    expect(badge).toMatch(/display:\s*inline-flex/);
    expect(badge).toMatch(/align-items:\s*center/);
    expect(badge).toContain('height: var(--badge-h)');
  });
});
