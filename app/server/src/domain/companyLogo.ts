/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
// Firmenlogo (Systemeinstellungen > Unternehmen). Es liegt nicht mehr als Base64-Text in den
// Einstellungen (die jede Seite laedt), sondern als verschluesselter, gestueckelter Upload
// (file_uploads mit purpose = company_logo) und wird ueber GET /api/v2/branding/logo gestreamt.
export const COMPANY_LOGO_PURPOSE = 'company_logo' as const;
export const COMPANY_LOGO_MAX_BYTES = 200 * 1024 * 1024;
export const COMPANY_LOGO_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function logoUploadIdFromConfig(config: Record<string, any> | null | undefined): string | null {
  const id = config?.companyBrandingConfig?.logoUploadId;
  return typeof id === 'string' && UUID_RE.test(id) ? id.toLowerCase() : null;
}

// Die allgemeine Dateipruefung nimmt .png/.jpg auch an, wenn die Typerkennung nichts findet. Ein
// Logo wird im Browser als Bild ausgeliefert -- deshalb muss hier die echte Signatur passen.
export function logoMimeFromHead(head: Buffer): string | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  return null;
}
