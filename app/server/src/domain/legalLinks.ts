// Impressum und Datenschutzhinweise des Betreibers: oeffentlich verlinkt auf Anmeldeseite und Oberflaeche
// (Art. 13 DSGVO, § 5 DDG). Nur vollstaendige https-Adressen -- sonst waere das Feld ein Weg fuer "javascript:"-Links.
import { z } from 'zod';

export function legalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// Leer = nicht angegeben.
export const legalUrlSchema = z.string().trim().max(500).refine(value => value === '' || legalUrl(value) !== null, 'https_url_required');

// Auch gespeicherte Werte werden vor der Ausgabe geprueft (Bestand aus aelteren Versionen).
export function legalLinksFromConfig(config: unknown): { imprintUrl: string | null; privacyUrl: string | null } {
  const branding = (config as { companyBrandingConfig?: { imprintUrl?: unknown; privacyUrl?: unknown } } | null)?.companyBrandingConfig;
  return { imprintUrl: legalUrl(branding?.imprintUrl), privacyUrl: legalUrl(branding?.privacyUrl) };
}
