/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { createRateLimitStore } from './rateLimitStore.js';
import { applyDefaultRateLimit, limitBeforeRouteChecks, clientKey, type BucketLimit } from './rateLimits.js';
import { addResponseHeaders, csrfTokenFor, csrfTokenValid, foreignOrigin, invalidRouteParam, MUTATING_METHODS } from './requestGuards.js';
import type { Kysely } from 'kysely';
import type { Env } from '../config/env.js';
import type { Database } from '../db/types.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerAppInfoRoutes } from './routes/appInfo.js';
import { registerIdempotency } from './idempotency.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerAuthRoutes } from './routes/auth.js';
import { csrfCookieName, csrfCookieOptions, sessionCookieName } from './cookies.js';
import { registerTicketsV2Routes } from './routes/tickets.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerRetentionRoutes } from './routes/retention.js';
import { registerUsersV2Routes } from './routes/users.js';
import { registerExtrasV2Routes } from './routes/extras.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerKnowledgeRoutes } from './routes/knowledge.js';
import { registerRecurringRoutes } from './routes/recurring.js';
import { registerMfaRoutes } from './routes/mfa.js';
import { registerUpdateRoutes } from './routes/update.js';
import { registerAuditForwardRoutes } from './routes/auditForward.js';
import { registerFloorPlanRoutes } from './routes/floorPlans.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerMonitoringRoutes } from './routes/monitoring.js';
import { registerBackupTargetRoutes } from './routes/backupTarget.js';
import { registerServerRoutes } from './routes/server.js';
import { createServerRuntime, type ServerRuntime } from '../domain/serverRuntime.js';
import { registerTodoRoutes } from './routes/todos.js';
import { registerLocationRoutes } from './routes/locations.js';
import { registerDeviceRoutes } from './routes/assets/devices.js';
import { registerDeviceExtraRoutes } from './routes/assets/deviceExtras.js';
import { registerAssetAdminRoutes } from './routes/assets/admin.js';
import { registerLabelRoutes } from './routes/assets/labels.js';
import { registerPrinterRoutes } from './routes/assets/printers.js';
import { registerAssetIconRoutes } from './routes/assets/icons.js';
import { registerAuditRoutes } from './routes/assets/audits.js';
import { registerMaintenanceRoutes } from './routes/assets/maintenance.js';
import { registerContractRoutes } from './routes/assets/contracts.js';
import { registerFeedbackRoutes } from './routes/feedback.js';
import { registerAnnouncementRoutes } from './routes/announcements.js';
import { registerSecretRoutes } from './routes/secrets.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { registerPreferenceRoutes } from './routes/preferences.js';
import { registerWorkTimerRoutes } from './routes/workTimers.js';
import { registerStaticAssetRoutes } from './routes/staticAssets.js';
import { registerSystemInfoRoutes } from './routes/systemInfo.js';
import { registerBackupRoutes } from './routes/backup.js';
import { registerPrivacyRoutes } from './routes/privacy.js';
import { registerMobileRoutes } from './routes/mobile.js';
import { loadSecurityPolicy } from '../domain/securityPolicy.js';
import { isAccountExpired } from '../domain/accountValidity.js';
import { recordActivity } from '../domain/activityLog.js';
import { ticketRouteGuard } from '../domain/ticketAccess.js';
import { safeRequestLog, safeErrorLog } from './logPrivacy.js';

function timestampMillis(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value) ? value.replace(' ', 'T') : value;
  const millis = new Date(normalized).getTime();
  return Number.isFinite(millis) ? millis : 0;
}

// Strikte CSP, keine CDN-Hosts, kein 'unsafe-inline'/'unsafe-eval' (verbindlich, siehe
// Anforderungsliste "Fehlende Content Security Policy"/"XSS"/"DOM-Based XSS"). Die alte,
// inline-onclick-basierte Oberfläche wird NICHT mehr ausgeliefert -- genau deshalb kann diese
// CSP wieder streng sein, statt für sie aufgeweicht zu werden.
const CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'"],
  imgSrc: ["'self'", 'data:', 'blob:'],
  fontSrc: ["'self'"],
  connectSrc: ["'self'"],
  frameSrc: ["'self'"],
  workerSrc: ["'self'"],
  manifestSrc: ["'self'"],
  mediaSrc: ["'none'"],
  scriptSrcAttr: ["'none'"],
  frameAncestors: ["'none'"],
  baseUri: ["'none'"],
  formAction: ["'self'"],
  objectSrc: ["'none'"]
};

export interface AppDeps {
  env: Env;
  db: Kysely<Database>;
  keyProvider: KeyProvider;
  // Zaehler-Speicher fuer Rate-Limits; Standard: enge Routen-Limits in der Datenbank (rateLimitStore.ts).
  // Tests mit Datenbank-Attrappe nutzen ohne Angabe den Speicher-Store des Plugins.
  rateLimitStore?: unknown;
  // Laufende Servereinstellungen (Adresse, Zertifikat, Virenscanner); ohne Angabe nicht verwaltet.
  server?: ServerRuntime;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const server = deps.server ?? createServerRuntime({ env: deps.env, keyProvider: deps.keyProvider });
  const app = Fastify({
    // Security-Audit N2: 20MB galt bisher global, auch für unauthentifizierte Endpunkte
    // (Login, Setup) -- ein beliebiger Absender konnte so jede Anfrage mit bis zu 20MB Body
    // aufblähen, bevor überhaupt Auth/Validierung greift. 2MB deckt alle normalen JSON-Bodies
    // mit Marge ab; die einzelnen Upload-Routen (Anhänge, CSV-Import) setzen ihr eigenes,
    // höheres bodyLimit in der Route-Config.
    bodyLimit: 2 * 1024 * 1024,
    logger: {
      level: deps.env.NODE_ENV === 'production' ? 'info' : 'debug',
      redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]', 'username', 'userId', 'uid'],
      serializers: { req: safeRequestLog, err: safeErrorLog }
    },
    // Security-Audit R-1 (Regression, vorher N1): "true" vertraut der GESAMTEN
    // X-Forwarded-For-Kette unbedingt -- req.ip könnte dadurch auf eine vom Client
    // vorgetäuschte Adresse zeigen und IP-basiertes Rate-Limiting/Logging umgehbar machen.
    // EINE ZAHL hier waere falsch: Fastify 5.12.5 behandelt eine Hop-Zahl absichtlich als
    // "keinem Proxy vertrauen" (fail-closed), wodurch req.ip auf die Caddy-IP fuer JEDE Anfrage
    // zeigen wuerde und sich z.B. alle Nutzer ein einziges Login-Rate-Limit teilen. Eine
    // CIDR-Angabe (das Docker-Netz, in dem Caddy laeuft) prueft dagegen korrekt nur die Adresse
    // des direkten Gegenuebers; Caddy selbst ueberschreibt X-Forwarded-For bereits, Clients
    // koennen den Wert also nicht faelschen.
    // Im Container lauscht die App nur auf einem Unix-Socket, den ausschliesslich der eingebaute
    // Webserver oeffnen darf -- dort steht immer genau die von ihm gepruefte Client-Adresse.
    trustProxy: deps.env.LISTEN_SOCKET ? true : deps.env.TRUSTED_PROXY_CIDR ?? false
  });

  app.decorate('db', deps.db);
  app.decorateRequest('ticketSession', null);
  app.decorateRequest('auditDetail', null);
  app.decorateRequest('csrfToken', null);

  // Nur JSON (und in einzelnen Routen Binaerdaten): Fastify nimmt sonst auch text/plain an -- den einzigen Inhaltstyp
  // mit frei waehlbarem Text, den eine fremde Seite ohne Rueckfrage des Browsers abschicken kann.
  app.removeContentTypeParser('text/plain');

  // Routen ohne eigenes try/catch (z.B. mfa-verify, account-requests) landeten bisher im
  // Fastify-Standardhandler, der bei 500ern die rohe Fehlermeldung (MariaDB-Texte mit Tabellen-/
  // Spaltennamen) an den Client zurueckgibt. 4xx (Validierung, Rate-Limit, Body zu gross) bleiben
  // unveraendert.
  app.setErrorHandler((err, req, reply) => {
    const code = (err as { statusCode?: unknown } | null)?.statusCode;
    const status = typeof code === 'number' && code >= 400 && code < 500 ? code : 500;
    if (status === 500) {
      req.log.error({ err }, 'Unbehandelter Fehler');
      return reply.code(500).send({ error: 'internal_error' });
    }
    return reply.code(status).send(err);
  });

  await app.register(helmet, {
    contentSecurityPolicy: { directives: CSP_DIRECTIVES },
    crossOriginEmbedderPolicy: true,
    hsts: { maxAge: 31536000, includeSubDomains: true, preload: false }
  });

  await app.register(cookie, {
    secret: deps.env.COOKIE_SECRET
  });

  // Vor allem anderen: Header fuer jede Antwort, keine Anfragen fremder Webseiten, keine ungueltigen Kennungen.
  app.addHook('onSend', async (req, reply, payload) => { addResponseHeaders(req, reply); return payload; });
  app.addHook('onRequest', async (req, reply) => {
    if (foreignOrigin(req)) {
      req.log.warn({ event: 'request.foreign_origin', method: req.method, url: req.routeOptions.url }, 'Anfrage einer fremden Webseite abgewiesen');
      return reply.code(403).send({ error: 'foreign_origin' });
    }
    if (invalidRouteParam(req.params)) return reply.code(404).send({ error: 'not_found' });
  });

  // Rollen/Sperr-/Archiv-Status standen bisher nur im signierten Cookie (bis zu 8h gueltig) und
  // wurden nie erneut gegen die Datenbank geprueft -- eine Rollenaenderung, Sperrung oder
  // Archivierung griff dadurch erst nach Ablauf/Neu-Login, nicht sofort. Dieser Hook laedt den
  // aktuellen Stand bei jeder authentifizierten Anfrage einmal nach; requireSession/-Admin/
  // -Superadmin (session.ts) lesen nur noch das bereits gepruefte Ergebnis.
  // Muss NACH app.register(cookie, ...) eingehaengt werden -- sonst existieren req.cookies/
  // req.unsignCookie (vom cookie-Plugin bereitgestellt) bei Ausfuehrung noch nicht und jede
  // einzelne Anfrage (auch /health) wirft sofort einen ungefangenen Fehler.
  app.addHook('onRequest', async (req, reply) => {
    const raw = req.cookies?.[sessionCookieName(req)];
    if (!raw) { req.ticketSession = null; return; }
    const unsigned = req.unsignCookie(raw);
    if (!unsigned.valid || !unsigned.value) { req.ticketSession = null; return; }
    let parsed: { sid?: unknown; uid?: unknown; iat?: unknown };
    try { parsed = JSON.parse(Buffer.from(unsigned.value, 'base64url').toString('utf8')) as typeof parsed; }
    catch { req.ticketSession = null; return; }
    try {
      if (typeof parsed.sid !== 'string' || typeof parsed.uid !== 'string' || typeof parsed.iat !== 'number') {
        req.ticketSession = null;
        return;
      }
      const policy = await loadSecurityPolicy(deps.db);
      if (Date.now() - parsed.iat > policy.sessionTimeoutMinutes * 60 * 1000) {
        req.ticketSession = null;
        return;
      }
      const dbSession = await deps.db.selectFrom('sessions')
        .select(['revoked_at', 'expires_at', 'last_seen_at', 'user_agent', 'mobile_device_id'])
        .where('id', '=', parsed.sid)
        .where('user_id', '=', parsed.uid)
        .executeTakeFirst();
      if (!dbSession || dbSession.revoked_at || timestampMillis(dbSession.expires_at) <= Date.now()) {
        req.ticketSession = null;
        return;
      }
      // Idle-Timeout (Security-Audit): unabhaengig von der absoluten Sitzungsdauer oben --
      // eine Sitzung ohne jede Aktivitaet seit mehr als idleTimeoutMinutes wird endgueltig
      // widerrufen (nicht nur fuer diese eine Anfrage verworfen), damit ein gestohlenes, lange
      // ungenutztes Cookie nicht beliebig spaeter doch noch funktioniert.
      const lastSeen = timestampMillis(dbSession.last_seen_at);
      if (lastSeen > 0 && Date.now() - lastSeen > policy.idleTimeoutMinutes * 60 * 1000) {
        await deps.db.updateTable('sessions').set({ revoked_at: new Date() }).where('id', '=', parsed.sid).execute();
        req.ticketSession = null;
        return;
      }
      // Nur alle ~60s tatsaechlich schreiben (nicht bei jeder einzelnen Anfrage) -- reduziert
      // Schreiblast bei sehr aktiven Sitzungen (z.B. Polling), ohne die Idle-Erkennung oben
      // nennenswert zu verzoegern.
      if (Date.now() - lastSeen > 60 * 1000) {
        await deps.db.updateTable('sessions').set({ last_seen_at: new Date() }).where('id', '=', parsed.sid).execute();
      }
      const row = await deps.db.selectFrom('users')
        .select(['username', 'role', 'account_archived', 'locked_until', 'locked_permanent', 'account_valid_until'])
        .where('id', '=', parsed.uid)
        .executeTakeFirst();
      const isLocked = !!row && (row.locked_permanent || timestampMillis(row.locked_until) > Date.now());
      if (!row || row.account_archived || isLocked || isAccountExpired(row.account_valid_until)) {
        req.ticketSession = null;
        return;
      }
      req.ticketSession = {
        uid: parsed.uid, username: row.username, role: row.role,
        client: /^ubodigat-Ticket-App\/[^\s]+ \((Android|iOS)\)$/.test(dbSession.user_agent ?? '') ? 'mobile' : 'web',
        sid: parsed.sid, mobileDeviceId: dbSession.mobile_device_id ?? null
      };
      req.csrfToken = csrfTokenFor(deps.env.COOKIE_SECRET, parsed.sid);
      // Fehlt das Token im Browser oder gehoert es zu einer anderen Sitzung, beim naechsten Lesen neu setzen.
      if (!MUTATING_METHODS.has(req.method) && req.cookies[csrfCookieName(req)] !== req.csrfToken) {
        reply.setCookie(csrfCookieName(req), req.csrfToken, csrfCookieOptions(req, policy.sessionTimeoutMinutes));
      }
    } catch (err) {
      // Datenbank nicht erreichbar (z.B. Neustart waehrend eines Updates): niemand gilt als angemeldet. Das ist
      // aber keine abgelaufene Sitzung -- 503 statt 401, sonst meldet die Oberflaeche die Person faelschlich ab.
      req.ticketSession = null;
      req.log.error({ err }, 'Sitzung konnte nicht geprueft werden');
      if (req.url.startsWith('/api/')) return reply.code(503).header('retry-after', '5').send({ error: 'temporarily_unavailable' });
    }
  });

  // CSRF-Schutz in drei unabhaengigen Schichten: SameSite=Strict-Cookies (cookies.ts), die Herkunftspruefung oben
  // (gilt auch ohne Anmeldung) und hier ein Token, das fest zur Sitzung gehoert. Jede veraendernde Anfrage einer
  // angemeldeten Person muss es als x-csrf-token-Header mitschicken; eine fremde Seite kann es nicht lesen.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.ticketSession || !MUTATING_METHODS.has(req.method)) return;
    if (!req.csrfToken || !csrfTokenValid(req, req.csrfToken, req.cookies[csrfCookieName(req)])) {
      return reply.code(403).send({ error: 'csrf_failed' });
    }
  });

  app.addHook('onRoute', applyDefaultRateLimit);
  await app.register(rateLimit, {
    global: true,
    // Die Oberfläche lädt beim Start mehrere JS-/Vendor-Assets und danach parallel Settings,
    // Benutzer, Tickets, Logs und Benachrichtigungen. 100/min war dafür zu knapp und führte
    // bei normaler Nutzung zu 429 auf /api/v2/settings, /api/v2/users usw. Kritische Routen
    // wie Setup/Login/MFA behalten eigene engere Limits in den jeweiligen Route-Configs.
    max: 1000,
    timeWindow: '1 minute',
    ...(deps.rateLimitStore || deps.env.NODE_ENV !== 'test'
      ? { store: (deps.rateLimitStore ?? createRateLimitStore(deps.db)) as never }
      : {}),
    // Security-Audit R-10 / CVE-2026-15144: Vor 11.2.0 bildete @fastify/rate-limit den Zähler
    // aus dem rohen Text von req.ip -- eine IPv6-Adresse hat beliebig viele gültige
    // Schreibweisen und ein Anschluss verfügt meist über ein ganzes /64-Netz, wodurch jede neue
    // Adresse ein frisches Kontingent bekam (Password-Spraying trotz Limit). ipv6Subnet fasst
    // IPv6-Clients ausdrücklich auf das /64-Netz zusammen, statt sich auf den (ohnehin ab
    // 11.2.0 geltenden) Default zu verlassen.
    ipv6Subnet: 64
  });
  app.addHook('onRoute', limitBeforeRouteChecks);

  // Unbekannte Adressen bekommen ein eigenes, enges Limit: Ein Scanner probiert sonst beliebig viele Pfade durch.
  app.setNotFoundHandler({ preHandler: app.rateLimit({ max: 120, timeWindow: '1 minute', keyGenerator: clientKey, bucket: 'not-found' } as BucketLimit) },
    async (_req, reply) => reply.code(404).send({ error: 'not_found' }));

  // Lueckenloses Systemprotokoll: jede veraendernde Aktion und jeder Zugriff auf besonders
  // schuetzenswerte Daten, inklusive abgelehnter Versuche. Laeuft nach dem Senden der Antwort, ein
  // Protokollfehler beeinflusst die Anfrage also nie.
  app.addHook('onResponse', async (req, reply) => {
    try { await recordActivity(deps.db, req, reply); }
    catch (err) { req.log.error({ err }, 'Aktivitaet konnte nicht protokolliert werden'); }
  });

  // Ticket-Zugriff serverseitig fuer jede Route unter /api/v2/tickets/:id, alle Rollen
  // (domain/ticketAccess.ts ticketRouteGuard).
  app.addHook('preHandler', ticketRouteGuard(deps.db));
  // Nach der Zugriffspruefung: eine wiederholte Antwort bekommt nur, wer die Route auch jetzt noch nutzen darf.
  registerIdempotency(app, { env: deps.env, keyProvider: deps.keyProvider });

  registerHealthRoutes(app);
  registerAppInfoRoutes(app, deps.env);
  registerMobileRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerSetupRoutes(app, { env: deps.env, keyProvider: deps.keyProvider, server });
  registerAuthRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });

  // V2 API - vollständig sicher, RBAC, normalisiert
  registerTicketsV2Routes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerReportRoutes(app);
  registerRetentionRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerUsersV2Routes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerExtrasV2Routes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerSettingsRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerKnowledgeRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerRecurringRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerTodoRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerLocationRoutes(app);
  registerDeviceExtraRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerDeviceRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerAssetAdminRoutes(app);
  registerLabelRoutes(app);
  registerPrinterRoutes(app);
  registerAssetIconRoutes(app);
  registerAuditRoutes(app);
  registerMaintenanceRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerContractRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerFeedbackRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerAnnouncementRoutes(app);
  registerSecretRoutes(app);
  registerFloorPlanRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerWebhookRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerMonitoringRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerUploadRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerPreferenceRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerWorkTimerRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerMfaRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerUpdateRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerBackupTargetRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerAuditForwardRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerServerRoutes(app, { env: deps.env, keyProvider: deps.keyProvider, server });
  registerSystemInfoRoutes(app, { env: deps.env, keyProvider: deps.keyProvider, server });
  registerBackupRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerPrivacyRoutes(app, { env: deps.env, keyProvider: deps.keyProvider });
  registerStaticAssetRoutes(app);

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Kysely<Database>;
  }
  interface FastifyRequest {
    ticketSession: { uid: string; username: string; role: 'user' | 'admin' | 'superadmin'; client?: 'web' | 'mobile'; sid?: string; mobileDeviceId?: string | null } | null;
    // Optionale Zusatzangaben fuer das Systemprotokoll (z.B. Ticketnummer eines neu angelegten Tickets).
    auditDetail: Record<string, unknown> | null;
    // Zur Sitzung gehoerendes CSRF-Token (requestGuards.ts), nur bei gueltiger Anmeldung.
    csrfToken: string | null;
  }
}
