// Links zu Impressum und Datenschutzhinweisen des Betreibers auf jeder Seite, auch vor der Anmeldung.
// Die Adressen prueft der Server (nur https, siehe server/src/domain/legalLinks.ts).
import { Lang } from './lang.js';

export function legalLinks({ imprintUrl, privacyUrl } = {}) {
    const entries = [[privacyUrl, 'privacyNotice'], [imprintUrl, 'imprint']].filter(([url]) => typeof url === 'string' && url.startsWith('https://'));
    if (!entries.length) return null;
    const nav = document.createElement('nav');
    nav.className = 'legal-links';
    nav.setAttribute('aria-label', Lang.t('legalLinksLabel'));
    entries.forEach(([url, label]) => {
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = Lang.t(label);
        nav.append(link);
    });
    return nav;
}

export async function showLegalLinks() {
    const response = await fetch('/api/v1/public-settings', { credentials: 'same-origin' }).catch(() => null);
    const nav = response?.ok ? legalLinks(await response.json()) : null;
    const origin = document.querySelector('.cpal-origin');
    if (!nav || !origin) return;
    origin.querySelector('.legal-links')?.remove();
    origin.prepend(nav);
}
