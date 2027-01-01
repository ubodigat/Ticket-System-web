/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Anhaenge
import { Lang } from '../lang.js';
import { UI } from '../ui.js';
import { Store } from './core.js';

Object.assign(Store, {
    // Erlaubte Dateitypen und Groesse -- dieselbe Liste wie der Server (domain/fileValidation.ts),
    // damit eine unpassende Datei sofort mit Grund abgelehnt wird statt erst nach dem Hochladen.
    uploadLimitBytes: 1024 * 1024 * 1024,
    ALLOWED_UPLOAD_EXTENSIONS: ['.pdf', '.png', '.jpg', '.jpeg', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.txt', '.csv', '.log'],
    uploadAccept: () => Store.ALLOWED_UPLOAD_EXTENSIONS.join(','),
    uploadError: (code, name) => Object.assign(new Error(code || 'upload_failed'), { code: code || 'upload_failed', fileName: name || '' }),
    assertUploadAllowed: (file) => {
        const name = file?.name || '';
        const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
        if (!Store.ALLOWED_UPLOAD_EXTENSIONS.includes(ext)) throw Store.uploadError('extension_not_allowed', name);
        if (file?.size > Store.uploadLimitBytes) throw Store.uploadError('file_too_large', name);
        if (file?.size === 0) throw Store.uploadError('file_empty', name);
    },
    uploadErrorMessage: (error) => {
        const name = error?.fileName || '';
        const code = error?.code || error?.message || 'upload_failed';
        const max = `${Math.round(Store.uploadLimitBytes / (1024 * 1024))} MB`;
        const byCode = {
            extension_not_allowed: 'uploadTypeNotAllowed', blocked_extension: 'uploadTypeNotAllowed', blocked_detected_mime: 'uploadTypeNotAllowed',
            blocked_executable_content: 'uploadErrBlocked', blocked_script_content: 'uploadErrBlocked', content_mismatch: 'uploadErrMismatch',
            file_empty: 'uploadErrEmpty', invalid_filename: 'uploadErrName', invalid_filename_characters: 'uploadErrName',
            upload_quota_exceeded: 'uploadErrQuota', upload_capacity_exceeded: 'uploadErrCapacity', infected_file: 'uploadErrVirus',
            antivirus_unavailable: 'uploadErrScanner', upload_validation_busy: 'uploadErrBusy', file_too_large: 'uploadFileTooLarge'
        };
        return Lang.format(byCode[code] || 'uploadErrGeneric', { name, max, code });
    },
    // Laedt mehrere Dateien nacheinander; liefert gespeicherte Anhaenge und Fehlermeldungen je Datei.
    uploadFiles: async (files, save) => {
        const saved = []; const errors = [];
        for (const file of files) {
            try { saved.push(await save(file)); } catch (error) { errors.push(Store.uploadErrorMessage(error.fileName ? error : Object.assign(error, { fileName: file.name }))); }
        }
        return { saved, errors };
    },
    saveChunkedAttachment: async (file, parent) => {
        if (!(file instanceof Blob)) throw Store.uploadError('upload_failed', file?.name);
        Store.assertUploadAllowed(file);
        const request = async (path, options) => {
            for (let attempt = 0; attempt < 105; attempt++) {
                const response = await fetch(`/api/v2/uploads${path}`, { credentials: 'same-origin', ...options });
                if (response.ok) return response.json();
                const error = (await response.json().catch(() => ({}))).error || 'upload_failed';
                if (response.status !== 429 || error !== 'upload_validation_busy') throw Store.uploadError(error, file.name);
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
            throw Store.uploadError('upload_validation_busy', file.name);
        };
        const upload = await request('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...parent, filename: file.name || Lang.t('attachment'), mime_type: file.type || 'application/octet-stream', size_bytes: file.size }) });
        try {
            for (let offset = 0, index = 0; offset < file.size; offset += upload.chunk_bytes, index++) {
                await request(`/${upload.id}/chunks/${index}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: file.slice(offset, offset + upload.chunk_bytes) });
            }
            const saved = await request(`/${upload.id}/complete`, { method: 'POST' });
            return { id: saved.id, attachmentId: saved.id, name: saved.filename, type: saved.mime_type, size: saved.size_bytes };
        } catch (error) { await fetch(`/api/v2/uploads/${upload.id}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => {}); throw error; }
    },
    // Anhänge laufen über die verschlüsselte /api/v2/attachments-API (bis 15 MB als JSON) bzw. den
    // gestückelten Upload (/api/v2/uploads) -- jeweils am Ticket, optional an einer Chat-Nachricht
    // (messageId) oder internen Notiz (noteId).
    saveAttachment: async (fileLike, { ticketId, messageId, noteId } = {}) => {
        if (!ticketId) throw Store.uploadError('ticket_not_found', fileLike?.name);
        Store.assertUploadAllowed(fileLike);
        if (fileLike.size > 15 * 1024 * 1024 && fileLike instanceof Blob) {
            return Store.saveChunkedAttachment(fileLike, { ticket_id: ticketId, message_id: messageId || undefined, note_id: noteId || undefined });
        }
        const dataUrl = fileLike.data || await Store.readFile(fileLike);
        const data_b64 = String(dataUrl).split(',').pop();
        const name = fileLike.name || Lang.t('attachment');
        const type = fileLike.type || 'application/octet-stream';
        const size = fileLike.size || Math.round((data_b64.length * 3) / 4);
        const res = await fetch('/api/v2/attachments', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                ticket_id: ticketId, message_id: messageId || undefined, note_id: noteId || undefined,
                filename: name, mime_type: type, size_bytes: size, data_b64
            })
        }).catch(() => null);
        if (!res || !res.ok) throw Store.uploadError(res ? (await res.json().catch(() => ({}))).error : 'network', name);
        const saved = await res.json();
        return { id: saved.id, attachmentId: saved.id, name: saved.filename, type: saved.mime_type, size: saved.size_bytes };
    },
    readChunkedAttachment: async (attachment) => {
        const url = `/api/v2/uploads/${encodeURIComponent(attachment.id)}/content`;
        const result = { id: attachment.id, name: attachment.filename, type: attachment.mime_type, size: attachment.size_bytes };
        if (attachment.size_bytes > 15 * 1024 * 1024) return { ...result, data: url };
        const content = await fetch(url, { credentials: 'same-origin' });
        if (!content.ok) return null;
        return { ...result, data: await Store.readFile(await content.blob()) };
    },
    getAttachment: async (id) => {
        const res = await fetch(`/api/v2/attachments/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        if (!res.ok) return null;
        const { attachment } = await res.json();
        if (attachment.chunked) return Store.readChunkedAttachment(attachment);
        return {
            id: attachment.id, name: attachment.filename, type: attachment.mime_type, size: attachment.size_bytes,
            data: `data:${attachment.mime_type};base64,${attachment.data_b64}`
        };
    },
    // Nur reine Ticket-Anhänge (kein message_id/note_id) -- siehe Backend-Kommentar.
    getTicketAttachments: async (ticketId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/attachments`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).attachments || []).map(a => ({
            id: a.id, attachmentId: a.id, name: a.filename, type: a.mime_type, size: a.size_bytes, uploadedByUserId: a.uploaded_by_user_id
        }));
    },
    downloadAttachment: async (id) => {
        const file = await Store.getAttachment(id);
        if (!file?.data) {
            UI.toast(Lang.t('attachmentNotFound'));
            return;
        }
        const a = document.createElement('a');
        a.href = file.data;
        a.download = file.name || Lang.t('attachment');
        document.body.appendChild(a);
        a.click();
        a.remove();
    }
});
