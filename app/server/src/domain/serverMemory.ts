/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Freier Arbeitsspeicher fuer den Container in MB: das Kleinere aus dem freien Speicher des Servers
// (MemAvailable) und dem, was vom Speicherlimit des Containers noch uebrig ist. null = unbekannt.
import { readFile } from 'node:fs/promises';

export interface MemorySources { meminfo: string | null; limit: string | null; current: string | null; stat: string | null }

export function freeMemoryMb(source: MemorySources): number | null {
  const number = (value: string | null | undefined) => (value && /^\d+$/.test(value.trim()) ? Number(value) : null);
  const available = number(source.meminfo?.match(/^MemAvailable:\s+(\d+) kB$/m)?.[1]);
  const limit = number(source.limit);
  // Dateicache zaehlt als belegt, wird bei Bedarf aber sofort frei.
  const cache = number(source.stat?.match(/^inactive_file (\d+)$/m)?.[1]) ?? 0;
  const values = [
    available === null ? null : available / 1024,
    limit === null ? null : (limit - Math.max(0, (number(source.current) ?? 0) - cache)) / 1048576
  ].filter((value): value is number => value !== null);
  return values.length ? Math.max(0, Math.floor(Math.min(...values))) : null;
}

export async function availableMemoryMb(): Promise<number | null> {
  const read = (path: string) => readFile(path, 'utf8').catch(() => null);
  const [meminfo, limit, current, stat] = await Promise.all([read('/proc/meminfo'), read('/sys/fs/cgroup/memory.max'),
    read('/sys/fs/cgroup/memory.current'), read('/sys/fs/cgroup/memory.stat')]);
  return freeMemoryMb({ meminfo, limit, current, stat });
}
