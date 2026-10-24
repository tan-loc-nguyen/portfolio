import { describe, expect, it } from 'vitest';
import { pickFocusTarget } from './focus';

const el = (visible: boolean, connected = true) => ({ isConnected: connected, getClientRects: () => (visible ? [{}] : []), focus: () => undefined }) as never;

describe('pickFocusTarget (focus return after closing the chat)', () => {
  it('prefers the opener when it is still on screen', () => {
    const opener = el(true);
    expect(pickFocusTarget([opener, el(true)])).toBe(opener);
  });
  it('skips an opener that was removed or is hidden (a chip while the ask section shows the dashed state)', () => {
    const ask = el(true);
    expect(pickFocusTarget([el(true, false), ask])).toBe(ask);
    expect(pickFocusTarget([el(false), ask])).toBe(ask);
  });
  it('skips null entries and returns null when nothing is usable', () => {
    expect(pickFocusTarget([null, undefined, el(false)])).toBeNull();
  });
});
