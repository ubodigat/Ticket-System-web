// Hinweis per E-Mail, wenn ein Konto in einem bisher unbekannten Browser angemeldet wird. So faellt ein gestohlenes
// Passwort auch dann auf, wenn die Anmeldung fehlerfrei war.
import { isIPv6 } from 'node:net';
import { queueUserMail } from '../mail/queue.js';
import { sourcePrefix } from './loginThrottle.js';

// Reihenfolge zaehlt: Edge und Opera nennen sich zusaetzlich "Chrome", Chrome zusaetzlich "Safari".
const BROWSERS: [RegExp, string][] = [[/\bEdg(?:A|iOS)?\//, 'Edge'], [/\bOPR\//, 'Opera'], [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS)\//, 'Chrome'], [/\bSafari\//, 'Safari']];
const SYSTEMS: [RegExp, string][] = [[/iPhone|iPad/, 'iOS'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Macintosh|Mac OS X/, 'macOS'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']];

// Nur feste Namen aus den Listen oben: Der User-Agent ist frei waehlbar und kaeme sonst ungeprueft in die Mail.
export function describeBrowser(userAgent: unknown): string {
  const text = typeof userAgent === 'string' ? userAgent : '';
  const find = (list: [RegExp, string][]) => list.find(([pattern]) => pattern.test(text))?.[1];
  const browser = find(BROWSERS) ?? 'unbekannter Browser';
  const system = find(SYSTEMS);
  return system ? `${browser} unter ${system}` : browser;
}

// Gekuerzt: E-Mails laufen ueber fremde Server, das Netz genuegt zum Wiedererkennen.
export function shortNetwork(ip: string): string {
  const prefix = sourcePrefix(ip);
  return isIPv6(ip) && !prefix.includes('.') ? `${prefix}::/64` : prefix.replace(/\.\d+$/, '.x');
}

export async function notifyNewDevice(deps: Parameters<typeof queueUserMail>[0], userId: string, request: { userAgent: unknown; ip: string }, now = new Date()): Promise<void> {
  const time = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(now);
  await queueUserMail(deps, userId, 'Anmeldung in einem neuen Browser',
    `Dein Konto wurde in einem Browser angemeldet, der bisher nicht dafür verwendet wurde.\n\nZeitpunkt: ${time} Uhr (Europe/Berlin)\nBrowser: ${describeBrowser(request.userAgent)}\nNetz: ${shortNetwork(request.ip)}\n\n`
    + 'Warst du das selbst, ist nichts zu tun. Sonst ändere sofort dein Passwort (dabei enden alle Sitzungen) und melde dich beim Support.', 'security');
}
