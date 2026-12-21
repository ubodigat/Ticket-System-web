import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { postWebhook } from '../src/jobs/webhooks.js';

describe('webhook delivery deadline (I-28)', () => {
  it('ends a response that trickles in forever', async () => {
    const timers: NodeJS.Timeout[] = [];
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      timers.push(setInterval(() => res.write('.'), 20));
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    try {
      const started = Date.now();
      const result = await postWebhook({ url: new URL(`http://127.0.0.1:${port}/hook`), address: '127.0.0.1', family: 4 }, '{}', {}, 300);
      expect(result).toEqual({ status: 0, retryAfter: null, error: 'timeout' });
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      timers.forEach(clearInterval);
      server.closeAllConnections();
      await new Promise(done => server.close(done));
    }
  });
});
