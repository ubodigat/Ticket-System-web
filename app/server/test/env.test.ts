import { describe, it, expect } from 'vitest';
import { hostInstallDir, loadEnv } from '../src/config/env.js';

function freshLoadEnv(source: NodeJS.ProcessEnv) {
  // loadEnv cached ihr Ergebnis modulintern; für isolierte Tests importieren wir die Funktion
  // über einen dynamischen Re-Import-Umweg, indem wir ein eigenes env-Objekt direkt validieren.
  // Da der Cache ein Modul-Singleton ist, testen wir hier nur den Validierungsfehlerfall, der
  // vor dem Caching auftritt.
  return loadEnv(source);
}

const RANDOM = 'q7Zt0vKx3mB9sLw2Yc5RfHd8JnPa1EgU';

describe('loadEnv', () => {
  it('verweigert den Start ohne DB-Zugangsdaten (kein unsicherer Default)', () => {
    expect(() => freshLoadEnv({})).toThrow(/Ungültige\/fehlende Konfiguration/);
  });

  it('verweigert ein zu kurzes COOKIE_SECRET', () => {
    expect(() =>
      freshLoadEnv({
        DB_HOST: 'localhost',
        DB_NAME: 'ticketsystem',
        DB_USER: 'app',
        DB_PASSWORD: 'secret',
        KEK_FILE_PATH: '/run/secrets/kek',
        COOKIE_SECRET: 'zu-kurz',
        INSTALLATION_ID: '123e4567-e89b-12d3-a456-426614174000'
      })
    ).toThrow();
  });

  // Vor dem Erfolgsfall unten, da loadEnv ein erfolgreiches Ergebnis modulweit zwischenspeichert.
  const base = {
    DB_HOST: 'localhost', DB_NAME: 'ticketsystem', DB_USER: 'app', DB_PASSWORD: 'secret',
    KEK_FILE_PATH: '/run/secrets/kek', COOKIE_SECRET: 'x'.repeat(32),
    INSTALLATION_ID: '123e4567-e89b-12d3-a456-426614174000'
  };
  it.each(['false', '0', 'no'])('verweigert DB_SSL_REJECT_UNAUTHORIZED=%s (Zertifikatspruefung nicht abschaltbar)', value => {
    expect(() => freshLoadEnv({ ...base, NODE_ENV: 'test', DB_SSL_REJECT_UNAUTHORIZED: value })).toThrow(/DB_SSL_REJECT_UNAUTHORIZED/);
  });
  it('braucht eine Adresse der Datenbank', () => {
    expect(() => freshLoadEnv({ ...base, DB_HOST: '', NODE_ENV: 'test' })).toThrow(/DB_SOCKET_PATH/);
  });
  it('verweigert in Produktion eine Datenbankverbindung ueber ein Netz ohne TLS (DB_SSL_CA_PATH fehlt)', () => {
    expect(() => freshLoadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/DB_SSL_CA_PATH/);
  });

  it.each([
    ['COOKIE_SECRET', 'x'.repeat(40)], ['COOKIE_SECRET', 'changeme-changeme-changeme-123456789'], ['SETUP_TOKEN', 's'.repeat(40)], ['SETUP_TOKEN', RANDOM.slice(0, 20)],
    ['PUBLIC_BASE_URL', 'http://tickets.example.com']
  ])('verweigert in Produktion einen unsicheren Wert fuer %s', (name, value) => {
    expect(() => freshLoadEnv({ ...base, NODE_ENV: 'production', DB_SSL_CA_PATH: '/run/secrets/ca.pem', COOKIE_SECRET: RANDOM, [name]: value })).toThrow(new RegExp(name));
  });
  it.each([
    ['PORT', '70000'], ['PORT', '0'], ['DB_PORT', '-1'], ['HTTPS_PORT', 'x'], ['HOST', 'a b'], ['DB_HOST', 'db;x'], ['DB_NAME', 'ticket`; DROP'], ['DB_USER', "a'b"],
    ['TRUSTED_PROXY_CIDR', '1'], ['TRUSTED_PROXY_CIDR', 'true'], ['TRUSTED_PROXY_CIDR', '0.0.0.0/0'], ['TRUSTED_PROXY_CIDR', '192.0.2.0/33'], ['TRUSTED_PROXY_CIDR', '::/0'],
    ['INSTALLATION_ID', 'abc'], ['NODE_ENV', 'prod']
  ])('verweigert einen ungueltigen Wert: %s=%s', (name, value) => {
    expect(() => freshLoadEnv({ ...base, NODE_ENV: 'test', [name]: value })).toThrow(new RegExp(name));
  });

  it('accepts empty optional updater variables from Docker Compose', () => {
    const env = freshLoadEnv({
      DB_HOST: 'localhost', DB_NAME: 'ticketsystem', DB_USER: 'app', DB_PASSWORD: 'secret',
      KEK_FILE_PATH: '/run/secrets/kek', COOKIE_SECRET: RANDOM,
      INSTALLATION_ID: '123e4567-e89b-12d3-a456-426614174000', DB_SSL_CA_PATH: '/run/secrets/mariadb-ca.pem',
      UPDATE_BRIDGE_DIR: '', DATA_DIR: ''
    });
    expect(env.UPDATE_BRIDGE_DIR).toBeUndefined();
    expect(env.DATA_DIR).toBeUndefined();
  });
});

describe('HOST_INSTALL_DIR (nur Anzeige der Server-Befehle)', () => {
  it('uebernimmt nur einfache absolute Pfade', () => {
    expect(hostInstallDir('/opt/ticket-system')).toBe('/opt/ticket-system');
    expect(hostInstallDir('/srv/help_desk-2/app.v1/')).toBe('/srv/help_desk-2/app.v1');
    for (const value of [undefined, '', '/', 'opt/ticket-system', '/opt/../etc', '/opt/./x', '/opt/ticket system', '/opt/x;rm -rf /',
      '/opt/$(id)', '/opt/x\nrm', '//opt', '/' + 'a'.repeat(200), 42]) {
      expect(hostInstallDir(value), String(value)).toBeUndefined();
    }
  });
});
