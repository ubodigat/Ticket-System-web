/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Raumplan (Geraeteverwaltung > Raumplan): Jeder Standort kann einen Plan haben (meist eine Etage). Seine
// untergeordneten Standorte (Raeume, Bueros, Lager) liegen darin als Rechtecke in Plan-Einheiten; Geraete stehen als
// Anteil (0..1) innerhalb der Flaeche ihres Standorts -- verschiebt oder vergroessert man einen Raum, wandern sie mit.
import { z } from 'zod';
import { iconRefSchema } from './assetIcons.js';

export const PLAN_MIN = 100;
export const PLAN_MAX = 10_000;
export const AREA_MIN = 10;
export const PLAN_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_PLAN = { width: 1200, height: 800 } as const;

export const planSizeSchema = z.object({
  width: z.number().int().min(PLAN_MIN).max(PLAN_MAX),
  height: z.number().int().min(PLAN_MIN).max(PLAN_MAX)
}).strict();

const coordinate = z.number().finite().min(0).max(PLAN_MAX);
export const areaSchema = z.union([
  z.object({ x: coordinate, y: coordinate, w: coordinate, h: coordinate }).strict(),
  z.object({ remove: z.literal(true) }).strict()
]);

export const placementSchema = z.object({
  location_id: z.string().trim().min(1).max(36),
  plan_x: z.number().finite().min(0).max(1).nullable(),
  plan_y: z.number().finite().min(0).max(1).nullable()
}).strict();

// Moebel und Ausstattung im Plan. Die Oberflaeche ordnet jeder Art Symbol, Form und Standardgroesse zu.
export const PLAN_ITEM_KINDS = [
  'desk', 'chair', 'table', 'meeting_table', 'cabinet', 'shelf', 'sofa', 'plant', 'whiteboard', 'kitchen', 'sink', 'toilet',
  'wall', 'door', 'window', 'stairs', 'elevator', 'column',
  'printer', 'rack', 'access_point', 'projector', 'screen', 'camera', 'network_socket', 'power_socket', 'fire_extinguisher',
  'first_aid', 'other'
] as const;
export const MAX_PLAN_ITEMS = 1000;
const itemFields = {
  kind: z.enum(PLAN_ITEM_KINDS),
  label: z.string().trim().max(64).regex(/^[^\u0000-\u001f\u007f]*$/).nullable().optional(),
  icon: iconRefSchema.nullable().optional(),
  x: coordinate, y: coordinate, w: coordinate, h: coordinate,
  rotation: z.number().int().min(0).max(359).optional()
};
export const planItemSchema = z.object(itemFields).strict();
export const planItemUpdateSchema = z.object(itemFields).partial().strict();

export interface Area { x: number; y: number; w: number; h: number }
const round = (value: number) => Math.round(value * 100) / 100;

// Flaeche in den Plan einpassen: Mindestgroesse, nicht ueber den Rand hinaus.
export function clampArea(area: Area, plan: { width: number; height: number }, min = AREA_MIN): Area {
  const w = Math.min(Math.max(area.w, min), plan.width);
  const h = Math.min(Math.max(area.h, min), plan.height);
  const x = Math.min(Math.max(area.x, 0), plan.width - w);
  const y = Math.min(Math.max(area.y, 0), plan.height - h);
  return { x: round(x), y: round(y), w: round(w), h: round(h) };
}

// Grundriss als Bild: nur PNG, JPEG und WebP mit passender Signatur (kein SVG -- es koennte Skripte enthalten).
export function planImageMime(head: Buffer): string | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// Flaeche, in der ein Geraet im Plan erscheint: der direkte Unterstandort, in dem sein Standort liegt (oder der
// Plan selbst). Liegt es tiefer (Regal im Lager), erscheint es im Lager.
export function areaOf(locationId: string, planId: string, parents: ReadonlyMap<string, string | null>): string | null {
  let current: string | null = locationId;
  for (let depth = 0; current && depth < 30; depth++) {
    const parent: string | null = parents.get(current) ?? null;
    if (current === planId) return null;
    if (parent === planId) return current;
    current = parent;
  }
  return null;
}
