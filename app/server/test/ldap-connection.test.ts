import { createServer as createTcpServer, type Server, type Socket } from 'node:net';
import { TLSSocket, createSecureContext, createServer as createTlsServer } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { checkLdapCredentials, normalizeLdapCa, openLdap } from '../src/auth/ldap.js';
import { createLocalCa, issueLocalCertificate } from '../src/domain/localCertificates.js';

// Kleiner LDAP-Server: Bind, Suche und StartTLS, gerade genug fuer die Anmeldung. Merkt sich, was unverschluesselt ankam.
const ca = createLocalCa(['127.0.0.1']);
const leaf = issueLocalCertificate(ca, ['127.0.0.1']);
const tlsOptions = { cert: leaf.certificate, key: leaf.privateKey };
const PEOPLE: Record<string, string> = { 'cn=service,dc=example': 'service-secret', 'uid=anna,dc=example': 'anna-secret' };

const ber = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([body.length < 128 ? Buffer.from([tag, body.length]) : Buffer.from([tag, 0x82, body.length >> 8, body.length & 255]), body]);
};
const text = (value: string, tag = 0x04) => ber(tag, Buffer.from(value));
const result = (tag: number, code: number) => ber(tag, ber(0x0a, Buffer.from([code])), text(''), text(''));
function read(buffer: Buffer, offset = 0) {
  const first = buffer[offset + 1]!;
  const size = first < 128 ? 0 : first - 128;
  const length = size ? buffer.readUIntBE(offset + 2, size) : first;
  const start = offset + 2 + size;
  return { tag: buffer[offset]!, body: buffer.subarray(start, start + length), end: start + length };
}

interface Options { startTls?: 'ok' | 'refuse' | 'drop' }
const servers: Server[] = [];
afterEach(() => { servers.splice(0).forEach(server => server.close()); });

async function ldapServer(secure: boolean, options: Options = {}) {
  const seen = { plain: Buffer.alloc(0), connections: 0 };
  const serve = (socket: Socket, encrypted: boolean) => {
    socket.on('error', () => {});
    const onData = (chunk: Buffer) => {
      if (!encrypted) seen.plain = Buffer.concat([seen.plain, chunk]);
      for (let offset = 0; offset < chunk.length;) {
        const message = read(chunk, offset);
        offset = message.end;
        const id = read(message.body);
        const op = read(message.body, id.end);
        const reply = (...ops: Buffer[]) => socket.write(Buffer.concat(ops.map(entry => ber(0x30, ber(0x02, id.body), entry))));
        if (op.tag === 0x60) {
          const dn = read(op.body, read(op.body).end);
          const password = read(op.body, dn.end);
          reply(result(0x61, PEOPLE[dn.body.toString()] === password.body.toString() ? 0 : 49));
        } else if (op.tag === 0x63) {
          const hit = op.body.includes('anna');
          reply(...(hit ? [ber(0x64, text('uid=anna,dc=example'), ber(0x30))] : []), result(0x65, 0));
        } else if (op.tag === 0x77) {
          if (options.startTls === 'refuse') { reply(result(0x78, 2)); continue; }
          socket.off('data', onData);
          reply(result(0x78, 0));
          const upgraded = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(tlsOptions) });
          upgraded.on('error', () => {});
          if (options.startTls === 'drop') upgraded.once('secure', () => setTimeout(() => socket.destroy(), 0));
          serve(upgraded, true);
          return;
        }
      }
    };
    socket.on('data', onData);
  };
  const server = secure ? createTlsServer(tlsOptions, socket => { seen.connections++; serve(socket, true); })
    : createTcpServer(socket => { seen.connections++; serve(socket, false); });
  server.on('tlsClientError', () => {});
  servers.push(server);
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as { port: number }).port;
  const config = { url: `${secure ? 'ldaps' : 'ldap'}://127.0.0.1:${port}`, bindDn: 'cn=service,dc=example', bindPassword: 'service-secret',
    baseDn: 'dc=example', userFilter: '(uid={username})', caPem: ca.root as string | null };
  return { config, seen };
}

describe('LDAP sign-in over LDAPS and StartTLS', () => {
  for (const secure of [true, false]) {
    it(`signs in with an own certificate authority (${secure ? 'ldaps://' : 'ldap:// with StartTLS'})`, async () => {
      const { config, seen } = await ldapServer(secure, { startTls: 'ok' });
      expect(await checkLdapCredentials(config, 'anna', 'anna-secret')).toBe('ok');
      expect(await checkLdapCredentials(config, 'anna', 'wrong')).toBe('user_bind');
      expect(await checkLdapCredentials(config, 'anna', '')).toBe('user_bind');
      expect(await checkLdapCredentials(config, 'nobody', 'anna-secret')).toBe('user_not_found');
      expect(await checkLdapCredentials({ ...config, bindPassword: 'wrong' }, 'anna', 'anna-secret')).toBe('service_bind');
      expect(seen.plain.toString('latin1')).not.toMatch(/secret|anna|service/);
    });

    it(`rejects a certificate it cannot verify (${secure ? 'ldaps://' : 'StartTLS'})`, async () => {
      const { config, seen } = await ldapServer(secure, { startTls: 'ok' });
      expect(await checkLdapCredentials({ ...config, caPem: null }, 'anna', 'anna-secret')).toBe('certificate');
      expect(await checkLdapCredentials({ ...config, caPem: createLocalCa(['127.0.0.1']).root }, 'anna', 'anna-secret')).toBe('certificate');
      expect(seen.plain.toString('latin1')).not.toMatch(/secret|anna|service/);
    });
  }

  it('sends nothing when the server refuses StartTLS', async () => {
    const { config, seen } = await ldapServer(false, { startTls: 'refuse' });
    expect(await checkLdapCredentials(config, 'anna', 'anna-secret')).toBe('starttls');
    expect(seen.plain.toString('latin1')).not.toMatch(/secret|anna|service/);
  });

  it('never reconnects without encryption after the connection was cut', async () => {
    const { config, seen } = await ldapServer(false, { startTls: 'drop' });
    const client = await openLdap(config, 300);
    await new Promise(resolve => { setTimeout(resolve, 200); });
    // Der erste Versuch scheitert an der beendeten Verbindung; danach wuerde die Bibliothek neu verbinden.
    await expect(client.bind(config.bindDn, config.bindPassword)).rejects.toThrow();
    await expect(client.bind(config.bindDn, config.bindPassword)).rejects.toThrow('ldap_reconnect_refused');
    expect(seen.connections).toBe(1);
    expect(seen.plain.toString('latin1')).not.toMatch(/secret|anna|service/);
  });

  it('reports an unreachable server', async () => {
    const { config } = await ldapServer(true);
    const server = servers.pop()!;
    await new Promise(resolve => { server.close(resolve); });
    expect(await checkLdapCredentials(config, 'anna', 'anna-secret')).toBe('connection');
    expect(await checkLdapCredentials({ ...config, url: config.url.replace('ldaps', 'ldap') }, 'anna', 'anna-secret')).toBe('connection');
  });

  it('keeps only certificates from the uploaded text', () => {
    expect(normalizeLdapCa(`Kommentar\n${ca.root}`)).toBe(ca.root);
    expect(normalizeLdapCa(leaf.privateKey)).toBeNull();
    expect(normalizeLdapCa('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')).toBeNull();
    expect(normalizeLdapCa(`${ca.root}${leaf.privateKey}`)).toBe(ca.root);
  });
});
