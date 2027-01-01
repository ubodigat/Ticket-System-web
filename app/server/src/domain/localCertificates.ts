/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Selbst signiertes Zertifikat der Installation (Security-Audit R-35).
//
// Wer das Stammzertifikat auf seinen Arbeitsplaetzen als vertrauenswuerdig einrichtet, vertraut damit nur
// dieser einen Installation -- nicht jedem Namen, fuer den jemand mit Zugriff auf den Server ein Zertifikat
// ausstellen koennte:
//
//   Stammzertifikat        gilt laut Name Constraints nur fuer die eigenen Adressen. Sein Schluessel
//                          unterschreibt genau einmal (die Ausstellerstelle) und wird nie gespeichert.
//   Ausstellerstelle       ebenso beschraenkt; ihr Schluessel liegt nur fuer die App lesbar im
//                          Datenverzeichnis und erneuert das Serverzertifikat.
//   Serverzertifikat       gut ein Jahr gueltig, wird rechtzeitig vor Ablauf ersetzt.
//
// Kommt eine Adresse dazu, die nicht abgedeckt ist, entsteht eine neue Stelle (andere Adressen nachtraeglich
// zu erlauben ist absichtlich unmoeglich) -- das Stammzertifikat muss dann neu verteilt werden.
import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isIpv4, isHostName } from './serverConfig.js';

const DAY = 24 * 60 * 60 * 1000;
const CA_DAYS = 3650;
const CERTIFICATE_DAYS = 397;
const RENEW_DAYS = 30;
// Immer abgedeckt. Dadurch sind DNS-Namen UND IP-Adressen in jedem Fall beschraenkt: Eine Namensart ohne
// Eintrag waere sonst unbeschraenkt.
const LOCAL_NAMES = ['localhost', '127.0.0.1'];

export interface LocalCa { names: string[]; root: string; issuer: string; issuerKey: string }
export interface LocalCertificate { certificate: string; privateKey: string }

// --- DER (nur was hier gebraucht wird) ---------------------------------------------------------
function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const length: number[] = [];
  for (let rest = body.length; rest > 0; rest = Math.floor(rest / 256)) length.unshift(rest % 256);
  return Buffer.concat([Buffer.from([tag, 0x80 | length.length, ...length]), body]);
}
const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts);
const octets = (value: Uint8Array) => der(0x04, value);
const bits = (value: Uint8Array, unused = 0) => der(0x03, Buffer.from([unused]), value);
const TRUE = Buffer.from([0x01, 0x01, 0xff]);
const NONE = Buffer.alloc(0);

function oid(value: string): Buffer {
  const [first = 0, second = 0, ...rest] = value.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const group = [part % 128];
    for (let value = Math.floor(part / 128); value > 0; value = Math.floor(value / 128)) group.unshift(0x80 | value % 128);
    bytes.push(...group);
  }
  return der(0x06, Buffer.from(bytes));
}
const OID = {
  ecdsaSha256: oid('1.2.840.10045.4.3.2'), organization: oid('2.5.4.10'), commonName: oid('2.5.4.3'),
  subjectKey: oid('2.5.29.14'), keyUsage: oid('2.5.29.15'), altName: oid('2.5.29.17'), basicConstraints: oid('2.5.29.19'),
  nameConstraints: oid('2.5.29.30'), authorityKey: oid('2.5.29.35'), extendedUsage: oid('2.5.29.37'), serverAuth: oid('1.3.6.1.5.5.7.3.1')
};
const ORGANIZATION = 'Ticketsystem (selbst signiert)';
const distinguishedName = (commonName: string) => sequence(...([[OID.organization, ORGANIZATION], [OID.commonName, commonName]] as const)
  .map(([type, value]) => der(0x31, sequence(type, der(0x0c, Buffer.from(value, 'utf8'))))));

function time(date: Date): Buffer {
  const text = date.toISOString().replace(/[-:T]/g, '').replace(/\.\d+Z$/, 'Z');
  return date.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(text.slice(2))) : der(0x18, Buffer.from(text));
}
const ipBytes = (value: string) => Buffer.from(value.split('.').map(Number));
const keyId = (key: KeyObject) => createHash('sha1').update(key.export({ type: 'spki', format: 'der' })).digest();
const extension = (id: Uint8Array, critical: boolean, value: Uint8Array) => sequence(id, critical ? TRUE : NONE, octets(value));

const nameConstraints = (names: string[]) => extension(OID.nameConstraints, true, sequence(der(0xa0,
  ...names.map(name => sequence(isIpv4(name) ? der(0x87, ipBytes(name), Buffer.alloc(4, 0xff)) : der(0x82, Buffer.from(name)))))));

function certificate(input: { subject: Buffer; issuer: Buffer; publicKey: KeyObject; signKey: KeyObject; authority: Buffer; days: number; now: Date; extensions: Buffer[] }): string {
  const algorithm = sequence(OID.ecdsaSha256);
  // Positive, zufaellige Seriennummer mit fester Laenge.
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f | 0x40;
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial), algorithm, input.issuer,
    sequence(time(new Date(input.now.getTime() - DAY)), time(new Date(input.now.getTime() + input.days * DAY))),
    input.subject, input.publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, sequence(...input.extensions,
      extension(OID.extendedUsage, false, sequence(OID.serverAuth)),
      extension(OID.subjectKey, false, octets(keyId(input.publicKey))),
      extension(OID.authorityKey, false, sequence(der(0x80, input.authority)))))
  );
  const text = sequence(body, algorithm, bits(sign('sha256', body, input.signKey))).toString('base64');
  return `-----BEGIN CERTIFICATE-----\n${text.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}

const keyPair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const privatePem = (key: KeyObject) => key.export({ type: 'pkcs8', format: 'pem' }) as string;
const CERT_SIGN = extension(OID.keyUsage, true, bits(Buffer.from([0x04]), 2));
const DIGITAL_SIGNATURE = extension(OID.keyUsage, true, bits(Buffer.from([0x80]), 7));

export function localNames(addresses: readonly string[]): string[] {
  const names = [...new Set([...addresses, ...LOCAL_NAMES])];
  for (const name of names) if (!isIpv4(name) && name !== 'localhost' && !isHostName(name)) throw new Error('invalid_address');
  return names;
}

export function createLocalCa(addresses: readonly string[], now = new Date()): LocalCa {
  const names = localNames(addresses);
  // Eigener Name je Stelle: alte und neue Stammzertifikate bleiben auf den Arbeitsplaetzen unterscheidbar.
  const id = randomBytes(4).toString('hex');
  const rootName = distinguishedName(`Ticketsystem Stammzertifikat ${id}`);
  const root = keyPair();
  const issuer = keyPair();
  const shared = { issuer: rootName, signKey: root.privateKey, authority: keyId(root.publicKey), days: CA_DAYS, now };
  const ca = (pathLength: number) => [extension(OID.basicConstraints, true, sequence(TRUE, der(0x02, Buffer.from([pathLength])))), CERT_SIGN, nameConstraints(names)];
  return {
    names,
    root: certificate({ ...shared, subject: rootName, publicKey: root.publicKey, extensions: ca(1) }),
    issuer: certificate({ ...shared, subject: distinguishedName(`Ticketsystem Aussteller ${id}`), publicKey: issuer.publicKey, extensions: ca(0) }),
    issuerKey: privatePem(issuer.privateKey)
  };
}

// Deckt die Stelle alle Adressen ab, und ueberlebt sie noch ein ganzes Serverzertifikat?
export function caCovers(ca: LocalCa, addresses: readonly string[], now = new Date()): boolean {
  return localNames(addresses).every(name => ca.names.includes(name))
    && new Date(new X509Certificate(ca.issuer).validTo).getTime() > now.getTime() + CERTIFICATE_DAYS * DAY;
}

export function issueLocalCertificate(ca: LocalCa, addresses: readonly string[], now = new Date()): LocalCertificate {
  const names = localNames(addresses);
  const signKey = createPrivateKey(ca.issuerKey);
  const issuer = new X509Certificate(ca.issuer);
  const id = issuer.subject.match(/Aussteller ([0-9a-f]{8})/)?.[1] ?? '';
  const server = keyPair();
  const leaf = certificate({
    subject: distinguishedName('Ticketsystem Webserver'), issuer: distinguishedName(`Ticketsystem Aussteller ${id}`), publicKey: server.publicKey, signKey,
    authority: keyId(issuer.publicKey), days: CERTIFICATE_DAYS, now,
    extensions: [extension(OID.basicConstraints, true, sequence()), DIGITAL_SIGNATURE,
      extension(OID.altName, false, sequence(...names.map(name => (isIpv4(name) ? der(0x87, ipBytes(name)) : der(0x82, Buffer.from(name))))))]
  });
  return { certificate: leaf + ca.issuer, privateKey: privatePem(server.privateKey) };
}

const coveredNames = (leaf: X509Certificate) => (leaf.subjectAltName ?? '').split(', ').map(entry => entry.replace(/^(DNS|IP Address):/, ''));

// Passt das vorhandene Serverzertifikat noch (Aussteller, Adressen, Schluessel, Restlaufzeit)? Es muss genau diese
// Adressen nennen: Enthielte es noch einen Namen, der inzwischen ein anderes Zertifikat hat, koennte der Webserver
// es dafuer ausliefern oder bei Let's Encrypt gar keines anfordern.
export function certificateUsable(ca: LocalCa, current: LocalCertificate, addresses: readonly string[], now = new Date()): boolean {
  try {
    const leaf = new X509Certificate(current.certificate);
    const issuer = new X509Certificate(ca.issuer);
    return leaf.verify(issuer.publicKey) && leaf.checkPrivateKey(createPrivateKey(current.privateKey))
      && new Date(leaf.validFrom) <= now && new Date(leaf.validTo).getTime() > now.getTime() + RENEW_DAYS * DAY
      && localNames(addresses).sort().join() === coveredNames(leaf).sort().join();
  } catch { return false; }
}

// Gespeicherte Stelle lesen; Beschaedigtes zaehlt als nicht vorhanden.
export function parseLocalCa(text: string): LocalCa | null {
  try {
    const value = JSON.parse(text) as Partial<LocalCa>;
    if (!Array.isArray(value.names) || ![value.root, value.issuer, value.issuerKey].every(part => typeof part === 'string')) return null;
    const ca = value as LocalCa;
    localNames(ca.names);
    const issuer = new X509Certificate(ca.issuer);
    return issuer.verify(new X509Certificate(ca.root).publicKey) && issuer.checkPrivateKey(createPrivateKey(ca.issuerKey)) ? ca : null;
  } catch { return null; }
}
