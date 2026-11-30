(async () => {
    const id = location.pathname.split('/').at(-2);
    let editor;
    try {
        const response = await fetch(`/api/v2/attachments/${encodeURIComponent(id)}/office-config`, { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error('Die Office-Datei konnte nicht geladen werden.');
        const result = await response.json();
        if (!result.enabled) throw new Error('Office-Dienst ist noch nicht bereit. Bitte erneut öffnen oder die PDF-Vorschau verwenden.');
        await new Promise((resolve, reject) => {
            if (!/^https:\/\/[^/]+\/web-apps\/apps\/api\/documents\/api\.js$/.test(result.apiUrl || '')) throw new Error('Office-Dienst ist nicht eingerichtet.');
            const script = document.createElement('script'); script.src = result.apiUrl; script.onload = resolve;
            script.onerror = () => { const error = new Error('Office-Dienst ist nicht erreichbar.'); error.officeOrigin = new URL(result.apiUrl).origin; reject(error); };
            document.head.appendChild(script);
        });
        editor = new window.DocsAPI.DocEditor('office-editor', { ...result.config, events: { onError: event => {
            const message = document.querySelector('#office-error'); message.hidden = false; message.textContent = 'Office-Vorschau: ' + (event.data?.errorDescription || 'Datei konnte nicht dargestellt werden.');
        } } });
    } catch (error) {
        const message = document.querySelector('#office-error'); message.hidden = false; message.textContent = error.message;
        // Haeufigste Ursache bei interner CA: Office laeuft unter eigener Herkunft (eigener Port bzw. Subdomain),
        // deren Zertifikat der Browser noch nicht kennt -- ein eingebettetes Skript kann keine Warnung zeigen.
        if (error.officeOrigin) {
            const hint = document.createElement('p');
            const ca = document.createElement('a'); ca.href = '/ticket-system-ca.crt'; ca.textContent = 'CA-Zertifikat herunterladen';
            const office = document.createElement('a'); office.href = error.officeOrigin; office.target = '_blank'; office.rel = 'noopener'; office.textContent = error.officeOrigin;
            hint.append('Erscheint dort eine Zertifikatswarnung: ', ca, ' und auf dem Arbeitsplatz als vertrauenswürdig einrichten, oder die Office-Adresse ', office, ' einmal direkt öffnen und bestätigen. Danach diese Seite neu laden.');
            message.append(hint);
        }
    }
    window.addEventListener('pagehide', () => editor?.destroyEditor());
})();
