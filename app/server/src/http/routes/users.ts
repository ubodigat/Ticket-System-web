/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Benutzer- und Gruppen-API. Jede Datei unter users/ enthaelt die Endpunkte zu einem Thema.
import type { FastifyInstance } from 'fastify';
import { createUserHelpers, type UsersRouteDeps } from './users/shared.js';
import { registerUserProfileRoutes } from './users/profiles.js';
import { registerUserAccountRoutes } from './users/accounts.js';
import { registerUserCredentialRoutes } from './users/credentials.js';
import { registerAvatarRoutes } from './users/avatars.js';
import { registerGroupRoutes } from './users/groups.js';
import { registerAbsenceRoutes } from './users/absences.js';
import { registerUserCsvRoutes } from './users/csv.js';

export type { UsersRouteDeps } from './users/shared.js';
export { csvSafeCell, parseCsvLine } from './users/shared.js';

export function registerUsersV2Routes(app: FastifyInstance, deps: UsersRouteDeps): void {
  const helpers = createUserHelpers(app, deps);
  registerUserProfileRoutes(app, deps, helpers);
  registerUserAccountRoutes(app, deps, helpers);
  registerUserCredentialRoutes(app, deps, helpers);
  registerAvatarRoutes(app, deps);
  registerGroupRoutes(app, helpers);
  registerAbsenceRoutes(app);
  registerUserCsvRoutes(app, deps, helpers);
}
