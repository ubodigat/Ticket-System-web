import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCaddyfile, gatewayOf, normalizeCustomCertificate, publicUrl, webConfigSchema, type WebConfig } from '../src/domain/serverConfig.js';

const codes = (value: unknown) => { const result = webConfigSchema.safeParse(value); return result.success ? [] : result.error.issues.map(issue => issue.message); };
const facts = { addresses: ['192.0.2.10', '10.0.0.5'], httpsPort: 443, localGateway: '172.30.250.1' };
const paths = { adminListen: 'unix//run/ticket/web/admin.sock|0660', appUpstream: 'unix//run/ticket/app/app.sock', storage: '/data/caddy', certFile: '/data/server/cert.pem', keyFile: '/data/server/key.pem',
  localCertFile: '/data/server/local-cert.pem', localKeyFile: '/data/server/local-key.pem', dnsTokenFile: '/run/ticket/app/dns-token', port: 8443 };
const build = (config: WebConfig, override = {}) => buildCaddyfile(config, { ...facts, ...override }, paths);

describe('Adresse & HTTPS: Eingaben', () => {
  it('nimmt die praxisueblichen Kombinationen an', () => {
    expect(codes({ certificate: 'internal' })).toEqual([]);
    expect(codes({ certificate: 'internal', address: '', email: ' ', proxy: '' })).toEqual([]);
    expect(codes({ certificate: 'internal', address: 'helpdesk.example.test' })).toEqual([]);
    expect(codes({ certificate: 'letsencrypt', address: 'support.example.com', email: 'it@example.com' })).toEqual([]);
    expect(codes({ certificate: 'custom', address: 'helpdesk.example.test', proxy: '192.0.2.5' })).toEqual([]);
    expect(codes({ certificate: 'internal', address: 'support.example.com', proxy: '127.0.0.1' })).toEqual([]);
    expect(webConfigSchema.parse({ certificate: 'internal', address: ' Helpdesk.Example.Test ' }).address).toBe('helpdesk.example.test');
  });
  it('nennt fehlende Angaben je Feld', () => {
    expect(codes({ certificate: 'letsencrypt' })).toEqual(['domain_required', 'email_required']);
    expect(codes({ certificate: 'letsencrypt', address: '192.0.2.10', email: 'it@example.com' })).toEqual(['domain_required']);
    expect(codes({ certificate: 'letsencrypt', address: 'helpdesk.local', email: 'it@example.com' })).toEqual(['domain_not_public']);
    expect(codes({ certificate: 'custom' })).toEqual(['address_required']);
    expect(codes({ certificate: 'letsencrypt_dns' })).toEqual(['domain_required', 'email_required']);
    expect(codes({ certificate: 'letsencrypt_dns', address: 'helpdesk.local', email: 'it@example.com' })).toEqual(['domain_not_public']);
  });
  it('lehnt alles ab, was die Konfiguration veraendern koennte', () => {
    for (const address of ['https://a.example.test', 'a.example.test:8443', 'a.example.test\nadmin :2019', 'a.example.test {', '*.example.test', '256.0.0.1', 'a b.test', '{$HOME}.test', 'a..test']) {
      expect(codes({ certificate: 'internal', address }), address).not.toEqual([]);
    }
    for (const proxy of ['10.0.0.0/8', '0.0.0.0/0', '127.0.0.0/16', '255.1.1.1', 'proxy.example.test', '192.0.2.5 private_ranges', '192.0.2.5/33']) {
      expect(codes({ certificate: 'internal', proxy }), proxy).not.toEqual([]);
    }
    for (const email of ['x', 'a@b', 'a@example.com }', 'a"@example.com']) {
      expect(codes({ certificate: 'letsencrypt', address: 'a.example.com', email }), email).not.toEqual([]);
    }
    expect(codes({ certificate: 'nope' })).not.toEqual([]);
    expect(codes({ certificate: 'internal', extra: 1 })).not.toEqual([]);
  });
});

describe('Adresse & HTTPS: angezeigte Adresse', () => {
  it('nennt den Port nur, wenn der Browser ihn braucht', () => {
    expect(publicUrl({ certificate: 'internal' }, facts)).toBe('https://192.0.2.10');
    expect(publicUrl({ certificate: 'internal', address: 'a.example.test' }, { ...facts, httpsPort: 8443 })).toBe('https://a.example.test:8443');
    expect(publicUrl({ certificate: 'internal', address: 'a.example.test', proxy: '192.0.2.5' }, { ...facts, httpsPort: 8443 })).toBe('https://a.example.test');
    expect(publicUrl({ certificate: 'internal' }, { ...facts, addresses: [] })).toBe('https://localhost');
  });
  it('berechnet das Gateway des Docker-Netzes', () => {
    expect(gatewayOf('172.30.250.0/24')).toBe('172.30.250.1');
    expect(gatewayOf('10.1.2.130/25')).toBe('10.1.2.129');
    expect(gatewayOf('')).toBe('127.0.0.1');
  });
});

describe('Adresse & HTTPS: Webserver-Konfiguration', () => {
  it('bietet in keiner Variante HTTP an', () => {
    for (const config of [{ certificate: 'internal' }, { certificate: 'letsencrypt', address: 'a.example.com', email: 'it@example.com' },
      { certificate: 'letsencrypt_dns', address: 'a.example.com', email: 'it@example.com' }, { certificate: 'custom', address: 'a.example.com', proxy: '192.0.2.5' }] as WebConfig[]) {
      const text = build(config);
      expect(text).toContain('auto_https disable_redirects');
      expect(text).toContain('protocols h1 h2');
      expect(text).toContain('\t\tmax_header_size 32KB\n\t\ttimeouts {\n\t\t\tread_header 10s\n\t\t\tidle 2m\n\t\t}\n');
      expect(text).not.toMatch(/http:\/\/|http_port|:80\b/);
      // Security-Audit R-35: die unbeschraenkte eigene Zertifizierungsstelle von Caddy kommt nie zum Einsatz.
      expect(text).not.toContain('tls internal');
      // Jede Adresse verlangt TLS 1.3; sonst gaebe es dort keinen quantensicheren Schluesselaustausch.
      expect(text.match(/^\ttls /gm)!.length).toBe(text.match(/^\t\tprotocols tls1\.3$/gm)!.length);
      // Geschweifte Klammern paarweise (ein Tippfehler im Erzeuger faellt so schon hier auf).
      expect(text.split('{').length).toBe(text.split('}').length);
    }
  });
  it('laesst den Zugriff ueber die Serveradresse immer bestehen', () => {
    const text = build({ certificate: 'letsencrypt', address: 'support.example.com', email: 'it@example.com' });
    expect(text).toMatch(/^support\.example\.com \{\n\ttls \{\n\t\tissuer acme \{\n\t\t\temail it@example\.com\n\t\t\tdisable_http_challenge/m);
    expect(text).toMatch(/^192\.0\.2\.10, 10\.0\.0\.5, 127\.0\.0\.1, localhost \{\n\ttls "\/data\/server\/local-cert\.pem" "\/data\/server\/local-key\.pem"/m);
    expect(text).toContain('default_sni 192.0.2.10');
  });
  it('laesst auf Wunsch nur quantensichere Verbindungen zu, ausser fuer die Pruefung auf dem Server selbst', () => {
    for (const config of [{ certificate: 'internal' }, { certificate: 'letsencrypt', address: 'a.example.com', email: 'it@example.com' }, { certificate: 'custom', address: 'a.example.com' }] as WebConfig[]) {
      expect(build(config)).not.toContain('curves');
      const text = build({ ...config, pqOnly: true });
      const sites = [...text.matchAll(/^([^\s{(][^{\n]*) \{\n((?:\t.*\n)+)\}/gm)].map(match => ({ name: match[1]!, pq: match[2]!.includes('\t\tcurves x25519mlkem768\n') }));
      expect(sites.length).toBe(config.address ? 4 : 3);
      for (const site of sites) expect(site.pq, site.name).toBe(site.name !== '127.0.0.1, localhost');
      expect(text.match(/^\ttls .*$/m)?.[0]).toBe('\ttls "/data/server/local-cert.pem" "/data/server/local-key.pem" {');
    }
    expect(codes({ certificate: 'internal', pqOnly: 'ja' })).not.toEqual([]);
  });
  it('nennt das selbst signierte Zertifikat immer zuerst, damit seine Nummer im Webserver gleich bleibt', () => {
    for (const config of [{ certificate: 'internal', address: 'a.example.test' }, { certificate: 'custom', address: 'a.example.test' }, { certificate: 'custom', address: '192.0.2.10' },
      { certificate: 'letsencrypt', address: 'a.example.com', email: 'it@example.com' }] as WebConfig[]) {
      expect(build(config).match(/^\ttls .*$/m)?.[0]).toBe('\ttls "/data/server/local-cert.pem" "/data/server/local-key.pem" {');
    }
  });
  it('bestaetigt per DNS, ohne dass das Token in der Konfiguration steht', () => {
    const text = build({ certificate: 'letsencrypt_dns', address: 'support.example.com', email: 'it@example.com' });
    expect(text).toContain('\t\t\tdns cloudflare "{file./run/ticket/app/dns-token}"\n');
    // Nie ueber das interne DNS: dort zeigt die Adresse auf eine andere Zone.
    expect(text).toContain('\t\t\tresolvers 1.1.1.1 1.0.0.1\n');
    for (const challenge of ['disable_http_challenge', 'disable_tlsalpn_challenge']) expect(text).toContain(challenge);
    expect(build({ certificate: 'letsencrypt', address: 'support.example.com', email: 'it@example.com' })).not.toMatch(/cloudflare|disable_tlsalpn/);
    expect(() => buildCaddyfile({ certificate: 'letsencrypt_dns', address: 'a.example.com', email: 'it@example.com' }, facts, { ...paths, dnsTokenFile: '/x} evil' })).toThrow();
  });
  it('legt keine Adresse doppelt an', () => {
    for (const config of [{ certificate: 'internal', address: '192.0.2.10' }, { certificate: 'custom', address: '192.0.2.10' },
      { certificate: 'internal', address: '203.0.113.9' }] as WebConfig[]) {
      const sites = [...build(config).matchAll(/^([^\s{(][^{\n]*) \{$/gm)].flatMap(match => match[1]!.split(', '));
      expect(new Set(sites).size).toBe(sites.length);
      expect(sites).toContain(config.address);
    }
    expect(build({ certificate: 'custom', address: '192.0.2.10' })).toMatch(/^192\.0\.2\.10 \{\n\ttls "\/data\/server\/cert\.pem" "\/data\/server\/key\.pem"/m);
  });
  it('glaubt Client-Adressen nur dem eingetragenen Proxy und sperrt andere Wege aus dem Internet', () => {
    const direct = build({ certificate: 'internal', address: 'a.example.test' });
    expect(direct).not.toContain('trusted_proxies');
    expect(direct).toContain('header_up X-Forwarded-For {client_ip}');
    const proxied = build({ certificate: 'internal', address: 'a.example.test', proxy: '192.0.2.5' });
    expect(proxied).toContain('trusted_proxies static 192.0.2.5\n');
    expect(proxied).toContain('trusted_proxies_strict');
    expect(proxied).toContain('@outside not remote_ip 192.0.2.5 private_ranges');
    // Ein Proxy auf demselben Server kommt ueber das Gateway des Docker-Netzes an.
    expect(build({ certificate: 'internal', address: 'a.example.test', proxy: '127.0.0.1' })).toContain('trusted_proxies static 172.30.250.1\n');
  });
  it('gibt fremden Namen (DNS-Rebinding) und /health von aussen keine Antwort der App', () => {
    const text = build({ certificate: 'internal' });
    expect(text).toContain('421');
    expect(text).toMatch(/@health \{\n\t\tpath \/health\n\t\tnot remote_ip 127\.0\.0\.1\/32/);
  });
  it('prueft die eingesetzten Werte auch hier noch einmal', () => {
    expect(() => build({ certificate: 'internal', address: 'a.test {\n' })).toThrow();
    expect(() => build({ certificate: 'letsencrypt', address: 'a.example.com', email: 'x\n' })).toThrow();
    expect(() => build({ certificate: 'internal' }, { addresses: ['192.0.2.10 evil'] })).toThrow();
  });
});

// Testzertifikate zur Laufzeit erzeugen (keine privaten Schluessel im Repository).
let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { hasOpenssl = false; }
describe.skipIf(!hasOpenssl)('eigenes Zertifikat', () => {
  const pki: Record<string, string> = {};
  const now = () => new Date(Date.now() + 60_000);
  const check = (cert: string, key: string, name = 'helpdesk.example.test', at = now()) => normalizeCustomCertificate(cert, key, name, at);
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'server-pki-'));
    const run = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
    const create = (key: string, cert: string, ...rest: string[]) => run('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
      '-nodes', '-keyout', key, '-out', cert, '-days', '3650', ...rest);
    create('key.pem', 'cert.pem', '-subj', '/CN=helpdesk.example.test', '-addext', 'subjectAltName=DNS:helpdesk.example.test,IP:192.0.2.10');
    create('other-key.pem', 'other.pem', '-subj', '/CN=other.example.test');
    run('pkey', '-in', 'key.pem', '-aes256', '-passout', 'pass:secret', '-out', 'enc.pem');
    for (const name of ['cert', 'key', 'other-key', 'enc']) pki[name] = await readFile(join(dir, `${name}.pem`), 'utf8');
    await rm(dir, { recursive: true, force: true });
  });
  it('nimmt ein passendes Paar an und gibt nur die PEM-Bloecke weiter', () => {
    const result = check(`Kommentar\n${pki.cert}`, `Bag Attributes\n${pki.key}`);
    if ('error' in result) throw new Error(result.error);
    expect(result.certificate.startsWith('-----BEGIN CERTIFICATE-----')).toBe(true);
    expect(result.privateKey).not.toContain('Bag Attributes');
    expect('error' in check(pki.cert!, pki.key!, '192.0.2.10')).toBe(false);
  });
  it('lehnt falsche Namen, fremde oder verschluesselte Schluessel, Abgelaufenes und Unsinn ab', () => {
    expect(check(pki.cert!, pki.key!, 'other.example.test')).toEqual({ error: 'certificate_host_mismatch' });
    expect(check(pki.cert!, pki['other-key']!)).toEqual({ error: 'key_mismatch' });
    expect(check(pki.cert!, pki.enc!)).toEqual({ error: 'key_encrypted' });
    expect(check(pki.cert!, pki.key!, undefined, new Date('2040-01-01'))).toEqual({ error: 'certificate_expired' });
    expect(check('not a certificate', pki.key!)).toEqual({ error: 'certificate_invalid' });
    expect(check(pki.cert!, 'no key')).toEqual({ error: 'key_invalid' });
  });
});
