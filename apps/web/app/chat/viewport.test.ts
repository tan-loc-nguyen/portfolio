import { describe, expect, it } from 'vitest';
import { visualViewportVars } from './viewport';

describe('visualViewportVars (the mobile sheet follows the visual viewport when the keyboard opens)', () => {
  it('turns the visual viewport into CSS pixel values', () => {
    expect(visualViewportVars({ height: 512.4, offsetTop: 0 })).toEqual({ height: '512px', top: '0px' });
    expect(visualViewportVars({ height: 400, offsetTop: 62.6 })).toEqual({ height: '400px', top: '63px' });
  });
  it('returns null without a visual viewport (SSR, old browsers) or with nonsense values, so the CSS fallback (100dvh) stays', () => {
    expect(visualViewportVars(null)).toBeNull();
    expect(visualViewportVars(undefined)).toBeNull();
    expect(visualViewportVars({ height: 0, offsetTop: 0 })).toBeNull();
    expect(visualViewportVars({ height: Number.NaN, offsetTop: 0 })).toBeNull();
    expect(visualViewportVars({ height: 500, offsetTop: Number.POSITIVE_INFINITY })).toBeNull();
  });
  it('never reports a negative offset', () => {
    expect(visualViewportVars({ height: 500, offsetTop: -3 })).toEqual({ height: '500px', top: '0px' });
  });
});
