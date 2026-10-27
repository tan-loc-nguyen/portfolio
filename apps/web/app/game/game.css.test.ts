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

  it('text on the --bg2 cards is the strong colour', () => {
    for (const c of decls(css, 'color')) expect(c, c).toMatch(/^(var\(--(fg-strong|on-accent)\)|CanvasText)$/);
  });

  it('the idle slime animates only on the --blink token and not at all under reduced motion', () => {
    expect(decls(slime, 'animation')).toEqual(['slime-bob var(--blink) infinite', 'none']);
    expect(slime).not.toMatch(/\b\d+(\.\d+)?m?s\b(?![\w-])/);
  });
});
