/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Passkeys aus den Mobil-Apps. Die Relying-Party-ID bleibt die Web-Domain (WEBAUTHN_ORIGIN) -- ein Passkey gilt damit
// im Browser und in der App. Android meldet als Herkunft "android:apk-key-hash:<SHA-256 des Signaturzertifikats>";
// das wird nur akzeptiert, wenn genau dieser Fingerabdruck konfiguriert ist UND die Domain per Digital Asset Links
// (/.well-known/assetlinks.json) auf dieselbe App verweist. iOS nutzt die Web-Herkunft selbst; die Zuordnung erfolgt
// ueber apple-app-site-association (Associated Domains, setzt eine Apple-Developer-Mitgliedschaft voraus).
import type { Env } from '../config/env.js';

const fingerprints = (env: Pick<Env, 'MOBILE_ANDROID_CERT_SHA256'>) =>
  (env.MOBILE_ANDROID_CERT_SHA256 ?? '').split(',').map(value => value.trim().toUpperCase()).filter(Boolean);

/** Erlaubte Android-Herkuenfte; leer, solange Paket oder Fingerabdruck fehlen (dann keine App-Passkeys). */
export function androidPasskeyOrigins(env: Pick<Env, 'MOBILE_ANDROID_PACKAGE' | 'MOBILE_ANDROID_CERT_SHA256'>): string[] {
  if (!env.MOBILE_ANDROID_PACKAGE) return [];
  return fingerprints(env).map(hex => `android:apk-key-hash:${Buffer.from(hex.replace(/:/g, ''), 'hex').toString('base64url')}`);
}

/** Digital Asset Links: Passkeys/Anmeldedaten der Domain duerfen in genau dieser signierten App genutzt werden. */
export function assetLinks(env: Pick<Env, 'MOBILE_ANDROID_PACKAGE' | 'MOBILE_ANDROID_CERT_SHA256'>): unknown[] | null {
  const prints = fingerprints(env);
  if (!env.MOBILE_ANDROID_PACKAGE || !prints.length) return null;
  return [{
    // Nur Anmeldedaten/Passkeys teilen -- bewusst kein handle_all_urls (die App beansprucht keine Web-Links).
    relation: ['delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: env.MOBILE_ANDROID_PACKAGE, sha256_cert_fingerprints: prints }
  }];
}

/** Associated Domains fuer iOS (webcredentials). Nur mit konfigurierter Team-ID, sonst null (Datei nicht ausgeliefert). */
export function appleAppSiteAssociation(env: Pick<Env, 'MOBILE_IOS_APP_IDS'>): unknown | null {
  const apps = (env.MOBILE_IOS_APP_IDS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  return apps.length ? { webcredentials: { apps } } : null;
}
