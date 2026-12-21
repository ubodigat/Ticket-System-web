import { describe, expect, it } from 'vitest';
import { customIconId, iconRefSchema } from '../src/domain/assetIcons.js';
import { clampArea, planItemSchema, planItemUpdateSchema } from '../src/domain/floorPlans.js';
import { scanCandidates } from '../src/http/routes/assets/shared.js';
import { printerSchema } from '../src/http/routes/assets/printers.js';
import { isForbiddenPrinterAddress, printDataProblem, resolvePrinterTarget } from '../src/domain/printData.js';
import { implicitTls, mailErrorCode } from '../src/mail/mailer.js';
// @ts-ignore -- Browsermodul ohne Typen
import { parseDxf } from '../../web/js/assets/plan-import.js';

const uuid = '0b9c5c1e-6a5f-4c47-9d0e-2f7f3c1a8b42';

describe('icons and plan objects', () => {
  it('accepts library names and existing-format custom icons only', () => {
    for (const ok of ['printer', 'lamp-desk', `img:${uuid}`]) expect(iconRefSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['Printer', 'a b', '<svg>', 'img:../x', `img:${uuid}x`, 'javascript:alert(1)', 'x'.repeat(41)]) expect(iconRefSchema.safeParse(bad).success, bad).toBe(false);
    expect(customIconId(`img:${uuid}`)).toBe(uuid);
    expect(customIconId('printer')).toBeNull();
  });

  it('validates plan objects strictly', () => {
    expect(planItemSchema.safeParse({ kind: 'desk', x: 10, y: 10, w: 70, h: 35, rotation: 90, label: 'Platz 3' }).success).toBe(true);
    expect(planItemSchema.safeParse({ kind: 'sofa_xl', x: 0, y: 0, w: 1, h: 1 }).success).toBe(false);
    expect(planItemSchema.safeParse({ kind: 'desk', x: 0, y: 0, w: 1, h: 1, rotation: 360 }).success).toBe(false);
    expect(planItemSchema.safeParse({ kind: 'desk', x: 0, y: 0, w: 1, h: 1, label: 'a\u0000b' }).success).toBe(false);
    expect(planItemSchema.safeParse({ kind: 'desk', x: 0, y: 0, w: 1, h: 1, extra: true }).success).toBe(false);
    expect(planItemUpdateSchema.safeParse({ rotation: 45 }).success).toBe(true);
    expect(clampArea({ x: 1190, y: -5, w: 2, h: 30 }, { width: 1200, height: 800 }, 4)).toEqual({ x: 1190, y: 0, w: 4, h: 30 });
  });
});

describe('hand scanner codes', () => {
  it('repairs keyboard layout mix-ups and scanner prefixes', () => {
    expect(scanCandidates(`https://support.example.com/a/${uuid}`).id).toBe(uuid);
    expect(scanCandidates(`httpsÖ--support.example.com-a-${uuid.replace(/-/g, 'ß')}`).id).toBe(uuid);
    expect(scanCandidates(']Q1IT-000042\r').codes).toContain('IT-000042');
    expect(scanCandidates('ITß000042').codes).toContain('IT-000042');
    expect(scanCandidates('SN-Z12Y').codes).toContain('SN-Y12Z');
    expect(scanCandidates('  ')).toEqual({ id: null, codes: [] });
  });
});

describe('label printers', () => {
  const base = { name: 'Lager', language: 'zpl', dpi: 203, port: 9100 };
  it('allows only printer ports and never this server', () => {
    expect(printerSchema.safeParse({ ...base, host: 'printer-01.example.internal' }).success).toBe(true);
    expect(printerSchema.safeParse({ ...base, host: '192.0.2.10' }).success).toBe(true);
    for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '::1', '0.0.0.0', 'a b', 'http://x']) expect(printerSchema.safeParse({ ...base, host }).success, host).toBe(false);
    for (const port of [22, 80, 9099, 9110]) expect(printerSchema.safeParse({ ...base, host: '192.0.2.10', port }).success, String(port)).toBe(false);
  });
});

describe('mail transport', () => {
  it('derives TLS mode from the port and names failures', () => {
    expect(implicitTls(465, false)).toBe(true);
    expect(implicitTls(587, true)).toBe(false);
    expect(implicitTls(2525, true)).toBe(true);
    expect(mailErrorCode({ code: 'EAUTH', message: 'Invalid login: 535' })).toBe('smtp_auth_failed');
    expect(mailErrorCode({ message: 'getaddrinfo ENOTFOUND mail.example.com' })).toBe('smtp_host_not_found');
    expect(mailErrorCode({ code: 'ECONNREFUSED' })).toBe('smtp_connection');
  });
});

describe('DXF floor plans', () => {
  const dxf = (entities: string) => ['0', 'SECTION', '2', 'TABLES', '0', 'LAYER', '2', 'HIDDEN', '70', '0', '62', '-7', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '2', 'DOOR', '10', '0', '20', '0', '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '1', '21', '0', '0', 'ENDBLK', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES', ...entities.split('|'), '0', 'ENDSEC', '0', 'EOF'].join('\r\n');
  it('reads entities, blocks and hidden layers', () => {
    const drawing = parseDxf(dxf('0|LINE|8|WALLS|10|0|20|0|11|10|21|0|0|POLYLINE|70|1|0|VERTEX|10|0|20|0|0|VERTEX|10|5|20|5|0|SEQEND|0|INSERT|2|DOOR|10|3|20|3'));
    expect(drawing.entities.map((e: any) => e.type)).toEqual(['LINE', 'POLYLINE', 'INSERT']);
    expect(drawing.entities[1].vertices).toHaveLength(2);
    expect(drawing.blocks.get('DOOR').entities).toHaveLength(1);
    expect(drawing.hiddenLayers.has('HIDDEN')).toBe(true);
  });
  it('refuses broken or empty drawings', () => {
    expect(() => parseDxf('0\nSECTION\nfoo\nbar')).toThrow();
    expect(() => parseDxf(dxf('999|nothing'))).toThrow();
  });
});

describe('label printer data and targets (R-49)', () => {
  const zpl = '^XA^CI28^PW406^LL203^LH0,0^FO10,10^A0N,30,30^FB300,1,0,L^FH^FDIT-_5E0001^FS^FO10,60^BQN,2,4^FH^FDMA,https://x.example/a/1^FS'
    + '^FO0,0^GB100,50,2,B,0^FS^FO0,0^GFA,2,2,1,FF00^FS^XZ\n';
  const bitmap = (prefix: string, rowBytes: number, height: number, suffix: string, mode = '', bytes = rowBytes * height) =>
    Buffer.concat([Buffer.from(`${prefix}${rowBytes},${height},${mode}`, 'latin1'), Buffer.alloc(bytes, 0x0a), Buffer.from(suffix, 'latin1')]);

  it('passes what the interface generates', () => {
    expect(printDataProblem('zpl', Buffer.from(zpl, 'latin1'))).toBeNull();
    expect(printDataProblem('epl', bitmap('\nN\nq406\nQ203,16\nGW0,0,', 3, 4, '\nP1\n'))).toBeNull();
    expect(printDataProblem('tspl', bitmap('SIZE 50.8 mm,25.4 mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nBITMAP 0,0,', 3, 4, '\r\nPRINT 1,1\r\n', '0,'))).toBeNull();
  });

  it('refuses printer configuration and anything unknown', () => {
    for (const bad of ['^XA^JUF^XZ', '~JR', '^XA^NSS,10.0.0.9,255.0.0.0^XZ', '^XA^CC!^XZ', 'hallo', '^XA^FO0,0^FD~WC^FS^XZ']) {
      expect(printDataProblem('zpl', Buffer.from(bad, 'latin1')), bad).not.toBeNull();
    }
    expect(printDataProblem('epl', Buffer.from('\nN\n^@\n', 'latin1'))).not.toBeNull();
    expect(printDataProblem('epl', bitmap('\nN\nGW0,0,', 3, 4, '\nY19,N,8,1\n'))).not.toBeNull();
    expect(printDataProblem('epl', bitmap('\nN\nGW0,0,', 3, 400, '', '', 12))).toBe('bitmap_length');
    expect(printDataProblem('tspl', Buffer.from('SET NET IP 10.0.0.1\r\n', 'latin1'))).not.toBeNull();
    expect(printDataProblem('tspl', Buffer.from('CLS\r\nKILL "*"\r\n', 'latin1'))).not.toBeNull();
    expect(printDataProblem('pcl', Buffer.from('x'))).toBe('language');
  });

  it('never connects to this server, also not through names or IPv6 notations', async () => {
    for (const address of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:7f00:1',
      '::ffff:127.0.0.1', '::127.0.0.1', '2002:7f00:1::1', '64:ff9b::7f00:1', 'fe80::1', 'ff02::1', 'kein-ip']) {
      expect(isForbiddenPrinterAddress(address), address).toBe(true);
    }
    for (const address of ['192.168.1.50', '10.0.0.9', '172.16.4.2', 'fd00::50', '2001:db8::50']) expect(isForbiddenPrinterAddress(address), address).toBe(false);
    await expect(resolvePrinterTarget('drucker.example', async () => [{ address: '192.168.1.50' }, { address: '127.0.0.1' }])).rejects.toThrow('printer_target_forbidden');
    await expect(resolvePrinterTarget('drucker.example', async () => [])).rejects.toThrow('printer_target_forbidden');
    expect(await resolvePrinterTarget('drucker.example', async () => [{ address: '192.168.1.50' }])).toBe('192.168.1.50');
    expect(printerSchema.safeParse({ ...{ name: 'x', language: 'zpl', dpi: 203, port: 9100 }, host: '::ffff:7f00:1' }).success).toBe(false);
  });
});
