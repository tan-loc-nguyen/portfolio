import { describe, expect, it } from 'vitest';
import { isContentFile } from './contentWatch';

describe('isContentFile', () => {
  it('is true for files under <root>/content only', () => {
    expect(isContentFile('/r', '/r/content/assistant/ui-copy.yaml')).toBe(true);
    expect(isContentFile('/r', '/r/content')).toBe(false);
    expect(isContentFile('/r', '/r/contents/x.md')).toBe(false);
    expect(isContentFile('/r', '/r/data/example/corpus/profile.md')).toBe(false);
    expect(isContentFile('/r', '/elsewhere/content/x')).toBe(false);
  });
});
