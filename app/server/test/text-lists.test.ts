import { describe, expect, it, vi } from 'vitest';
import { indentListSelection } from '../../web/js/text-lists.js';

vi.mock('../../web/js/lang.js', () => ({ Lang: { t: (key: string) => key, current: 'de' } }));
const { Utils } = await import('../../web/js/utils.js');

describe('Tab in Listen von Textfeldern', () => {
  it('rueckt den Punkt mit dem Cursor ein und haelt den Cursor an derselben Textstelle', () => {
    const value = '- Eins\n- Zwei\n- Drei';
    const cursor = value.indexOf('Zwei') + 2;
    const result = indentListSelection(value, cursor, cursor)!;
    expect(result.value).toBe('- Eins\n  - Zwei\n- Drei');
    expect(result.value.slice(result.start, result.start + 2)).toBe('ei');
    expect(result.start).toBe(result.end);
  });
  it('rueckt mehrere markierte Punkte gemeinsam ein und mit Umschalt+Tab wieder aus', () => {
    const value = '1. Eins\n2. Zwei\nText\n3. Drei';
    const indented = indentListSelection(value, 0, value.length)!;
    expect(indented.value).toBe('  1. Eins\n  2. Zwei\nText\n  3. Drei');
    const back = indentListSelection(indented.value, indented.start, indented.end, true)!;
    expect(back.value).toBe(value);
    expect(indentListSelection('- x', 0, 0, true)!.value).toBe('- x');
  });
  it('laesst Tab ausserhalb von Listen beim normalen Feldwechsel', () => {
    expect(indentListSelection('Nur Text', 3, 3)).toBeNull();
    expect(indentListSelection('', 0, 0)).toBeNull();
    // Endet die Auswahl am Zeilenumbruch, zaehlt die naechste Zeile nicht mit.
    expect(indentListSelection('Text\n- Punkt', 0, 5)).toBeNull();
  });
  it('begrenzt die Tiefe', () => {
    const deep = `${' '.repeat(12)}- tief`;
    expect(indentListSelection(deep, 14, 14)!.value).toBe(deep);
  });
});

describe('verschachtelte Listen in der Notiz-Darstellung', () => {
  it('legt eingerueckte Punkte als Unterliste im vorherigen Punkt an', () => {
    expect(Utils.renderMarkdown('- A\n  - A1\n  - A2\n- B')).toBe('<ul><li>A<ul><li>A1</li><li>A2</li></ul></li><li>B</li></ul>');
    expect(Utils.renderMarkdown('1. Eins\n  - Detail\nText')).toBe('<ol><li>Eins<ul><li>Detail</li></ul></li></ol>Text<br>');
  });
  it('bleibt bei flachen Listen und Listenwechseln wie bisher und maskiert Inhalte', () => {
    expect(Utils.renderMarkdown('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
    expect(Utils.renderMarkdown('- a\n1. b')).toBe('<ul><li>a</li></ul><ol><li>b</li></ol>');
    expect(Utils.renderMarkdown('- <script>x</script>')).toBe('<ul><li>&lt;script&gt;x&lt;/script&gt;</li></ul>');
  });
});
