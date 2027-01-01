/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gemeinsames der Benutzer-Routen: Verschluesselung der Kontaktdaten, Rechte, Abwesenheiten.
import type { FastifyInstance } from 'fastify';
import type { Env } from '../../../config/env.js';
import type { KeyProvider } from '../../../crypto/keyProvider.js';
import { ensureDek } from '../../../crypto/dekService.js';
import { fieldCipher, type ResolvedDek } from '../../../crypto/fieldCrypto.js';

export interface UsersRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

// Security-Audit N10: Telefon/Mobilnummer/Position/Standort sind jetzt genauso AES-256-GCM-
// verschlüsselt wie name/email -- dieselbe Pro-Zweck-DEK-Struktur wie TicketDeks in tickets.ts.
export interface ContactDeks {
  phone: ResolvedDek;
  mobile: ResolvedDek;
  jobTitle: ResolvedDek;
  officeLocation: ResolvedDek;
}

export async function loadContactDeks(app: FastifyInstance, keyProvider: KeyProvider): Promise<ContactDeks> {
  const [phone, mobile, jobTitle, officeLocation] = await Promise.all([
    ensureDek(app.db, keyProvider, 'users.phone'),
    ensureDek(app.db, keyProvider, 'users.mobile'),
    ensureDek(app.db, keyProvider, 'users.job_title'),
    ensureDek(app.db, keyProvider, 'users.office_location')
  ]);
  return { phone, mobile, jobTitle, officeLocation };
}

export function encryptContactField(value: string, dek: ResolvedDek, deps: UsersRouteDeps, recordId: string, fieldName: string): Buffer {
  return fieldCipher.encryptField(value, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'users', recordId, fieldName
  });
}

// Security-Audit R-2: tolerant entschlüsseln (siehe fieldCrypto.ts decryptFieldTolerant) -- diese
// vier Felder wurden per Migration 0035 nachträglich auf verschlüsselt umgestellt, ohne
// vorhandene Klartextwerte selbst zu verschlüsseln. db/reencryptLegacy.ts behebt das automatisch
// bei jedem migrate.js-Lauf; dieser tolerante Fallback ist nur das zusätzliche Sicherheitsnetz.
export function decryptContactField(stored: Buffer, dek: ResolvedDek, deps: UsersRouteDeps, recordId: string, fieldName: string): string {
  return fieldCipher.decryptField(stored, dek, {
    installationId: deps.env.INSTALLATION_ID,
    tableName: 'users', recordId, fieldName
  });
}

export function decryptContactFields(
  row: { id: string; phone?: Buffer | null; mobile?: Buffer | null; job_title?: Buffer | null; office_location?: Buffer | null },
  deks: ContactDeks,
  deps: UsersRouteDeps
): { phone: string | null; mobile: string | null; job_title: string | null; office_location: string | null } {
  return {
    phone: row.phone ? decryptContactField(row.phone, deks.phone, deps, row.id, 'phone') : null,
    mobile: row.mobile ? decryptContactField(row.mobile, deks.mobile, deps, row.id, 'mobile') : null,
    job_title: row.job_title ? decryptContactField(row.job_title, deks.jobTitle, deps, row.id, 'job_title') : null,
    office_location: row.office_location ? decryptContactField(row.office_location, deks.officeLocation, deps, row.id, 'office_location') : null
  };
}

// Formel-Injektions-Neutralisierung: Excel/LibreOffice/Sheets interpretieren
// Zellen, die mit =, +, -, @ beginnen, als Formel -- eine Zelle mit z.B. "=HYPERLINK(...)" kann
// beim Öffnen des Exports in einer Tabellenkalkulation Code/Netzwerkzugriffe auslösen. Jede
// potenziell gefährliche Zelle bekommt daher ein führendes Apostroph, das die Kalkulation als
// reinen Text behandelt, ohne den sichtbaren Inhalt zu verändern. Exportiert für Tests.
export function csvSafeCell(value: string): string {
  const needsNeutralization = /^[=+\-@\t\r]/.test(value);
  const escaped = `"${value.replace(/"/g, '""')}"`;
  return needsNeutralization ? `"'${value.replace(/"/g, '""')}"` : escaped;
}

export function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (char === '"') inQuotes = false;
      else current += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ',') { cells.push(current); current = ''; }
    else current += char;
  }
  cells.push(current);
  return cells.map(cell => (cell.startsWith("'") && /^[=+\-@]/.test(cell.slice(1)) ? cell.slice(1) : cell));
}

export function parseJsonObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Helfer, die Datenbank und Schluessel brauchen; einmal je App erzeugt.
export function createUserHelpers(app: FastifyInstance, deps: UsersRouteDeps) {
  // Rechte entstehen nur durch Superadmins (Review 11/2026, Punkt 1): ein Admin mit
  // "Benutzerverwaltung" verwaltet ausschliesslich Konten der Rolle "user" -- er kann weder Admin-
  // Konten anlegen oder befoerdern noch Zusatzrechte vergeben, auch nicht per CSV-Import.
  function grantsPrivileges(session: { role: string }, role: string | undefined, permissions: unknown): boolean {
    if (session.role === 'superadmin') return false;
    return (role !== undefined && role !== 'user') || (permissions !== undefined && permissions !== null);
  }

  async function hasAdminPermission(session: { uid: string; role: string }, key: 'canManageRequests' | 'canManageUsers' | 'canViewLogs' | 'canManage2FA'): Promise<boolean> {
    if (session.role === 'superadmin') return true;
    if (session.role !== 'admin') return false;
    const row = await app.db.selectFrom('users').select('permissions_json').where('id', '=', session.uid).executeTakeFirst();
    const permissions = parseJsonObject(row?.permissions_json);
    return permissions[key] === true;
  }

  const profileCipher = async (recordId: string) => ({
    installationId: deps.env.INSTALLATION_ID, recordId,
    dek: await ensureDek(app.db, deps.keyProvider, 'users.profile')
  });

  return { grantsPrivileges, hasAdminPermission, profileCipher };
}
export type UserHelpers = ReturnType<typeof createUserHelpers>;
