/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Die Webseite im Hauptordner und die Demo unter demo/ sind nicht Teil der Installation, nutzen aber die echte
// Oberflaeche aus app/web. Dieser Test haelt beide mit der Anwendung zusammen.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const pages = readdirSync(ROOT).filter(name => name.endsWith('.html'));
const siteScripts = readdirSync(join(ROOT, 'site/js')).map(name => `site/js/${name}`);
const demoScripts = ['demo/sw.js', ...readdirSync(join(ROOT, 'demo/_demo')).filter(name => name.endsWith('.js')).map(name => `demo/_demo/${name}`)];

describe('Demo', () => {
  it('fuegt dieselben Stylesheets in derselben Reihenfolge zusammen wie der Server', () => {
    const sw = read('demo/sw.js');
    const list = sw.match(/const CSS_FILES = \[([^\]]*)\]/)?.[1] ?? '';
    const named = [...list.matchAll(/'([^']+)'/g)].map(match => match[1]);
    const actual = readdirSync(join(ROOT, 'app/web/css')).filter(name => name.endsWith('.css')).sort();
    expect(named).toEqual(actual);
  });

  it('laesst Ziele nur auf Seiten der Anwendung zu', () => {
    const sw = read('demo/sw.js');
    const pattern = sw.match(/const safe = (\/.+\/[a-z]*)\.test\(target\)/)?.[1];
    expect(pattern).toBeTruthy();
    const regex = new Function(`return ${pattern}`)() as RegExp;
    for (const page of pages) {
      for (const [, target] of read(page).matchAll(/data-demo-to="([^"]+)"/g)) {
        expect(regex.test(target!), `${page}: ${target}`).toBe(true);
        expect(existsSync(join(ROOT, 'app/web', target!.split(/[?#]/)[0]!)), `${page}: ${target}`).toBe(true);
      }
    }
    for (const unsafe of ['https://example.com/', '//example.com/admin.html', '../index.html', 'javascript:alert(1)']) {
      expect(regex.test(unsafe), unsafe).toBe(false);
    }
  });

  it('kennt jede Rolle, die die Webseite anbietet', () => {
    const data = read('demo/_demo/data.js');
    const roles = new Set(pages.flatMap(page => [...read(page).matchAll(/data-demo-as="([^"]+)"/g)].map(match => match[1]!)));
    expect(roles.size).toBeGreaterThan(0);
    for (const role of roles) expect(data, role).toContain(`', '${role}', '`);
  });

  it('nutzt nur erfundene Kontaktdaten', () => {
    const data = read('demo/_demo/data.js');
    const mails = [...data.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)].map(match => match[0]);
    for (const mail of mails) expect(mail.endsWith('.example'), mail).toBe(true);
    expect(data).toMatch(/@musterfirma\.example/);
    const phones = [...data.matchAll(/'\+49[^']*'/g)].map(match => match[0]);
    // 030 23125 000 bis 999 ist von der Bundesnetzagentur fuer Film und Fernsehen reserviert.
    for (const phone of phones) expect(phone, phone).toMatch(/^'\+49 30 23125-\d{3}'$/);
  });
});

describe('Webseite', () => {
  it('verweist nur auf vorhandene Dateien', () => {
    const missing: string[] = [];
    for (const page of pages) {
      for (const [, url] of read(page).matchAll(/(?:href|src)="([^"]+)"/g)) {
        if (/^(https?:|mailto:|#|data:)/.test(url!)) continue;
        const path = url!.split(/[?#]/)[0]!;
        if (path && !existsSync(join(ROOT, path))) missing.push(`${page}: ${url}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('zeigt jedes Dokument an, auf das sie verweist', () => {
    const docs = read('site/js/docs.js');
    const known = new Map([...docs.matchAll(/\{ id: '([^']+)', file: '([^']+)'/g)].map(match => [match[1]!, match[2]!]));
    expect(known.size).toBeGreaterThan(5);
    for (const file of known.values()) expect(existsSync(join(ROOT, file)), file).toBe(true);
    for (const page of pages) {
      for (const [, id] of read(page).matchAll(/doku\.html\?d=([\w-]+)/g)) expect(known.has(id!), `${page}: ${id}`).toBe(true);
    }
    const listed = readdirSync(join(ROOT, 'app/docs')).filter(name => name.endsWith('.md')).map(name => `app/docs/${name}`);
    for (const file of listed) expect([...known.values()], file).toContain(file);
  });

  it('enthaelt kein Firmenlogo einer Installation und keine fremden Quellen', () => {
    for (const file of [...pages, ...siteScripts, 'site/css/site.css']) {
      const text = read(file);
      expect(text, file).not.toContain('favicon.png');
      expect(text, file).not.toMatch(/<script[^>]+src="https?:/);
      expect(text, file).not.toMatch(/<link[^>]+href="https?:[^"]+\.css/);
    }
  });

  it('traegt den Lizenzhinweis in jedem eigenen Skript', () => {
    for (const file of [...siteScripts, ...demoScripts]) {
      expect(read(file).startsWith('/*\nThe contents of this file are subject to the Common Public Attribution License'), file).toBe(true);
    }
  });
});
