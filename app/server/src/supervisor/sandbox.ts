/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Einsperren der Office-Vorschau (Security-Audit R-33). LibreOffice verarbeitet fremde Dateien und ist damit
// der Dienst mit der groessten Angriffsflaeche. Zusaetzlich zum eigenen Benutzer gilt deshalb fuer ihn und
// alles, was er startet -- durchgesetzt vom Kernel und nicht wieder abschaltbar:
//
//   kein Netzwerk      Seccomp: Sockets gibt es nur noch als lokale Unix-Sockets. Datenbank, internes Netz und
//                      Internet sind nicht erreichbar, egal was ein Dokument versucht.
//   nur noetige Pfade  Landlock: gelesen werden nur Programme, Schriften und Systemdateien, geschrieben nur im
//                      eigenen Arbeitsverzeichnis; dort Abgelegtes laesst sich nicht ausfuehren.
//   begrenzte Last     bei Speichermangel beendet der Kernel zuerst die Vorschau, nie die App (choom); die
//                      Grenzen je Umwandlung setzt officeWorker.ts (prlimit).
//
// Ohne den Netzwerkfilter startet die Vorschau nicht. Landlock fehlt nur auf Kerneln vor 5.13; zwischen 5.13
// und 6.2 kennt es zwei Einzelrechte noch nicht, die dann entfallen (PATH_LEVELS).
import { existsSync } from 'node:fs';

// AUDIT_ARCH_*, socket(), io_uring_setup() je Architektur (linux/audit.h, asm/unistd.h).
const ARCHITECTURES: Partial<Record<NodeJS.Architecture, { audit: number; socket: number }>> = {
  x64: { audit: 0xc000003e, socket: 41 },
  arm64: { audit: 0xc00000b7, socket: 198 }
};
const IO_URING_SETUP = 425;
const AF_UNIX = 1;
const EACCES = 13, ENOSYS = 38;

const LOAD = 0x20, JUMP_EQUAL = 0x15, JUMP_GREATER_EQUAL = 0x35, RETURN = 0x06;
const ALLOW = 0x7fff0000, KILL = 0x80000000, FAIL = 0x00050000;

// Klassisches BPF ueber struct seccomp_data (nr = 0, arch = 4, args[0] = 16), je Anweisung 8 Byte:
// code (16 Bit), Sprungweite wahr/falsch (je 8 Bit), Wert (32 Bit).
export function networkFilter(arch: NodeJS.Architecture = process.arch): Buffer | null {
  const target = ARCHITECTURES[arch];
  if (!target) return null;
  const program: [number, number, number, number][] = [
    [LOAD, 0, 0, 4],
    [JUMP_EQUAL, 1, 0, target.audit],
    // Fremde Architektur bzw. x32-Aufrufe haben andere Nummern und kaemen am Filter vorbei.
    [RETURN, 0, 0, KILL],
    [LOAD, 0, 0, 0],
    [JUMP_GREATER_EQUAL, 0, 1, 0x40000000],
    [RETURN, 0, 0, KILL],
    [JUMP_EQUAL, 3, 0, target.socket],
    // io_uring kann Sockets an diesem Filter vorbei oeffnen.
    [JUMP_EQUAL, 1, 0, IO_URING_SETUP],
    [RETURN, 0, 0, ALLOW],
    [RETURN, 0, 0, FAIL | ENOSYS],
    [LOAD, 0, 0, 16],
    [JUMP_EQUAL, 0, 1, AF_UNIX],
    [RETURN, 0, 0, ALLOW],
    [RETURN, 0, 0, FAIL | EACCES]
  ];
  const buffer = Buffer.alloc(program.length * 8);
  program.forEach(([code, yes, no, value], index) => {
    buffer.writeUInt16LE(code, index * 8);
    buffer.writeUInt8(yes, index * 8 + 2);
    buffer.writeUInt8(no, index * 8 + 3);
    buffer.writeUInt32LE(value, index * 8 + 4);
  });
  return buffer;
}

// Ausdruecklich aufgezaehlt statt "fs": so ist klar, was gesperrt ist.
const ALL_ACCESS = 'execute,write-file,read-file,read-dir,remove-dir,remove-file,make-char,make-dir,make-reg,make-sock,make-fifo,make-block,make-sym,refer,truncate';
// Rechte, die aeltere Kernel nicht kennen: 6.2 kann alles, ab 5.19 fehlt truncate, ab 5.13 auch refer (dort ist
// Verschieben zwischen Verzeichnissen ohnehin immer verboten). Reihenfolge: strengste Stufe zuerst.
export const PATH_LEVELS: readonly (readonly string[])[] = [[], ['truncate'], ['truncate', 'refer']];
const READ = 'read-file,read-dir';
const WORK = 'write-file,read-file,read-dir,remove-dir,remove-file,make-dir,make-reg,make-sock,make-fifo,make-sym,refer,truncate';

export function networkArguments(filterFile: string): string[] {
  return ['--no-new-privs', '--seccomp-filter', filterFile];
}

// Nur vorhandene Pfade: setpriv bricht sonst ab.
export function pathArguments(
  filterFile: string, socketDir: string, workDir: string, unsupported: readonly string[] = [], exists: (path: string) => boolean = existsSync
): string[] {
  const supported = (access: string) => access.split(',').filter(name => !unsupported.includes(name)).join(',');
  const rules: [string, string][] = [
    [`execute,${READ}`, '/usr'],
    [READ, '/etc'], [READ, '/proc'], [READ, '/sys/devices/system/cpu'], [READ, '/var/lib/libreoffice'], [READ, '/var/cache/fontconfig'],
    [READ, '/app/dist/supervisor'], ['read-file', '/app/package.json'], ['read-file', filterFile],
    ['read-file,write-file', '/dev/null'], ['read-file', '/dev/urandom'], ['read-file', '/dev/random'],
    [WORK, socketDir], [WORK, workDir],
    // LibreOffice legt seinen internen Unix-Socket fest unter /tmp an; Dateien liest oder schreibt es dort nicht.
    ['make-sock,remove-file', '/tmp']
  ];
  return ['--landlock-access', `fs:${supported(ALL_ACCESS)}`,
    ...rules.filter(([, path]) => exists(path)).flatMap(([access, path]) => ['--landlock-rule', `path-beneath:${supported(access)}:${path}`])];
}
