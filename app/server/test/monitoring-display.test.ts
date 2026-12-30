import { describe, expect, it } from 'vitest';
import { monitoringDisplayFromConfig, monitoringDisplaySchema } from '../src/domain/monitoringDisplay.js';

describe('monitoring page background', () => {
  const id = '6f1c2b0e-8d4a-4c3b-9e2f-1a2b3c4d5e6f';
  it('falls back to the portal default for missing or broken settings', () => {
    expect(monitoringDisplayFromConfig({})).toEqual({ background: 'portal', imageUploadId: null });
    expect(monitoringDisplayFromConfig({ monitoringConfig: { background: 'url(evil)' } }).background).toBe('portal');
    expect(monitoringDisplayFromConfig({ monitoringConfig: { background: 'image', imageUploadId: '../x' } })).toEqual({ background: 'portal', imageUploadId: null });
    expect(monitoringDisplayFromConfig({ monitoringConfig: { background: 'image', imageUploadId: id.toUpperCase() } })).toEqual({ background: 'image', imageUploadId: id });
  });
  it('accepts only known backgrounds and an image only with an upload', () => {
    expect(monitoringDisplaySchema.safeParse({ background: 'bg-ocean', imageUploadId: null }).success).toBe(true);
    expect(monitoringDisplaySchema.safeParse({ background: 'image', imageUploadId: id }).success).toBe(true);
    expect(monitoringDisplaySchema.safeParse({ background: 'image' }).success).toBe(false);
    expect(monitoringDisplaySchema.safeParse({ background: 'javascript:alert(1)' }).success).toBe(false);
    expect(monitoringDisplaySchema.safeParse({ background: 'plain', extra: 1 }).success).toBe(false);
  });
});
