/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Druckdaten fuer Netzwerk-Etikettendrucker: Der Server reicht nur weiter, was die eigene Oberflaeche erzeugt
// (web/js/assets/label-output.js und label-render.js). Alles andere -- etwa Befehle, die Netzwerk-, Speicher- oder
// Werkseinstellungen des Druckers aendern (ZPL ~JR, ^JU, ^ND, ^NS; EPL O, Y, ^@; TSPL SET, KILL, DOWNLOAD) --
// wird abgelehnt. Geprueft wird mit einer Positivliste je Druckersprache, nicht mit einer Sperrliste.
import { isIP, BlockList } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

// ZPL: Befehle ^XX; Feldinhalte sind per ^FH hex-maskiert, ein rohes ^ oder ~ ist daher immer ein Befehl.
// ^A<Schrift> (z. B. ^A0N) ist der einzige Befehl mit nur einem Buchstaben.
const ZPL_ALLOWED = new Set(['XA', 'XZ', 'CI', 'PW', 'LL', 'LH', 'FO', 'FB', 'FH', 'FD', 'FS', 'BQ', 'BY', 'BC', 'GB', 'GE', 'GD', 'GF']);

function zplProblem(text: string): string | null {
  if (text.includes('~')) return 'zpl_command';
  if (!/^\s*\^XA/i.test(text)) return 'zpl_format';
  for (let index = text.indexOf('^'); index >= 0; index = text.indexOf('^', index + 1)) {
    const first = text[index + 1]?.toUpperCase();
    if (first === 'A') continue;
    const code = `${first ?? ''}${text[index + 2] ?? ''}`.toUpperCase();
    if (!ZPL_ALLOWED.has(code)) return 'zpl_command';
  }
  return null;
}

// EPL2 und TSPL sind zeilenweise; Bilddaten (GW bzw. BITMAP) folgen binaer in der angegebenen Laenge.
interface LineRules { lines: RegExp[]; bitmap: RegExp; bitmapBytes: (match: RegExpExecArray) => number }
const EPL: LineRules = {
  lines: [/^$/, /^N$/, /^q\d{1,5}$/, /^Q\d{1,5},\d{1,4}$/, /^P\d{1,3}$/],
  bitmap: /GW(\d{1,5}),(\d{1,5}),(\d{1,4}),(\d{1,5}),/y,
  bitmapBytes: match => Number(match[3]) * Number(match[4])
};
const TSPL: LineRules = {
  lines: [/^$/, /^SIZE \d{1,4}(\.\d{1,2})? mm,\d{1,4}(\.\d{1,2})? mm$/, /^GAP \d{1,3}(\.\d{1,2})? mm,0 mm$/, /^DIRECTION [01]$/, /^CLS$/, /^PRINT \d{1,3},\d{1,3}$/],
  bitmap: /BITMAP (\d{1,5}),(\d{1,5}),(\d{1,4}),(\d{1,5}),0,/y,
  bitmapBytes: match => Number(match[3]) * Number(match[4])
};

function lineProblem(text: string, rules: LineRules): string | null {
  let position = 0;
  while (position < text.length) {
    rules.bitmap.lastIndex = position;
    const bitmap = rules.bitmap.exec(text);
    if (bitmap) {
      position += bitmap[0].length + rules.bitmapBytes(bitmap);
      if (position > text.length) return 'bitmap_length';
      // Nach den Bilddaten muss die Zeile enden.
      if (text.startsWith('\r\n', position)) position += 2;
      else if (text[position] === '\n') position += 1;
      else if (position !== text.length) return 'bitmap_length';
      continue;
    }
    const end = text.indexOf('\n', position);
    const line = text.slice(position, end < 0 ? text.length : end).replace(/\r$/, '');
    if (!rules.lines.some(rule => rule.test(line))) return 'command';
    position = end < 0 ? text.length : end + 1;
  }
  return null;
}

export function printDataProblem(language: string, data: Buffer): string | null {
  // latin1: jedes Byte ein Zeichen, Binaerdaten bleiben in der Laenge exakt.
  const text = data.toString('latin1');
  if (language === 'zpl') return zplProblem(text);
  if (language === 'epl') return lineProblem(text, EPL);
  if (language === 'tspl') return lineProblem(text, TSPL);
  return 'language';
}

// Ziel eines Druckers: der eigene Rechner, unbestimmte, Link-Local- und Multicast-Adressen nie -- auch nicht ueber
// einen Hostnamen, eine eingebettete IPv4-Adresse (::ffff:7f00:1, ::127.0.0.1, 6to4, NAT64) oder DNS. Private Netze
// sind erlaubt, dort stehen die Drucker.
const FORBIDDEN = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 3]] as const) FORBIDDEN.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::', 104], ['::1', 128], ['fe80::', 10], ['ff00::', 8], ['2002:0000::', 24], ['2002:7f00::', 24], ['2002:a9fe::', 32],
  ['2002:e000::', 19], ['::7f00:0', 104], ['::a9fe:0', 112], ['::e000:0', 99], ['64:ff9b::', 104], ['64:ff9b::7f00:0', 104], ['64:ff9b::a9fe:0', 112], ['64:ff9b::e000:0', 99], ['2001::', 32]] as const) {
  FORBIDDEN.addSubnet(network, prefix, 'ipv6');
}

export function isForbiddenPrinterAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return true;
  return FORBIDDEN.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

type Lookup = (host: string) => Promise<Array<{ address: string }>>;
const systemLookup: Lookup = host => dnsLookup(host, { all: true, verbatim: true });

// Loest das Ziel auf und gibt die Adresse zurueck, mit der verbunden wird (keine zweite Aufloesung: kein DNS-Rebinding).
export async function resolvePrinterTarget(host: string, lookup: Lookup = systemLookup): Promise<string> {
  const answers = isIP(host) ? [{ address: host }] : await lookup(host);
  if (!answers.length || answers.some(answer => isForbiddenPrinterAddress(answer.address))) throw new Error('printer_target_forbidden');
  return answers[0]!.address;
}
