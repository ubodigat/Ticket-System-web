// Hinweis per E-Mail, wenn ein Konto in einem bisher unbekannten Browser angemeldet wird. So faellt ein gestohlenes
// Passwort auch dann auf, wenn die Anmeldung fehlerfrei war.
import { isIPv6 } from 'node:net';
import { queueUserMail } from '../mail/queue.js';
import { sourcePrefix } from './loginThrottle.js';
import { bilingual, type UserLanguage } from './userLanguage.js';

// Reihenfolge zaehlt: Edge und Opera nennen sich zusaetzlich "Chrome", Chrome zusaetzlich "Safari".
const BROWSERS: [RegExp, string][] = [[/\bEdg(?:A|iOS)?\//, 'Edge'], [/\bOPR\//, 'Opera'], [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS)\//, 'Chrome'], [/\bSafari\//, 'Safari']];
const SYSTEMS: [RegExp, string][] = [[/iPhone|iPad/, 'iOS'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Macintosh|Mac OS X/, 'macOS'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']];

// Nur feste Namen aus den Listen oben: Der User-Agent ist frei waehlbar und kaeme sonst ungeprueft in die Mail.
export function describeBrowser(userAgent: unknown, lang: UserLanguage = 'de'): string {
  const text = typeof userAgent === 'string' ? userAgent : '';
  const find = (list: [RegExp, string][]) => list.find(([pattern]) => pattern.test(text))?.[1];
  const browser = find(BROWSERS) ?? (lang === 'en' ? 'unknown browser' : 'unbekannter Browser');
  const system = find(SYSTEMS);
  return system ? `${browser} ${lang === 'en' ? 'on' : 'unter'} ${system}` : browser;
}

// Gekuerzt: E-Mails laufen ueber fremde Server, das Netz genuegt zum Wiedererkennen.
export function shortNetwork(ip: string): string {
  const prefix = sourcePrefix(ip);
  return isIPv6(ip) && !prefix.includes('.') ? `${prefix}::/64` : prefix.replace(/\.\d+$/, '.x');
}

export async function notifyNewDevice(deps: Parameters<typeof queueUserMail>[0], userId: string, request: { userAgent: unknown; ip: string }, now = new Date()): Promise<void> {
  const time = (locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(now);
  await queueUserMail(deps, userId, bilingual('Anmeldung in einem neuen Browser', 'Sign-in from a new browser'), bilingual(
    `Dein Konto wurde in einem Browser angemeldet, der bisher nicht dafür verwendet wurde.\n\nZeitpunkt: ${time('de-DE')} Uhr (Europe/Berlin)\nBrowser: ${describeBrowser(request.userAgent)}\nNetz: ${shortNetwork(request.ip)}\n\n`
    + 'Warst du das selbst, ist nichts zu tun. Sonst ändere sofort dein Passwort (dabei enden alle Sitzungen) und melde dich beim Support.',
    `Your account was signed in from a browser that has not been used for it before.\n\nTime: ${time('en-GB')} (Europe/Berlin)\nBrowser: ${describeBrowser(request.userAgent, 'en')}\nNetwork: ${shortNetwork(request.ip)}\n\n`
    + 'If this was you, there is nothing to do. Otherwise change your password immediately (this ends all sessions) and contact support.'), 'security');
}
