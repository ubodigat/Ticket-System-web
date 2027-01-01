/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Anleitungen zu Systemeinstellungen > Adresse & HTTPS: Zertifikat mit certbot holen (jeder DNS-Anbieter) und
// Cloudflare-Token fuer die automatische DNS-Bestaetigung anlegen. Das Domain-Feld ist immer leer: Text und Befehle
// enthalten nur, was hier eingetippt wird, nie eine Adresse aus den Einstellungen.
import { Utils } from './utils.js';
import { Lang } from './lang.js';
import { AdminBoard } from './admin-board.js';

// Alle Namen duerfen mit "https://" und Pfad hineinkopiert werden -- uebernommen wird nur der Name.
export const cleanAddress = value => value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
// Der Name landet in Befehlen zum Kopieren: nur ein gueltiger Name, sonst der Platzhalter.
export const guideHost = value => { const name = cleanAddress(value); return HOST.test(name) && /[a-z]/.test(name) ? name : Lang.t('certGuidePlaceholder'); };

const code = text => `<div class="code-copy"><pre class="update-guide-code"><code>${Utils.esc(text)}</code></pre>${AdminBoard.copyButton()}</div>`;
const step = (title, ...parts) => `<li><strong>${Utils.esc(title)}</strong>${parts.join('')}</li>`;
const text = (key, values) => `<p>${Utils.esc(values ? Lang.format(key, values) : Lang.t(key))}</p>`;

function open(id, title, intro, steps, note) {
    const modal = AdminBoard.openDialog({
        id, title: Lang.t(title), icon: 'book-open', size: 'lg',
        body: `<div class="cert-guide">${text(intro)}
            <div class="field"><label for="${id}-domain">${Utils.esc(Lang.t('certGuideDomain'))}</label>
                <input id="${id}-domain" type="text" maxlength="300" autocomplete="off" spellcheck="false" placeholder="helpdesk.example.com">
                <p class="hint">${Utils.esc(Lang.t('certGuideDomainHint'))}</p></div>
            <ol></ol><div class="callout callout-info">${Utils.esc(Lang.t(note))}</div></div>`
    });
    const input = modal.querySelector(`#${id}-domain`);
    const render = () => {
        modal.querySelector('.cert-guide ol').innerHTML = steps(guideHost(input.value)).join('');
        if (window.lucide) lucide.createIcons();
    };
    input.oninput = render;
    render();
    modal.querySelector('.cert-guide').addEventListener('click', AdminBoard.handleCopyClick);
}

const url = (name, port) => `https://${name}${port === 443 ? '' : `:${port}`}`;
// Interner DNS-Eintrag und Endkontrolle gelten fuer beide Wege.
const dnsStep = (name, server) => step(Lang.t('certGuideDns'), text('certGuideDnsText', { name, address: server }), text('certGuideDnsClients'));
const checkStep = (name, server, port) => step(Lang.t('certGuideCheck'), text('certGuideCheckUi'),
    text('certGuideCheckServer'), code(`openssl s_client -connect ${server}:${port} -servername ${name} </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates`), text('certGuideCheckSni'),
    text('certGuideCheckClient'), code(`nslookup ${name}`), text('certGuideCheckClientDns', { address: server }),
    text('certGuideCheckWindows'), code(`curl.exe -I ${url(name, port)}/`), text('certGuideCheckUnix'), code(`curl -I ${url(name, port)}/`), text('certGuideCheckResult'));

export const CertificateGuide = {
    certbot: (serverAddress, port = 443) => open('certbot-guide', 'certbotGuideTitle', 'certbotGuideIntro', name => {
        const record = `_acme-challenge.${name}`;
        const server = serverAddress || Lang.t('certGuideServerPlaceholder');
        const request = `certbot certonly --manual --preferred-challenges dns --cert-name ${name} -d ${name}`;
        const importCommand = AdminBoard.serverCommand('app/scripts/import-certificate.sh', name);
        return [
            step(Lang.t('certbotGuideInstall'), text('certbotGuideInstallText'), code('apt-get update && apt-get install -y certbot openssl bind9-dnsutils')),
            step(Lang.t('certbotGuideRequest'), text('certbotGuideRequestText'), code(request)),
            step(Lang.t('certbotGuideRecord'), text('certbotGuideRecordText'), code(record), text('certbotGuideRecordCheck'), code(`nslookup -type=TXT ${record} 1.1.1.1`), text('certbotGuideRecordDone'), text('certbotGuideRecordOnce')),
            step(Lang.t('certbotGuideImport'), text('certbotGuideImportText'), code(importCommand), text('certbotGuideImportDone', { name }),
                text('certbotGuideImportOther'), code(`/etc/letsencrypt/live/${name}/`)),
            dnsStep(name, server),
            checkStep(name, server, port),
            // Ohne --force-renewal fragt certbot bei mehr als 30 Tagen Restlaufzeit nach und behaelt mit Enter das alte Zertifikat.
            step(Lang.t('certbotGuideRenew'), text('certbotGuideRenewText'), code(`${request} --force-renewal && ${importCommand}`),
                text('certbotGuideRenewDone'), text('certbotGuideRenewExpired', { address: url(server, port) }))
        ];
    }, 'certbotGuideNote'),
    cloudflare: (serverAddress, port = 443) => open('cloudflare-guide', 'cloudflareGuideTitle', 'cloudflareGuideIntro', name => {
        const server = serverAddress || Lang.t('certGuideServerPlaceholder');
        return [
            step(Lang.t('cloudflareGuideOpen'), text('cloudflareGuideOpenText')),
            step(Lang.t('cloudflareGuidePermissions'), text('cloudflareGuidePermissionsText')),
            step(Lang.t('cloudflareGuideZone'), text('cloudflareGuideZoneText')),
            step(Lang.t('cloudflareGuideFirewall'), text('cloudflareGuideFirewallText')),
            step(Lang.t('cloudflareGuideCopy'), text('cloudflareGuideCopyText')),
            dnsStep(name, server),
            checkStep(name, server, port)
        ];
    }, 'cloudflareGuideNote')
};
