/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Darstellung der Monitoring-Seite (Systemeinstellungen > Monitoring): Aktualisierungsintervall und eigener Hintergrund, unabhaengig
// von den persoenlichen Einstellungen -- ein Wandbildschirm ist nicht angemeldet und hat keine.
// Ein eigenes Bild liegt wie das Firmenlogo als gepruefter, verschluesselter Upload in file_uploads.
import { z } from 'zod';
import { logoMimeFromHead } from './companyLogo.js';

export const MONITORING_BACKGROUND_PURPOSE = 'monitoring_background' as const;
export const MONITORING_BACKGROUND_MAX_BYTES = 10 * 1024 * 1024;
export const MONITORING_BACKGROUND_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg'];
// portal = wie die Voreinstellung des Portals, stars = Sternenhimmel, plain = schlicht, bg-* = Vorlagen, image = eigenes Bild.
export const MONITORING_BACKGROUNDS = ['portal', 'stars', 'plain', 'bg-aurora', 'bg-nebula', 'bg-ocean', 'bg-forest', 'bg-ember', 'bg-sand', 'bg-graphite', 'image'] as const;
export type MonitoringBackground = typeof MONITORING_BACKGROUNDS[number];

// Abstand der automatischen Aktualisierung in Sekunden. Nur feste Stufen: Der Freigabelink erlaubt 30 Abrufe je Minute
// und Adresse, also auch bei der kuerzesten Stufe mehrere Bildschirme hinter demselben Anschluss.
export const MONITORING_REFRESH_SECONDS: readonly number[] = [15, 30, 60, 120, 300, 600, 900, 1800, 3600];
export const MONITORING_REFRESH_DEFAULT = 60;

export const monitoringDisplaySchema = z.object({
  background: z.enum(MONITORING_BACKGROUNDS),
  imageUploadId: z.string().uuid().nullable().optional(),
  // Weggelassen: bisheriger Wert bleibt.
  refreshSeconds: z.number().refine(value => MONITORING_REFRESH_SECONDS.includes(value), 'invalid_refresh').optional()
}).strict().refine(value => value.background !== 'image' || !!value.imageUploadId, { message: 'image_required' });

export interface MonitoringDisplay { background: MonitoringBackground; imageUploadId: string | null; refreshSeconds: number }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function monitoringDisplayFromConfig(config: Record<string, any> | null | undefined): MonitoringDisplay {
  const stored = config?.monitoringConfig ?? {};
  const background = (MONITORING_BACKGROUNDS as readonly string[]).includes(stored.background) ? stored.background as MonitoringBackground : 'portal';
  const imageUploadId = typeof stored.imageUploadId === 'string' && UUID_RE.test(stored.imageUploadId) ? stored.imageUploadId.toLowerCase() : null;
  const refreshSeconds = MONITORING_REFRESH_SECONDS.includes(stored.refreshSeconds) ? stored.refreshSeconds as number : MONITORING_REFRESH_DEFAULT;
  return { background: background === 'image' && !imageUploadId ? 'portal' : background, imageUploadId, refreshSeconds };
}

// Nur echte PNG-/JPEG-Bilder (Signatur), wie beim Firmenlogo.
export const backgroundMimeFromHead = (head: Buffer): string | null => logoMimeFromHead(head);
