/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Hinweisleiste der Demo: Rolle wechseln, Testdaten zuruecksetzen, zurueck zur Webseite.
(() => {
    const errors = [];
    window.addEventListener('error', event => errors.push(String(event.message)));
    window.addEventListener('unhandledrejection', event => errors.push(String(event.reason && event.reason.message || event.reason)));

    const roles = [['admin', 'Administration'], ['agent', 'Bearbeitung'], ['user', 'Mitarbeitende']];
    const page = location.pathname.split('/').pop() || 'index.html';
    const bar = document.createElement('aside');
    bar.className = 'demo-bar';
    bar.setAttribute('aria-label', 'Demo');
    const title = document.createElement('strong');
    title.textContent = 'Demo';
    const note = document.createElement('span');
    note.className = 'demo-bar-note';
    note.textContent = 'Testdaten · nur in diesem Browser gespeichert';
    bar.append(title, note);
    const nav = document.createElement('span');
    nav.className = 'demo-bar-roles';
    roles.forEach(([name, label]) => {
        const link = document.createElement('a');
        link.href = `__start?as=${name}`;
        link.textContent = label;
        nav.append(link);
    });
    const reset = document.createElement('a');
    reset.href = `__start?reset=1&as=admin`;
    reset.textContent = 'Zurücksetzen';
    const back = document.createElement('a');
    back.href = '../demo.html';
    back.textContent = 'Zur Webseite';
    bar.append(nav, reset, back);
    document.body.append(bar);

    if (page === 'index.html' && document.querySelector('#btn-login')) {
        const box = document.createElement('section');
        box.className = 'demo-login';
        box.innerHTML = '<h2>Demo-Zugänge</h2><p>Passwort jeweils <code>demo</code>.</p><ul>'
            + '<li><a href="__start?as=admin"><b>admin</b> Superadmin mit allen Rechten</a></li>'
            + '<li><a href="__start?as=agent"><b>agent</b> Bearbeitung im IT-Support</a></li>'
            + '<li><a href="__start?as=user"><b>user</b> Mitarbeiterin der Buchhaltung</a></li></ul>';
        (document.querySelector('.login-card, .auth-card, main') || document.body).append(box);
    }

    // Lokale Aufnahmen: ?shot=ms haelt das load-Ereignis auf, bis die Seite fertig gezeichnet ist.
    const shot = Number(new URLSearchParams(location.search).get('shot'));
    if (shot > 0) {
        const hold = new Image();
        hold.hidden = true;
        hold.src = `/__slow?ms=${Math.min(shot, 30000)}`;
        document.body.append(hold);
        // Bildschirmfotos fuer die Webseite zeigen nur die Anwendung, ohne Demo-Leiste.
        bar.remove();
        // ?steps=sel1|sel2: nacheinander anklicken (fuer Aufnahmen von Dialogen); "wait" pausiert einen Schritt.
        const steps = (new URLSearchParams(location.search).get('steps') || '').split('|').filter(Boolean);
        steps.forEach((selector, index) => setTimeout(() => {
            if (selector === 'wait') return;
            const [css, nth] = selector.split('@');
            const target = document.querySelectorAll(css)[Number(nth) || 0];
            if (target) target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            else errors.push(`step not found: ${selector}`);
        }, 2500 + index * 1300));
    }

    // Fuer automatische Pruefungen: Fehler der Seite sichtbar im DOM ablegen.
    const debug = document.createElement('pre');
    debug.id = 'demo-debug';
    debug.hidden = true;
    document.body.append(debug);
    let missing = '';
    if (shot > 0) setTimeout(() => fetch('/api/__demo/unknown').then(r => r.json()).then(data => { missing = (data.unknown || []).join('\n'); }).catch(() => {}), Math.max(500, shot - 1500));
    setInterval(() => { debug.textContent = `${errors.join('\n')}\n--- api\n${missing}`; }, 500);
})();
