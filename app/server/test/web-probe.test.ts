/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { createServer } from 'node:https';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalCa, issueLocalCertificate } from '../src/domain/localCertificates.js';
import { healthStatus, servesCertificate, storedCertificate, trustedCertificate } from '../src/domain/webProbe.js';

const NAMES = ['192.0.2.10', 'helpdesk.example.test'];
const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

async function webServer(status = 200, names = NAMES) {
  const ca = createLocalCa(names);
  const served = issueLocalCertificate(ca, names);
  const requests: Array<string | undefined> = [];
  const server = createServer({ cert: served.certificate, key: served.privateKey }, (req, res) => { requests.push(`${req.headers.host}${req.url}`); res.writeHead(status).end('{}'); });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  return { ca, served, requests, port: (server.address() as { port: number }).port };
}

describe('Verbindungen zum eigenen Webserver', () => {
  it('fragt den Zustand nur ueber ein gueltiges Zertifikat ab', async () => {
    const web = await webServer();
    expect(await healthStatus(web.ca.root, web.port)).toBe(200);
    expect(web.requests).toEqual(['127.0.0.1/health']);
    // Fremdes Stammzertifikat: die Anfrage geht gar nicht erst hinaus.
    await expect(healthStatus(createLocalCa(NAMES).root, web.port)).rejects.toThrow();
    expect(web.requests).toHaveLength(1);
  });
  it('meldet den Fehlerstatus der App weiter', async () => {
    const web = await webServer(503);
    expect(await healthStatus(web.ca.root, web.port)).toBe(503);
  });
  it('zeigt ein ausgeliefertes Zertifikat nur, wenn es anerkannt ist und zum Namen passt', async () => {
    const web = await webServer();
    expect(await trustedCertificate('helpdesk.example.test', web.port, web.ca.root))
      .toEqual({ issuer: 'Ticketsystem (selbst signiert)', validTo: expect.stringMatching(/^\d{4}-.*Z$/) });
    expect(await trustedCertificate('other.example.test', web.port, web.ca.root)).toBeNull();
    expect(await trustedCertificate('helpdesk.example.test', web.port)).toBeNull();
  });
  it('erkennt, ob genau das hinterlegte Zertifikat ausgeliefert wird', async () => {
    const web = await webServer();
    const name = 'helpdesk.example.test';
    // Auch ohne das Stammzertifikat zu kennen -- verglichen wird das Zertifikat selbst.
    expect(await servesCertificate(web.served.certificate, name, web.port)).toBe(true);
    expect(await servesCertificate(issueLocalCertificate(web.ca, NAMES).certificate, name, web.port)).toBe(false);
    expect(await servesCertificate(issueLocalCertificate(createLocalCa(NAMES), NAMES).certificate, name, web.port)).toBe(false);
    expect(await servesCertificate('kaputt', name, web.port)).toBe(false);
    expect(await servesCertificate(web.served.certificate, name, 1)).toBe(false);
  });
  it('liest Aussteller und Ablauf aus einer Zertifikatsdatei', async () => {
    const { served } = await webServer();
    expect(storedCertificate(served.certificate)).toEqual({ issuer: 'Ticketsystem (selbst signiert)', validTo: expect.stringMatching(/Z$/) });
    for (const text of [null, '', 'kaputt']) expect(storedCertificate(text)).toBeNull();
  });
});
