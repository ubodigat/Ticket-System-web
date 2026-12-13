/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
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
import { connect as tlsConnect } from 'node:tls';
import { connect as netConnect } from 'node:net';
import { resolve4 } from 'node:dns/promises';
import { availableMemoryMb } from './serverMemory.js';
import { join } from 'node:path';
import type { Env } from '../config/env.js';
import {
  DEFAULT_WEB_CONFIG, buildCaddyfile, gatewayOf, isHostName, isIpv4, normalizeCustomCertificate, publicUrl, webConfigSchema,
  type ServerFacts, type WebConfig, type WebServerPaths
} from './serverConfig.js';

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
  link?: SupervisorLink | undefined;
  log?: { warn(data: unknown, message: string): void; error(data: unknown, message: string): void };
  // Nur fuer Tests.
  loadConfig?: (caddyfile: string) => Promise<void>;
  pollMs?: number;
}

function failure(statusCode: number, message: string): { statusCode: number; message: string } { return { statusCode, message }; }

export function createServerRuntime(options: RuntimeOptions) {
  const { env, link, log } = options;
  const managed = !!env.DATA_DIR && (!!env.CADDY_ADMIN_SOCKET || !!options.loadConfig);
  const dir = env.DATA_DIR ?? '';
  const stateFile = join(dir, 'server.json');
  const paths: WebServerPaths = {
    adminListen: `unix/${env.CADDY_ADMIN_SOCKET ?? ''}|0660`, appUpstream: `unix/${env.LISTEN_SOCKET ?? ''}`,
    storage: env.CADDY_STORAGE_DIR ?? '/data/caddy', certFile: join(dir, 'cert.pem'), keyFile: join(dir, 'key.pem'), port: 8443
  };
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
        headers: body === undefined ? {} : { 'content-type': type, 'content-length': Buffer.byteLength(body) } }, res => {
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

  // Zertifikat, das der Webserver fuer die eingestellte Adresse gerade wirklich ausliefert.
  function servedCertificate(name: string): Promise<{ issuer: string; validTo: string } | null> {
    return new Promise(resolve => {
      const socket = tlsConnect({ host: '127.0.0.1', port: paths.port, ...(isIpv4(name) ? {} : { servername: name }), rejectUnauthorized: false, timeout: 4000 }, () => {
        const cert = socket.getPeerCertificate();
        socket.destroy();
        const issuer = cert?.issuer as Record<string, string | string[]> | undefined;
        const label = issuer?.O ?? issuer?.CN;
        resolve(cert?.valid_to ? { issuer: String(Array.isArray(label) ? label[0] : label ?? '').slice(0, 120), validTo: new Date(cert.valid_to).toISOString() } : null);
      });
      socket.on('error', () => { socket.destroy(); resolve(null); });
      socket.on('timeout', () => { socket.destroy(); resolve(null); });
    });
  }

  async function internalCa(): Promise<{ pem: string; fingerprint: string } | null> {
    if (!managed || options.loadConfig) return null;
    try {
      const result = await caddy('GET', '/pki/ca/local');
      const pem = String((JSON.parse(result.text) as { root_certificate?: unknown }).root_certificate ?? '');
      if (result.status !== 200 || !/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/.test(pem)) return null;
      return { pem, fingerprint: new X509Certificate(pem).fingerprint256 };
    } catch { return null; }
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
        try { await loadConfig(buildCaddyfile(state.web, facts, paths)); break; } catch (error) {
          if ((error as { message?: string }).message === 'web_config_rejected') {
            webError = 'web_config_rejected';
            await loadConfig(buildCaddyfile(DEFAULT_WEB_CONFIG, facts, paths));
            break;
          }
          if (attempt >= 60) throw error;
          await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 500));
        }
      }
      exposeUrl();
      exposeScanner();
      if (state.antivirus.enabled) link?.send({ type: 'antivirus', enabled: true });
      await checkScanner();
      timer = setInterval(() => void checkScanner().catch(() => undefined), options.pollMs ?? 5000);
      timer.unref();
    },
    stop(): void { if (timer) clearInterval(timer); },

    async status() {
      const ca = await internalCa();
      const address = state.web.address ?? null;
      const name = address ?? facts.addresses[0] ?? 'localhost';
      const [served, dns] = managed && !options.loadConfig
        ? await Promise.all([servedCertificate(name), address && isHostName(address)
          ? Promise.race([resolve4(address).catch(() => [] as string[]), new Promise<string[]>(resolve => setTimeout(() => resolve([]), 3000).unref())]) : null])
        : [null, null];
      return {
        available: managed,
        web: { address, certificate: state.web.certificate, email: state.web.email ?? null, proxy: state.web.proxy ?? null,
          url: managed ? publicUrl(state.web, facts) : env.PUBLIC_BASE_URL ?? null, httpsPort: facts.httpsPort, serverAddresses: facts.addresses,
          served, dns: dns?.slice(0, 8) ?? null, error: served && state.web.certificate === 'letsencrypt' ? null : webError,
          caFingerprint: ca?.fingerprint ?? null },
        antivirus: { enabled: state.antivirus.enabled, state: scanner, requiredMb: ANTIVIRUS_MIN_FREE_MB, freeMb: await availableMemoryMb() }
      };
    },
    ca: internalCa,

    async setWeb(input: { config: WebConfig; certificatePem?: string | undefined; privateKeyPem?: string | undefined }): Promise<{ url: string }> {
      if (!managed) throw failure(503, 'server_settings_unavailable');
      if (busy) throw failure(409, 'web_change_in_progress');
      busy = true;
      try {
        const config = input.config;
        if (config.certificate === 'letsencrypt' && facts.httpsPort !== 443 && !config.proxy) throw failure(400, 'acme_needs_443');
        const previous = { state: structuredClone(state), cert: await readFile(paths.certFile, 'utf8').catch(() => null), key: await readFile(paths.keyFile, 'utf8').catch(() => null) };
        if (config.certificate === 'custom') {
          // Ohne neue Dateien muss das vorhandene Zertifikat zur (ggf. neuen) Adresse passen.
          const checked = normalizeCustomCertificate(input.certificatePem || previous.cert || '', input.privateKeyPem || (input.certificatePem ? '' : previous.key) || '', config.address ?? '');
          if ('error' in checked) throw failure(400, checked.error);
          await writeAtomic(paths.certFile, checked.certificate, 0o640);
          await writeAtomic(paths.keyFile, checked.privateKey, 0o640);
        }
        const restoreFiles = async () => {
          for (const [file, content] of [[paths.certFile, previous.cert], [paths.keyFile, previous.key]] as const) {
            if (content === null) await rm(file, { force: true }); else await writeAtomic(file, content, 0o640);
          }
        };
        webError = null;
        try {
          await loadConfig(buildCaddyfile(config, facts, paths));
          state = { ...state, web: config };
          await persist();
        } catch (error) {
          state = previous.state;
          await restoreFiles();
          await loadConfig(buildCaddyfile(state.web, facts, paths)).catch(err => log?.error({ err }, 'Vorherige Webkonfiguration liess sich nicht wiederherstellen'));
          throw (error as { statusCode?: number }).statusCode ? error : failure(503, 'web_server_unreachable');
        }
        // Ein nicht mehr benutzter privater Schluessel bleibt nicht liegen.
        if (config.certificate !== 'custom') { await rm(paths.certFile, { force: true }); await rm(paths.keyFile, { force: true }); }
        exposeUrl();
        return { url: publicUrl(state.web, facts) };
      } finally { busy = false; }
    },

    async setAntivirus(enabled: boolean): Promise<void> {
      if (!managed || !link) throw failure(503, 'server_settings_unavailable');
      if (enabled === state.antivirus.enabled) return;
      if (enabled) {
        const free = await availableMemoryMb();
        if (free !== null && free < ANTIVIRUS_MIN_FREE_MB) throw failure(409, 'antivirus_not_enough_memory');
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
