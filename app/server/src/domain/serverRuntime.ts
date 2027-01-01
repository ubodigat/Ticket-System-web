/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Laufende Servereinstellungen (Adresse & HTTPS, Virenscanner): laden, anwenden, Zustand melden.
//
// Die Einstellungen gehoeren zum Server, nicht zu den Daten: sie liegen im Datenverzeichnis des
// Containers (DATA_DIR) und werden von einer eingespielten Datensicherung nie ueberschrieben.
// Geaendert wird ohne Neustart: Der eingebaute Webserver uebernimmt eine neue Konfiguration nur, wenn
// sie gueltig ist, und bedient bestehende Verbindungen weiter. Lehnt er sie ab, bleibt alles beim Alten.
import { X509Certificate } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { connect as netConnect } from 'node:net';
import { resolve4 } from 'node:dns/promises';
import { availableMemoryMb } from './serverMemory.js';
import { join } from 'node:path';
import type { Env } from '../config/env.js';
import type { KeyProvider } from '../crypto/keyProvider.js';
import { DNS_TOKEN_FILE, checkDnsToken, isDnsToken, openDnsToken, sealDnsToken } from './dnsToken.js';
import {
  DEFAULT_WEB_CONFIG, buildCaddyfile, gatewayOf, isAcme, isHostName, isIpv4, localAddresses, normalizeCustomCertificate, publicUrl, webConfigSchema,
  type ServerFacts, type WebConfig, type WebServerPaths
} from './serverConfig.js';
import { caCovers, certificateUsable, createLocalCa, issueLocalCertificate, parseLocalCa } from './localCertificates.js';
import { servesCertificate, storedCertificate, trustedCertificate, type CertificateInfo } from './webProbe.js';

// Der Scanner haelt seine Signaturen im Arbeitsspeicher. Reicht er nicht, wuerde das Betriebssystem
// beliebige Prozesse beenden -- dann waere das ganze Ticketsystem weg. Deshalb vorher pruefen.
export const ANTIVIRUS_MIN_FREE_MB = 2048;

export type AntivirusState = 'off' | 'preparing' | 'ready' | 'failed';
export interface SupervisorLink {
  send(message: { type: 'antivirus'; enabled: boolean }): void;
  onMessage(listener: (message: unknown) => void): void;
}

interface StoredState { web: WebConfig; antivirus: { enabled: boolean; activated: boolean } }

export interface RuntimeOptions {
  env: Env;
  // Fuer das Cloudflare-Token der DNS-Bestaetigung; ohne ihn gibt es diese Auswahl nicht.
  keyProvider?: KeyProvider | undefined;
  link?: SupervisorLink | undefined;
  log?: { warn(data: unknown, message: string): void; error(data: unknown, message: string): void };
  // Nur fuer Tests.
  loadConfig?: (caddyfile: string) => Promise<void>;
  fetcher?: typeof fetch;
  servesCertificate?: typeof servesCertificate;
  pollMs?: number;
}

export const LOCAL_CA_FILE = 'local-ca.json';
const RENEW_CHECK_MS = 12 * 60 * 60 * 1000;

function failure(statusCode: number, message: string): { statusCode: number; message: string } { return { statusCode, message }; }

export function createServerRuntime(options: RuntimeOptions) {
  const { env, link, log, keyProvider } = options;
  const managed = !!env.DATA_DIR && (!!env.CADDY_ADMIN_SOCKET || !!options.loadConfig);
  const dir = env.DATA_DIR ?? '';
  const stateFile = join(dir, 'server.json');
  const paths: WebServerPaths = {
    adminListen: `unix/${env.CADDY_ADMIN_SOCKET ?? ''}|0660`, appUpstream: `unix/${env.LISTEN_SOCKET ?? ''}`,
    storage: env.CADDY_STORAGE_DIR ?? '/data/caddy', certFile: join(dir, 'cert.pem'), keyFile: join(dir, 'key.pem'),
    localCertFile: join(dir, 'local-cert.pem'), localKeyFile: join(dir, 'local-key.pem'),
    dnsTokenFile: env.DNS_TOKEN_FILE ?? '', port: 8443
  };
  const sealedTokenFile = join(dir, DNS_TOKEN_FILE);
  const caFile = join(dir, LOCAL_CA_FILE);
  const facts: ServerFacts = {
    addresses: (env.SERVER_ADDRESSES ?? '').split(',').map(value => value.trim()).filter(isIpv4).slice(0, 8),
    httpsPort: env.HTTPS_PORT, localGateway: gatewayOf(env.EDGE_SUBNET ?? '')
  };
  let state: StoredState = { web: DEFAULT_WEB_CONFIG, antivirus: { enabled: false, activated: false } };
  let webError: string | null = null;
  let scanner: AntivirusState = 'off';
  let busy = false;

  const exposeUrl = () => {
    // Links in E-Mails, OAuth-Rueckgabe und Passkeys beziehen sich immer auf die eingestellte Adresse.
    if (!managed) return;
    env.PUBLIC_BASE_URL = publicUrl(state.web, facts);
    env.WEBAUTHN_ORIGIN = env.PUBLIC_BASE_URL;
  };

  async function writeAtomic(path: string, content: string, mode: number) {
    const temp = `${path}.new`;
    await rm(temp, { force: true });
    await writeFile(temp, content, { mode });
    await chmod(temp, mode);
    await rename(temp, path);
  }
  const persist = () => writeAtomic(stateFile, JSON.stringify(state, null, 2) + '\n', 0o600);

  async function readState(): Promise<void> {
    let raw: string;
    try { raw = await readFile(stateFile, 'utf8'); } catch { return; }
    try {
      const stored = JSON.parse(raw) as Partial<StoredState>;
      const web = webConfigSchema.safeParse(stored.web);
      state = { web: web.success ? web.data : DEFAULT_WEB_CONFIG,
        antivirus: { enabled: stored.antivirus?.enabled === true, activated: stored.antivirus?.enabled === true && stored.antivirus?.activated === true } };
    } catch { log?.error({}, 'Servereinstellungen sind unlesbar -- es gelten die Standardwerte'); }
  }

  // Anfrage an die Verwaltungsschnittstelle des Webservers (nur Unix-Socket, nie ueber das Netz).
  function caddy(method: string, path: string, body?: string, type = 'text/caddyfile'): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath: env.CADDY_ADMIN_SOCKET, method, path, timeout: 30_000,
        // must-revalidate: auch bei gleicher Konfiguration neu laden -- sonst bliebe ein ausgetauschtes Zertifikat unbemerkt.
        headers: body === undefined ? {} : { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'must-revalidate' } }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { if (text.length < 65536) text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('caddy_timeout')));
      req.on('error', reject);
      req.end(body);
    });
  }
  const loadConfig = options.loadConfig ?? (async (caddyfile: string) => {
    const result = await caddy('POST', '/load', caddyfile);
    if (result.status !== 200) {
      log?.error({ detail: result.text.slice(0, 500) }, 'Webserver hat die Konfiguration abgelehnt');
      throw failure(422, 'web_config_rejected');
    }
  });

  const readText = (path: string) => readFile(path, 'utf8').catch(() => null);
  const readCa = async () => parseLocalCa(await readText(caFile) ?? '');
  // Zertifikat fuer die eingestellte Adresse. Let's Encrypt: Caddy holt es selbst, deshalb zaehlt, was er
  // ausliefert (erst wenn es gueltig ist); die anderen Zertifikate hat die App selbst hinterlegt.
  async function currentCertificate(): Promise<CertificateInfo | null> {
    if (!isAcme(state.web.certificate)) return storedCertificate(await readText(state.web.certificate === 'custom' ? paths.certFile : paths.localCertFile));
    return options.loadConfig || !state.web.address ? null : trustedCertificate(state.web.address, paths.port);
  }
  // Was beim Browser wirklich ankommt, nicht was gespeichert ist. Ueber eine IP-Adresse laesst sich das im
  // Container nicht pruefen (null): Dort antwortet der Webserver je nach Netzwerkadresse verschieden.
  const delivers = options.servesCertificate ?? (options.loadConfig ? null : servesCertificate);
  async function delivery(config: WebConfig): Promise<{ active: boolean; trusted: boolean } | null> {
    if (!delivers || config.certificate !== 'custom' || !config.address || !isHostName(config.address)) return null;
    const pem = await readText(paths.certFile);
    const [active, trusted] = await Promise.all([pem !== null && delivers(pem, config.address, paths.port), options.loadConfig ? null : trustedCertificate(config.address, paths.port)]);
    return { active, trusted: trusted !== null };
  }
  // Nach dem Hochladen: Der Webserver uebernimmt neue Einstellungen fuer neue Verbindungen sofort; ein paar
  // Versuche fangen eine kurze Verzoegerung ab. Kommt das Zertifikat nicht an, gilt die Aenderung als gescheitert.
  async function requireDelivery(config: WebConfig): Promise<void> {
    if (!delivers || config.certificate !== 'custom' || !config.address || !isHostName(config.address)) return;
    const pem = await readText(paths.certFile) ?? '';
    for (let attempt = 1; attempt <= 10; attempt++) {
      if (await delivers(pem, config.address, paths.port)) return;
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 300));
    }
    log?.error({ address: config.address }, 'Das hochgeladene Zertifikat wird nicht ausgeliefert');
    throw failure(422, 'certificate_not_served');
  }
  async function internalCa(): Promise<{ pem: string; fingerprint: string } | null> {
    const ca = managed ? await readCa() : null;
    return ca && { pem: ca.root, fingerprint: new X509Certificate(ca.root).fingerprint256 };
  }

  // Selbst signiertes Zertifikat fuer diese Einstellung bereitstellen. newCa: Die Adressen waren nicht
  // abgedeckt, das Stammzertifikat auf den Arbeitsplaetzen muss ausgetauscht werden.
  async function prepareLocalCertificate(config: WebConfig): Promise<{ changed: boolean; newCa: boolean }> {
    const addresses = localAddresses(config, facts);
    const before = await readCa();
    const ca = before && caCovers(before, addresses) ? before : createLocalCa(addresses);
    const current = { certificate: await readText(paths.localCertFile) ?? '', privateKey: await readText(paths.localKeyFile) ?? '' };
    if (ca === before && certificateUsable(ca, current, addresses)) return { changed: false, newCa: false };
    const next = issueLocalCertificate(ca, addresses);
    if (ca !== before) await writeAtomic(caFile, JSON.stringify(ca, null, 2) + '\n', 0o600);
    await writeAtomic(paths.localCertFile, next.certificate, 0o640);
    await writeAtomic(paths.localKeyFile, next.privateKey, 0o640);
    if (before && ca !== before) log?.warn({ addresses }, 'Neues Stammzertifikat erzeugt: Das bisherige gilt nicht fuer die neue Adresse. Auf den Arbeitsplaetzen austauschen.');
    return { changed: true, newCa: before !== null && ca !== before };
  }
  const readToken = async () => (keyProvider ? openDnsToken(keyProvider, await readText(sealedTokenFile)) : null);
  // Token fuer den Webserver bereitlegen, bevor er die Konfiguration liest. Wird es nicht gebraucht, bleibt nirgends eins liegen.
  async function exposeToken(config: WebConfig): Promise<void> {
    if (config.certificate !== 'letsencrypt_dns') { if (paths.dnsTokenFile) await rm(paths.dnsTokenFile, { force: true }); return; }
    const token = await readToken();
    if (!token || !paths.dnsTokenFile) throw failure(422, 'web_config_rejected');
    await writeAtomic(paths.dnsTokenFile, token, 0o640);
  }
  async function apply(config: WebConfig): Promise<{ newCa: boolean }> {
    await exposeToken(config);
    const result = await prepareLocalCertificate(config);
    await loadConfig(buildCaddyfile(config, facts, paths));
    return result;
  }
  // Ablauf verhindern, ohne dass jemand daran denken muss.
  async function renewLocalCertificate(): Promise<void> {
    if (busy) return;
    busy = true;
    try { if ((await prepareLocalCertificate(state.web)).changed) await loadConfig(buildCaddyfile(state.web, facts, paths)); } finally { busy = false; }
  }

  // --- Virenscanner -----------------------------------------------------------------------------
  function pingScanner(): Promise<boolean> {
    return new Promise(resolve => {
      if (!env.CLAMAV_SOCKET_PATH) { resolve(false); return; }
      const socket = netConnect(env.CLAMAV_SOCKET_PATH);
      let answer = '';
      const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
      socket.setTimeout(3000, () => done(false));
      socket.on('connect', () => socket.write('zPING\0'));
      socket.on('data', chunk => { answer += chunk.toString('latin1'); if (answer.includes('PONG')) done(true); });
      socket.on('error', () => done(false));
      socket.on('close', () => done(answer.includes('PONG')));
    });
  }
  const exposeScanner = () => {
    // Ab dem ersten erfolgreichen Start ist der Scan verbindlich: faellt der Scanner danach aus, werden
    // Uploads abgelehnt statt ungeprueft angenommen (domain/antivirus.ts).
    if (managed) env.CLAMAV_SOCKET = state.antivirus.enabled && state.antivirus.activated ? env.CLAMAV_SOCKET_PATH : undefined;
  };
  async function checkScanner(): Promise<void> {
    if (!state.antivirus.enabled) { scanner = 'off'; return; }
    if (await pingScanner()) {
      scanner = 'ready';
      if (!state.antivirus.activated) { state.antivirus.activated = true; await persist(); exposeScanner(); }
    } else if (scanner === 'ready' || scanner === 'off') scanner = 'preparing';
  }
  link?.onMessage(message => {
    const value = message as { type?: unknown; state?: unknown; message?: unknown } | null;
    if (value?.type === 'antivirus' && value.state === 'failed' && state.antivirus.enabled) scanner = 'failed';
    if (value?.type === 'antivirus' && value.state === 'starting' && state.antivirus.enabled) scanner = 'preparing';
    if (value?.type === 'web_error' && typeof value.message === 'string') webError = value.message.slice(0, 300);
  });

  let timer: NodeJS.Timeout | undefined;
  let renewTimer: NodeJS.Timeout | undefined;
  return {
    managed,
    webProxy: () => state.web.proxy ?? null,
    publicUrl: () => (managed ? publicUrl(state.web, facts) : env.PUBLIC_BASE_URL ?? null),

    // Beim Start: gespeicherte Einstellungen anwenden. Werden sie abgelehnt, startet der Server mit den
    // Standardwerten (IP-Adresse, selbst signiert), damit er erreichbar bleibt.
    async start(): Promise<void> {
      if (!managed) return;
      await mkdir(dir, { recursive: true });
      await readState();
      for (let attempt = 1; ; attempt++) {
        try { await apply(state.web); break; } catch (error) {
          if ((error as { message?: string }).message === 'web_config_rejected') {
            webError = 'web_config_rejected';
            await apply(DEFAULT_WEB_CONFIG);
            break;
          }
          if (attempt >= 60) throw error;
          await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 500));
        }
      }
      // Nach einem Zuruecksetzen (cli/server.ts reset) wird das Token nicht mehr gebraucht.
      if (state.web.certificate !== 'letsencrypt_dns') await rm(sealedTokenFile, { force: true });
      exposeUrl();
      exposeScanner();
      if (state.antivirus.enabled) link?.send({ type: 'antivirus', enabled: true });
      await checkScanner();
      timer = setInterval(() => void checkScanner().catch(() => undefined), options.pollMs ?? 5000);
      timer.unref();
      renewTimer = setInterval(() => void renewLocalCertificate().catch(err => log?.error({ err }, 'Selbst signiertes Zertifikat konnte nicht erneuert werden')), RENEW_CHECK_MS);
      renewTimer.unref();
    },
    stop(): void { clearInterval(timer); clearInterval(renewTimer); },
    renewLocalCertificate,

    async status() {
      const ca = await internalCa();
      const address = state.web.address ?? null;
      const [served, delivered, dns] = await Promise.all([managed ? currentCertificate() : null, managed ? delivery(state.web) : null, managed && !options.loadConfig && address && isHostName(address)
        ? Promise.race([resolve4(address).catch(() => [] as string[]), new Promise<string[]>(resolve => setTimeout(() => resolve([]), 3000).unref())]) : null]);
      return {
        available: managed,
        web: { address, certificate: state.web.certificate, email: state.web.email ?? null, proxy: state.web.proxy ?? null, pqOnly: state.web.pqOnly === true,
          url: managed ? publicUrl(state.web, facts) : env.PUBLIC_BASE_URL ?? null, httpsPort: facts.httpsPort, serverAddresses: facts.addresses,
          served, delivery: delivered, dns: dns?.slice(0, 8) ?? null, error: served && isAcme(state.web.certificate) ? null : webError,
          // Nur ob eins gespeichert ist -- das Token selbst verlaesst den Server nie wieder.
          dnsToken: state.web.certificate === 'letsencrypt_dns' && await readText(sealedTokenFile) !== null,
          caFingerprint: ca?.fingerprint ?? null },
        antivirus: { enabled: state.antivirus.enabled, state: scanner, requiredMb: ANTIVIRUS_MIN_FREE_MB, freeMb: await availableMemoryMb() }
      };
    },
    ca: internalCa,

    async setWeb(input: { config: WebConfig; certificatePem?: string | undefined; privateKeyPem?: string | undefined; dnsToken?: string | undefined }): Promise<{ url: string; newCa: boolean }> {
      if (!managed) throw failure(503, 'server_settings_unavailable');
      if (busy) throw failure(409, 'web_change_in_progress');
      busy = true;
      try {
        const config = input.config;
        if (config.certificate === 'letsencrypt' && facts.httpsPort !== 443 && !config.proxy) throw failure(400, 'acme_needs_443');
        const previous = { state: structuredClone(state), cert: await readText(paths.certFile), key: await readText(paths.keyFile), token: await readText(sealedTokenFile) };
        const localFiles = [[caFile, 0o600], [paths.localCertFile, 0o640], [paths.localKeyFile, 0o640]] as const;
        const previousLocal = await Promise.all(localFiles.map(async ([file, mode]) => ({ file, mode, content: await readText(file) })));
        if (config.certificate === 'custom') {
          // Ohne neue Dateien muss das vorhandene Zertifikat zur (ggf. neuen) Adresse passen.
          const checked = normalizeCustomCertificate(input.certificatePem || previous.cert || '', input.privateKeyPem || (input.certificatePem ? '' : previous.key) || '', config.address ?? '');
          if ('error' in checked) throw failure(400, checked.error);
          await writeAtomic(paths.certFile, checked.certificate, 0o640);
          await writeAtomic(paths.keyFile, checked.privateKey, 0o640);
        }
        if (config.certificate === 'letsencrypt_dns') {
          if (!keyProvider || !paths.dnsTokenFile) throw failure(503, 'server_settings_unavailable');
          const entered = input.dnsToken?.trim();
          if (entered && !isDnsToken(entered)) throw failure(400, 'dns_token_invalid');
          const token = entered || await readToken();
          if (!token) throw failure(400, 'dns_token_required');
          if (entered || config.address !== state.web.address) await checkDnsToken(token, config.address ?? '', options.fetcher);
          if (entered) await writeAtomic(sealedTokenFile, await sealDnsToken(keyProvider, token), 0o600);
        }
        const restoreFiles = async () => {
          for (const { file, content, mode } of [{ file: paths.certFile, content: previous.cert, mode: 0o640 }, { file: paths.keyFile, content: previous.key, mode: 0o640 },
            { file: sealedTokenFile, content: previous.token, mode: 0o600 }, ...previousLocal]) {
            if (content === null) await rm(file, { force: true }); else await writeAtomic(file, content, mode);
          }
        };
        webError = null;
        let newCa = false;
        try {
          ({ newCa } = await apply(config));
          await requireDelivery(config);
          state = { ...state, web: config };
          await persist();
        } catch (error) {
          state = previous.state;
          await restoreFiles();
          await exposeToken(state.web).then(() => loadConfig(buildCaddyfile(state.web, facts, paths))).catch(err => log?.error({ err }, 'Vorherige Webkonfiguration liess sich nicht wiederherstellen'));
          throw (error as { statusCode?: number }).statusCode ? error : failure(503, 'web_server_unreachable');
        }
        // Ein nicht mehr benutzter privater Schluessel oder ein Token bleibt nicht liegen.
        if (config.certificate !== 'custom') { await rm(paths.certFile, { force: true }); await rm(paths.keyFile, { force: true }); }
        if (config.certificate !== 'letsencrypt_dns') await rm(sealedTokenFile, { force: true });
        exposeUrl();
        return { url: publicUrl(state.web, facts), newCa };
      } finally { busy = false; }
    },

    // Zertifikat vom Server selbst uebernehmen (domain/serverControl.ts), mit denselben Pruefungen und demselben
    // Zurueckstellen wie beim Hochladen. Ohne Adresse ist es eine Erneuerung: Sie tauscht nur das Zertifikat aus,
    // das gerade benutzt wird, und macht nie eine in der Oberflaeche getroffene Auswahl rueckgaengig.
    async importCertificate(input: { address?: string | undefined; certificatePem: string; privateKeyPem: string }): Promise<{ url: string; newCa: boolean } | { skipped: 'not_in_use' | 'other_certificate' }> {
      if (!managed) throw failure(503, 'server_settings_unavailable');
      const renewal = input.address === undefined;
      if (renewal && state.web.certificate !== 'custom') return { skipped: 'not_in_use' };
      const config = webConfigSchema.safeParse({ certificate: 'custom', address: input.address ?? state.web.address, proxy: state.web.proxy, pqOnly: state.web.pqOnly });
      if (!config.success) throw failure(400, 'invalid_address');
      try { return await this.setWeb({ config: config.data, certificatePem: input.certificatePem || '-', privateKeyPem: input.privateKeyPem || '-' }); } catch (error) {
        if (renewal && (error as { message?: string }).message === 'certificate_host_mismatch') return { skipped: 'other_certificate' };
        throw error;
      }
    },

    // Fuer die Ersteinrichtung: laesst sich der Virenscanner hier einschalten?
    async antivirusPossible(): Promise<'yes' | 'no_memory' | 'unavailable'> {
      if (!managed || !link) return 'unavailable';
      const free = await availableMemoryMb();
      return free !== null && free < ANTIVIRUS_MIN_FREE_MB ? 'no_memory' : 'yes';
    },

    async setAntivirus(enabled: boolean): Promise<void> {
      if (!managed || !link) throw failure(503, 'server_settings_unavailable');
      if (enabled === state.antivirus.enabled) return;
      if (enabled) {
        if (await this.antivirusPossible() === 'no_memory') throw failure(409, 'antivirus_not_enough_memory');
      }
      state = { ...state, antivirus: { enabled, activated: false } };
      await persist();
      exposeScanner();
      scanner = enabled ? 'preparing' : 'off';
      link.send({ type: 'antivirus', enabled });
    }
  };
}

export type ServerRuntime = ReturnType<typeof createServerRuntime>;
