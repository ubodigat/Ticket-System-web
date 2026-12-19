// Anleitungen zu certbot und Cloudflare: Alles mit Kopierknopf muss so, wie es dasteht, ausfuehrbar sein.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CertificateGuide } from '../../web/js/certificate-guide.js';
import { de } from '../../web/js/lang/de.js';
import { en } from '../../web/js/lang/en.js';

const dialog = vi.hoisted(() => ({ texts: {} as Record<string, string>, input: { value: '', oninput: () => undefined }, list: { innerHTML: '' } }));
vi.mock('../../web/js/utils.js', () => ({ Utils: { esc: (value: unknown) => String(value) } }));
vi.mock('../../web/js/lang.js', () => ({ Lang: {
  t: (key: string) => dialog.texts[key],
  format: (key: string, values: Record<string, string>) => dialog.texts[key]!.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
} }));
vi.mock('../../web/js/admin-board.js', () => ({ AdminBoard: {
  copyButton: () => '', handleCopyClick: () => undefined,
  serverCommand: (script: string, args = '') => `bash /opt/ticket-system/${script}${args ? ` ${args}` : ''}`,
  openDialog: () => ({ querySelector: (selector: string) => selector.endsWith(' ol') ? dialog.list
    : selector.startsWith('#') ? dialog.input : { addEventListener: () => undefined } })
} }));

const NAME = 'helpdesk.example.com';
const IMPORT = `bash /opt/ticket-system/app/scripts/import-certificate.sh ${NAME}`;
const commands = () => [...dialog.list.innerHTML.matchAll(/<code>([\s\S]*?)<\/code>/g)].map(match => match[1]!);

describe('Anleitungen fuer Zertifikate', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {});
    dialog.input.value = NAME;
    dialog.texts = de;
  });

  it.each([['certbot', de], ['certbot', en], ['cloudflare', de], ['cloudflare', en]] as const)('%s zeigt nur vollstaendige Befehle', (guide, texts) => {
    dialog.texts = texts;
    CertificateGuide[guide]('192.0.2.10', 8443);
    const values = [`_acme-challenge.${NAME}`, `/etc/letsencrypt/live/${NAME}/`]; // Name und Ordner, keine Befehle
    const shown = commands().filter(text => !values.includes(text));
    expect(shown.length).toBeGreaterThan(3);
    for (const command of shown) expect(command).toMatch(/^(apt-get|bash|certbot|curl|curl\.exe|nslookup|openssl) /);
    expect(shown).toContain(`curl -I https://${NAME}:8443/`);
    expect(dialog.list.innerHTML).not.toMatch(/undefined|\{(name|address)\}/);
  });

  it('erneuert und uebernimmt das Zertifikat mit einem einzigen Befehl', () => {
    CertificateGuide.certbot('192.0.2.10');
    const renew = commands().at(-1)!;
    // Ohne --force-renewal behaelt certbot bei mehr als 30 Tagen Restlaufzeit das alte Zertifikat.
    expect(renew).toBe(`certbot certonly --manual --preferred-challenges dns --cert-name ${NAME} -d ${NAME} --force-renewal && ${IMPORT}`);
    expect(commands()).toContain(IMPORT);
  });
});
