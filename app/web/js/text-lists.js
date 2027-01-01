/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Listen in Textfeldern (Markdown-Dialekt der Notizen): Tab rueckt die Punkte der Auswahl ein,
// Umschalt+Tab wieder aus. Ohne DOM-Abhaengigkeit, damit es sich direkt testen laesst.
export const LIST_LINE = /^(\s*)(-|\d+[.)])\s/;
export const LIST_INDENT = '  ';
export const MAX_LIST_DEPTH = 6;

// Liefert den neuen Text samt Auswahl oder null, wenn die Auswahl keinen Listenpunkt beruehrt
// (dann bleibt Tab beim normalen Wechsel zum naechsten Feld).
export function indentListSelection(value, start, end, outdent = false) {
    const text = String(value ?? '');
    const from = Math.max(0, Math.min(start, text.length));
    const to = Math.max(from, Math.min(end, text.length));
    const lineStart = text.lastIndexOf('\n', from - 1) + 1;
    // Endet die Auswahl direkt hinter einem Zeilenumbruch, gehoert die folgende Zeile nicht dazu.
    const lastPos = to > from && text[to - 1] === '\n' ? to - 1 : to;
    let lineEnd = text.indexOf('\n', lastPos);
    if (lineEnd < 0) lineEnd = text.length;
    const lines = text.slice(lineStart, lineEnd).split('\n');
    if (!lines.some(line => LIST_LINE.test(line))) return null;
    const changed = lines.map(line => {
        if (!LIST_LINE.test(line)) return { line, diff: 0 };
        const leading = line.match(/^\s*/)[0].replace(/\t/g, LIST_INDENT).length;
        if (!outdent) {
            if (leading >= MAX_LIST_DEPTH * LIST_INDENT.length) return { line, diff: 0 };
            return { line: LIST_INDENT + line, diff: LIST_INDENT.length };
        }
        const remove = line.startsWith(LIST_INDENT) ? LIST_INDENT.length : /^[ \t]/.test(line) ? 1 : 0;
        return { line: line.slice(remove), diff: -remove };
    });
    const total = changed.reduce((sum, entry) => sum + entry.diff, 0);
    const newStart = Math.max(lineStart, from + changed[0].diff);
    return {
        value: text.slice(0, lineStart) + changed.map(entry => entry.line).join('\n') + text.slice(lineEnd),
        start: newStart,
        end: Math.max(newStart, to + total)
    };
}
