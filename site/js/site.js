/*
The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
The Original Code is Ticket-System-web.
The Original Developer is the Initial Developer: U:Bodigat.
The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
Contributors: see CONTRIBUTORS.md and CHANGES.md.
*/
// Gemeinsame Helfer der Webseite: Kopieren, Installationsbefehl aus dem README, Bildvorschau, aktiver Abschnitt im
// Inhaltsverzeichnis.
(() => {
    const RAW_README = 'https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/README.md';

    // Das README liegt auf GitHub Pages neben dieser Seite und gehoert damit zum selben Stand wie die Pruefsummen.
    async function loadReadme() {
        for (const url of ['README.md', RAW_README]) {
            try {
                const response = await fetch(url, { cache: 'no-cache' });
                if (response.ok) return (await response.text()).replace(/\r\n/g, '\n');
            } catch { /* naechste Quelle */ }
        }
        throw new Error('README nicht erreichbar');
    }

    const installTarget = document.getElementById('install');
    if (installTarget) {
        loadReadme().then(raw => {
            const section = raw.split(/^## Installation mit einem Befehl/m)[1] || '';
            const match = section.match(/```bash\n([^\n]*install\/install\.sh[^\n]*)\n```/);
            if (!match) throw new Error('Befehl nicht gefunden');
            installTarget.textContent = match[1];
        }).catch(() => {
            installTarget.textContent = 'Der Befehl konnte nicht geladen werden. Bitte aus dem README auf GitHub kopieren.';
            const button = document.querySelector('[data-copy="install"]');
            if (button) button.hidden = true;
        });
    }

    for (const button of document.querySelectorAll('[data-copy]')) {
        button.addEventListener('click', async () => {
            const source = document.getElementById(button.dataset.copy);
            try {
                await navigator.clipboard.writeText(source.textContent);
                button.textContent = 'Kopiert';
            } catch {
                getSelection().selectAllChildren(source);
                button.textContent = 'Markiert';
            }
            setTimeout(() => { button.textContent = 'Kopieren'; }, 1600);
        });
    }

    // Bildschirmfotos in einer Vorschau auf der Seite statt in einem neuen Tab. Ohne JavaScript bleibt der Link zum Bild.
    const shots = [...document.querySelectorAll('figure.shot > a[href]')];
    if (shots.length && typeof HTMLDialogElement === 'function') {
        const dialog = document.createElement('dialog');
        dialog.className = 'preview';
        dialog.setAttribute('aria-label', 'Bildvorschau');
        dialog.innerHTML = `<div class="preview-bar">
                <p class="preview-count" aria-live="polite"></p>
                <div class="preview-actions">
                    <button type="button" class="button plain" data-step="-1" aria-label="Vorheriges Bild">Zurück</button>
                    <button type="button" class="button plain" data-step="1" aria-label="Nächstes Bild">Weiter</button>
                    <button type="button" class="button plain" data-close>Schließen</button>
                </div>
            </div>
            <figure><img alt=""><figcaption></figcaption></figure>`;
        document.body.append(dialog);
        const image = dialog.querySelector('img');
        const caption = dialog.querySelector('figcaption');
        const count = dialog.querySelector('.preview-count');
        let current = 0;
        const show = index => {
            current = (index + shots.length) % shots.length;
            const link = shots[current];
            const source = link.querySelector('img');
            image.src = link.getAttribute('href');
            image.alt = source?.alt || '';
            caption.textContent = link.closest('figure').querySelector('figcaption')?.textContent || source?.alt || '';
            count.textContent = shots.length > 1 ? `Bild ${current + 1} von ${shots.length}` : '';
        };
        dialog.querySelectorAll('[data-step]').forEach(button => {
            button.hidden = shots.length < 2;
            button.addEventListener('click', () => show(current + Number(button.dataset.step)));
        });
        dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
        // Klick auf den abgedunkelten Rand schliesst; Esc schliesst der Dialog selbst.
        dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
        dialog.addEventListener('keydown', event => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault();
                show(current + (event.key === 'ArrowRight' ? 1 : -1));
            }
        });
        dialog.addEventListener('close', () => { document.documentElement.classList.remove('preview-open'); image.removeAttribute('src'); });
        shots.forEach((link, index) => {
            link.setAttribute('aria-haspopup', 'dialog');
            link.addEventListener('click', event => {
                // Mit Strg, Cmd oder mittlerer Taste weiterhin wie ein normaler Link.
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                show(index);
                document.documentElement.classList.add('preview-open');
                dialog.showModal();
                dialog.querySelector('[data-close]').focus();
            });
        });
    }

    // Inhaltsverzeichnis: den Abschnitt hervorheben, der gerade oben steht.
    const links = [...document.querySelectorAll('.toc a[href^="#"]')];
    const sections = links.map(link => document.getElementById(link.getAttribute('href').slice(1))).filter(Boolean);
    if (sections.length && 'IntersectionObserver' in window) {
        const mark = id => links.forEach(link => link.setAttribute('aria-current', String(link.getAttribute('href') === `#${id}`)));
        const visible = new Map();
        const observer = new IntersectionObserver(entries => {
            entries.forEach(entry => visible.set(entry.target.id, entry.isIntersecting));
            const first = sections.find(section => visible.get(section.id));
            if (first) mark(first.id);
        }, { rootMargin: '-90px 0px -60% 0px' });
        sections.forEach(section => observer.observe(section));
    }
})();
