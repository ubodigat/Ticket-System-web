/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// V2 Settings & Categories API - Systemeinstellungen (nur Superadmin schreibend) + Kategorien
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { idField, optionalIdField, passwordField, singleLine } from '../../domain/inputFields.js';
import { randomUUID } from 'node:crypto';
import { requireSession, requireAdmin, requireSuperadmin } from './session.js';
import { routeError } from './routeError.js';
import type { Env } from '../../config/env.js';
import type { KeyProvider } from '../../crypto/keyProvider.js';
import { ensureDek } from '../../crypto/dekService.js';
import { fieldCipher } from '../../crypto/fieldCrypto.js';
import { sendMail, isSmtpConfigured, mailErrorCode } from '../../mail/mailer.js';
import { LDAP_URL_RE, checkLdapLogin, isLdapEnabled, normalizeLdapCa } from '../../auth/ldap.js';
import { mysqlTimestamp } from '../../db/date.js';
import { MAIL_SECRET_KEYS, readMailSecrets, encryptMailSecrets } from '../../mail/secrets.js';
import { buildTicketNumber, ticketNumberFormatProblem, TICKET_CATEGORY_CODE_PATTERN, TICKET_NUMBER_MAX_LENGTH } from '../../domain/ticketNumber.js';
import { currentTicketSequence } from '../../domain/ticketCounter.js';
import { recalculateOpenTickets, SLA_SETTING_KEYS } from '../../domain/slaCalendar.js';
import { isTimeZone } from '../../domain/sla.js';
import { MODULE_KEYS, modulesFromConfig, type ModuleKey } from '../../domain/modules.js';
import { statusListSchema, transitionsSchema } from '../../domain/devices.js';
import { legalUrlSchema } from '../../domain/legalLinks.js';
import { mfaStrength } from '../../domain/securityPolicy.js';
import { THEMES } from '../../domain/appearance.js';
import { MAX_UPLOAD_LIMIT_MB, MIN_UPLOAD_LIMIT_MB, uploadLimitBytesFromConfig } from '../../domain/uploadLimits.js';
import { contactVisibilitySchema, forbiddenSettingsKey, hasPermission, loadPermissions, SELF_SERVICE_FIELDS } from '../../domain/adminPermissions.js';
import { categoryFaqSchema, parseCategoryFaq } from '../../domain/categoryFaq.js';
import { COMPANY_LOGO_PURPOSE, logoUploadIdFromConfig } from '../../domain/companyLogo.js';

export interface SettingsRouteDeps {
  env: Env;
  keyProvider: KeyProvider;
}

const customFieldSchema = z.object({
  // Steht in der Oberflaeche in HTML-Attributen: nur einfache Schluessel.
  id: idField,
  label: singleLine(128).min(1),
  type: z.enum(['text', 'number', 'select']),
  required: z.boolean().default(false),
  options: z.array(z.string().max(128)).max(50).optional()
});

const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(128),
  auto_assign_group_id: optionalIdField.nullable().optional(),
  custom_fields: z.array(customFieldSchema).max(50).default([]),
  show_in_portal: z.boolean().default(true)
});

const updateCategorySchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
  auto_assign_group_id: optionalIdField.nullable().optional(),
  custom_fields: z.array(customFieldSchema).max(50).optional(),
  show_in_portal: z.boolean().optional(),
  locked: z.boolean().optional(),
  archived: z.boolean().optional()
});

// Freiform, aber mit sinnvollen Grenzen -- entspricht dem bisherigen generalConfig/slaConfig/
// notificationPolicy/accountConfig-Nest aus der alten Oberfläche, nur jetzt serverseitig
// validiert statt ungeprüft aus dem Browser übernommen.
// Je Wochentag (0=Sonntag..6=Samstag) individuelle Zeiten statt einer einzigen globalen
// Start/Ende-Zeit -- entspricht der ursprünglichen, lokalen Version (vor der Datenbank-Anbindung).
// Pause (z. B. Mittag): beide Zeiten oder keine, und start < Pausenbeginn < Pausenende < end.
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
// Ende "00:00" bedeutet Mitternacht am Ende des Tages (durchgehend: 00:00 bis 00:00).
const endOfDay = (end: string) => (end === '00:00' ? '24:00' : end);
export const businessHoursDaySchema = z.object({
  enabled: z.boolean(),
  start: clockTime,
  end: clockTime,
  breakStart: clockTime.optional(),
  breakEnd: clockTime.optional()
}).refine(day => !day.enabled || day.start < endOfDay(day.end), 'invalid_hours')
  .refine(day => (!day.breakStart && !day.breakEnd)
  || (!!day.breakStart && !!day.breakEnd && day.start < day.breakStart && day.breakStart < day.breakEnd && day.breakEnd < endOfDay(day.end)), 'invalid_break');
const perDaySchema = z.partialRecord(z.enum(['0', '1', '2', '3', '4', '5', '6']), businessHoursDaySchema);
const holidaysSchema = z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(366);
// Standorte mit eigener Zeitzone: gelten fuer Tickets der zugeordneten Gruppen (domain/slaCalendar.ts).
export const slaCalendarsSchema = z.array(z.object({
  name: z.string().trim().min(1).max(100),
  timeZone: z.string().max(100).refine(isTimeZone, 'invalid_time_zone'),
  groupIds: z.array(z.string().uuid()).min(1).max(200),
  start: clockTime.default('08:00'),
  end: clockTime.default('17:00'),
  days: z.array(z.number().int().min(0).max(6)).max(7),
  perDay: perDaySchema.optional(),
  holidays: holidaysSchema.optional()
}).strict()).max(50).refine(list => {
  const ids = list.flatMap(calendar => calendar.groupIds);
  return new Set(ids).size === ids.length;
}, 'group_in_several_calendars');

const emailOrEmpty = z.union([z.literal(''), z.string().trim().email().max(255)]);

const settingsBodySchema = z.object({
  companyName: singleLine(255).optional(),
  portalName: singleLine(255).optional(),
  config: z.record(z.string(), z.unknown()).optional()
});

const settingsConfigSchema = z.object({
  slaHoursByPriority: z.partialRecord(z.enum(['Niedrig', 'Normal', 'Hoch', 'Kritisch']), z.number().int().positive().max(24 * 365)).optional(),
  // "Frist auch Benutzern anzeigen" -- dezenter SLA-Hinweis im Benutzer-Dashboard (ohne Alarmfarben).
  showSlaToUsers: z.boolean().optional(),
  // Zeiterfassung: Taetigkeitsbeschreibung beim Beenden verlangen (Standard: ja).
  timeTrackingConfig: z.object({ requireActivity: z.boolean().optional() }).strict().optional(),
  // Mobil-App offline (domain/mobileSync.ts): Schreibwarteschlange nur, wenn ausdruecklich erlaubt; nur Superadmins.
  mobileSyncConfig: z.object({
    offlineWrites: z.boolean().optional(),
    maxQueueAgeHours: z.number().int().min(1).max(24).optional(),
    offlineReadCacheHours: z.number().int().min(0).max(168).optional()
  }).strict().optional(),
  // Auswertung je Person (Beschaeftigtendatenschutz): nur Superadmins, ohne Angabe aus.
  reportingConfig: z.object({ personal: z.boolean() }).strict().optional(),
  defaultPrio: z.enum(['Niedrig', 'Normal', 'Hoch']).optional(),
  businessHours: z.object({
    enabled: z.boolean().optional(),
    start: clockTime,
    end: clockTime,
    days: z.array(z.number().int().min(0).max(6)).max(7),
    // Individuelle Zeiten je Wochentag (überschreibt start/end für den jeweiligen Tag, wenn
    // vorhanden) und Feiertage (YYYY-MM-DD) -- an diesen Tagen läuft keine Lösungsfrist.
    perDay: perDaySchema.optional(),
    holidays: holidaysSchema.optional()
  }).optional(),
  slaCalendars: slaCalendarsSchema.optional(),
  // format: Vorlage aus Bausteinen ({prefix}, {category}, {year}, {yy}, {month}, {day}, {number})
  // und einfachen Trennzeichen. {number} MUSS enthalten sein und am Ende stehen (siehe
  // ticketNumberFormatProblem) -- sonst waeren Nummern nicht eindeutig oder der Zaehler liefe falsch.
  // Fehlercodes statt Saetzen, die Oberflaeche zeigt dazu einen passenden Hinweis.
  ticketNumberFormat: z.object({
    prefix: z.string().trim().max(16).regex(/^[A-Za-z0-9_.-]*$/, 'invalid_prefix').default(''),
    padding: z.number().int().min(1).max(12).default(5),
    format: z.string().trim().max(64).optional().superRefine((value, ctx) => {
      const problem = value ? ticketNumberFormatProblem(value) : null;
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    })
  }).optional(),
  // Pro Kategorie ein eigenes Format (überschreibt ticketNumberFormat.format für diese Kategorie)
  // -- dieselben Regeln wie oben.
  ticketNumberCategoryFormats: z.record(z.string().max(128), z.string().trim().max(64).superRefine((value, ctx) => {
    const problem = ticketNumberFormatProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  })).optional(),
  // Eigenes Kuerzel je Kategorie fuer {category} (z.B. "HW" statt "HARDWARE").
  ticketNumberCategoryCodes: z.record(z.string().max(128), z.string().trim().regex(TICKET_CATEGORY_CODE_PATTERN, 'invalid_code')).optional(),
  accountSelfServiceFields: z.array(z.enum(SELF_SERVICE_FIELDS)).max(SELF_SERVICE_FIELDS.length).optional(),
  // Ticketformular im Benutzer-Dashboard: Prioritaet aus "Wer ist betroffen?"/"Wie dringend?"
  // (impact) oder direkte Auswahl Niedrig/Normal/Hoch (priority); Themenleiste ein/aus.
  ticketFormConfig: z.object({
    priorityMode: z.enum(['impact', 'priority']).optional(),
    showServiceBar: z.boolean().optional()
  }).strict().optional(),
  // Welche Kontaktangaben Admins in Tickets sehen (domain/adminPermissions.ts).
  contactVisibility: contactVisibilitySchema.optional(),
  autoArchiveClosedAfterDays: z.number().int().min(0).max(3650).optional(),
  waitingReminderDays: z.number().int().min(1).max(365).optional(),
  waitingAutoCloseDays: z.number().int().min(1).max(365).optional(),
  waitingAfterAction: z.enum(['close', 'keep_open']).optional(),
  waitingReminderEnabled: z.boolean().optional(),
  // Systemeinstellungen > Module (siehe domain/modules.ts); fehlende Eintraege gelten als aktiv.
  modules: z.object(Object.fromEntries(MODULE_KEYS.map(key => [key, z.boolean().optional()])) as Record<ModuleKey, z.ZodOptional<z.ZodBoolean>>).strict().optional(),
  // Modul Geraeteverwaltung: Geraetetypen, Vorsilbe fuer automatische Inventarnummern und ob Personen ihre Geraete
  // im Ticketformular sehen (Grundeinstellungen; alles Weitere auf inventar.html).
  deviceConfig: z.object({
    inventoryPrefix: z.string().trim().max(16).regex(/^[A-Za-z0-9_.-]*$/, 'invalid_prefix'),
    numberPadding: z.number().int().min(1).max(10),
    showToUsers: z.boolean(),
    sharedDefectReports: z.boolean(),
    warrantyWarningDays: z.number().int().min(0).max(365),
    currency: z.string().regex(/^[A-Z]{3}$/, 'invalid_currency'),
    defectCategory: singleLine(100).nullable(),
    statuses: statusListSchema,
    transitions: transitionsSchema
  }).partial().strict().optional(),
  // Modul Zufriedenheitsumfrage: Frage nach dem Schliessen, Kommentar erlaubt, Frist zum Bewerten.
  satisfactionConfig: z.object({
    question: singleLine(200),
    allowComment: z.boolean(),
    daysToRespond: z.number().int().min(1).max(90)
  }).partial().strict().optional(),
  // Maximale Dateigroesse je Anhang in MB (siehe domain/uploadLimits.ts).
  uploadConfig: z.object({ maxFileMb: z.number().int().min(MIN_UPLOAD_LIMIT_MB).max(MAX_UPLOAD_LIMIT_MB) }).strict().optional(),
  // Profilbilder aktiv (anpassbar) oder ganz aus (siehe domain/avatar.ts).
  avatarConfig: z.object({ enabled: z.boolean() }).strict().optional(),
  appearanceConfig: z.object({ defaultTheme: z.enum(THEMES) }).strict().optional(),
  approvalWorkflow: z.object({
    enabled: z.boolean().default(false),
    priorities: z.array(z.enum(['Niedrig', 'Normal', 'Hoch', 'Kritisch'])).max(4).default([]),
    fallbackApproverUserId: optionalIdField.nullable().optional(),
    // Ersatzperson je Kategorie bzw. Gruppe (Abteilung), vor der allgemeinen Ersatzperson
    // (Reihenfolge siehe domain/approvalRouting.ts).
    fallbackRules: z.array(z.object({
      type: z.enum(['group', 'category']),
      target: z.string().trim().min(1).max(128),
      userId: idField
    }).strict()).max(300).optional()
  }).optional(),
  // Feldnamen/-werte entsprechen exakt der lokalen Version vom 07.10.2026 (vorher ein eigenes,
  // abweichendes Feldset) -- 0 bei sessionTimeout/maxLoginAttempts bedeutet bewusst "kein
  // Limit", siehe app/server/src/domain/securityPolicy.ts fuer die serverseitige Auswertung.
  securityConfig: z.object({
    mfaMode: z.enum(['disabled', 'totp', 'passkey', 'either', 'both']).optional(),
    mfaRoles: z.enum(['all', 'admin', 'user']).optional(),
    passkeyEveryDays: z.number().int().min(0).max(365).optional(),
    passwordPolicy: z.object({
      minLength: z.number().int().min(14).max(128),
      minLowercase: z.number().int().min(0).max(16),
      minUppercase: z.number().int().min(0).max(16),
      minDigits: z.number().int().min(0).max(16),
      minSpecial: z.number().int().min(0).max(16)
    }).optional(),
    force2FA: z.enum(['none', 'all', 'admin', 'user']).optional(),
    sessionTimeout: z.number().int().min(5).max(10080).optional(),
    idleTimeoutMinutes: z.number().int().min(1).max(10080).optional(),
    maxLoginAttempts: z.number().int().min(1).max(50).optional(),
    lockoutAction: z.enum(['lock', 'temp', 'none']).optional(),
    lockoutMinutes: z.number().int().min(1).max(10080).optional()
  }).optional(),
  // Je Ereignistyp (newTicket/mention/statusChange/...) und Rolle (user/admin): Standardwert
  // für App/E-Mail und ob die Person das selbst anpassen darf (appLocked/emailLocked) -- siehe
  // Store.resolveNotifPref im Frontend, das genau diese Struktur mit den persönlichen
  // Einstellungen der jeweiligen Person kombiniert.
  notifPolicy: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.partialRecord(z.enum(['user', 'admin', 'superadmin']), z.object({
    defaultApp: z.boolean().optional(),
    defaultEmail: z.boolean().optional(),
    defaultMobile: z.boolean().optional(),
    appLocked: z.boolean().optional(),
    emailLocked: z.boolean().optional(),
    mobileLocked: z.boolean().optional()
  }))).refine(value => Object.keys(value).length <= 100, 'too_many_entries').optional(),
  emailAdvancedConfig: z.object({
    replyTo: emailOrEmpty.nullable().optional(),
    bccArchive: emailOrEmpty.nullable().optional(),
    template: z.string().max(20000).optional(),
    htmlEnabled: z.boolean().optional(),
    // Einzige Signatur-Einstellung im System (vorher zusätzlich doppelt in
    // companyBrandingConfig.signature/htmlSignature -- selber Zweck, zwei Orte, keine davon
    // tatsächlich beim Versand genutzt). "signature" ist die Klartext-Fallback-Variante für
    // Mails ohne HTML, "htmlSignature" wird nur angehängt, wenn htmlEnabled aktiv ist.
    signature: z.string().max(5000).optional(),
    htmlSignature: z.string().max(10000).optional(),
    // Nur noch erzwungene Verschluesselung mit strikter Zertifikatspruefung (siehe mailer.ts).
    transportSecurity: z.enum(['starttls', 'tls']).optional(),
    certificateValidation: z.literal('strict').optional(),
    smimeCertificatePem: z.string().max(20000).optional(),
    smimePrivateKeyPem: z.string().max(20000).optional(),
    smimePassphrase: z.string().max(512).optional(),
    dkimSelector: z.string().trim().max(128).regex(/^[A-Za-z0-9._-]*$/, 'invalid_selector').optional(),
    dkimDomain: z.string().trim().max(255).regex(/^[A-Za-z0-9.-]*$/, 'invalid_domain').optional(),
    dkimPrivateKeyPem: z.string().max(20000).optional()
  }).optional(),
  companyBrandingConfig: z.object({
    // Verweis auf ein hochgeladenes Logo (file_uploads, purpose company_logo) statt eines Base64-Texts.
    logoUploadId: z.string().uuid().optional(),
    supportEmail: emailOrEmpty.optional(),
    phone: singleLine(80).optional(),
    address: z.string().max(1000).optional(),
    imprintUrl: legalUrlSchema.optional(),
    privacyUrl: legalUrlSchema.optional(),
    // Felder aus der lokalen Version vom 07.10.2026, die bisher auf dieser Seite fehlten.
    department: z.string().trim().max(255).optional(),
    timezone: z.string().trim().max(100).refine(isTimeZone, 'Invalid time zone').optional(),
    location: z.string().trim().max(255).optional()
    // signature/htmlSignature gibt es hier bewusst nicht mehr -- siehe emailAdvancedConfig
    // (einzige E-Mail-Signatur-Einstellung, war vorher sinnlos doppelt).
  }).optional(),
  // "Konto genehmigt"-Automail -- bisher komplett ohne Gegenstueck im Backend (siehe
  // account-requests.ts: die Genehmigungs-Mail ging immer unbedingt raus).
  notifConfig: z.object({
    accountApproved: z.boolean().optional()
  }).optional()
}).partial();

const smtpConfigSchema = z.object({
  host: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9.:_-]+$/, 'invalid_host'),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean().default(false),
  user: z.string().trim().max(255).nullable().optional(),
  password: z.string().max(512).optional(), // leer/weggelassen = unverändert lassen
  from: z.string().trim().email().max(255),
  // Steht in der Absenderzeile: keine Zeichen, mit denen sich dort eine weitere Adresse eintragen liesse.
  fromName: singleLine(255).refine(value => !/[<>"]/.test(value), 'invalid_name').nullable().optional()
});

const ldapConfigSchema = z.object({
  enabled: z.boolean().default(false),
  // ldaps:// oder ldap:// mit verpflichtendem StartTLS (auth/ldap.ts); unverschluesselt geht nie ein Passwort hinaus.
  url: z.string().trim().min(1).max(255).regex(LDAP_URL_RE, 'invalid_ldap_url').refine(value => URL.canParse(value), 'invalid_ldap_url'),
  bindDn: z.string().trim().min(1).max(255),
  bindPassword: z.string().max(512).optional(), // leer/weggelassen = unverändert lassen
  baseDn: z.string().trim().min(1).max(255),
  // Ohne den Platzhalter faende die Suche immer denselben Eintrag, und dessen Passwort gaelte fuer alle Konten.
  userFilter: z.string().trim().min(1).max(255).refine(value => value.includes('{username}'), 'username_placeholder_required').default('(uid={username})'),
  // Zertifikat der eigenen Zertifizierungsstelle; leer = nur oeffentliche, weggelassen = unverändert lassen.
  caPem: z.string().trim().max(60_000).refine(value => value === '' || normalizeLdapCa(value) !== null, 'invalid_certificate').optional()
});

// Security-Audit M-5: GET /api/v2/settings entfernte bisher nur drei private Mail-Schlüssel,
// gab aber BCC-Archivadresse, Mailvorlage und die komplette
// Sicherheitsrichtlinie (Sperrschwelle, Sitzungsdauer, 2FA-Pflicht) an JEDES angemeldete Konto
// heraus. Diese Blöcke sind reine Admin-Konfiguration ohne Nutzen für normale Benutzeroberflächen
// (SLA/Geschäftszeiten/Ticketnummern/Benachrichtigungsregeln/Branding bleiben erhalten).
// Allowlist: nur ausdruecklich fuer Benutzeroberflaechen gedachte Schluessel. Neue oder alte
// (Legacy-)Schluessel in config_json gelangen so nie versehentlich an normale Konten.
const USER_VISIBLE_CONFIG_KEYS = ['slaHoursByPriority', 'showSlaToUsers', 'defaultPrio', 'ticketFormConfig', 'businessHours', 'ticketNumberFormat',
  'ticketNumberCategoryFormats', 'ticketNumberCategoryCodes', 'accountSelfServiceFields', 'autoArchiveClosedAfterDays', 'waitingReminderDays',
  'waitingAutoCloseDays', 'waitingAfterAction', 'waitingReminderEnabled', 'approvalWorkflow', 'notifPolicy', 'companyBrandingConfig', 'notifConfig', 'modules', 'avatarConfig', 'appearanceConfig', 'timeTrackingConfig',
  'deviceConfig', 'satisfactionConfig'] as const;
function removeAdminOnlyConfig(config: Record<string, any>): Record<string, any> {
  const source = config || {};
  const clone: Record<string, any> = {};
  for (const key of USER_VISIBLE_CONFIG_KEYS) {
    if (source[key] !== undefined) clone[key] = JSON.parse(JSON.stringify(source[key]));
  }
  clone.securityConfig = { passwordPolicy: source.securityConfig?.passwordPolicy };
  return clone;
}

function removeWriteOnlyMailSecrets(config: Record<string, any>): Record<string, any> {
  const clone = JSON.parse(JSON.stringify(config || {}));
  if (clone.emailAdvancedConfig) {
    delete clone.emailAdvancedConfig.smimePrivateKeyPem;
    delete clone.emailAdvancedConfig.smimePassphrase;
    delete clone.emailAdvancedConfig.dkimPrivateKeyPem;
  }
  return clone;
}

export function mergeSettingsConfig(existing: Record<string, any>, incoming: Record<string, any>): Record<string, any> {
  const merged = { ...existing, ...incoming };
  if (incoming.securityConfig) merged.securityConfig = { ...(existing.securityConfig || {}), ...incoming.securityConfig };
  // Grundeinstellungen und Status der Geraeteverwaltung werden getrennt gespeichert (Systemeinstellungen bzw. Inventar).
  if (incoming.deviceConfig) merged.deviceConfig = { ...(existing.deviceConfig || {}), ...incoming.deviceConfig };
  if (incoming.emailAdvancedConfig) {
    const currentEmail = existing.emailAdvancedConfig || {};
    const nextEmail = { ...currentEmail, ...incoming.emailAdvancedConfig };
    for (const key of ['smimePrivateKeyPem', 'smimePassphrase', 'dkimPrivateKeyPem']) {
      if (incoming.emailAdvancedConfig[key] === '' || incoming.emailAdvancedConfig[key] === undefined) {
        if (currentEmail[key] !== undefined) nextEmail[key] = currentEmail[key];
        else delete nextEmail[key];
      }
    }
    merged.emailAdvancedConfig = nextEmail;
  }
  return merged;
}

export function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): void {
  // GET /api/v2/settings - gelesen von jedem angemeldeten Benutzer (SLA/Geschäftszeiten
  // werden z.B. im Frontend für Fristanzeigen gebraucht), nicht nur Admins.
  app.get('/api/v2/settings', async (req, reply) => {
    try {
      const session = requireSession(req);
      const row = await app.db.selectFrom('app_settings')
        .select(['company_name', 'portal_name', 'config_json'])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
      let config = removeWriteOnlyMailSecrets(row.config_json ? JSON.parse(row.config_json) : {});
      const isAdmin = session.role === 'admin' || session.role === 'superadmin';
      // Aufgeloester Modulstand fuer alle Rollen.
      const modules = modulesFromConfig(config);
      const uploadLimitBytes = uploadLimitBytesFromConfig(config);
      if (!isAdmin) config = removeAdminOnlyConfig(config);
      config.modules = modules;
      config.uploadLimitBytes = uploadLimitBytes;
      return reply.send({ companyName: row.company_name, portalName: row.portal_name, config });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/settings - Superadmin; Admins nur in den Bereichen, fuer die ihnen ein Recht
  // erteilt wurde (domain/adminPermissions.ts, SETTINGS_SECTION_KEYS). Sicherheit, E-Mail, LDAP,
  // Module, Selbstverwaltung und Sichtbarkeit von Kontaktdaten bleiben Superadmins vorbehalten.
  app.patch('/api/v2/settings', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      const checked = settingsBodySchema.safeParse(req.body ?? {});
      if (!checked.success) return reply.code(400).send({ error: 'invalid_body', details: checked.error.flatten() });
      const body = checked.data;
      const changedKeys = [
        ...(body.companyName !== undefined ? ['companyName'] : []),
        ...(body.portalName !== undefined ? ['portalName'] : []),
        ...Object.keys(body.config ?? {})
      ];
      if (session.role !== 'superadmin') {
        const forbidden = forbiddenSettingsKey(changedKeys, await loadPermissions(app.db, session));
        if (forbidden || !changedKeys.length) return reply.code(403).send({ error: 'forbidden', field: forbidden });
      }
      const updates: Record<string, unknown> = { updated_at: mysqlTimestamp() };
      let replacedLogoId: string | null = null;
      let mfaChange: { from: object; to: object } | null = null;
      // Security-Audit R-54: Stand beim Lesen, um ein gleichzeitiges Speichern vor dem Schreiben zu erkennen.
      let configBaseline: string | null = null;
      let configInput: Record<string, unknown> | null = null;

      if (body.companyName !== undefined) updates.company_name = body.companyName;
      if (body.portalName !== undefined) updates.portal_name = body.portalName;

      if (body.config !== undefined) {
        const parsed = settingsConfigSchema.safeParse(body.config);
        if (!parsed.success) return reply.code(400).send({ error: 'invalid_config', details: parsed.error.flatten() });
        if (['passkey', 'both'].includes(parsed.data.securityConfig?.mfaMode || '')) {
          const origin = deps.env.WEBAUTHN_ORIGIN;
          if (!origin || new URL(origin).protocol !== 'https:' || /^\d+\.\d+\.\d+\.\d+$/.test(new URL(origin).hostname) || new URL(origin).host !== req.host) {
            return reply.code(400).send({ error: 'passkey_policy_requires_configured_https_domain' });
          }
        }

        // Die Stellenzahl darf nicht unter die Ziffernzahl der bereits höchsten vergebenen
        // Ticketnummer sinken -- technisch würde das wegen padStart() keine Kollision erzeugen
        // (eine 4-stellige Zahl bleibt 4-stellig, auch bei padding=3), aber es wirkt in der
        // Oberfläche inkonsistent/irreführend ("001"-"999" und dann plötzlich "1000" in derselben
        // Spalte). Siehe ticketNumber.ts: die Zahl selbst wird NIE abgeschnitten, nur die
        // führenden Nullen; ein höherer Zähler wird automatisch länger statt zu überlaufen.
        if (parsed.data.ticketNumberFormat?.padding !== undefined) {
          const minRequiredDigits = String(await currentTicketSequence(app.db)).length;
          const stored = await app.db.selectFrom('app_settings').select('config_json').where('id', '=', 1).executeTakeFirst();
          let storedPadding = 5;
          try { storedPadding = Number(JSON.parse(stored?.config_json || '{}').ticketNumberFormat?.padding) || 5; } catch { storedPadding = 5; }
          const requested = parsed.data.ticketNumberFormat.padding;
          if (requested < minRequiredDigits && requested < storedPadding) {
            return reply.code(400).send({
              error: 'padding_too_low',
              minRequired: minRequiredDigits,
              detail: `Die Stellenzahl darf nicht unter ${minRequiredDigits} sinken -- die höchste bisher vergebene Ticketnummer hat bereits ${minRequiredDigits} Stellen.`
            });
          }
        }

        const existing = await app.db.selectFrom('app_settings').select(['config_json', 'mail_secrets_enc']).where('id', '=', 1).executeTakeFirstOrThrow();
        configBaseline = existing.config_json;
        configInput = parsed.data;
        const previousConfig = existing.config_json ? JSON.parse(existing.config_json) : {};
        const merged = mergeSettingsConfig(previousConfig, parsed.data);
        // Ein Geraetestatus, den noch Geraete tragen, laesst sich nicht entfernen (sonst haetten sie keinen gueltigen Status mehr).
        if (parsed.data.deviceConfig?.statuses) {
          const keys = parsed.data.deviceConfig.statuses.map(status => status.key);
          const inUse = await app.db.selectFrom('devices').select('status').where('status', 'not in', keys).groupBy('status').execute();
          if (inUse.length) return reply.code(409).send({ error: 'status_in_use', statuses: inUse.map(row => row.status) });
        }
        // Abgeschwaechte Zwei-Faktor-Pflicht bekommt einen eigenen Protokolleintrag: sie soll nicht zwischen
        // "Systemeinstellungen gespeichert" untergehen.
        const [before, after] = [mfaStrength(previousConfig.securityConfig), mfaStrength(merged.securityConfig)];
        if (after.user < before.user || after.admin < before.admin) {
          const pick = (sec: any) => ({ mode: sec?.mfaMode ?? 'disabled', roles: sec?.mfaRoles ?? 'all', force: sec?.force2FA ?? 'none' });
          mfaChange = { from: pick(previousConfig.securityConfig), to: pick(merged.securityConfig) };
        }
        // Firmenlogo: nur ein fertig gepruefter Logo-Upload darf eingetragen werden; das bisherige
        // wird nach dem Speichern geloescht.
        if (parsed.data.companyBrandingConfig) {
          const previousLogo = logoUploadIdFromConfig(previousConfig);
          const nextLogo = logoUploadIdFromConfig(merged);
          if (nextLogo && nextLogo !== previousLogo && !(await app.db.selectFrom('file_uploads').select('id').where('id', '=', nextLogo)
            .where('purpose', '=', COMPANY_LOGO_PURPOSE).where('completed', '=', true).executeTakeFirst())) {
            return reply.code(400).send({ error: 'invalid_company_logo' });
          }
          if (previousLogo && previousLogo !== nextLogo) replacedLogoId = previousLogo;
        }
        // Die Spalte ticket_number fasst 32 Zeichen: jede Vorlage mit einer realistisch langen
        // Nummer und jeder Kategorie durchrechnen, bevor gespeichert wird.
        if (parsed.data.ticketNumberFormat || parsed.data.ticketNumberCategoryFormats || parsed.data.ticketNumberCategoryCodes) {
          const categories = (await app.db.selectFrom('categories').select('name').where('archived', '=', false).execute()).map(row => row.name);
          // Groesste Nummer mit der eingestellten Stellenzahl (6..12, wie buildTicketNumber) -- rechnerisch
          // statt per String-Wiederholung, damit ein gespeicherter Wert keine beliebig grosse Zeichenkette erzeugt.
          const digits = Math.min(12, Math.max(6, Number(merged.ticketNumberFormat?.padding) || 5));
          const sample = 10 ** digits - 1;
          const example = [null, ...categories].map(category => buildTicketNumber(sample, category, merged))
            .find(number => number.length > TICKET_NUMBER_MAX_LENGTH);
          if (example) return reply.code(400).send({ error: 'ticket_number_too_long', example, max: TICKET_NUMBER_MAX_LENGTH });
        }
        const mailDeps = { db: app.db, ...deps };
        if (merged.emailAdvancedConfig) {
          const secrets = await readMailSecrets(mailDeps, existing.mail_secrets_enc);
          let changed = false;
          for (const key of MAIL_SECRET_KEYS) {
            const value = merged.emailAdvancedConfig[key];
            if (typeof value === 'string' && value) { secrets[key] = value; changed = true; }
            delete merged.emailAdvancedConfig[key];
          }
          if (changed) updates.mail_secrets_enc = await encryptMailSecrets(mailDeps, secrets);
        }
        updates.config_json = JSON.stringify(merged);
      }

      // Security-Audit R-54: Alle Einstellungen liegen in einem JSON-Feld; Lesen, Aendern und Zurueckschreiben lief ohne
      // Sperre. Speicherte jemand allgemeine Einstellungen im selben Moment, in dem ein Superadmin die 2FA-Pflicht
      // einschaltete, konnte die aeltere Fassung gewinnen -- unbemerkt, weil jeder Vorgang fuer sich richtig war.
      // Die Zeile wird jetzt gesperrt; hat sich der Stand seit dem Lesen geaendert, wird auf dem frischen zusammengefuehrt.
      await app.db.transaction().execute(async trx => {
        const current = await trx.selectFrom('app_settings').select('config_json').where('id', '=', 1).forUpdate().executeTakeFirstOrThrow();
        if (updates.config_json !== undefined && configInput && current.config_json !== configBaseline) {
          const fresh = mergeSettingsConfig(current.config_json ? JSON.parse(current.config_json) : {}, configInput as never);
          // Mail-Geheimnisse stehen nie in config_json (oben herausgeloest) -- der frische Merge darf sie nicht zurueckholen.
          if (fresh.emailAdvancedConfig) for (const key of MAIL_SECRET_KEYS) delete fresh.emailAdvancedConfig[key];
          updates.config_json = JSON.stringify(fresh);
        }
        await trx.updateTable('app_settings').set(updates).where('id', '=', 1).execute();
      });
      if (changedKeys.some(key => (SLA_SETTING_KEYS as readonly string[]).includes(key))) await recalculateOpenTickets(app.db);
      if (replacedLogoId) await app.db.deleteFrom('file_uploads').where('id', '=', replacedLogoId).where('purpose', '=', COMPANY_LOGO_PURPOSE).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'settings.updated', target_type: 'settings', target_id: '1', detail_json: JSON.stringify({ keys: changedKeys.filter(key => key in settingsConfigSchema.shape || key === 'companyName' || key === 'portalName') })
      }).execute();
      if (mfaChange) {
        await app.db.insertInto('global_audit_log').values({
          id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
          action: 'security.mfa_weakened', target_type: 'settings', target_id: '1', detail_json: JSON.stringify(mfaChange)
        }).execute();
      }
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- SMTP (E-Mail-Versand) ---

  // GET /api/v2/settings/smtp - nur Superadmin. Gibt NIE das Passwort zurück, nur ob eines
  // gesetzt ist (configured/hasPassword).
  app.get('/api/v2/settings/smtp', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const row = await app.db.selectFrom('app_settings')
        .select(['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_from', 'smtp_from_name', 'smtp_password_enc'])
        .where('id', '=', 1).executeTakeFirstOrThrow();
      return reply.send({
        host: row.smtp_host, port: row.smtp_port, secure: !!row.smtp_secure, user: row.smtp_user,
        from: row.smtp_from, fromName: row.smtp_from_name,
        configured: !!(row.smtp_host && row.smtp_port && row.smtp_from),
        hasPassword: !!row.smtp_password_enc
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/settings/smtp - nur Superadmin. password weggelassen/leer = vorhandenes
  // Passwort bleibt unveraendert (verhindert, dass ein leeres Feld im UI das Passwort löscht).
  app.patch('/api/v2/settings/smtp', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const parsed = smtpConfigSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });

      // Security-Audit B12: ein leeres Passwortfeld lässt bisher das gespeicherte Passwort auch
      // dann stehen, wenn Host oder Port auf ein ANDERES Ziel geändert werden -- wer (oder wer es
      // übernimmt) einen eigenen Server einträgt, würde so unwissentlich das SMTP-Passwort an
      // diesen neuen Server senden. Bei geändertem Host/Port ist ein neues Passwort Pflicht.
      const currentSmtp = await app.db.selectFrom('app_settings').select(['smtp_host', 'smtp_port']).where('id', '=', 1).executeTakeFirst();
      const smtpTargetChanged = !!currentSmtp && (currentSmtp.smtp_host !== parsed.data.host || currentSmtp.smtp_port !== parsed.data.port);
      if (smtpTargetChanged && !parsed.data.password) {
        return reply.code(400).send({ error: 'password_required_for_new_target' });
      }

      const updates: Record<string, unknown> = {
        smtp_host: parsed.data.host,
        smtp_port: parsed.data.port,
        smtp_secure: parsed.data.secure,
        smtp_user: parsed.data.user ?? null,
        smtp_from: parsed.data.from,
        smtp_from_name: parsed.data.fromName ?? null,
        updated_at: mysqlTimestamp()
      };
      if (parsed.data.password) {
        const dek = await ensureDek(app.db, deps.keyProvider, 'app_settings.smtp_password');
        updates.smtp_password_enc = fieldCipher.encryptField(parsed.data.password, dek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'app_settings', recordId: '1', fieldName: 'smtp_password'
        });
      }

      await app.db.updateTable('app_settings').set(updates).where('id', '=', 1).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'settings.smtp_updated', target_type: 'settings', target_id: '1', detail_json: null
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/settings/smtp/test - nur Superadmin. Schickt eine Test-Mail an die eigene,
  // im Profil hinterlegte Adresse.
  app.post('/api/v2/settings/smtp/test', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const parsed = z.object({ to: z.string().trim().email().max(255) }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await isSmtpConfigured({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }))) {
        return reply.code(409).send({ error: 'smtp_not_configured' });
      }
      await sendMail(
        { db: app.db, env: deps.env, keyProvider: deps.keyProvider },
        parsed.data.to,
        'Test-E-Mail vom Support Portal',
        `Diese Test-E-Mail bestätigt, dass die SMTP-Konfiguration funktioniert (ausgelöst von ${session.username}).`
      );
      return reply.send({ success: true });
    } catch (e: any) {
      if (e?.message === 'smtp_not_configured') return reply.code(409).send({ error: 'smtp_not_configured' });
      if (e?.statusCode) return routeError(app, reply, e);
      // Grund ohne Details des Servers (keine Adressen, Antworttexte oder Zugangsdaten).
      req.log.warn({ reason: mailErrorCode(e) }, 'SMTP-Test fehlgeschlagen');
      return reply.code(422).send({ error: mailErrorCode(e) });
    }
  });

  // --- LDAP (optionaler Login per Verzeichnisdienst-Bind, siehe auth/ldap.ts) ---

  // GET /api/v2/settings/ldap - nur Superadmin. Gibt NIE das Bind-Passwort zurück.
  app.get('/api/v2/settings/ldap', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const row = await app.db.selectFrom('app_settings')
        .select(['ldap_enabled', 'ldap_url', 'ldap_bind_dn', 'ldap_base_dn', 'ldap_user_filter', 'ldap_bind_password_enc', 'ldap_ca_pem'])
        .where('id', '=', 1).executeTakeFirstOrThrow();
      return reply.send({
        enabled: !!row.ldap_enabled, url: row.ldap_url, bindDn: row.ldap_bind_dn,
        baseDn: row.ldap_base_dn, userFilter: row.ldap_user_filter,
        hasBindPassword: !!row.ldap_bind_password_enc, caPem: row.ldap_ca_pem ?? ''
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // PATCH /api/v2/settings/ldap - nur Superadmin. bindPassword weggelassen/leer = vorhandenes
  // Passwort bleibt unverändert.
  app.patch('/api/v2/settings/ldap', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const parsed = ldapConfigSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });

      // Wie bei SMTP: bei geändertem Ziel (URL) ist ein neues Bind-Passwort Pflicht, sonst würde
      // das gespeicherte Dienstkonto-Passwort an einen neuen, potenziell fremden Server gehen.
      const currentLdap = await app.db.selectFrom('app_settings').select(['ldap_url']).where('id', '=', 1).executeTakeFirst();
      const ldapTargetChanged = !!currentLdap && currentLdap.ldap_url !== parsed.data.url;
      if (ldapTargetChanged && !parsed.data.bindPassword) {
        return reply.code(400).send({ error: 'password_required_for_new_target' });
      }

      const updates: Record<string, unknown> = {
        ldap_enabled: parsed.data.enabled,
        ldap_url: parsed.data.url,
        ldap_bind_dn: parsed.data.bindDn,
        ldap_base_dn: parsed.data.baseDn,
        ldap_user_filter: parsed.data.userFilter,
        ...(parsed.data.caPem === undefined ? {} : { ldap_ca_pem: parsed.data.caPem ? normalizeLdapCa(parsed.data.caPem) : null }),
        updated_at: mysqlTimestamp()
      };
      if (parsed.data.bindPassword) {
        const dek = await ensureDek(app.db, deps.keyProvider, 'app_settings.ldap_bind_password');
        updates.ldap_bind_password_enc = fieldCipher.encryptField(parsed.data.bindPassword, dek, {
          installationId: deps.env.INSTALLATION_ID,
          tableName: 'app_settings', recordId: '1', fieldName: 'ldap_bind_password'
        });
      }

      await app.db.updateTable('app_settings').set(updates).where('id', '=', 1).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'settings.ldap_updated', target_type: 'settings', target_id: '1', detail_json: null
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // POST /api/v2/settings/ldap/test - nur Superadmin. Prüft Service-Bind + Suche + Bind als die
  // eigene Person mit dem übergebenen Passwort (eigenes Konto muss denselben Benutzernamen in
  // LDAP wie lokal haben).
  app.post('/api/v2/settings/ldap/test', async (req, reply) => {
    try {
      const session = requireSuperadmin(req);
      const parsed = z.object({ password: passwordField }).safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
      if (!(await isLdapEnabled({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }))) {
        return reply.code(409).send({ error: 'ldap_not_configured' });
      }
      const result = await checkLdapLogin({ db: app.db, env: deps.env, keyProvider: deps.keyProvider }, session.username, parsed.data.password);
      return reply.send({ success: result === 'ok', ...(result === 'ok' ? {} : { error: result }) });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // --- Kategorien ---

  app.get('/api/v2/categories', async (req, reply) => {
    try {
      requireSession(req);
      const categories = await app.db.selectFrom('categories').selectAll().orderBy('name', 'asc').execute();
      return reply.send({
        categories: categories.map(({ faq_json, ...c }) => ({
          ...c,
          show_in_portal: c.show_in_portal !== false && (c.show_in_portal as unknown) !== 0,
          custom_fields: c.custom_fields_json ? JSON.parse(c.custom_fields_json) : [],
          faq: parseCategoryFaq(faq_json)
        }))
      });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  // Kategorien anlegen/aendern: Superadmin oder Recht "Kategorien" (Systemeinstellungen).
  async function requireCategoryEditor(req: any) {
    const session = requireAdmin(req);
    if (!(await hasPermission(app.db, session, 'settingsCategories'))) throw { statusCode: 403, message: 'forbidden' };
    return session;
  }

  // F&A einer Kategorie: zusaetzlich mit dem eigenen Recht "F&A pflegen".
  app.put('/api/v2/categories/:id/faq', async (req, reply) => {
    try {
      const session = requireAdmin(req);
      if (!(await hasPermission(app.db, session, 'settingsCategories')) && !(await hasPermission(app.db, session, 'categoryFaq'))) {
        return reply.code(403).send({ error: 'forbidden' });
      }
      const { id } = req.params as { id: string };
      const parsed = categoryFaqSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });
      const category = await app.db.selectFrom('categories').select('id').where('id', '=', id).executeTakeFirst();
      if (!category) return reply.code(404).send({ error: 'not_found' });
      const empty = !parsed.data.intro && !parsed.data.items.length;
      await app.db.updateTable('categories').set({ faq_json: empty ? null : JSON.stringify(parsed.data), updated_at: mysqlTimestamp() }).where('id', '=', id).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'category.faq_updated', target_type: 'category', target_id: id, detail_json: JSON.stringify({ items: parsed.data.items.length })
      }).execute();
      return reply.send({ success: true, faq: parsed.data });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.post('/api/v2/categories', async (req, reply) => {
    try {
      const session = await requireCategoryEditor(req);
      const parsed = createCategorySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body', details: parsed.error.flatten() });
      const existing = await app.db.selectFrom('categories').select('id').where('name', '=', parsed.data.name).executeTakeFirst();
      if (existing) return reply.code(409).send({ error: 'name_taken' });
      const id = randomUUID();
      await app.db.insertInto('categories').values({
        id,
        name: parsed.data.name,
        auto_assign_group_id: parsed.data.auto_assign_group_id ?? null,
        custom_fields_json: JSON.stringify(parsed.data.custom_fields),
        show_in_portal: parsed.data.show_in_portal,
        locked: false,
        archived: false
      }).execute();
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'category.created', target_type: 'category', target_id: id, detail_json: JSON.stringify({ name: parsed.data.name })
      }).execute();
      return reply.code(201).send({ id, name: parsed.data.name });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });

  app.patch('/api/v2/categories/:id', async (req, reply) => {
    try {
      const session = await requireCategoryEditor(req);
      const { id } = req.params as { id: string };
      const parsed = updateCategorySchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });

      const updates: Record<string, unknown> = { updated_at: mysqlTimestamp() };
      const previous = parsed.data.name !== undefined
        ? await app.db.selectFrom('categories').select('name').where('id', '=', id).executeTakeFirst()
        : undefined;
      if (parsed.data.name !== undefined) updates.name = parsed.data.name;
      if (parsed.data.auto_assign_group_id !== undefined) updates.auto_assign_group_id = parsed.data.auto_assign_group_id;
      if (parsed.data.custom_fields !== undefined) updates.custom_fields_json = JSON.stringify(parsed.data.custom_fields);
      if (parsed.data.show_in_portal !== undefined) updates.show_in_portal = parsed.data.show_in_portal;
      if (parsed.data.locked !== undefined) updates.locked = parsed.data.locked;
      if (parsed.data.archived !== undefined) updates.archived = parsed.data.archived;

      await app.db.updateTable('categories').set(updates).where('id', '=', id).execute();
      if (previous && parsed.data.name !== undefined && previous.name !== parsed.data.name) {
        await app.db.updateTable('kb_articles').set({ category: parsed.data.name }).where('category', '=', previous.name).execute();
      }
      await app.db.insertInto('global_audit_log').values({
        id: randomUUID(), actor_user_id: session.uid, actor_username: session.username,
        action: 'category.updated', target_type: 'category', target_id: id,
        detail_json: JSON.stringify({ name: parsed.data.name, archived: parsed.data.archived })
      }).execute();
      return reply.send({ success: true });
    } catch (e: any) {
      return routeError(app, reply, e);
    }
  });
}
