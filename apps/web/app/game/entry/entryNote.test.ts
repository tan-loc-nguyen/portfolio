import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TOUCH_NOTE } from './gameStore';
import { PlayGameLink } from './PlayGameLink';
import { SlimeButton } from './SlimeButton';

const shown = vi.hoisted(() => ({ note: 'ask' as 'ask' | 'footer' }));

// A store that shows the touch note for the entry point in `shown` (renderToStaticMarkup reads the server snapshot).
vi.mock('./gameStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('./gameStore')>();
  const store = real.createGameStore(() => true);
  return { ...real, gameStore: { ...store, getServerSnapshot: () => ({ ...store.getSnapshot(), note: shown.note }) } };
});

describe('the touch note, rendered', () => {
  it('shows the text in place of the hint, and is not a live region (the always-present one in GameHost speaks it)', () => {
    const html = renderToStaticMarkup(createElement(SlimeButton));
    expect(html).toContain(TOUCH_NOTE);
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('psst, click me');
  });

  it('the footer link shows it beside the button, also without a live region', () => {
    shown.note = 'footer';
    const html = renderToStaticMarkup(createElement(PlayGameLink));
    expect(html).toContain(TOUCH_NOTE);
    expect(html).not.toContain('role="status"');
    expect(renderToStaticMarkup(createElement(SlimeButton))).toContain('psst, click me');
  });
});
