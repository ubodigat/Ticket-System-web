/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Selbst signiertes Zertifikat der Installation (Security-Audit R-35).
// Verbindungen zum eigenen Webserver (nur Loopback im Container) und Angaben zu seinem Zertifikat. Das Zertifikat
// wird immer geprueft: Das selbst signierte wird ueber das eigene Stammzertifikat anerkannt, ein oeffentliches
// ueber die mitgelieferten Stammzertifikate von Node.
import { X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { connect, type PeerCertificate } from 'node:tls';

export interface CertificateInfo { issuer: string; validTo: string }

function describe(cert: PeerCertificate): CertificateInfo | null {
  if (!cert?.valid_to) return null;
  const label: string | string[] | undefined = cert.issuer?.O ?? cert.issuer?.CN;
  return { issuer: String(Array.isArray(label) ? label[0] : label ?? '').slice(0, 120), validTo: new Date(cert.valid_to).toISOString() };
}

// Angaben aus einer Zertifikatsdatei (Kette als PEM, das eigene Zertifikat zuerst).
export function storedCertificate(pem: string | null): CertificateInfo | null {
  try { return pem ? describe(new X509Certificate(pem).toLegacyObject()) : null; } catch { return null; }
}

// Zertifikat, das der Webserver fuer diesen Namen ausliefert -- null, solange es nicht gueltig ist.
export function trustedCertificate(name: string, port: number, ca?: string): Promise<CertificateInfo | null> {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port, servername: name, timeout: 4000, ...(ca ? { ca } : {}) }, () => {
      const info = describe(socket.getPeerCertificate());
      socket.destroy();
      resolve(info);
    });
    socket.on('error', () => { socket.destroy(); resolve(null); });
    socket.on('timeout', () => { socket.destroy(); resolve(null); });
  });
}

// Liefert der Webserver fuer diesen Namen genau dieses Zertifikat aus (Kette als PEM, das eigene zuerst)?
// Vertraut wird dabei nur diesem einen Zertifikat -- jedes andere laesst die Verbindung scheitern.
export function servesCertificate(pem: string, name: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    let expected: X509Certificate;
    try { expected = new X509Certificate(pem); } catch { resolve(false); return; }
    const socket = connect({ host: '127.0.0.1', port, servername: name, timeout: 4000, ca: expected.toString(), allowPartialTrustChain: true }, () => {
      const same = socket.getPeerCertificate().raw?.equals(expected.raw) === true;
      socket.destroy();
      resolve(same);
    });
    socket.on('error', () => { socket.destroy(); resolve(false); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
  });
}

// Antworten Webserver, App und Datenbank? "localhost" deckt das selbst signierte Zertifikat immer ab, auch
// wenn fuer die eingestellte Adresse ein anderes gilt.
export function healthStatus(ca: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, servername: 'localhost', path: '/health', headers: { host: '127.0.0.1' }, ca, agent: false }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
      res.on('error', reject);
    });
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}
