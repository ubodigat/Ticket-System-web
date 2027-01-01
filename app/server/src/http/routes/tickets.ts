/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Ticket-API. Jede Datei unter tickets/ enthaelt die Endpunkte zu einem Thema.
import type { FastifyInstance } from 'fastify';
import { createTicketHelpers, type TicketsRouteDeps } from './tickets/shared.js';
import { registerTicketListRoutes } from './tickets/lists.js';
import { registerTicketCreateRoutes } from './tickets/create.js';
import { registerTicketDetailRoutes } from './tickets/detail.js';
import { registerTicketMessageRoutes } from './tickets/messages.js';
import { registerIncidentRoutes } from './tickets/incidents.js';
import { registerApprovalRoutes } from './tickets/approvals.js';
import { registerTicketWorkRoutes } from './tickets/work.js';
import { registerTicketLinkRoutes } from './tickets/links.js';

export type { TicketsRouteDeps } from './tickets/shared.js';

export function registerTicketsV2Routes(app: FastifyInstance, deps: TicketsRouteDeps): void {
  const helpers = createTicketHelpers(app, deps);
  registerTicketListRoutes(app, deps);
  registerTicketCreateRoutes(app, deps, helpers);
  registerTicketDetailRoutes(app, deps, helpers);
  registerTicketMessageRoutes(app, deps, helpers);
  registerIncidentRoutes(app, deps);
  registerApprovalRoutes(app, deps, helpers);
  registerTicketWorkRoutes(app, deps);
  registerTicketLinkRoutes(app, helpers);
}
