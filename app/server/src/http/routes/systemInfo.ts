import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { platform, arch, release } from 'node:os';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { SCHEMA_FINGERPRINT, appliedSchemaFingerprint } from '../../db/schemaSync.js';
import { reencryptPending } from '../../crypto/rotation.js';
import { requireSuperadmin } from './session.js';
import { routeError } from './routeError.js';
import type { UsersRouteDeps } from './users.js';
import type { ServerRuntime } from '../../domain/serverRuntime.js';
import { isSmtpConfigured } from '../../mail/mailer.js';
import { isLdapEnabled } from '../../auth/ldap.js';
import { createUpdateBridge } from './update.js';

const SERVER_PACKAGES = ['fastify', 'kysely', 'mysql2', 'argon2', 'zod', 'nodemailer', 'sanitize-html', '@simplewebauthn/server', 'ldapts', 'pdfjs-dist', 'jsqr'];

// Container: /app (package.json, node_modules, public/vendor). Entwicklung: app/server, app und app/web.
const roots = () => [process.cwd(), join(process.cwd(), '..'), join(process.cwd(), '..', 'web'), join(process.cwd(), 'public')];

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}
async function packageVersion(name: string): Promise<string | null> {
  for (const root of roots()) {
    const pkg = await readJson(join(root, 'node_modules', name, 'package.json'));
    if (typeof pkg?.version === 'string') return pkg.version;
  }
  return null;
}
async function appVersion(): Promise<string | null> {
  for (const root of roots()) {
    const pkg = await readJson(join(root, 'package.json'));
    if (pkg?.name === '@ticket-system/server' && typeof pkg.version === 'string') return pkg.version;
  }
  return null;
}
// Versionen der selbst gehosteten Oberflaechen-Bibliotheken stehen gepflegt in vendor/VERSIONS.md.
async function vendorVersions(): Promise<Array<{ name: string; version: string }>> {
  for (const root of roots()) {
    try {
      const text = await readFile(join(root, 'vendor', 'VERSIONS.md'), 'utf8');
      return [...text.matchAll(/^\| `([^`]+)` \| ([^|]+?) \|/gm)]
        .map(match => ({ name: match[1]!, version: (match[2]!.match(/^[0-9][0-9A-Za-z.\-]*/)?.[0]) ?? match[2]!.trim() }));
    } catch { /* naechste Wurzel */ }
  }
  return [];
}
async function safe<T>(work: () => Promise<T>): Promise<T | null> {
  try { return await work(); } catch { return null; }
}

// Ergebnis der taeglichen Paketaktualisierung (app/scripts/refresh-packages.sh); null = auf dem Server nicht eingerichtet.
const PACKAGE_ERRORS = ['busy', 'not_running', 'code_changed', 'check_failed', 'disk_full', 'build_failed', 'backup_failed', 'restart_failed', 'rollback_failed'];
function packageState(state: Record<string, string> | null) {
  const date = (value: string | undefined) => (value && /^\d{4}-\d{2}-\d{2}T[\d:]+Z$/.test(value) ? value : null);
  if (!date(state?.checkedAt)) return null;
  const ok = state!.ok === '1';
  return { ok, checkedAt: date(state!.checkedAt), updatedAt: date(state!.updatedAt), error: ok ? null : PACKAGE_ERRORS.includes(state!.error ?? '') ? state!.error! : 'failed' };
}

// Nur Superadmins: Versions- und Infrastrukturangaben erleichtern sonst gezielte Angriffe.
export function registerSystemInfoRoutes(app: FastifyInstance, deps: UsersRouteDeps & { server: ServerRuntime }): void {
  app.get('/api/v2/system/info', async (req, reply) => {
    try {
      requireSuperadmin(req);
      const mailDeps = { db: app.db, env: deps.env, keyProvider: deps.keyProvider };
      const count = async (query: Promise<{ n: number | string | bigint } | undefined>) => Number((await query)?.n ?? 0);
      const [databaseVersion, appliedSchema, reencryptOpen, sslCipher, settings, smtp, ldap,
        usersActive, usersTotal, ticketsOpen, ticketsArchived, attachments, kbArticles, packages, vendor, version] = await Promise.all([
        safe(async () => (await sql<{ v: string }>`SELECT VERSION() AS v`.execute(app.db)).rows[0]?.v ?? null),
        safe(() => appliedSchemaFingerprint(app.db)),
        safe(() => reencryptPending(app.db)),
        safe(async () => (await sql<{ Value: string }>`SHOW SESSION STATUS LIKE 'Ssl_cipher'`.execute(app.db)).rows[0]?.Value ?? ''),
        safe(() => app.db.selectFrom('app_settings').select(['setup_completed_at']).where('id', '=', 1).executeTakeFirst()),
        safe(() => isSmtpConfigured(mailDeps)),
        safe(() => isLdapEnabled(mailDeps)),
        safe(() => count(app.db.selectFrom('users').select(eb => eb.fn.countAll<number>().as('n')).where('account_archived', '=', false).executeTakeFirst())),
        safe(() => count(app.db.selectFrom('users').select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst())),
        safe(() => count(app.db.selectFrom('tickets').select(eb => eb.fn.countAll<number>().as('n')).where('archived_at', 'is', null).executeTakeFirst())),
        safe(() => count(app.db.selectFrom('tickets').select(eb => eb.fn.countAll<number>().as('n')).where('archived_at', 'is not', null).executeTakeFirst())),
        safe(() => count(app.db.selectFrom('attachments').select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst())),
        safe(() => count(app.db.selectFrom('kb_articles').select(eb => eb.fn.countAll<number>().as('n')).executeTakeFirst())),
        Promise.all(SERVER_PACKAGES.map(async name => ({ name, version: await packageVersion(name) }))),
        vendorVersions(),
        appVersion()
      ]);
      const commit = process.env.APP_COMMIT && process.env.APP_COMMIT !== 'unknown' ? process.env.APP_COMMIT : null;
      const builtAt = process.env.APP_BUILT_AT && process.env.APP_BUILT_AT !== 'unknown' ? process.env.APP_BUILT_AT : null;
      return reply.header('cache-control', 'no-store').send({
        app: { version, commit, builtAt },
        systemPackages: packageState(await createUpdateBridge(deps.env.UPDATE_BRIDGE_DIR).read('packages.env')),
        runtime: { node: process.version, platform: `${platform()} ${arch()}`, kernel: release(),
          uptimeSeconds: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage().rss / 1048576) },
        database: { version: databaseVersion, local: !!deps.env.DB_SOCKET_PATH, tls: !!sslCipher, cipher: sslCipher || null,
          schema: { applied: appliedSchema, expected: SCHEMA_FINGERPRINT, upToDate: appliedSchema === SCHEMA_FINGERPRINT },
          reencryptPending: reencryptOpen === true },
        installation: { installationId: deps.env.INSTALLATION_ID, environment: deps.env.NODE_ENV,
          publicUrl: deps.env.PUBLIC_BASE_URL ?? null, setupCompletedAt: settings?.setup_completed_at ?? null,
          installDir: deps.env.HOST_INSTALL_DIR ?? null },
        integrations: {
          smtp: !!smtp, ldap: !!ldap, passkeys: !!deps.env.WEBAUTHN_ORIGIN, antivirus: !!deps.env.CLAMAV_SOCKET,
          officePreview: !!deps.env.OFFICE_SOCKET, updater: !!deps.env.UPDATE_BRIDGE_DIR,
          trustedProxy: deps.server.webProxy()
        },
        libraries: { server: packages, client: vendor },
        counts: { usersActive, usersTotal, ticketsOpen, ticketsArchived, attachments, kbArticles }
      });
    } catch (error) { return routeError(app, reply, error); }
  });
}
