/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Echter SMTP-Versand (nodemailer) fuer Benachrichtigungen. Konfiguration liegt in
// app_settings (siehe Migration 0018); das Passwort ist AES-256-GCM-verschluesselt wie jedes
// andere Secret und wird nie ueber die API zurueckgegeben (siehe settings.ts).
import type { Kysely } from 'kysely';
import nodemailer from 'nodemailer';
import type { Database } from '../db/types.js';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { ensureDek } from '../crypto/dekService.js';
import { fieldCipher } from '../crypto/fieldCrypto.js';
import { buildSignedMimeMessage, type MailInlineImage } from '../domain/smime.js';
import { COMPANY_LOGO_MIME_TYPES, COMPANY_LOGO_PURPOSE, logoMimeFromHead, logoUploadIdFromConfig } from '../domain/companyLogo.js';
import { uploadContent } from '../domain/uploadContent.js';
import { sanitizeMailSignature } from '../domain/sanitizer.js';
import { readMailSecrets } from './secrets.js';

export interface MailDeps {
  db: Kysely<Database>;
  env: Env;
  keyProvider: KeyProvider;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  from: string;
  fromName: string | null;
}

async function loadSmtpConfig(deps: MailDeps): Promise<{ config: SmtpConfig; password: string | null } | null> {
  const row = await deps.db.selectFrom('app_settings')
    .select(['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_password_enc', 'smtp_from', 'smtp_from_name'])
    .where('id', '=', 1).executeTakeFirst();
  if (!row?.smtp_host || !row.smtp_port || !row.smtp_from) return null;

  let password: string | null = null;
  if (row.smtp_password_enc) {
    const dek = await ensureDek(deps.db, deps.keyProvider, 'app_settings.smtp_password');
    password = fieldCipher.decryptField(row.smtp_password_enc, dek, {
      installationId: deps.env.INSTALLATION_ID,
      tableName: 'app_settings', recordId: '1', fieldName: 'smtp_password'
    });
  }
  return {
    config: {
      host: row.smtp_host, port: row.smtp_port, secure: !!row.smtp_secure,
      user: row.smtp_user, from: row.smtp_from, fromName: row.smtp_from_name
    },
    password
  };
}

export async function isSmtpConfigured(deps: MailDeps): Promise<boolean> {
  return (await loadSmtpConfig(deps)) !== null;
}

interface EmailAdvancedConfig {
  template?: string;
  replyTo?: string | null;
  bccArchive?: string | null;
  signature?: string;
  htmlEnabled?: boolean;
  htmlSignature?: string;
  // Security-Audit N-2: standen bisher ungenutzt in app_settings -- werden jetzt tatsächlich
  // angewendet (siehe sendMail unten).
  transportSecurity?: 'starttls' | 'tls';
  certificateValidation?: 'strict';
  smimeCertificatePem?: string;
  smimePrivateKeyPem?: string;
  smimePassphrase?: string;
  dkimSelector?: string;
  dkimDomain?: string;
  dkimPrivateKeyPem?: string;
}

// Systemeinstellungen > E-Mail > "Vorlage und Signatur" (replyTo/bccArchive/signature/
// htmlSignature) standen bisher nur in app_settings, wurden aber beim tatsaechlichen Versand nie
// gelesen -- die gespeicherte Signatur erschien nie in einer echten Mail. htmlSignature war
// zusaetzlich sinnlos doppelt in companyBrandingConfig vorhanden (jetzt entfernt, siehe
// settings.ts); das hier ist die einzige verbleibende, jetzt auch tatsaechlich genutzte Stelle.
async function loadEmailAdvancedConfig(deps: MailDeps): Promise<EmailAdvancedConfig> {
  const row = await deps.db.selectFrom('app_settings').select(['config_json', 'mail_secrets_enc']).where('id', '=', 1).executeTakeFirst();
  if (!row?.config_json) return {};
  const parsed = JSON.parse(row.config_json);
  return { ...((parsed && typeof parsed === 'object' && parsed.emailAdvancedConfig) || {}),
    ...await readMailSecrets(deps, row.mail_secrets_enc) };
}

// Verstaendlicher Grund eines fehlgeschlagenen Versands (fuer Test-Rueckmeldung und Systemprotokoll). Enthaelt
// nie Adressen, Inhalte oder Zugangsdaten.
export function mailErrorCode(err: unknown): string {
  const code = String((err as { code?: unknown })?.code ?? '');
  const text = String((err as { message?: unknown })?.message ?? '');
  if (text === 'smtp_not_configured') return 'smtp_not_configured';
  if (code === 'EAUTH' || /auth/i.test(text) && /fail|invalid|535/i.test(text)) return 'smtp_auth_failed';
  if (/certificate|self[- ]signed|CERT_|unable to verify|altnames/i.test(text)) return 'smtp_certificate';
  if (/wrong version number|STARTTLS|ssl3_|tls/i.test(text) || code === 'ETLS') return 'smtp_tls';
  if (code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/.test(text)) return 'smtp_host_not_found';
  if (code === 'EENVELOPE' || code === 'EMESSAGE') return 'smtp_rejected';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'ECONNRESET'].includes(code) || /ECONNREFUSED|timeout|ETIMEDOUT/i.test(text)) return 'smtp_connection';
  return 'smtp_failed';
}

// Port 465 spricht von Anfang an TLS, 587 und 25 beginnen unverschluesselt und wechseln per STARTTLS (hier
// Pflicht). Die falsche Wahl laesst jeden Versand scheitern -- bei diesen Standardports gilt deshalb immer das Passende.
export function implicitTls(port: number, chosen: boolean): boolean {
  if (port === 465) return true;
  if (port === 587 || port === 25) return false;
  return chosen;
}

// Firmenlogo fuer den Kopf der HTML-Mail. Eingebettet als cid:-Anhang (kein externer Link: Mailprogramme laden
// fremde Bilder oft nicht nach, und ein Link verriete das Oeffnen der Mail). Groessere Logos als 1 MB werden nicht
// mitgeschickt, damit jede Mail klein bleibt; die Signatur der Datei wird erneut geprueft.
export const MAIL_LOGO_CID = 'company-logo';
export const MAIL_LOGO_MAX_BYTES = 1024 * 1024;
export async function loadMailLogo(deps: MailDeps): Promise<MailInlineImage | null> {
  try {
    const row = await deps.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
    const id = logoUploadIdFromConfig(row?.config_json ? JSON.parse(row.config_json) : {});
    if (!id) return null;
    const upload = await deps.db.selectFrom('file_uploads').select(['mime_type', 'size_bytes']).where('id', '=', id)
      .where('purpose', '=', COMPANY_LOGO_PURPOSE).where('completed', '=', true).executeTakeFirst();
    const size = Number(upload?.size_bytes);
    if (!upload || !COMPANY_LOGO_MIME_TYPES.includes(upload.mime_type) || !Number.isSafeInteger(size) || size < 1 || size > MAIL_LOGO_MAX_BYTES) return null;
    const parts: Buffer[] = [];
    for await (const part of uploadContent(deps.db, deps, id, size)) parts.push(part);
    const content = Buffer.concat(parts);
    if (logoMimeFromHead(content) !== upload.mime_type) return null;
    return { cid: MAIL_LOGO_CID, contentType: upload.mime_type, content };
  } catch {
    return null; // Ohne Logo versenden statt die Mail scheitern zu lassen.
  }
}

// Immediate transport for the queue worker and explicit SMTP connection tests only.
export function renderMailTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([a-zA-Z][a-zA-Z0-9]*)\}\}/g, (original, key: string) => Object.hasOwn(values, key) ? values[key]! : original);
}

export async function sendMail(deps: MailDeps, to: string, subject: string, text: string, personal: Record<string, string> = {}): Promise<void> {
  const loaded = await loadSmtpConfig(deps);
  if (!loaded) throw new Error('smtp_not_configured');
  const emailConfig = await loadEmailAdvancedConfig(deps);
  if (emailConfig.template?.trim()) {
    const row = await deps.db.selectFrom('app_settings').select(['company_name', 'portal_name', 'config_json']).where('id', '=', 1).executeTakeFirst();
    const config = JSON.parse(row?.config_json || '{}'); const branding = config.companyBrandingConfig || {};
    const now = new Date(); let timezone = branding.timezone || 'Europe/Berlin';
    try { new Intl.DateTimeFormat('de-DE', { timeZone: timezone }); } catch { timezone = 'Europe/Berlin'; }
    text = renderMailTemplate(emailConfig.template, { recipientName: to, username: '', ...personal,
      subject, message: text, recipient: to, company: row?.company_name || '', portalName: row?.portal_name || 'Support Portal',
      portalUrl: deps.env.WEBAUTHN_ORIGIN || '', supportEmail: branding.supportEmail || loaded.config.from,
      date: now.toLocaleDateString('de-DE', { timeZone: timezone }), time: now.toLocaleTimeString('de-DE', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }),
      year: new Intl.DateTimeFormat('en', { timeZone: timezone, year: 'numeric' }).format(now) });
  }

  // Verschluesselung und Zertifikatspruefung sind nicht abschaltbar: ohne requireTLS faellt
  // nodemailer still auf Klartext zurueck, ohne Zertifikatspruefung sind SMTP-Passwort und
  // Mailinhalte per Man-in-the-Middle mitlesbar. Gespeicherte Altwerte ("opportunistic",
  // "allow-self-signed", "disabled") werden ignoriert.
  const secure = implicitTls(loaded.config.port, loaded.config.secure);
  const requireTLS = !secure;
  const rejectUnauthorized = true;

  const dkim = emailConfig.dkimDomain && emailConfig.dkimSelector && emailConfig.dkimPrivateKeyPem
    ? { domainName: emailConfig.dkimDomain, keySelector: emailConfig.dkimSelector, privateKey: emailConfig.dkimPrivateKeyPem }
    : undefined;

  const transport = nodemailer.createTransport({
    host: loaded.config.host,
    port: loaded.config.port,
    secure,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    requireTLS,
    // Inhalte kommen nur aus der App: Eine Nachricht darf nie Dateien des Servers oder fremde Adressen nachladen.
    disableFileAccess: true,
    disableUrlAccess: true,
    tls: { rejectUnauthorized, minVersion: 'TLSv1.2' },
    auth: loaded.config.user ? { user: loaded.config.user, pass: loaded.password ?? undefined } : undefined,
    ...(dkim ? { dkim } : {})
  });
  const textSignature = emailConfig.signature?.trim();
  const finalText = textSignature ? `${text}\n\n${textSignature}` : text;
  // Security-Audit M-2: "text" kann Nutzereingaben enthalten (z.B. Genehmigungsbegründungen,
  // Ticket-Titel in Benachrichtigungen) -- ohne Escaping würde eingeschleustes HTML/Links im
  // HTML-Teil der Mail ausgeführt. Nur die Signatur (von Admins in den Einstellungen gepflegt)
  // ist bewusst HTML -- bereinigt auf Gestaltung, Tabellen und Bilder.
  const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c] as string));
  const htmlSignature = sanitizeMailSignature(emailConfig.htmlSignature);
  // Ist ein Firmenlogo hinterlegt, bekommt jede Mail zusaetzlich einen HTML-Teil mit dem Logo im Kopf
  // (der Textteil bleibt fuer reine Text-Mailprogramme erhalten).
  const logo = await loadMailLogo(deps);
  const logoHtml = logo ? `<p style="margin:0 0 16px"><img src="cid:${logo.cid}" alt="" style="display:block;max-width:200px;max-height:80px;height:auto;border:0"></p>` : '';
  const html = emailConfig.htmlEnabled || logo
    ? `${logoHtml}${escapeHtml(text).replace(/\n/g, '<br>')}${emailConfig.htmlEnabled && htmlSignature ? `<br><br>${htmlSignature}` : ''}`
    : undefined;
  const fromHeader = loaded.config.fromName ? `${loaded.config.fromName} <${loaded.config.from}>` : loaded.config.from;

  // S/MIME: nodemailer kann selbst keinen PKCS#7-Umschlag bauen -- ist ein Zertifikat+Schlüssel
  // hinterlegt, wird die komplette, bereits signierte MIME-Nachricht extern gebaut (openssl,
  // siehe domain/smime.ts) und unverändert als `raw` übergeben. replyTo/bcc gehen dabei als
  // zusätzliche Envelope-Angaben mit, DKIM (falls konfiguriert) signiert nodemailer trotzdem
  // automatisch über den fertigen Rohtext.
  if (emailConfig.smimeCertificatePem && emailConfig.smimePrivateKeyPem) {
    const raw = await buildSignedMimeMessage({
      certificatePem: emailConfig.smimeCertificatePem,
      privateKeyPem: emailConfig.smimePrivateKeyPem,
      passphrase: emailConfig.smimePassphrase,
      fromAddress: fromHeader,
      toAddress: to,
      subject,
      text: finalText,
      html,
      replyTo: emailConfig.replyTo ?? undefined,
      inlineImage: logo ?? undefined
    });
    // Security-Audit R-5: nodemailer baut bei "raw" (fertige, bereits signierte MIME-Nachricht)
    // KEINE Header/Umschlag mehr aus `to`/`bcc` -- nur noch `envelope` bestimmt, an wen die
    // Nachricht tatsächlich per SMTP ausgeliefert wird. Ein `bcc`-Feld neben `raw` wird von
    // nodemailer stillschweigend ignoriert; das BCC-Archiv ging dadurch bisher bei jeder
    // S/MIME-signierten Mail verloren, ohne dass das sichtbar gewesen wäre.
    await transport.sendMail({
      envelope: { from: loaded.config.from, to: emailConfig.bccArchive ? [to, emailConfig.bccArchive] : to },
      raw: raw ?? undefined
    });
    return;
  }

  await transport.sendMail({
    from: loaded.config.fromName ? { name: loaded.config.fromName, address: loaded.config.from } : loaded.config.from,
    to,
    ...(emailConfig.replyTo ? { replyTo: emailConfig.replyTo } : {}),
    ...(emailConfig.bccArchive ? { bcc: emailConfig.bccArchive } : {}),
    subject,
    text: finalText,
    ...(html ? { html } : {}),
    ...(html && logo ? { attachments: [{ filename: `logo.${logo.contentType === 'image/png' ? 'png' : 'jpg'}`, content: logo.content,
      contentType: logo.contentType, cid: logo.cid, contentDisposition: 'inline' as const }] } : {})
  });
}
