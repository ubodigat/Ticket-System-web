import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unsafeHtmlValues } from './helpers/htmlTemplates.js';

// Schutz vor XSS in der Oberflaeche: Jeder Wert, der in HTML-Text eingesetzt wird, ist nachweislich maskiert oder fest.
const web = new URL('../../web/', import.meta.url);
const names = ['script.js', ...readdirSync(new URL('js/', web), { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.js')).map(file => `js/${file.replaceAll('\\', '/')}`)].filter(file => !file.includes('/lang/'));
const files = Object.fromEntries(names.map(file => [file, readFileSync(new URL(file, web), 'utf8')]));

// Von Hand geprueft, weil die Analyse den Zusammenhang nicht erkennt. Faellt ein Eintrag weg oder kommt einer dazu, schlaegt der Test fehl.
const REVIEWED = [
  // Markdown: Der gesamte Text ist vor der Umwandlung mit Utils.esc maskiert, top.type ist immer "ul" oder "ol".
  'js/utils.js: href', 'js/utils.js: label', 'js/utils.js: href', 'js/utils.js: label', 'js/utils.js: top.type', 'js/utils.js: inline(cell)',
  "js/utils.js: inline(row[column] || '')", 'js/utils.js: inline(listItem[2])', 'js/utils.js: inline(lines[index])',
  // Ergebnis von Utils.renderMarkdown, in dem nur Erwaehnungen (Name maskiert) ergaenzt werden.
  'js/admin/communication.js: renderText(c.content)', 'js/admin/communication.js: renderText(c.content)',
  // Zeilen aus den daneben stehenden, selbst geprueften render-Vorlagen.
  'js/reports.js: rows', 'js/reports.js: rows',
  // Attribute aus text(...) in derselben Datei (Werte maskiert) und feste Texte.
  'js/admin/backup-target.js: attributes',
  // Den Inhalt eines Dialogs prueft die Analyse bei jedem Aufruf von openDialog.
  'js/admin/dialogs.js: body',
  // TREE ist eine lokale feste Tabelle; beide extraFields/meta-Funktionen maskieren alle Datenwerte.
  'js/assets/admin.js: t.extraFields(n)', 'js/assets/admin.js: t.meta(node)',
  // Dialog-Weiterleitung und head()-Aktionen: lokal erzeugte HTML-Vorlagen; deren Datenwerte werden separat geprueft.
  'js/assets/core.js: AdminBoard.openDialog(options)', 'js/assets/core.js: actions',
  // raw wird ausschliesslich fuer den lokal erzeugten Link zum uebergeordneten Geraet gesetzt (ID/Name maskiert).
  'js/assets/device-detail.js: raw ? value : esc(value)',
  // Eingabeelemente aus festen Vorlagen; userOptions maskiert Namen/IDs, die Ergaenzung ist eine feste Option.
  'js/assets/devices.js: input',
  "js/assets/devices.js: userOptions(f.user || '', Lang.t('assetAllPeople')).replace('</option>', `</option><option value=\"none\"${f.user === 'none' ? ' selected' : ''}>${esc(Lang.t('assetUnassigned'))}</option>`)",
  // attrs besteht nur aus maskierten id/data-field-Werten und den festen Attributen disabled/required.
  // Genau 14 Einsetzungen; weitere Verwendungen muessen erneut geprueft werden.
  ...Array(14).fill('js/assets/fields.js: attrs'),
  // labelSvg erzeugt maskiertes SVG; typeProps enthaelt ausschliesslich lokale Formularvorlagen.
  'js/assets/label-designer.js: content',
  "js/assets/label-designer.js: typeProps[el.type]?.() || ''",
  // XML-Export: cell() setzt nur endliche Zahlen oder xmlEsc-Werte ein; xmlEsc maskiert &, <, > und Anfuehrungszeichen.
  'js/assets/transfer.js: xmlEsc(sheetName.slice(0, 31))', 'js/assets/transfer.js: xmlEsc(value)',
  "js/assets/transfer.js: row.map((value, c) => cell(value, `${colName(c)}${r + 1}`, r === 0)).join('')"
];

describe('Werte in HTML-Vorlagen', () => {
  it('sind in der gesamten Oberflaeche maskiert', () => {
    expect(names.length).toBeGreaterThan(30);
    expect(unsafeHtmlValues(files).map(entry => `${entry.file}: ${entry.expression}`).sort()).toEqual([...REVIEWED].sort());
  });

  const expressions = (source: string) => unsafeHtmlValues({ 'a.js': source }).map(entry => entry.expression);
  it.each([
    ['direkt eingesetzt', 'box.innerHTML = `<b>${ticket.title}</b>`;', 'ticket.title'],
    ['im Attribut', 'box.innerHTML = `<i data-id="${row.id}"></i>`;', 'row.id'],
    ['ohne Vorlage', 'box.innerHTML = row.text;', 'row.text'],
    ['ueber insertAdjacentHTML', "box.insertAdjacentHTML('beforeend', row.text);", 'row.text'],
    ['ueber eine Variable', 'const name = user.name; box.innerHTML = `<b>${name}</b>`;', 'name'],
    ['ueber eine Funktion', 'const cell = value => `<td>${value}</td>`; box.innerHTML = cell(user.name);', 'value'],
    ['ueber eine Liste', 'box.innerHTML = rows.map(row => `<p>${row.name}</p>`).join("");', 'row.name'],
    ['verkettet', 'box.innerHTML = "<b>" + user.name;', 'user.name'],
    ['in einem Dialog', 'AdminBoard.openDialog({ id: "x", title: "y", body: user.html });', 'user.html'],
    ['als Ersatzwert', 'box.innerHTML = `<b>${user.name || "-"}</b>`;', 'user.name || "-"']
  ])('erkennt einen ungeschuetzten Wert: %s', (_label, source, expression) => expect(expressions(source)).toContain(expression));

  it('meldet maskierte und feste Werte nicht', () => {
    expect(expressions('const icons = { a: "x", b: "y" }; box.innerHTML = `<b class="${icons[kind]}">${Utils.esc(user.name)} ${Number(row.count)}</b>`;')).toEqual([]);
  });
});

describe('Ausfuehrbarer Code in der Oberflaeche', () => {
  it('wird nirgends aus Text erzeugt', () => {
    for (const [file, source] of Object.entries(files)) {
      expect(source, file).not.toMatch(/\beval\s*\((?!\))|\bnew\s+Function\b|\bdocument\.write|\.srcdoc\b|createContextualFragment|set(?:Timeout|Interval)\(\s*['"`]/);
      expect(source, `${file}: Ereignis-Attribut`).not.toMatch(/<[a-z][^>`]*\son[a-z]+\s*=/i);
      expect(source, `${file}: javascript:-Adresse`).not.toMatch(/(?:href|src|action)=["']?\s*javascript:/i);
    }
  });
});
