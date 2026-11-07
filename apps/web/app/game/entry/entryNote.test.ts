import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TOUCH_NOTE } from './gameStore';
import { SlimeButton } from './SlimeButton';

// A store that shows the touch note (renderToStaticMarkup reads the server snapshot).
vi.mock('./gameStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('./gameStore')>();
  const store = real.createGameStore(() => true);
  return { ...real, gameStore: { ...store, getServerSnapshot: () => ({ ...store.getSnapshot(), note: 'ask' as const }) } };
});

describe('the touch note, rendered', () => {
  it('shows the text in place of the hint, and is not a live region (the always-present one in GameHost speaks it)', () => {
    const html = renderToStaticMarkup(createElement(SlimeButton));
    expect(html).toContain(TOUCH_NOTE);
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('psst, click me');
  });
});
