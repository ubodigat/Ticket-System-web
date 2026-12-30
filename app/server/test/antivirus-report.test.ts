import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { antivirusSelfTest, antivirusStats, parseClamdVersion, scanIfConfigured } from '../src/domain/antivirus.js';

describe('virus scanner report', () => {
  it('reads engine and signature state from clamd VERSION', () => {
    expect(parseClamdVersion('ClamAV 1.4.2/27500/Mon Dec 29 08:25:02 2026')).toEqual({
      engine: '1.4.2', signatures: '27500', signaturesDate: new Date('Mon Dec 29 08:25:02 2026').toISOString()
    });
    expect(parseClamdVersion('ClamAV 1.4.2')).toEqual({ engine: '1.4.2', signatures: null, signaturesDate: null });
    expect(parseClamdVersion('nonsense')).toEqual({ engine: null, signatures: null, signaturesDate: null });
  });

  it('counts clean, blocked and failed scans and runs the EICAR self-test', async () => {
    // Antwortet wie clamd: Funde fuer die EICAR-Testdatei, sonst OK.
    const server = createServer(socket => {
      let data = Buffer.alloc(0);
      socket.on('data', chunk => {
        data = Buffer.concat([data, chunk]);
        if (data.subarray(-4).equals(Buffer.alloc(4))) socket.end(data.includes('EICAR-STANDARD') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
      });
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as AddressInfo).port;
    try {
      const before = antivirusStats();
      const target = { host: '127.0.0.1', port } as unknown as string;
      await scanIfConfigured({ CLAMAV_SOCKET: target }, Buffer.from('harmless'));
      const self = await antivirusSelfTest(target);
      expect(self.detected).toBe(true);
      expect(self.signature).toBe('Eicar-Test-Signature');
      await expect(scanIfConfigured({ CLAMAV_SOCKET: '/nonexistent/clamd.sock' }, Buffer.from('x'))).rejects.toMatchObject({ statusCode: 503 });
      const after = antivirusStats();
      expect(after.clean - before.clean).toBe(1);
      expect(after.failed - before.failed).toBe(1);
      // Der Selbsttest zaehlt nicht als Upload-Pruefung.
      expect(after.infected - before.infected).toBe(0);
    } finally {
      await new Promise(done => server.close(done));
    }
  });
});
