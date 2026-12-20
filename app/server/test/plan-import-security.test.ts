import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore -- Browser module; browser interfaces are supplied by the test doubles below.
import { importPlanFile } from '../../web/js/assets/plan-import.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Architectural regression tests for the image-only pipeline, not a browser SVG renderer test.
function imageEnvironment({ width = 800, height = 400, invalid = false } = {}) {
  const blobs: Blob[] = [];
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    blobs.push(blob as Blob);
    return `blob:plan-test-${blobs.length}`;
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal('DOMParser', class { constructor() { throw new Error('Untrusted SVG must not enter a DOM parser'); } });
  vi.stubGlobal('XMLSerializer', class { constructor() { throw new Error('No DOM serialization'); } });
  vi.stubGlobal('Image', class {
    naturalWidth = width; naturalHeight = height;
    onload?: () => void; onerror?: () => void;
    set src(url: string) {
      expect(url).toMatch(/^blob:plan-test-/);
      queueMicrotask(() => { if (invalid) this.onerror?.(); else this.onload?.(); });
    }
  });
  const drawImage = vi.fn();
  const createElement = vi.fn((tag: string) => {
    expect(tag).toBe('canvas'); // No svg, iframe, object or other active document insertion.
    return {
      width: 0, height: 0,
      getContext: () => ({ fillStyle: '', fillRect: vi.fn(), drawImage }),
      toBlob: (callback: (blob: Blob) => void, type: string) => callback(new Blob(['raster-only'], { type }))
    };
  });
  vi.stubGlobal('document', { createElement });
  vi.stubGlobal('FileReader', class {
    result = ''; onload?: () => void;
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then(bytes => {
        this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
        this.onload?.();
      });
    }
  });
  return { blobs, create, revoke, drawImage, createElement };
}

describe('SVG plan import security', () => {
  it('passes SVG only to the image decoder and returns raster pixels with the intrinsic aspect ratio', async () => {
    const env = imageEnvironment();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><path d="M0 0L800 400"/></svg>';
    const result = await importPlanFile(new File([svg], 'plan.svg'));
    expect(env.blobs).toHaveLength(1);
    expect(env.blobs[0]!.type).toBe('image/svg+xml');
    expect(await env.blobs[0]!.text()).toBe(svg);
    expect(result).toEqual({ data: Buffer.from('raster-only').toString('base64'), width: 4000, height: 2000 });
    expect(env.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 4000, 2000);
    expect(env.revoke).toHaveBeenCalledWith('blob:plan-test-1');
  });

  it('keeps script, event, foreignObject and entity-looking content out of DOM interpretation', async () => {
    const env = imageEnvironment({ width: 300, height: 600 });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script>'
      + '<foreignObject><p xmlns="http://www.w3.org/1999/xhtml">&lt;img src=x onerror=alert(3)&gt;</p></foreignObject></svg>';
    const result = await importPlanFile(new File([svg], 'untrusted.svg'));
    expect(await env.blobs[0]!.text()).toBe(svg); // Raw bytes only in the passive image Blob.
    expect(result.width).toBe(2000);
    expect(result.height).toBe(4000);
    expect(Buffer.from(result.data, 'base64').toString()).toBe('raster-only');
    expect(env.createElement).toHaveBeenCalledTimes(1);
  });

  it('rejects decoder failures and releases the object URL', async () => {
    const env = imageEnvironment({ invalid: true });
    await expect(importPlanFile(new File(['<svg>broken'], 'bad.svg'))).rejects.toMatchObject({ code: 'invalid' });
    expect(env.revoke).toHaveBeenCalledWith('blob:plan-test-1');
    expect(env.createElement).not.toHaveBeenCalled();
  });

  it.each([{ width: 0 }, { height: 0 }, { width: Infinity }, { height: NaN }])('rejects invalid decoded dimensions %j', async dimensions => {
    const env = imageEnvironment(dimensions);
    await expect(importPlanFile(new File(['<svg/>'], 'bad.svg'))).rejects.toMatchObject({ code: 'invalid' });
    expect(env.revoke).toHaveBeenCalledWith('blob:plan-test-1');
    expect(env.createElement).not.toHaveBeenCalled();
  });
});
