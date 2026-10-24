import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESKTOP_QUERY, modeFor } from './mode';

describe('chat mode (D4/D8)', () => {
  it('desktop (>= 1024px) is the non-modal aside, below that the modal full-screen sheet', () => {
    expect(modeFor(true)).toBe('aside');
    expect(modeFor(false)).toBe('sheet');
  });
  it('the media query is min-width 1024px, the same breakpoint the stylesheet pushes the page at', () => {
    expect(DESKTOP_QUERY).toBe('(min-width: 1024px)');
    const css = readFileSync(new URL('./chat.css', import.meta.url), 'utf8');
    expect(css).toContain('@media (min-width: 1024px)');
  });
});
