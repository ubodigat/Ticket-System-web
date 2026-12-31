import { describe, expect, it } from 'vitest';
import { monitoringDisplayFromConfig, monitoringDisplaySchema } from '../src/domain/monitoringDisplay.js';

describe('monitoring page background', () => {
  const id = '6f1c2b0e-8d4a-4c3b-9e2f-1a2b3c4d5e6f';
  it('falls back to the portal default for missing or broken settings', () => {
    expect(monitoringDisplayFromConfig({})).toEqual({ background: 'portal', imageUploadId: null, refreshSeconds: 60 });
    expect(monitoringDisplayFromConfig({ monitoringConfig: { background: 'url(evil)' } }).background).toBe('portal');
    expect(monitoringDisplayFromConfig({ monitoringConfig: { background: 'image', imageUploadId: '../x' } })).toEqual({ background: 'portal', imageUploadId: null, refreshSeconds: 60 });
    expect(monitoringDisplayFromConfig({ monitoringConfig: { background: 'image', imageUploadId: id.toUpperCase() } })).toEqual({ background: 'image', imageUploadId: id, refreshSeconds: 60 });
  });
  it('accepts only known backgrounds and an image only with an upload', () => {
    expect(monitoringDisplaySchema.safeParse({ background: 'bg-ocean', imageUploadId: null }).success).toBe(true);
    expect(monitoringDisplaySchema.safeParse({ background: 'image', imageUploadId: id }).success).toBe(true);
    expect(monitoringDisplaySchema.safeParse({ background: 'image' }).success).toBe(false);
    expect(monitoringDisplaySchema.safeParse({ background: 'javascript:alert(1)' }).success).toBe(false);
    expect(monitoringDisplaySchema.safeParse({ background: 'plain', extra: 1 }).success).toBe(false);
  });

  it('accepts only the offered refresh intervals', () => {
    expect(monitoringDisplaySchema.safeParse({ background: 'plain', refreshSeconds: 300 }).success).toBe(true);
    for (const refreshSeconds of [0, 1, 59, -60, '60', 86400]) expect(monitoringDisplaySchema.safeParse({ background: 'plain', refreshSeconds }).success).toBe(false);
    expect(monitoringDisplayFromConfig({ monitoringConfig: { refreshSeconds: 300 } }).refreshSeconds).toBe(300);
    expect(monitoringDisplayFromConfig({ monitoringConfig: { refreshSeconds: 1 } }).refreshSeconds).toBe(60);
  });
});
