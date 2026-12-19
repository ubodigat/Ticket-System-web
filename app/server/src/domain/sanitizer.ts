/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0.
*/
import sanitizeHtml from 'sanitize-html';

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'a', 'b', 'blockquote', 'br', 'code', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'hr', 'i', 'li', 'ol', 'p', 'pre', 's', 'span', 'strike', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul'
  ],
  // Kein class-Attribut: App-eigene CSS-Klassen (z.B. Modal-Overlays) liessen sich sonst fuer
  // taeuschend echte Oberflaechen-Attrappen in Chat/Wissensdatenbank missbrauchen.
  allowedAttributes: {
    a: ['href', 'target', 'rel', 'title']
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: {
    a: (tagName, attribs) => {
      const href = attribs.href || '';
      return {
        tagName,
        attribs: {
          ...attribs,
          href,
          target: '_blank',
          rel: 'noopener noreferrer'
        }
      };
    }
  }
};

/**
 * Bereinigt HTML serverseitig nach dem Zero-Trust-Prinzip (dem Client wird niemals vertraut).
 * Entfernt Skripte, Event-Handler (onclick, onerror etc.), data:-URIs und gefährliche Tags.
 */
export function sanitizeServerHtml(dirtyHtml: string | null | undefined): string {
  if (!dirtyHtml || typeof dirtyHtml !== 'string') return '';
  return sanitizeHtml(dirtyHtml, SANITIZE_OPTIONS).trim();
}

// Eingebettet nur Rasterbilder: SVG kann Skripte und Verweise enthalten (Security-Audit I-22).
const SIGNATURE_DATA_IMAGE = /^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/\s]+={0,2}\s*$/i;
// HTML-Signatur ausgehender E-Mails: Gestaltung, Tabellen und Bilder sind erlaubt, aber nichts, was ein
// Mailprogramm ausfuehren, nachladen (ausser Bildern) oder als Formular anzeigen koennte.
const STYLE_VALUE = /^(?!.*(?:url|expression|javascript|import)\s*[(:])[#\w\s.,%()'"!-]{1,200}$/i;
const SIGNATURE_STYLES = ['color', 'background-color', 'font', 'font-family', 'font-size', 'font-style', 'font-weight', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration', 'text-transform', 'vertical-align', 'white-space', 'width', 'height', 'max-width', 'max-height', 'min-width',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-collapse', 'border-spacing', 'border-radius', 'display'];
const SIGNATURE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...SANITIZE_OPTIONS.allowedTags as string[], 'img', 'font', 'small', 'sub', 'sup', 'center', 'tfoot', 'caption', 'colgroup', 'col'],
  allowedAttributes: {
    '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'dir', 'lang'],
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'border'],
    font: ['color', 'face', 'size'],
    table: ['border', 'cellpadding', 'cellspacing', 'role'],
    td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], col: ['span']
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['https', 'cid', 'data'] },
  allowProtocolRelative: false,
  exclusiveFilter: frame => frame.tag === 'img' && (!frame.attribs.src || (/^\s*data:/i.test(frame.attribs.src) && !SIGNATURE_DATA_IMAGE.test(frame.attribs.src))),
  allowedStyles: { '*': Object.fromEntries(SIGNATURE_STYLES.map(name => [name, [STYLE_VALUE]])) }
};

export function sanitizeMailSignature(html: string | null | undefined): string {
  return html && typeof html === 'string' ? sanitizeHtml(html, SIGNATURE_OPTIONS).trim() : '';
}
