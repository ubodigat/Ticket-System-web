/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Startet die Demo: registriert den Service Worker unter demo/ und oeffnet dann die gewaehlte Rolle.
(() => {
    const status = document.querySelector('#demo-status');
    const buttons = [...document.querySelectorAll('[data-demo-as]')];
    const say = (text, state) => {
        if (!status) return;
        status.textContent = text;
        status.dataset.state = state || '';
    };
    const supported = 'serviceWorker' in navigator && window.isSecureContext;

    async function ready() {
        const registration = await navigator.serviceWorker.register('demo/sw.js', { scope: 'demo/' });
        if (registration.active) return registration;
        await new Promise(resolve => {
            const worker = registration.installing || registration.waiting;
            if (!worker) return resolve();
            worker.addEventListener('statechange', () => { if (worker.state === 'activated') resolve(); });
        });
        return registration;
    }

    function open(as, to, reset) {
        const params = new URLSearchParams({ as });
        if (to) params.set('to', to);
        if (reset) params.set('reset', '1');
        location.href = `demo/__start?${params}`;
    }

    if (!supported) {
        say('Ihr Browser unterstützt die Demo nicht: Service Worker fehlen oder die Seite ist nicht über https geöffnet.', 'fail');
        buttons.forEach(button => { button.disabled = true; });
        return;
    }
    const starting = ready().then(() => { say('Die Demo ist bereit. Wählen Sie eine Rolle.', 'ready'); buttons.forEach(button => { button.disabled = false; }); })
        .catch(() => say('Die Demo konnte nicht gestartet werden. Bitte die Seite neu laden oder ein normales Browserfenster verwenden.', 'fail'));
    buttons.forEach(button => {
        button.addEventListener('click', async () => {
            await starting;
            open(button.dataset.demoAs, button.dataset.demoTo || '', button.hasAttribute('data-demo-reset'));
        });
    });

    const hold = Number(new URLSearchParams(location.search).get('hold'));
    if (hold > 0) {
        const img = new Image();
        img.hidden = true;
        img.src = `/__slow?ms=${Math.min(hold, 30000)}`;
        document.body.append(img);
    }

    // Direkter Aufruf aus 404.html oder mit ?as=...: nach dem Start weiterleiten.
    const params = new URLSearchParams(location.search);
    const to = params.get('to');
    const as = params.get('as');
    if (to || as) {
        starting.then(() => {
            if (as) open(as, to || '');
            else location.replace(`demo/${to.replace(/^\/+/, '')}`);
        });
    }
})();
