import { describe, expect, it } from 'vitest';
import { VERSION } from './index';

describe('@portfolio/shared smoke test', () => {
  it('exposes the baseline version', () => {
    expect(VERSION).toBe('0.0.0');
  });
});
