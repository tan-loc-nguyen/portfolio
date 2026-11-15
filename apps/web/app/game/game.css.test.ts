import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./game.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const slime = readFileSync(new URL('./entry/slime.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const decls = (source: string, prop: string) => [...source.matchAll(new RegExp(`(?<![\\w-])${prop}\\s*:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());

describe('game.css', () => {
  it('the canvas is fixed, covers the viewport, never takes a pointer event and sits under the panel and the cards', () => {
    const block = /\.game-canvas\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(block).toMatch(/position:\s*fixed/);
    expect(block).toMatch(/inset:\s*0/);
    expect(block).toMatch(/pointer-events:\s*none/);
    expect(block).toMatch(/z-index:\s*20/); // above the sticky header (10), below the chat panel (30) and the cards (40)
  });

  it('CRT scanlines and glow only for visitors who did not ask for less: no reduced motion, no more contrast, no forced colours', () => {
    const media = /@media\s+(\(not \(prefers-reduced-motion: reduce\)\) and \(not \(prefers-contrast: more\)\) and \(not \(forced-colors: active\)\))\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(media, 'the gated media block').not.toBeNull();
    expect(media![2]).toContain("html[data-game='on']::after");
    expect(media![2]).toContain('repeating-linear-gradient');
    expect(media![2]).toContain('text-shadow: 0 0 0.08em var(--glow)');
    // nothing about scanlines outside the gate
    const outside = css.replace(media![0], '');
    expect(outside).not.toContain('repeating-linear-gradient');
    expect(outside).not.toContain('::after');
  });

  it('stops smooth scrolling while the game runs (the camera drives scrollTo)', () => {
    expect(css).toMatch(/html\[data-game='on'\]\s*\{\s*scroll-behavior:\s*auto/);
  });

  it('the only animation is the contact flash, on the --flash token, with a static outline under reduced motion', () => {
    expect(decls(css, 'animation')).toEqual(['game-flash var(--flash) 3', 'none']);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\[data-game-flash\] a\s*\{[^}]*outline: 3px solid var\(--fg-strong\)/);
    expect(css).not.toMatch(/\b\d+(\.\d+)?m?s\b(?![\w-])/);
  });

  it('the how-to-play box is the site panel (2px border, stepped corners, hard shadow), fixed in the middle and above the page and the chat panel', () => {
    const block = /\.game-howto\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(block).toMatch(/position:\s*fixed/);
    expect(block).toMatch(/top:\s*50%/);
    expect(block).toMatch(/left:\s*50%/);
    expect(block).toMatch(/transform:\s*translate\(-50%,\s*-50%\)/);
    expect(block).toMatch(/z-index:\s*40/); // the chat panel is 30
    expect(block).toMatch(/--bw:\s*2px/);
    expect(block).toMatch(/--sd:\s*var\(--px\)/);
    expect(block).toMatch(/--px-border:\s*var\(--fg-strong\)/);
    expect(block).toMatch(/--px-fill:\s*var\(--bg2\)/);
  });

  it('with the chat open from 1024px (the page is pushed) the box is centred on the free part of the page, like the end card', () => {
    const media = /@media\s*\(min-width:\s*1024px\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(media, 'a min-width: 1024px block').not.toBeNull();
    expect(media![1]).toMatch(/html\[data-chat='open'\]\s*\.game-howto\s*\{[^}]*left:\s*calc\(\(100% - var\(--chat-w\)\) \/ 2\)/);
  });

  it('the "?" button stays put in the viewport (the camera scrolls the page under it), above the canvas', () => {
    const block = /\.game-help\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(block).toMatch(/position:\s*fixed/);
    expect(block).toMatch(/left:\s*1rem/);
    expect(block).toMatch(/top:\s*calc\(var\(--site-header-h\) \+ 0\.75rem\)/); // fallback; the component measures the real header
    expect(block).toMatch(/z-index:\s*40/);
  });

  it('there is no floating hint any more', () => {
    expect(css).not.toContain('.game-hint');
  });

  it('forced colours: the box and the keycaps get a real border (their pixel borders are pseudo-elements, which that mode erases)', () => {
    const media = /@media\s*\(forced-colors:\s*active\)\s*\{([\s\S]*?)\n\}/.exec(css.replace(/@media \(not[\s\S]*?\n\}\n/, ''));
    expect(media, 'the forced-colors block').not.toBeNull();
    expect(media![1]).toMatch(/\.game-howto[\s\S]*border(-color)?:/);
    expect(media![1]).toContain('.game-key');
  });

  it('text on the --bg2 cards is the strong colour', () => {
    for (const c of decls(css, 'color')) expect(c, c).toMatch(/^(var\(--(fg-strong|on-accent)\)|CanvasText)$/);
  });

  it('the idle slime animates only on the --blink token and not at all under reduced motion', () => {
    expect(decls(slime, 'animation')).toEqual(['slime-bob var(--blink) infinite', 'none']);
    expect(slime).not.toMatch(/\b\d+(\.\d+)?m?s\b(?![\w-])/);
  });
});
