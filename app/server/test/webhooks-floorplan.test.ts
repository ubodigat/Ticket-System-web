import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  isInternalAddress, isPermanentFailure, meetsPriority, parseEvents, renderWebhook, resolveTarget, retryDelaySeconds, urlHint,
  webhookInputSchema, webhookSignature, MAX_ATTEMPTS, type WebhookMessage
} from '../src/domain/webhooks.js';
import { areaOf, clampArea, planImageMime } from '../src/domain/floorPlans.js';
import { hashMonitoringToken, monitoringTokenMatches, newMonitoringToken } from '../src/domain/monitoring.js';

const message: WebhookMessage = {
  event: 'ticket.created', title: 'Neues Ticket T-2026-0042', color: 0x2563eb, url: 'https://support.example.com/admin.html?ticket=1',
  fields: [['Status', 'Neu'], ['Priorität', 'Hoch'], ['Kategorie', '']], data: { number: 'T-2026-0042' },
  occurredAt: '2026-12-19T10:00:00.000Z', portal: 'Support'
};
const resolver = (addresses: string[]) => async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('webhook targets', () => {
  it('treats private, loopback and special ranges as internal', () => {
    for (const address of ['10.1.2.3', '127.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
      '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', '2002:a00:1::1', '2002:c0a8:101::', '::127.0.0.1', '2001:0:4136:e378::1', '64:ff9b:1::1', 'not-an-ip']) {
      expect(isInternalAddress(address), address).toBe(true);
    }
    for (const address of ['1.1.1.1', '162.159.135.232', '172.32.0.1', '2606:4700::6810:84e5', '::ffff:8.8.8.8', '2002:808:808::1']) {
      expect(isInternalAddress(address), address).toBe(false);
    }
  });

  it('refuses internal targets unless allowed, and plain http over the internet', async () => {
    await expect(resolveTarget('https://hooks.example.com/x', 'generic', false, resolver(['10.0.0.5']))).rejects.toThrow('internal_target');
    // Auch wenn nur EINE Antwort der Namensaufloesung intern ist (DNS-Rebinding).
    await expect(resolveTarget('https://hooks.example.com/x', 'generic', false, resolver(['1.1.1.1', '127.0.0.1']))).rejects.toThrow('internal_target');
    await expect(resolveTarget('http://hooks.example.com/x', 'generic', false, resolver(['1.1.1.1']))).rejects.toThrow('invalid_url');
    await expect(resolveTarget('https://user:pw@hooks.example.com/x', 'generic', false, resolver(['1.1.1.1']))).rejects.toThrow('invalid_url');
    await expect(resolveTarget('https://hooks.example.com/x', 'generic', false, resolver([]))).rejects.toThrow('unresolvable');
    const internal = await resolveTarget('http://chat.intern.local/hooks/abc', 'slack', true, resolver(['192.168.10.4']));
    expect(internal).toMatchObject({ address: '192.168.10.4', family: 4 });
    const ok = await resolveTarget('https://hooks.example.com/x', 'generic', false, resolver(['1.1.1.1']));
    expect(ok.address).toBe('1.1.1.1');
  });

  it('accepts Discord webhooks only on Discord hosts', async () => {
    await expect(resolveTarget('https://evil.example.com/api/webhooks/1/abc', 'discord', false, resolver(['1.1.1.1']))).rejects.toThrow('invalid_discord_url');
    await expect(resolveTarget('https://discord.com/api/webhooks/1/abc', 'discord', false, resolver(['162.159.135.232']))).resolves.toBeTruthy();
  });

  it('never shows the secret part of the address', () => {
    expect(urlHint('https://discord.com/api/webhooks/123/very-secret-token')).toBe('https://discord.com/…');
  });

  it('validates the input', () => {
    expect(webhookInputSchema.safeParse({ name: 'Discord', kind: 'discord', url: 'https://discord.com/api/webhooks/1/x', events: ['ticket.created'] }).success).toBe(true);
    expect(webhookInputSchema.safeParse({ name: 'x', kind: 'discord', url: 'ftp://x', events: ['ticket.created'] }).success).toBe(false);
    expect(webhookInputSchema.safeParse({ name: 'x', kind: 'generic', url: 'https://example.com/hook', events: [] }).success).toBe(false);
    expect(webhookInputSchema.safeParse({ name: 'x', kind: 'generic', url: 'https://example.com/hook', events: ['unknown'] }).success).toBe(false);
    expect(parseEvents('["ticket.created","bogus"]')).toEqual(['ticket.created']);
    expect(parseEvents('kaputt')).toEqual([]);
  });
});

describe('webhook messages', () => {
  it('builds a Discord embed without mentions', () => {
    const body = JSON.parse(renderWebhook('discord', message, 'd1'));
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds[0]).toMatchObject({ title: 'Neues Ticket T-2026-0042', color: 0x2563eb, url: message.url });
    // Leere Felder fallen weg.
    expect(body.embeds[0].fields.map((field: { name: string }) => field.name)).toEqual(['Status', 'Priorität']);
  });

  it('builds Slack, Teams and generic payloads', () => {
    expect(JSON.parse(renderWebhook('slack', message, 'd1')).attachments[0]).toMatchObject({ color: '#2563eb', title_link: message.url });
    const teams = JSON.parse(renderWebhook('teams', message, 'd1'));
    expect(teams.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(teams.attachments[0].content.body[1].facts).toHaveLength(2);
    expect(JSON.parse(renderWebhook('generic', message, 'd1'))).toMatchObject({ id: 'd1', event: 'ticket.created', data: { number: 'T-2026-0042' } });
  });

  it('signs generic payloads over timestamp and body', () => {
    const expected = createHmac('sha256', 'geheim').update('1700000000.{"a":1}').digest('hex');
    expect(webhookSignature('geheim', 1700000000, '{"a":1}')).toBe(`sha256=${expected}`);
  });

  it('filters ticket events by minimum priority', () => {
    expect(meetsPriority('Kritisch', 'Hoch')).toBe(true);
    expect(meetsPriority('Normal', 'Hoch')).toBe(false);
    expect(meetsPriority('Niedrig', null)).toBe(true);
  });

  it('retries with growing delays and gives up', () => {
    expect(retryDelaySeconds(1)).toBe(30);
    expect(retryDelaySeconds(2)).toBe(120);
    expect(retryDelaySeconds(1, 90)).toBe(90);
    expect(retryDelaySeconds(MAX_ATTEMPTS)).toBeNull();
    expect(isPermanentFailure(404)).toBe(true);
    expect(isPermanentFailure(429)).toBe(false);
    expect(isPermanentFailure(503)).toBe(false);
  });
});

describe('floor plans', () => {
  it('keeps areas inside the plan and above the minimum size', () => {
    expect(clampArea({ x: -20, y: 10, w: 300, h: 200 }, { width: 1200, height: 800 })).toEqual({ x: 0, y: 10, w: 300, h: 200 });
    expect(clampArea({ x: 1100, y: 750, w: 300, h: 200 }, { width: 1200, height: 800 })).toEqual({ x: 900, y: 600, w: 300, h: 200 });
    expect(clampArea({ x: 5, y: 5, w: 1, h: 1 }, { width: 1200, height: 800 })).toEqual({ x: 5, y: 5, w: 10, h: 10 });
  });

  it('accepts only real raster images', () => {
    expect(planImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe('image/png');
    expect(planImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(planImageMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(planImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
  });

  it('shows devices in the room that contains their location', () => {
    const parents = new Map<string, string | null>([['floor', 'building'], ['room', 'floor'], ['shelf', 'room'], ['other', 'building']]);
    expect(areaOf('room', 'floor', parents)).toBe('room');
    expect(areaOf('shelf', 'floor', parents)).toBe('room');
    expect(areaOf('floor', 'floor', parents)).toBeNull();
    expect(areaOf('other', 'floor', parents)).toBeNull();
  });
});

describe('monitoring share key', () => {
  it('compares only the stored hash', () => {
    const token = newMonitoringToken();
    const hash = hashMonitoringToken(token);
    expect(monitoringTokenMatches(token, hash)).toBe(true);
    expect(monitoringTokenMatches(`${token}x`, hash)).toBe(false);
    expect(monitoringTokenMatches(token, null)).toBe(false);
    expect(monitoringTokenMatches(undefined, hash)).toBe(false);
  });
});
