/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Systemeinstellungen > Adresse & HTTPS (nur Superadmins): Adresse, Zertifikat, vorgeschalteter Proxy und
// Anleitungen zu Systemeinstellungen > Adresse & HTTPS: Zertifikat mit certbot holen (jeder DNS-Anbieter) und
// Cloudflare-Token fuer die automatische DNS-Bestaetigung anlegen.
import { Utils } from './utils.js';
import { Lang } from './lang.js';
import { AdminBoard } from './admin-board.js';

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
// Der Name landet in Befehlen zum Kopieren: nur ein gueltiger Name, sonst das Beispiel.
export const guideHost = value => (HOST.test(value) && /[a-z]/.test(value) ? value : 'helpdesk.example.com');

const code = text => `<div class="code-copy"><pre class="update-guide-code"><code>${Utils.esc(text)}</code></pre>${AdminBoard.copyButton()}</div>`;
const step = (title, ...parts) => `<li><strong>${Utils.esc(title)}</strong>${parts.join('')}</li>`;
const text = (key, values) => `<p>${Utils.esc(values ? Lang.format(key, values) : Lang.t(key))}</p>`;

function open(id, title, intro, steps, note) {
    const modal = AdminBoard.openDialog({
        id, title: Lang.t(title), icon: 'book-open', size: 'lg',
        body: `<div class="cert-guide">${text(intro)}<ol>${steps.join('')}</ol><div class="callout callout-info">${Utils.esc(Lang.t(note))}</div></div>`
    });
    modal.querySelector('.cert-guide').addEventListener('click', AdminBoard.handleCopyClick);
}

export const CertificateGuide = {
    certbot: (address, serverAddress) => {
        const name = guideHost(address);
        const record = `_acme-challenge.${name}`;
        open('certbot-guide', 'certbotGuideTitle', 'certbotGuideIntro', [
            step(Lang.t('certbotGuideInstall'), text('certbotGuideInstallText'), code('sudo apt-get update && sudo apt-get install -y certbot')),
            step(Lang.t('certbotGuideRequest'), text('certbotGuideRequestText'), code(`sudo certbot certonly --manual --preferred-challenges dns --cert-name ${name} -d ${name}`)),
            step(Lang.t('certbotGuideRecord'), text('certbotGuideRecordText'), code(record), text('certbotGuideRecordCheck'), code(`nslookup -type=TXT ${record} 1.1.1.1`), text('certbotGuideRecordDone')),
            step(Lang.t('certbotGuideFiles'), text('certbotGuideFilesText'),
                code(`sudo install -m 600 -o "$(id -un)" /etc/letsencrypt/live/${name}/fullchain.pem /etc/letsencrypt/live/${name}/privkey.pem "$HOME/"`)),
            step(Lang.t('certbotGuideUpload'), text('certbotGuideUploadText', { name }), code('rm "$HOME/fullchain.pem" "$HOME/privkey.pem"')),
            step(Lang.t('certGuideDns'), text('certGuideDnsText', { name, address: serverAddress || '–' })),
            step(Lang.t('certbotGuideRenew'), text('certbotGuideRenewText'))
        ], 'certbotGuideNote');
    },
    cloudflare: (address, serverAddress) => {
        const name = guideHost(address);
        open('cloudflare-guide', 'cloudflareGuideTitle', 'cloudflareGuideIntro', [
            step(Lang.t('cloudflareGuideOpen'), text('cloudflareGuideOpenText')),
            step(Lang.t('cloudflareGuidePermissions'), text('cloudflareGuidePermissionsText')),
            step(Lang.t('cloudflareGuideZone'), text('cloudflareGuideZoneText')),
            step(Lang.t('cloudflareGuideCopy'), text('cloudflareGuideCopyText')),
            step(Lang.t('certGuideDns'), text('certGuideDnsText', { name, address: serverAddress || '–' })),
            step(Lang.t('cloudflareGuideFirewall'), text('cloudflareGuideFirewallText'))
        ], 'cloudflareGuideNote');
    }
};
