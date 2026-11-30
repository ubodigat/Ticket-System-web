/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Erreichbarkeit waehlen: gemeinsames Formular fuer den Setup-Assistenten und fuer
// Systemeinstellungen > Domain & HTTPS. Eigenstaendig (keine Abhaengigkeit von lang.js/store.js), damit
// die schlanke Setup-Seite es ohne Anmeldung laden kann. Gepruefte Werte gehen an den Server, der sie
// erneut prueft (apps/server/src/domain/webAccess.ts) und an den Host-Dienst ops/host-web weitergibt.

const TEXT = {
    de: {
        variantsTitle: 'Wie soll das Ticketsystem erreichbar sein?',
        groupLocal: 'Nur im eigenen Netz',
        groupPublic: 'Öffentlich erreichbar',
        ip: 'Über die IP-Adresse',
        ipHint: 'Sofort nutzbar, kein DNS nötig. Das Zertifikat stammt von der internen Zertifizierungsstelle (CA) des Ticketsystems.',
        dns: 'Eigener DNS-Name, Zertifikat zum Herunterladen',
        dnsHint: 'Ein Eintrag im eigenen DNS-Server (z. B. helpdesk.firma.intern). Das Zertifikat erstellt das Ticketsystem; die CA lädst du herunter und verteilst sie an die Arbeitsplätze.',
        dnsCustom: 'Eigener DNS-Name, eigenes Zertifikat',
        dnsCustomHint: 'Ein Eintrag im eigenen DNS-Server und ein Zertifikat aus eurer Firmen-PKI. Dann gibt es keine Zertifikatswarnung, sofern die Firmen-CA verteilt ist.',
        mdns: 'Name im Ticketsystem (.local)',
        mdnsHint: 'Ohne DNS-Server: Der Server meldet einen Namen wie „helpdesk.local“ selbst im Netz an.',
        mdnsUnavailable: 'Auf diesem Server nicht verfügbar (avahi fehlt).',
        company: 'Über die Firmen-Firewall',
        companyHint: 'Der Server steht im Firmennetz und wird über die Firewall, einen Reverse Proxy oder einen Zero-Trust-Tunnel veröffentlicht.',
        internet: 'Direkt im Internet mit eigener Domain',
        internetHint: 'Der Server hat eine öffentliche IP (z. B. ein gemieteter Server). Das Zertifikat kommt automatisch von Let’s Encrypt.',
        companyNat: 'Portweiterleitung (NAT)',
        companyNatHint: 'Die Firewall leitet Port 443 an diesen Server weiter. Zertifikat automatisch von Let’s Encrypt.',
        companyProxy: 'Reverse Proxy / WAF',
        companyProxyHint: 'Ein vorhandener Proxy (z. B. nginx, Nginx Proxy Manager, Traefik, Sophos, FortiGate) übernimmt HTTPS.',
        companyTunnel: 'Zero-Trust-Tunnel (Cloudflare)',
        companyTunnelHint: 'Keine eingehenden Ports nötig. Der Server verbindet sich selbst nach außen.',
        address: 'IP-Adresse des Servers',
        domain: 'DNS-Name',
        domainPublic: 'Domain',
        mdnsName: 'Name',
        email: 'E-Mail-Adresse für Let’s Encrypt (Ablaufwarnungen)',
        certificate: 'Zertifikat mit Zwischenzertifikaten (PEM: .crt, .pem)',
        privateKey: 'Privater Schlüssel, unverschlüsselt (PEM: .key, .pem)',
        trustedProxy: 'IP-Adresse des Reverse Proxys',
        trustedProxyLocal: 'Der Proxy läuft auf diesem Server',
        tunnelToken: 'Tunnel-Token',
        tunnelTokenKeep: 'Leer lassen, um den hinterlegten Token zu behalten.',
        ports: 'Ports',
        httpsPort: 'HTTPS-Port',
        httpPortProxy: 'Port, den der Proxy anspricht (HTTPS)',
        portsHint: 'Standard 443. Es gibt nur HTTPS – Port 80 bleibt geschlossen. Ein anderer Port steht dann in der Adresse, z. B. https://helpdesk.local:8443.',
        modulesTitle: 'Zusatzfunktionen',
        office: 'Office-Ansicht (Word, Excel, PowerPoint lesen)',
        officeHint: 'Braucht etwa 4 GB zusätzlichen Arbeitsspeicher und beim Einschalten einmal Internet zum Herunterladen.',
        officeMode: 'Erreichbar über',
        officeModePort: 'Eigenen Port (kein zweiter DNS-Eintrag)',
        officeModeSubdomain: 'Eigene Subdomain',
        officePort: 'Office-Port',
        officeDomain: 'Office-Subdomain',
        antivirus: 'Virenscan für Anhänge (ClamAV)',
        antivirusHint: 'Braucht etwa 1–2 GB Arbeitsspeicher; der erste Start dauert einige Minuten.',
        nextTitle: 'Was danach zu tun ist',
        nextCa: 'Die CA des Ticketsystems einmal auf den Arbeitsplätzen als vertrauenswürdige Stammzertifizierungsstelle einrichten (Download nach der Umstellung). Windows: Doppelklick › Zertifikat installieren › „Vertrauenswürdige Stammzertifizierungsstellen“, im Unternehmen per Gruppenrichtlinie. macOS: Schlüsselbund › „Immer vertrauen“. iPhone/iPad: Profil installieren, dann unter Info › Zertifikatsvertrauen einschalten. Android: Einstellungen › Sicherheit › CA-Zertifikat installieren. Firefox nutzt eine eigene Zertifikatsverwaltung.',
        nextIpPasskeys: 'Passkeys funktionieren nur mit einem Namen, nicht mit einer IP-Adresse.',
        nextDns: 'Im DNS-Server einen A-Eintrag anlegen: {domain} → {server}.',
        nextCustom: 'Das Zertifikat muss {domain} enthalten. Vor dem Ablauf hier ein neues hochladen.',
        nextMdns: 'Funktioniert unter Windows 10/11, macOS, iOS/iPadOS und Linux (Avahi), aber nur im selben Netzsegment – nicht über VPN oder Router hinweg.',
        nextNat: 'Öffentlicher DNS-Eintrag {domain} → öffentliche IP der Firewall. In der Firewall TCP 443 an {server} weiterleiten. Let’s Encrypt prüft über Port 443; Port 80 bleibt geschlossen.',
        nextInternet: 'Öffentlicher DNS-Eintrag (A/AAAA) {domain} → öffentliche IP dieses Servers. Port 443 muss von außen erreichbar sein; Port 80 wird nicht gebraucht.',
        nextProxy: 'Der Proxy leitet https://{domain} per HTTPS an https://{upstream} weiter und prüft dabei das Zertifikat des Ticketsystems: Name {domain}, ausgestellt von dessen CA (nach der Umstellung unter https://{domain}/ticket-system-ca.crt bzw. in den Systemeinstellungen). Host-Header unverändert lassen, X-Forwarded-For setzen, WebSockets erlauben und Anfragen nicht in der Größe begrenzen. Nur {proxy} darf diesen Server erreichen.',
        nextProxyNginx: 'Beispiel für nginx:',
        nextTunnel: 'Im Cloudflare-Dashboard unter Zero Trust › Networks › Tunnels einen Tunnel anlegen und nur den Token hier einfügen. Je Hostname ({hosts}) eine Route vom Typ HTTPS mit der URL caddy:443 anlegen und unter „Additional application settings“ › TLS „Origin Server Name“ auf diesen Hostnamen und „CA Pool“ auf /etc/ticket-system/ca.crt setzen. Die TLS-Prüfung („No TLS Verify“) eingeschaltet lassen.',
        nextOfficePort: 'Office ist danach unter https://{host}:{port} erreichbar. Port {port} gegebenenfalls in der Firewall freigeben.',
        nextOfficeSubdomain: 'Für {office} ebenfalls einen DNS-Eintrag bzw. eine Proxy- oder Tunnel-Route anlegen.',
        nextOffline: 'Ohne Internet funktionieren alle lokalen Varianten. Let’s Encrypt sowie das Einschalten von Office und Virenscan brauchen Internet.',
        nextConfirm: 'Nach dem Anwenden öffnest du die neue Adresse und bestätigst sie dort. Ohne Bestätigung stellt der Server nach 10 Minuten automatisch auf den bisherigen Stand zurück.',
        errAddress: 'Bitte eine IP-Adresse des Servers wählen.',
        errDomain: 'Bitte einen gültigen DNS-Namen eingeben (z. B. helpdesk.firma.de, ohne https:// und ohne Port).',
        errLocalName: '.local-Namen bitte über „Name im Ticketsystem (.local)“ einrichten.',
        errMdns: 'Nur Buchstaben, Ziffern und Bindestriche (z. B. helpdesk).',
        errEmail: 'Bitte eine gültige E-Mail-Adresse eingeben.',
        errProxy: 'Bitte die IPv4-Adresse des Proxys eingeben (oder ein Netz von /16 bis /32).',
        errPort: 'Der HTTPS-Port muss zwischen 1 und 65535 liegen. Mit Let’s Encrypt ist nur Port 443 möglich.',
        errCertificate: 'Bitte Zertifikat und Schlüssel als PEM-Dateien auswählen.',
        errToken: 'Bitte den Tunnel-Token einfügen.',
        errOffice: 'Bitte einen gültigen, freien Office-Port bzw. eine eigene Office-Subdomain angeben.',
        serverAddress: 'IP des Servers'
    },
    en: {
        variantsTitle: 'How should the ticket system be reachable?',
        groupLocal: 'Own network only',
        groupPublic: 'Publicly reachable',
        ip: 'Via the IP address',
        ipHint: 'Ready immediately, no DNS needed. The certificate comes from the internal certificate authority (CA) of the ticket system.',
        dns: 'Own DNS name, certificate to download',
        dnsHint: 'An entry in your own DNS server (e.g. helpdesk.company.internal). The ticket system creates the certificate; download its CA and distribute it to the workstations.',
        dnsCustom: 'Own DNS name, own certificate',
        dnsCustomHint: 'An entry in your own DNS server and a certificate from your company PKI. No certificate warning once the company CA is distributed.',
        mdns: 'Name in the ticket system (.local)',
        mdnsHint: 'Without a DNS server: the server announces a name such as "helpdesk.local" in the network itself.',
        mdnsUnavailable: 'Not available on this server (avahi missing).',
        company: 'Through the company firewall',
        companyHint: 'The server is in the company network and is published through the firewall, a reverse proxy or a Zero Trust tunnel.',
        internet: 'Directly on the internet with an own domain',
        internetHint: 'The server has a public IP (e.g. a rented server). The certificate is issued automatically by Let’s Encrypt.',
        companyNat: 'Port forwarding (NAT)',
        companyNatHint: 'The firewall forwards port 443 to this server. Certificate from Let’s Encrypt automatically.',
        companyProxy: 'Reverse proxy / WAF',
        companyProxyHint: 'An existing proxy (e.g. nginx, Nginx Proxy Manager, Traefik, Sophos, FortiGate) handles HTTPS.',
        companyTunnel: 'Zero Trust tunnel (Cloudflare)',
        companyTunnelHint: 'No inbound ports needed. The server connects outwards itself.',
        address: 'IP address of the server',
        domain: 'DNS name',
        domainPublic: 'Domain',
        mdnsName: 'Name',
        email: 'Email address for Let’s Encrypt (expiry warnings)',
        certificate: 'Certificate including intermediates (PEM: .crt, .pem)',
        privateKey: 'Private key, unencrypted (PEM: .key, .pem)',
        trustedProxy: 'IP address of the reverse proxy',
        trustedProxyLocal: 'The proxy runs on this server',
        tunnelToken: 'Tunnel token',
        tunnelTokenKeep: 'Leave empty to keep the stored token.',
        ports: 'Ports',
        httpsPort: 'HTTPS port',
        httpPortProxy: 'Port the proxy connects to (HTTPS)',
        portsHint: 'Default 443. Only HTTPS is offered – port 80 stays closed. Another port becomes part of the address, e.g. https://helpdesk.local:8443.',
        modulesTitle: 'Additional features',
        office: 'Office view (read Word, Excel, PowerPoint)',
        officeHint: 'Needs about 4 GB of additional memory and internet access once when it is switched on (download).',
        officeMode: 'Reachable via',
        officeModePort: 'Own port (no second DNS entry)',
        officeModeSubdomain: 'Own subdomain',
        officePort: 'Office port',
        officeDomain: 'Office subdomain',
        antivirus: 'Virus scan for attachments (ClamAV)',
        antivirusHint: 'Needs about 1–2 GB of memory; the first start takes a few minutes.',
        nextTitle: 'What to do afterwards',
        nextCa: 'Install the ticket system CA once on the workstations as a trusted root certificate authority (download after the change). Windows: double-click › Install certificate › "Trusted Root Certification Authorities", in companies via group policy. macOS: Keychain › "Always Trust". iPhone/iPad: install the profile, then enable it under About › Certificate Trust Settings. Android: Settings › Security › Install CA certificate. Firefox uses its own certificate store.',
        nextIpPasskeys: 'Passkeys only work with a name, not with an IP address.',
        nextDns: 'Create an A record in the DNS server: {domain} → {server}.',
        nextCustom: 'The certificate must contain {domain}. Upload a new one here before it expires.',
        nextMdns: 'Works on Windows 10/11, macOS, iOS/iPadOS and Linux (Avahi), but only within the same network segment -- not across VPNs or routers.',
        nextNat: 'Public DNS record {domain} → public IP of the firewall. Forward TCP 443 to {server} in the firewall. Let’s Encrypt validates over port 443; port 80 stays closed.',
        nextInternet: 'Public DNS record (A/AAAA) {domain} → public IP of this server. Port 443 must be reachable from outside; port 80 is not needed.',
        nextProxy: 'The proxy forwards https://{domain} over HTTPS to https://{upstream} and verifies the ticket system’s certificate: name {domain}, issued by its CA (after the change at https://{domain}/ticket-system-ca.crt or in the system settings). Keep the Host header, set X-Forwarded-For, allow WebSockets and do not limit request sizes. Only {proxy} may reach this server.',
        nextProxyNginx: 'Example for nginx:',
        nextTunnel: 'In the Cloudflare dashboard under Zero Trust › Networks › Tunnels create a tunnel and paste only its token here. For each hostname ({hosts}) add a route of type HTTPS with the URL caddy:443 and under “Additional application settings” › TLS set “Origin Server Name” to that hostname and “CA Pool” to /etc/ticket-system/ca.crt. Keep TLS verification on (“No TLS Verify” off).',
        nextOfficePort: 'Office will be reachable at https://{host}:{port}. Allow port {port} in the firewall if needed.',
        nextOfficeSubdomain: 'Also create a DNS record or a proxy or tunnel route for {office}.',
        nextOffline: 'All local variants work without internet. Let’s Encrypt as well as switching on Office and the virus scan need internet access.',
        nextConfirm: 'After applying, open the new address and confirm it there. Without confirmation the server returns to the previous state automatically after 10 minutes.',
        errAddress: 'Please choose an IP address of the server.',
        errDomain: 'Please enter a valid DNS name (e.g. helpdesk.company.com, without https:// and without a port).',
        errLocalName: 'Please set up .local names via "Name in the ticket system (.local)".',
        errMdns: 'Only letters, digits and hyphens (e.g. helpdesk).',
        errEmail: 'Please enter a valid email address.',
        errProxy: 'Please enter the IPv4 address of the proxy (or a network between /16 and /32).',
        errPort: 'The HTTPS port must be between 1 and 65535. With Let’s Encrypt only port 443 is possible.',
        errCertificate: 'Please choose the certificate and the key as PEM files.',
        errToken: 'Please paste the tunnel token.',
        errOffice: 'Please enter a valid, free Office port or an own Office subdomain.',
        serverAddress: 'server IP'
    }
};

const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/;
const PROXY_RE = /^(?!0\.|127\.|255\.)(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(\/(1[6-9]|2\d|3[0-2]))?$/;
const DIRECT = ['ip', 'dns', 'dns-custom', 'mdns', 'company-nat', 'internet'];

const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const isPort = value => Number.isInteger(value) && value >= 1 && value <= 65535;
const readFileText = file => new Promise((resolve, reject) => {
    if (!file) return resolve('');
    if (file.size > 65536) return reject(new Error('too_large'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
});

export function webAccessText(lang) { return TEXT[lang === 'en' ? 'en' : 'de']; }

// Formular in "root" aufbauen. state: aktueller Stand vom Server (publicCurrentState) oder null.
export function createWebAccessForm(root, { lang = 'de', state = null, idPrefix = 'wa' } = {}) {
    const t = webAccessText(lang);
    const fmt = (key, params) => t[key].replace(/\{(\w+)\}/g, (_, name) => esc(params[name] ?? ''));
    const id = name => `${idPrefix}-${name}`;
    let current = state || {};

    const card = (variant, titleKey, hintKey, disabled = false, extra = '') => `
        <label class="wa-card${disabled ? ' is-disabled' : ''}">
            <input type="radio" name="${id('variant')}" value="${variant}" ${disabled ? 'disabled' : ''}>
            <span class="wa-card-text"><strong>${esc(t[titleKey])}</strong><span>${esc(t[hintKey])}</span>${extra}</span>
        </label>`;
    const field = (name, label, input, hint = '') => `<div class="wa-field" data-field="${name}"><label for="${id(name)}">${esc(label)}</label>${input}${hint ? `<span class="wa-hint">${esc(hint)}</span>` : ''}</div>`;
    const text = (name, attrs = '') => `<input id="${id(name)}" type="text" autocomplete="off" spellcheck="false" ${attrs}>`;
    const number = (name, placeholder) => `<input id="${id(name)}" type="number" min="1" max="65535" placeholder="${placeholder}">`;

    root.innerHTML = `
        <div class="wa-form">
            <div class="wa-title">${esc(t.variantsTitle)}</div>
            <div class="wa-group-label">${esc(t.groupLocal)}</div>
            <div class="wa-cards">
                ${card('ip', 'ip', 'ipHint')}
                ${card('dns', 'dns', 'dnsHint')}
                ${card('dns-custom', 'dnsCustom', 'dnsCustomHint')}
                ${card('mdns', 'mdns', 'mdnsHint', current.mdnsAvailable === false, current.mdnsAvailable === false ? `<em>${esc(t.mdnsUnavailable)}</em>` : '')}
            </div>
            <div class="wa-group-label">${esc(t.groupPublic)}</div>
            <div class="wa-cards">
                ${card('company', 'company', 'companyHint')}
                ${card('internet', 'internet', 'internetHint')}
            </div>
            <div class="wa-sub" data-field="company" role="radiogroup">
                ${[['company-nat', 'companyNat', 'companyNatHint'], ['company-proxy', 'companyProxy', 'companyProxyHint'], ['company-tunnel', 'companyTunnel', 'companyTunnelHint']]
                    .map(([value, title, hint]) => `<label class="wa-option"><input type="radio" name="${id('company')}" value="${value}"><span><strong>${esc(t[title])}</strong> – ${esc(t[hint])}</span></label>`).join('')}
            </div>
            <div class="wa-fields">
                ${field('address', t.address, `<select id="${id('address')}"></select>`)}
                ${field('domain', t.domain, text('domain', 'placeholder="helpdesk.example.com"'))}
                ${field('mdns', t.mdnsName, `<span class="wa-suffix">${text('mdns', 'placeholder="helpdesk"')}<span>.local</span></span>`)}
                ${field('certificate', t.certificate, `<input id="${id('certificate')}" type="file" accept=".crt,.pem,.cer">`)}
                ${field('privateKey', t.privateKey, `<input id="${id('privateKey')}" type="file" accept=".key,.pem">`)}
                ${field('email', t.email, `<input id="${id('email')}" type="email" autocomplete="off" placeholder="it@example.com">`)}
                ${field('trustedProxy', t.trustedProxy, text('trustedProxy', 'placeholder="192.0.2.10"') + `<label class="wa-option"><input type="checkbox" id="${id('proxyLocal')}"><span>${esc(t.trustedProxyLocal)}</span></label>`)}
                ${field('tunnelToken', t.tunnelToken, `<input id="${id('tunnelToken')}" type="password" autocomplete="off" spellcheck="false">`, current.webMode === 'tunnel' ? t.tunnelTokenKeep : '')}
                ${field('httpsPort', t.httpsPort, number('httpsPort', '443'), t.portsHint)}
            </div>
            <div class="wa-title">${esc(t.modulesTitle)}</div>
            <label class="wa-option"><input type="checkbox" id="${id('office')}"><span><strong>${esc(t.office)}</strong> – ${esc(t.officeHint)}</span></label>
            <div class="wa-fields" data-field="officeOptions">
                ${field('officeMode', t.officeMode, `<select id="${id('officeMode')}"><option value="port">${esc(t.officeModePort)}</option><option value="subdomain">${esc(t.officeModeSubdomain)}</option></select>`)}
                ${field('officePort', t.officePort, number('officePort', '8443'))}
                ${field('officeDomain', t.officeDomain, text('officeDomain', 'placeholder="office.example.com"'))}
            </div>
            <label class="wa-option"><input type="checkbox" id="${id('antivirus')}"><span><strong>${esc(t.antivirus)}</strong> – ${esc(t.antivirusHint)}</span></label>
            <div class="wa-next" aria-live="polite"></div>
            <div class="wa-errors" role="alert" hidden></div>
        </div>`;

    const el = name => root.querySelector(`#${id(name)}`);
    const show = (name, visible) => { const node = root.querySelector(`[data-field="${name}"]`); if (node) node.hidden = !visible; };
    const variantInput = () => root.querySelector(`input[name="${id('variant')}"]:checked`);
    const variant = () => {
        const chosen = variantInput()?.value || 'ip';
        if (chosen !== 'company') return chosen;
        return root.querySelector(`input[name="${id('company')}"]:checked`)?.value || 'company-nat';
    };
    const num = name => (el(name).value.trim() === '' ? null : Number(el(name).value));

    // Vorbelegung aus dem aktuellen Stand.
    const fill = () => {
        const select = el('address');
        const addresses = current.addresses?.length ? current.addresses : [];
        select.innerHTML = addresses.map(address => `<option value="${esc(address)}">${esc(address)}</option>`).join('');
        const v = current.variant || (current.webMode === 'proxy' ? 'company-proxy' : current.webMode === 'tunnel' ? 'company-tunnel' : 'ip');
        const top = v.startsWith('company-') ? 'company' : v;
        const radio = root.querySelector(`input[name="${id('variant')}"][value="${top}"]`);
        if (radio && !radio.disabled) radio.checked = true; else root.querySelector(`input[name="${id('variant')}"][value="ip"]`).checked = true;
        root.querySelector(`input[name="${id('company')}"][value="${v.startsWith('company-') ? v : 'company-nat'}"]`).checked = true;
        const domain = current.domain || '';
        if (/^[0-9.]+$/.test(domain)) { if (addresses.includes(domain)) select.value = domain; }
        else if (domain.endsWith('.local')) el('mdns').value = domain.slice(0, -'.local'.length);
        else el('domain').value = domain;
        el('email').value = current.email || '';
        const proxy = current.trustedProxy || '';
        if (v === 'company-proxy' && proxy && !proxy.startsWith('172.30.')) el('trustedProxy').value = proxy.replace(/\/32$/, '');
        el('proxyLocal').checked = v === 'company-proxy' && proxy.startsWith('172.30.');
        if (current.httpsPort && (DIRECT.includes(v) || v === 'company-proxy')) el('httpsPort').value = String(current.httpsPort);
        el('office').checked = !!current.office?.enabled;
        el('officeMode').value = current.office?.mode === 'subdomain' ? 'subdomain' : 'port';
        if (current.office?.port) el('officePort').value = String(current.office.port);
        el('officeDomain').value = current.office?.domain || '';
        el('antivirus').checked = !!current.antivirus;
    };

    const serverIp = () => current.addresses?.[0] || t.serverAddress;
    const update = () => {
        const v = variant();
        const direct = DIRECT.includes(v);
        show('company', variantInput()?.value === 'company');
        show('address', v === 'ip');
        show('domain', !['ip', 'mdns'].includes(v));
        root.querySelector(`[data-field="domain"] label`).textContent = ['dns', 'dns-custom'].includes(v) ? t.domain : t.domainPublic;
        show('mdns', v === 'mdns');
        show('certificate', v === 'dns-custom');
        show('privateKey', v === 'dns-custom');
        show('email', v === 'company-nat' || v === 'internet');
        show('trustedProxy', v === 'company-proxy');
        el('trustedProxy').disabled = el('proxyLocal').checked;
        show('tunnelToken', v === 'company-tunnel');
        // Nur HTTPS. Der Tunnel spricht Caddy intern an und braucht keinen Port nach aussen.
        show('httpsPort', direct || v === 'company-proxy');
        root.querySelector(`[data-field="httpsPort"] label`).textContent = v === 'company-proxy' ? t.httpPortProxy : t.httpsPort;
        // Office: lokal und mit eigenem Zertifikat nur ueber einen eigenen Port, hinter Proxy/Tunnel nur Subdomain.
        const officeMode = el('officeMode');
        const portOnly = ['ip', 'mdns', 'dns-custom'].includes(v);
        const subdomainOnly = v === 'company-proxy' || v === 'company-tunnel';
        officeMode.querySelector('option[value="port"]').disabled = subdomainOnly;
        officeMode.querySelector('option[value="subdomain"]').disabled = portOnly;
        if (portOnly) officeMode.value = 'port';
        if (subdomainOnly) officeMode.value = 'subdomain';
        show('officeOptions', el('office').checked);
        show('officePort', officeMode.value === 'port');
        show('officeDomain', officeMode.value === 'subdomain');
        renderNext();
    };

    const hostForDisplay = () => {
        const v = variant();
        if (v === 'ip') return el('address').value || serverIp();
        if (v === 'mdns') return `${el('mdns').value.trim().toLowerCase() || 'helpdesk'}.local`;
        return el('domain').value.trim().toLowerCase() || 'helpdesk.example.com';
    };
    const renderNext = () => {
        const v = variant();
        const host = hostForDisplay();
        const items = [];
        const internalCa = ['ip', 'dns', 'mdns'].includes(v);
        if (v === 'dns') items.push(fmt('nextDns', { domain: host, server: serverIp() }));
        if (v === 'dns-custom') items.push(fmt('nextDns', { domain: host, server: serverIp() }), fmt('nextCustom', { domain: host }));
        if (v === 'mdns') items.push(esc(t.nextMdns));
        if (internalCa) items.push(esc(t.nextCa));
        if (v === 'ip') items.push(esc(t.nextIpPasskeys));
        if (v === 'company-nat') items.push(fmt('nextNat', { domain: host, server: serverIp() }));
        if (v === 'internet') items.push(fmt('nextInternet', { domain: host }));
        let code = '';
        if (v === 'company-proxy') {
            const port = num('httpsPort') || 443;
            const upstream = `${el('proxyLocal').checked ? '127.0.0.1' : serverIp()}:${port}`;
            items.push(fmt('nextProxy', { domain: host, upstream, proxy: el('proxyLocal').checked ? '127.0.0.1' : (el('trustedProxy').value.trim() || '…') }));
            code = `<p>${esc(t.nextProxyNginx)}</p><pre class="wa-code"><code>${esc(`server {\n    listen 443 ssl;\n    http2 on;\n    server_name ${host};\n    # ssl_certificate / ssl_certificate_key: Zertifikat des Proxys\n    client_max_body_size 0;\n\n    location / {\n        proxy_pass https://${upstream};\n        # Nur HTTPS bis zum Ticketsystem, Zertifikat wird geprueft (CA unter /ticket-system-ca.crt).\n        proxy_ssl_server_name on;\n        proxy_ssl_name ${host};\n        proxy_ssl_verify on;\n        proxy_ssl_trusted_certificate /etc/nginx/ticket-system-ca.crt;\n        proxy_http_version 1.1;\n        proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto https;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection "upgrade";\n        proxy_read_timeout 300s;\n        proxy_send_timeout 300s;\n    }\n}`)}</code></pre>`;
        }
        if (v === 'company-tunnel') {
            const hosts = [host, ...(el('office').checked && el('officeDomain').value.trim() ? [el('officeDomain').value.trim().toLowerCase()] : [])];
            items.push(fmt('nextTunnel', { hosts: hosts.join(', ') }));
        }
        if (el('office').checked) {
            if (el('officeMode').value === 'port') items.push(fmt('nextOfficePort', { host, port: num('officePort') || 8443 }));
            else items.push(fmt('nextOfficeSubdomain', { office: el('officeDomain').value.trim().toLowerCase() || `office.${host}` }));
        }
        items.push(esc(t.nextOffline), esc(t.nextConfirm));
        root.querySelector('.wa-next').innerHTML = `<div class="wa-title">${esc(t.nextTitle)}</div><ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>${code}`;
    };

    // Liest und prueft alle Eingaben. Liefert { config } oder { errors: [Text, ...] }.
    const read = async () => {
        const v = variant();
        const errors = [];
        const config = { variant: v };
        const domain = el('domain').value.trim().toLowerCase().replace(/\.$/, '');
        if (v === 'ip') { config.address = el('address').value; if (!config.address) errors.push(t.errAddress); }
        else if (v === 'mdns') {
            const label = el('mdns').value.trim().toLowerCase().replace(/\.local$/, '');
            if (!LABEL_RE.test(label)) errors.push(t.errMdns);
            config.domain = `${label}.local`;
        } else {
            if (!HOST_RE.test(domain) || /^[0-9.]+$/.test(domain)) errors.push(t.errDomain);
            else if (domain.endsWith('.local')) errors.push(t.errLocalName);
            config.domain = domain;
        }
        if (v === 'company-nat' || v === 'internet') {
            config.email = el('email').value.trim();
            if (!EMAIL_RE.test(config.email)) errors.push(t.errEmail);
        }
        if (v === 'company-proxy') {
            config.trustedProxy = el('proxyLocal').checked ? 'local' : el('trustedProxy').value.trim();
            if (config.trustedProxy !== 'local' && !PROXY_RE.test(config.trustedProxy)) errors.push(t.errProxy);
        }
        if (v === 'company-tunnel') {
            const token = el('tunnelToken').value.trim();
            if (token) config.tunnelToken = token;
            else if (current.webMode !== 'tunnel') errors.push(t.errToken);
        }
        if (v === 'dns-custom') {
            try {
                config.certificate = await readFileText(el('certificate').files?.[0]);
                config.privateKey = await readFileText(el('privateKey').files?.[0]);
            } catch { config.certificate = ''; }
            if (!/-----BEGIN CERTIFICATE-----/.test(config.certificate || '') || !/PRIVATE KEY-----/.test(config.privateKey || '')) errors.push(t.errCertificate);
        }
        const https = DIRECT.includes(v) || v === 'company-proxy' ? num('httpsPort') : null;
        if (https !== null) config.httpsPort = https;
        const effectiveHttps = https ?? 443;
        // Let's Encrypt prueft nur ueber Port 443 (TLS-ALPN), eine HTTP-Pruefung gibt es nicht.
        if ((https !== null && !isPort(https)) || ((v === 'company-nat' || v === 'internet') && effectiveHttps !== 443)) errors.push(t.errPort);
        if (el('office').checked) {
            const mode = el('officeMode').value === 'subdomain' ? 'subdomain' : 'port';
            config.office = { enabled: true, mode };
            if (mode === 'port') {
                config.office.port = num('officePort') ?? 8443;
                if (!isPort(config.office.port) || config.office.port === effectiveHttps) errors.push(t.errOffice);
            } else {
                const officeDomain = el('officeDomain').value.trim().toLowerCase().replace(/\.$/, '') || `office.${config.domain}`;
                if (!HOST_RE.test(officeDomain) || officeDomain === config.domain) errors.push(t.errOffice);
                config.office.domain = officeDomain;
            }
        } else {
            config.office = { enabled: false, mode: 'port' };
        }
        config.antivirus = el('antivirus').checked;
        const box = root.querySelector('.wa-errors');
        box.hidden = !errors.length;
        box.innerHTML = errors.map(error => `<div>${esc(error)}</div>`).join('');
        return errors.length ? { errors } : { config };
    };

    fill();
    root.addEventListener('change', update);
    root.addEventListener('input', update);
    update();
    return { read, refresh(state) { current = state || {}; fill(); update(); }, variant };
}
