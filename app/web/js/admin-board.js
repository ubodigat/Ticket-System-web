/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Verwaltungsoberflaeche. Jede Datei unter admin/ steuert die Funktionen zu einem Thema bei; die uebrigen
// Module importieren weiterhin nur diese Datei.
import './admin/dialogs.js';
import './admin/board.js';
import './admin/list-view.js';
import './admin/ticket.js';
import './admin/ticket-create.js';
import './admin/ticket-work.js';
import './admin/ticket-links.js';
import './admin/communication.js';
import './admin/attachments.js';
import './admin/incidents.js';
import './admin/approvals.js';
import './admin/absences.js';
import './admin/knowledge.js';
import './admin/print.js';
import './admin/logs.js';
import './admin/users.js';
import './admin/user-editor.js';
import './admin/groups-categories.js';
import './admin/system-settings.js';
import './admin/ticket-organisation.js';
import './admin/updates.js';
import './admin/backup.js';
import './admin/backup-target.js';
import './admin/secrets.js';
export { AdminBoard } from './admin/core.js';
