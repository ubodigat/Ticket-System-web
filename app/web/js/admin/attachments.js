/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Anhaenge: Vorschau und Auswahl
import { q, Icon, Utils } from '../utils.js';
import { Lang } from '../lang.js';
import { Store } from '../store.js';
import { UI } from '../ui.js';
import { renderPdfPreview } from '../pdf-preview.js';
import { AdminBoard } from './core.js';

Object.assign(AdminBoard, {
    // Lokal ausgewaehlte Datei vor dem Senden ansehen (Chat, interne Kommunikation, Wissensdatenbank).
    previewLocalFile: async (file) => {
        if (file.size > 15 * 1024 * 1024) return UI.toast(Lang.t('largeLocalFileNoPreview'));
        AdminBoard.openAttachmentPreview({ name: file.name, type: file.type, data: await Store.readFile(file) });
    },
    // Dateichip mit Vorschau (Klick auf den Namen) und Entfernen-Knopf.
    stagedFileChip: (file, onRemove) => {
        const tag = document.createElement('div');
        tag.className = 'file-chip file-chip-clickable';
        tag.title = Lang.t('showPreview');
        tag.innerHTML = `${Icon('paperclip', 13)}<span>${Utils.esc(file.name)}</span><button type="button" class="btn-ghost btn-icon btn-xs btn-danger remove-file" title="${Lang.t('removeFile')}" aria-label="${Utils.esc(Lang.format('removeFileAriaLabel', { name: file.name }))}">${Icon('x', 13)}</button>`;
        tag.querySelector('span').onclick = () => AdminBoard.previewLocalFile(file);
        tag.querySelector('.remove-file').onclick = onRemove;
        return tag;
    },

    renderFilePreview: () => {
        const pan = q('#m-chat-file-preview');
        if (!pan) return;
        pan.innerHTML = '';
        if (AdminBoard.selectedFiles.length > 0) {
            pan.style.display = 'flex';
            AdminBoard.selectedFiles.forEach((f, idx) => pan.appendChild(AdminBoard.stagedFileChip(f, () => {
                AdminBoard.selectedFiles.splice(idx, 1);
                AdminBoard.renderFilePreview();
            })));
            if (window.lucide) lucide.createIcons();
        } else {
            pan.style.display = 'none';
        }
    },

    // ticket.attachments gibt es in der v2-API nicht (nie persistiert) -- echte Liste kommt über
    // GET /api/v2/tickets/:id/attachments.
    renderTicketAttachments: async (ticket, selector, { manage = false } = {}) => {
        const container = typeof selector === 'string' ? q(selector) : selector;
        if (!container) return;
        const attachments = await Store.getTicketAttachments(ticket.id);
        const actor = await Store.currentUser();
        const mayManage = manage && ['admin', 'superadmin'].includes(actor?.role) && !ticket.archived;
        container.innerHTML = '';
        container.hidden = attachments.length === 0 && !mayManage;
        if (!attachments.length && !mayManage) return;
        const heading = document.createElement('h4');
        heading.className = 'section-title';
        heading.textContent = Lang.t('attachments');
        const list = document.createElement('div');
        list.className = 'ticket-attachment-list';
        attachments.forEach((file, index) => {
            const item = document.createElement('div'); item.className = 'ticket-attachment-item';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'file-chip';
            button.innerHTML = `${Icon('paperclip', 13)}<span>${Utils.esc(file.name || Lang.t('attachment'))}</span>`;
            button.onclick = () => AdminBoard.openAttachmentPreview(attachments[index]);
            item.appendChild(button);
            if (mayManage && file.uploadedByUserId === actor.id) {
                const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-ghost btn-icon btn-sm';
                remove.title = Lang.t('removeOwnAttachment'); remove.setAttribute('aria-label', Lang.t('removeOwnAttachment')); remove.innerHTML = Icon('trash-2', 15);
                remove.onclick = () => UI.confirm(Lang.t('confirmRemoveOwnAttachment'), async () => {
                    const response = await fetch(`/api/v2/attachments/${encodeURIComponent(file.id)}`, { method: 'DELETE', credentials: 'same-origin' }).catch(() => null);
                    if (!response?.ok) return UI.toast(Lang.t('attachmentRemoveFailed'));
                    await AdminBoard.renderTicketAttachments(ticket, container, { manage });
                }, file.name || Lang.t('attachment'));
                item.appendChild(remove);
            }
            list.appendChild(item);
        });
        container.append(heading, list);
        if (mayManage) {
            const add = document.createElement('label'); add.className = 'btn-secondary btn-icon attachment-add';
            add.title = Lang.t('addAttachments'); add.setAttribute('aria-label', Lang.t('addAttachments')); add.tabIndex = 0;
            add.innerHTML = `${Icon('paperclip', 16)}<input type="file" multiple hidden>`;
            const input = add.querySelector('input');
            add.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
            input.accept = Store.uploadAccept();
            input.onchange = async () => {
                const { errors } = await Store.uploadFiles(Array.from(input.files), file => Store.saveAttachment(file, { ticketId: ticket.id }));
                input.value = '';
                if (errors.length) UI.toast(errors.join(' '));
                await AdminBoard.renderTicketAttachments(ticket, container, { manage });
            };
            container.appendChild(add);
        }
        if (window.lucide) lucide.createIcons();
    },

    // data: URIs werden von Chrome in iframes/embed häufig blockiert ("Diese Seite wurde von
    // Chrome blockiert"). blob:-URLs aus demselben Origin sind davon nicht betroffen -- daher
    // wird jeder Anhang vor der Anzeige einmal in ein Blob umgewandelt.
    dataUriToBlob: (dataUri, mime) => {
        const commaIdx = dataUri.indexOf(',');
        const meta = dataUri.slice(5, commaIdx);
        const isBase64 = meta.includes(';base64');
        const payload = dataUri.slice(commaIdx + 1);
        const byteString = isBase64 ? atob(payload) : decodeURIComponent(payload);
        const bytes = new Uint8Array(byteString.length);
        for (let i = 0; i < byteString.length; i++) bytes[i] = byteString.charCodeAt(i);
        return new Blob([bytes], { type: mime || meta.split(';')[0] || 'application/octet-stream' });
    },
    dataUriToBlobUrl: (dataUri, mime) => {
        return URL.createObjectURL(AdminBoard.dataUriToBlob(dataUri, mime));
    },

    openAttachmentPreview: async (file) => {
        if (file?.size > 15 * 1024 * 1024) {
            UI.confirm(Lang.t('largeAttachmentDownload'), () => {
                // CodeQL js/xss-through-dom #15-#17: nur serverseitige Anhaenge (validierte ID) landen
                // im href -- lokal ausgewaehlte Dateien (File/Blob) fliessen nie in eine URL.
                if (file instanceof Blob) return UI.toast(Lang.t('largeLocalFileNoPreview'));
                const rawId = String(file?.attachmentId || file?.id || '');
                if (!/^[A-Za-z0-9_-]+$/.test(rawId)) return UI.toast(Lang.t('attachmentInvalidId'));
                const link = document.createElement('a');
                link.href = `/api/v2/uploads/${encodeURIComponent(rawId)}/content`;
                link.download = file.name || Lang.t('attachment'); document.body.appendChild(link); link.click(); link.remove();
            }, file.name || Lang.t('attachment'));
            return;
        }
        let attachment = file;
        if (!attachment?.data && (attachment?.attachmentId || attachment?.id)) {
            attachment = await Store.getAttachment(attachment.attachmentId || attachment.id);
        }
        if (!attachment?.data) return UI.toast(Lang.t('attachmentNotFound'));
        AdminBoard._pdfViewer?.destroy(); AdminBoard._pdfViewer = null;
        if (AdminBoard._lastPreviewBlobUrl) {
            URL.revokeObjectURL(AdminBoard._lastPreviewBlobUrl);
            AdminBoard._lastPreviewBlobUrl = null;
        }
        let blobUrl = null;
        let previewBlob = null;
        try {
            previewBlob = AdminBoard.dataUriToBlob(attachment.data, attachment.type);
            blobUrl = URL.createObjectURL(previewBlob);
            AdminBoard._lastPreviewBlobUrl = blobUrl;
        } catch (error) {
            console.error(error);
        }

        let modal = q('#attachment-preview-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'attachment-preview-modal';
            modal.className = 'modal-overlay';
            modal.innerHTML = `
                <div class="modal modal-xl attachment-preview-modal">
                    <div class="modal-header">
                        <h3 id="attachment-preview-title"></h3>
                        <div class="modal-actions">
                            <a class="btn-ghost btn-icon" id="attachment-preview-open" target="_blank" rel="noopener" title="${Lang.t('openInNewTab')}" aria-label="${Lang.t('openInNewTab')}">${Icon('external-link', 16)}</a>
                            <a class="btn-ghost btn-icon" id="attachment-preview-download" title="${Lang.t('download')}" aria-label="${Lang.t('download')}">${Icon('download', 16)}</a>
                            <button class="btn-ghost btn-icon" data-close-preview title="${Lang.t('close')}" aria-label="${Lang.t('close')}">${Icon('x', 16)}</button>
                        </div>
                    </div>
                    <div class="modal-body attachment-preview-body" id="attachment-preview-body"></div>
                </div>`;
            document.body.appendChild(modal);
            modal.querySelector('[data-close-preview]').onclick = () => { modal.classList.remove('open'); AdminBoard._pdfViewer?.destroy(); AdminBoard._pdfViewer = null; };
            modal.onclick = event => {
                if (event.target === modal) modal.querySelector('[data-close-preview]').click();
            };
        }
        modal.classList.add('modal-top');
        document.body.appendChild(modal);
        const name = String(attachment.name || '').toLowerCase();
        const mime = attachment.type || 'application/octet-stream';
        q('#attachment-preview-title').textContent = attachment.name || Lang.t('attachment');
        const topDownload = q('#attachment-preview-download');
        const topOpen = q('#attachment-preview-open');
        const previewSrc = blobUrl || attachment.data;
        if (topDownload) {
            topDownload.href = previewSrc;
            topDownload.download = attachment.name || Lang.t('attachment');
        }
        if (topOpen) {
            topOpen.href = previewSrc;
            topOpen.style.display = 'inline-flex';
        }
        const body = q('#attachment-preview-body');
        body.replaceChildren();
        modal.classList.add('open');
        const savedId = attachment.attachmentId || attachment.id;
        const unsavedType = savedId ? null : /\.(docx|xlsx|pptx|odt|ods|odp)$/.exec(name)?.[1];
        if (unsavedType || (savedId && /\.(pdf|docx|doc|odt|xlsx|xls|ods|pptx|ppt|odp)$/.test(name))) {
            const documentUrl = savedId ? `/api/v2/attachments/${encodeURIComponent(savedId)}/preview` : null;
            body.textContent = Lang.t('documentPreviewGenerating');
            try {
                // Noch nicht gespeicherte Dateien wandelt der Server um, ohne sie zu behalten.
                const response = documentUrl ? await fetch(documentUrl, { credentials: 'same-origin' })
                    : await fetch(`/api/v2/previews/office?type=${unsavedType}`, { method: 'POST', credentials: 'same-origin',
                        headers: { 'content-type': 'application/octet-stream' }, body: previewBlob });
                if (!response.ok || !response.headers.get('content-type')?.includes('application/pdf')) throw new Error('preview_unavailable');
                AdminBoard._pdfViewer = await renderPdfPreview(await response.arrayBuffer(), body);
                if (documentUrl) topOpen.href = documentUrl; else topOpen.style.display = 'none';
                if (window.lucide) lucide.createIcons();
                return;
            } catch {
                body.replaceChildren();
                const hint = document.createElement('p'); hint.className = 'callout';
                hint.textContent = Lang.t('documentViewUnavailableHint');
                body.appendChild(hint);
                if (!name.endsWith('.pdf')) return;
            }
        }
        const addText = text => {
            const pre = document.createElement('pre');
            pre.className = 'attachment-text-preview';
            pre.textContent = text;
            body.appendChild(pre);
        };
        if (mime === 'application/pdf' || name.endsWith('.pdf')) {
            if (previewBlob) {
                try { AdminBoard._pdfViewer = await renderPdfPreview(await previewBlob.arrayBuffer(), body); }
                catch { addText(Lang.t('pdfPreviewFailedHint')); }
            } else {
                const message = document.createElement('div');
                message.className = 'attachment-download-fallback';
                message.innerHTML = `${Icon('file-text', 28)}<strong>${Lang.t('pdfPreviewFailedShort')}</strong><span>${Lang.t('useOpenOrDownloadIcon')}</span>`;
                body.appendChild(message);
            }
        } else if (mime.startsWith('image/')) {
            const image = document.createElement('img');
            image.className = 'attachment-image-preview';
            image.src = previewSrc;
            image.alt = attachment.name || Lang.t('imageAttachment');
            body.append(image);
        } else if (/\.(txt|csv|tsv|json|xml|md|log|html?)$/.test(name) || mime.startsWith('text/')) {
            try {
                addText(previewBlob ? await previewBlob.text() : Lang.t('fileCannotBeReadAsText'));
            } catch {
                addText(Lang.t('fileCannotBeReadAsText'));
            }
        } else if (mime.startsWith('audio/') || mime.startsWith('video/')) {
            const media = document.createElement(mime.startsWith('audio/') ? 'audio' : 'video');
            media.controls = true;
            media.className = 'attachment-media-preview';
            media.src = previewSrc;
            body.append(media);
        } else {
            const message = document.createElement('p');
            message.className = 'empty-state';
            message.textContent = Lang.t('noSafePreviewForFormat');
            body.append(message);
        }
        modal.classList.add('open');
        if (window.lucide) lucide.createIcons();
    }
});
