import { describe, expect, it } from 'vitest';
import { customIconId, iconRefSchema } from '../src/domain/assetIcons.js';
import { clampArea, planItemSchema, planItemUpdateSchema } from '../src/domain/floorPlans.js';
import { scanCandidates } from '../src/http/routes/assets/shared.js';
import { printerSchema } from '../src/http/routes/assets/printers.js';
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
