import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const pageSource = readFileSync(resolve(__dirname, 'page.tsx'), 'utf8');

describe('Register Patient wizard CTAs', () => {
  it('loads clinic choices and uses state-aware location placeholders', () => {
    expect(pageSource).toContain('useLocationOptions');
    expect(pageSource).toContain('getLocationOptionsPlaceholder({ loading: locationsLoading, error: locationsError, locations: locationOptions })');
    expect(pageSource).not.toContain('useWorkLocationOptions');
  });

  it('uses Next for every in-wizard step button', () => {
    expect(pageSource.match(/>\s*Next\s*</g) ?? []).toHaveLength(3);
    expect(pageSource).not.toMatch(/Next:\s*(Work Info|Contact|Medical & NOK)/);
  });
});
