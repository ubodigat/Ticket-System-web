/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Wissensdatenbank
import { Lang } from '../lang.js';
import { Store } from './core.js';

Object.assign(Store, {
    // Wissensdatenbank: echte /api/v2/kb/articles-API statt settings.knowledgeBase-Blob.
    // Anhänge an KB-Artikeln gibt es im Backend nicht (kein kb_article_id in attachments) --
    // deshalb keine Datei-Upload-Option mehr im Editor, statt etwas Ungespeichertes anzubieten.
    getKbArticles: async () => {
        const res = await fetch('/api/v2/kb/articles', { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).articles || []).map(a => {
            const categories = Array.isArray(a.categories) ? a.categories.filter(Boolean) : a.category ? [a.category] : [];
            return {
            id: a.id, title: a.title, body: a.content, source: a.source_ticket_id, createdAt: a.created_at, updatedAt: a.updated_at,
            // Mehrere Kategorien je Artikel; category = erste (fuer Stellen, die nur eine anzeigen).
            categories, category: categories[0] || null, createdByUserId: a.created_by_user_id || null, createdByName: a.created_by_name || a.created_by_username || null,
            linkedTicketCount: Number(a.linked_ticket_count) || 0
            };
        });
    },
    getTicketKbLinks: async (ticketId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/kb-links`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) throw new Error(Lang.t('loadFailed'));
        return ((await res.json()).links || []).map(l => ({ articleId: l.article_id, title: l.title, category: l.category || null, linkedAt: l.linked_at }));
    },
    linkKbArticle: async (ticketId, articleId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/kb-links`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ article_id: articleId })
        }).catch(() => null);
        const payload = await res?.json().catch(() => ({})) || {};
        return res && res.ok ? { ok: true, already: !!payload.already } : { ok: false, error: payload.error || 'failed' };
    },
    unlinkKbArticle: async (ticketId, articleId) => {
        const res = await fetch(`/api/v2/tickets/${encodeURIComponent(ticketId)}/kb-links/${encodeURIComponent(articleId)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    getKbArticleTickets: async (articleId) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(articleId)}/tickets`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return ((await res.json()).tickets || []).map(t => ({ id: t.id, ticketNumber: t.ticket_number, title: t.title || '', status: t.status, archived: !!t.archived, linkedAt: t.linked_at || null }));
    },
    createKbArticle: async (title, content, sourceTicketId, categories = []) => {
        const res = await fetch('/api/v2/kb/articles', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title, content, source_ticket_id: sourceTicketId || undefined, categories: (categories || []).filter(Boolean) })
        }).catch(() => null);
        if (!res || !res.ok) return null;
        return (await res.json()).id || null;
    },
    updateKbArticle: async (id, patch) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(id)}`, {
            method: 'PATCH', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch)
        }).catch(() => null);
        return !!res && res.ok;
    },
    // Ticket-Kategorien + zusaetzliche, reine Wissensdatenbank-Kategorien (source 'ticket' | 'kb').
    getKbCategories: async () => {
        const res = await fetch('/api/v2/kb/categories', { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return [];
        return (await res.json()).categories || [];
    },
    createKbCategory: async (name) => {
        const res = await fetch('/api/v2/kb/categories', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name })
        }).catch(() => null);
        if (!res) return { ok: false, error: 'network' };
        return { ok: res.ok, error: res.ok ? null : (await res.json().catch(() => ({}))).error };
    },
    deleteKbCategory: async (id) => {
        const res = await fetch(`/api/v2/kb/categories/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    deleteKbArticle: async (id) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    },
    // Datei-Anhänge an Wissensdatenbank-Artikeln (gleiches Muster wie Ticket-Anhänge, siehe
    // saveAttachment/getTicketAttachments) -- eigener Endpunkt, da ein KB-Artikel kein Ticket ist.
    getKbArticleAttachments: async (articleId) => {
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(articleId)}/attachments`, { credentials: 'same-origin' });
        if (!res.ok) return [];
        return ((await res.json()).attachments || []).map(a => ({
            id: a.id, attachmentId: a.id, name: a.filename, type: a.mime_type, size: a.size_bytes
        }));
    },
    saveKbAttachment: async (articleId, fileLike) => {
        Store.assertUploadAllowed(fileLike);
        if (fileLike.size > 15 * 1024 * 1024 && fileLike instanceof Blob) return Store.saveChunkedAttachment(fileLike, { article_id: articleId });
        const dataUrl = fileLike.data || await Store.readFile(fileLike);
        const data_b64 = String(dataUrl).split(',').pop();
        const name = fileLike.name || Lang.t('attachment');
        const type = fileLike.type || 'application/octet-stream';
        const size = fileLike.size || Math.round((data_b64.length * 3) / 4);
        const res = await fetch(`/api/v2/kb/articles/${encodeURIComponent(articleId)}/attachments`, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ filename: name, mime_type: type, size_bytes: size, data_b64 })
        }).catch(() => null);
        if (!res || !res.ok) throw Store.uploadError(res ? (await res.json().catch(() => ({}))).error : 'network', name);
        const saved = await res.json();
        return { id: saved.id, attachmentId: saved.id, name: saved.filename, type: saved.mime_type, size: saved.size_bytes };
    },
    getKbAttachment: async (id) => {
        const res = await fetch(`/api/v2/kb/attachments/${encodeURIComponent(id)}`, { credentials: 'same-origin' }).catch(() => null);
        if (!res || !res.ok) return null;
        const a = (await res.json()).attachment;
        if (!a) return null;
        if (a.chunked) return Store.readChunkedAttachment(a);
        return { id: a.id, name: a.filename, type: a.mime_type, size: a.size_bytes, data: `data:${a.mime_type};base64,${a.data_b64}` };
    },
    deleteKbAttachment: async (id) => {
        const res = await fetch(`/api/v2/kb/attachments/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
        return !!res && res.ok;
    }
});
