import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createGameStore, TOUCH_NOTE } from './gameStore';
import { PlayGameLink } from './PlayGameLink';
import { SlimeButton } from './SlimeButton';

const el = {} as HTMLElement;

describe('gameStore', () => {
  it('start on a desktop: running, remembers the opener, notifies', () => {
    const store = createGameStore(() => false);
    let n = 0;
    store.subscribe(() => n++);
    store.start(el, 'ask');
    expect(store.getSnapshot()).toMatchObject({ running: true, note: null });
    expect(store.getOpener()).toBe(el);
    expect(n).toBe(1);
    store.start(el, 'footer'); // already running: nothing
    expect(n).toBe(1);
    store.stop();
    expect(store.getSnapshot().running).toBe(false);
    store.stop();
    expect(n).toBe(2);
  });

  it('on a touch-only device it never starts: it shows the keyboard note for the entry point that was pressed', () => {
    const store = createGameStore(() => true);
    store.start(el, 'ask');
    expect(store.getSnapshot()).toMatchObject({ running: false, note: 'ask' });
    store.start(el, 'footer');
    expect(store.getSnapshot()).toMatchObject({ running: false, note: 'footer' });
  });

  it('the touch note is ANNOUNCED through the always-present live region (a note inserted already filled is not spoken)', () => {
    const store = createGameStore(() => true);
    store.start(el, 'ask');
    expect(store.getSnapshot().announcement).toBe(TOUCH_NOTE);
    expect(SlimeButton.toString()).not.toContain('role="status"');
  });

  it('announces through the snapshot (the live region lives in the initial chunk)', () => {
    const store = createGameStore(() => false);
    store.announce('Game mode on, press Escape to exit');
    expect(store.getSnapshot().announcement).toBe('Game mode on, press Escape to exit');
    expect(store.getServerSnapshot().announcement).toBe('');
  });
});

describe('entry points (prerendered, no JavaScript needed to see them)', () => {
  const slime = renderToStaticMarkup(createElement(SlimeButton));
  const footer = renderToStaticMarkup(createElement(PlayGameLink));

  it('the idle slime is a real button with an accessible name and the visible hint', () => {
    expect(slime).toMatch(/<button[^>]*type="button"[^>]*aria-label="Start the slime game \(keyboard required\)"/);
    expect(slime).toContain('psst, click me');
    expect(slime).toContain('class="slime-btn"');
  });

  it('the slime is drawn with SVG rects in the --slime-* token classes, aria-hidden (no colour literals)', () => {
    expect(slime).toMatch(/<svg[^>]*aria-hidden="true"/);
    for (const c of ['s-o', 's-b', 's-l', 's-h', 's-e']) expect(slime).toContain(`class="${c}"`);
    expect(slime).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(/);
    expect(slime.match(/<rect /g)!.length).toBeLessThan(60);
  });

  it('the touch note is not in the prerendered markup (it replaces the hint only after a press on a touch-only device)', () => {
    expect(slime).not.toContain(TOUCH_NOTE);
    expect(TOUCH_NOTE).toBe('This one needs a keyboard. Try it on desktop!');
  });

  it('the footer link is a button named "play the game"', () => {
    expect(footer).toMatch(/<button[^>]*type="button"/);
    expect(footer).toContain('play the game');
    expect(footer).toContain('(keyboard required)');
  });
});
