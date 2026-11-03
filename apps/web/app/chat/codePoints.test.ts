import { describe, expect, it } from 'vitest';
import { clampCodePoints, codePoints } from './codePoints';

describe('clampCodePoints', () => {
  it('leaves text within the limit alone', () => {
    expect(clampCodePoints('abc', 3)).toBe('abc');
    expect(clampCodePoints('😀😀', 2)).toBe('😀😀');
  });

  it('cuts by code points, never in the middle of a surrogate pair', () => {
    const text = '😀'.repeat(500) + 'x';
    const clamped = clampCodePoints(text, 500);
    expect(codePoints(clamped)).toBe(500);
    expect(clamped.length).toBe(1000); // 1000 UTF-16 units: a maxLength of 500 would have stopped at 250 emoji
    expect(clampCodePoints('a😀b', 2)).toBe('a😀');
  });
});
