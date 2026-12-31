import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { registerAppInfoRoutes } from '../src/http/routes/appInfo.js';
import { requestFingerprint } from '../src/http/idempotency.js';

describe('mobile API contract', () => {
  it('advertises the public capability endpoint used by Android and iOS', async () => {
    const app = Fastify();
    registerAppInfoRoutes(app);
    try {
      const response = await app.inject({ method: 'GET', url: '/api/app-info' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toMatchObject({
        apiLevel: 2,
        minAppVersion: '1.2.0',
        features: expect.arrayContaining(['ticket_scope', 'ticket_filters', 'timer_pause', 'idempotency', 'mobile_notification_feed',
          'timer_revision', 'mobile_sessions', 'push_webpush', 'sync_policy', 'ticket_preconditions'])
      });
      // Konfigurationsabhaengig: ohne App-Signatur/Team-ID keine Passkeys in den Apps ankuendigen.
      expect(response.json().features).not.toContain('passkeys_android');
      expect(response.json().features).not.toContain('passkeys_ios');
      // Keine Server- oder Infrastrukturangaben vor der Anmeldung.
      expect(Object.keys(response.json()).sort()).toEqual(['apiLevel', 'features', 'minAppVersion']);
    } finally {
      await app.close();
    }
  });

  it('binds an idempotency key to method, route and payload', () => {
    const request = { method: 'POST', url: '/api/v2/tickets', body: { title: 'Test' } };
    const fingerprint = requestFingerprint(request);
    expect(requestFingerprint({ ...request })).toBe(fingerprint);
    expect(requestFingerprint({ ...request, body: { title: 'Different' } })).not.toBe(fingerprint);
    expect(requestFingerprint({ ...request, url: '/api/v2/devices' })).not.toBe(fingerprint);
  });
});
