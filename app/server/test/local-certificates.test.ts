/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { connect, createServer } from 'node:tls';
import { describe, expect, it } from 'vitest';
import { caCovers, certificateUsable, createLocalCa, issueLocalCertificate, parseLocalCa, type LocalCertificate } from '../src/domain/localCertificates.js';

const DAY = 24 * 60 * 60 * 1000;
const NAMES = ['192.0.2.10', 'helpdesk.example.test'];

// Echte TLS-Verbindung mit der Pruefung, die auch Browser und curl vornehmen (OpenSSL).
async function handshake(served: LocalCertificate, root: string, name: string): Promise<string> {
  const server = createServer({ cert: served.certificate, key: served.privateKey }, socket => socket.end());
  server.on('tlsClientError', () => undefined);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    return await new Promise<string>(resolve => {
      const isIp = /^[0-9.]+$/.test(name);
      const socket = connect({ host: '127.0.0.1', port, ca: root, ...(isIp ? {} : { servername: name }) }, () => { socket.destroy(); resolve('ok'); });
      socket.on('error', error => resolve(error.message));
    });
  } finally { server.close(); }
}

describe('Selbst signiertes Zertifikat (Security-Audit R-35)', () => {
  it('wird mit dem Stammzertifikat fuer jede eigene Adresse angenommen', async () => {
    const ca = createLocalCa(NAMES);
    const served = issueLocalCertificate(ca, NAMES);
    for (const name of ['127.0.0.1', 'localhost', 'helpdesk.example.test']) expect(await handshake(served, ca.root, name), name).toBe('ok');
    const leaf = new X509Certificate(served.certificate);
    expect(leaf.checkIP('192.0.2.10')).toBe('192.0.2.10');
    expect(leaf.ca).toBe(false);
    expect(new Date(leaf.validTo).getTime() - new Date(leaf.validFrom).getTime()).toBeLessThanOrEqual(398 * DAY);
    expect(new X509Certificate(ca.root).ca).toBe(true);
    // Ohne das Stammzertifikat bzw. mit dem einer anderen Installation nicht.
    expect(await handshake(served, createLocalCa(NAMES).root, 'localhost')).not.toBe('ok');
  });

  it('macht aus dem Stammzertifikat keinen Generalschluessel: fremde Namen und Adressen lehnt jeder Client ab', async () => {
    const ca = createLocalCa(NAMES);
    // Angreifer mit dem Schluessel der Ausstellerstelle stellt sich Zertifikate fuer fremde Namen aus.
    expect(await handshake(issueLocalCertificate(ca, ['bank.example.com']), ca.root, 'bank.example.com')).toBe('permitted subtree violation');
    expect(await handshake(issueLocalCertificate(ca, ['198.51.100.7']), ca.root, 'localhost')).toBe('permitted subtree violation');
    // Auch ohne eigenen Namen sind DNS-Namen beschraenkt.
    const onlyIp = createLocalCa(['192.0.2.10']);
    expect(await handshake(issueLocalCertificate(onlyIp, ['bank.example.com']), onlyIp.root, 'bank.example.com')).toBe('permitted subtree violation');
  });

  it('speichert den Schluessel des Stammzertifikats nicht', () => {
    const ca = createLocalCa(NAMES);
    expect(Object.keys(ca).sort()).toEqual(['issuer', 'issuerKey', 'names', 'root']);
    const key = createPrivateKey(ca.issuerKey);
    expect(new X509Certificate(ca.issuer).checkPrivateKey(key)).toBe(true);
    expect(new X509Certificate(ca.root).checkPrivateKey(key)).toBe(false);
  });

  it('erkennt, wann neu ausgestellt werden muss', () => {
    const ca = createLocalCa(NAMES);
    const served = issueLocalCertificate(ca, NAMES);
    expect(caCovers(ca, NAMES)).toBe(true);
    expect(caCovers(ca, ['192.0.2.10'])).toBe(true);
    expect(caCovers(ca, ['192.0.2.11'])).toBe(false);
    expect(caCovers(ca, NAMES, new Date(Date.now() + 3300 * DAY))).toBe(false);
    expect(certificateUsable(ca, served, NAMES)).toBe(true);
    expect(certificateUsable(ca, served, [...NAMES, '192.0.2.11'])).toBe(false);
    expect(certificateUsable(ca, served, NAMES, new Date(Date.now() + 370 * DAY))).toBe(false);
    expect(certificateUsable(createLocalCa(NAMES), served, NAMES)).toBe(false);
    expect(certificateUsable(ca, { ...served, privateKey: ca.issuerKey }, NAMES)).toBe(false);
  });

  it('nimmt nur eine vollstaendige, zusammengehoerende Stelle an', () => {
    const ca = createLocalCa(NAMES);
    expect(parseLocalCa(JSON.stringify(ca))).toEqual(ca);
    const other = createLocalCa(NAMES);
    for (const text of ['', '{}', 'null', JSON.stringify({ ...ca, root: other.root }), JSON.stringify({ ...ca, issuerKey: other.issuerKey }), JSON.stringify({ ...ca, names: ['x {'] })]) {
      expect(parseLocalCa(text), text.slice(0, 20)).toBeNull();
    }
    expect(() => createLocalCa(['a.test {'])).toThrow();
  });
});
