import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Guards on what ships in chat.css (the no-hex test covers colour literals for every css file).
const css = readFileSync(new URL('./chat.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const decls = (prop: string) => [...css.matchAll(new RegExp(`(?<![\\w-])${prop}\\s*:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());

describe('chat.css', () => {
  it('every animation uses a motion token (no ad-hoc durations), or is switched off', () => {
    const anims = decls('animation');
    expect(anims.length).toBeGreaterThan(5);
    for (const a of anims) expect(a, a).toMatch(/^(none( !important)?|[\w-]+ var\(--(move|ping|blink|flash|nudge)\)( calc\(var\(--frame\) \* \d+\))?( infinite)?(\s+both)?)$/);
  });
  it('every transition is the page push (--move) or counted in --frame units (0 under reduced motion), stepped, or switched off', () => {
    const items = decls('transition').flatMap((t) => (t === 'none !important' ? [] : t.split(/,\s*(?![^(]*\))/)));
    expect(items).toContain('padding-right var(--move)');
    expect(items.length).toBeGreaterThan(10);
    for (const i of items) expect(i, i).toMatch(/^([\w-]+ var\(--move\)|[\w-]+ (calc\(var\(--frame\) \* \d+\)|0s)( steps\((\d+|var\(--chars\))\))?( calc\(var\(--frame\) \* \d+\))?)$/);
    for (const i of items.filter((x) => !/^(visibility|padding-right)/.test(x))) expect(i, i).toMatch(/steps\(/);
  });
  it('no literal durations anywhere (a bare 0s for the instant visibility flip is fine)', () => {
    expect(css).not.toMatch(/\b(?!0s\b)\d+(\.\d+)?m?s\b(?![\w-])/);
  });
  it('text on the --bg2 panel is only --fg-strong or --fg-on-bg2 (plain --fg and --muted fail AA in light), plus --on-accent/--bg on their own fills', () => {
    for (const c of decls('color')) expect(c, c).toMatch(/^(var\(--(fg-strong|fg-on-bg2|on-accent|bg)\)|inherit|ButtonText|GrayText)$/);
  });
  it('the header ping skips the placeholder and the failed panel', () => {
    expect(css).toMatch(/:not\(\[data-no-ping\], \[data-chat-placeholder\], \[data-chat-failed\]\) > \.chat-header/);
  });
  it('reduced motion switches the animations off', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/);
    expect(css).toMatch(/\[data-chat-flash\][\s\S]*outline: 3px solid var\(--fg-strong\)/);
  });
  it('reduced motion: the hand-off is a plain swap (no transitions on the bar, fold, socket, row, line or tag; no arrow nudge)', () => {
    const start = css.indexOf('@media (prefers-reduced-motion: reduce)');
    const block = css.slice(start, css.indexOf('/* ---------------- conversation'));
    const sels = block.slice(block.indexOf('.ask,'), block.indexOf('transition: none !important'));
    for (const sel of ['.ask,', '.ask::before', '.ask::after', '.ask-prompt', '.ask-fold', '.ask-open,', '.ask-open-line', '.ask-go']) expect(sels, sel).toContain(sel);
    expect(block).toMatch(/\.ask-go-arrow,[\s\S]*animation: none !important/);
  });
  it('the hand-off clips with overflow: clip (never hidden), slides right from 1024px and down below, and shows the returning controls at once', () => {
    expect(css).toMatch(/\.ask-stage \{[^}]*overflow: clip/);
    expect(css).not.toMatch(/\.ask-stage \{[^}]*overflow: hidden/);
    expect(css).toMatch(/@media \(min-width: 1024px\) \{\s*\.ask\[data-open='true'\] \.ask-prompt \{\s*transform: translateX/);
    expect(css).toMatch(/\.ask\[data-open='true'\] \.ask-prompt \{\s*transform: translateY/);
    const base = css.slice(0, css.indexOf(".ask[data-open='true']::before"));
    expect(base.match(/\.ask-(prompt|fold) \{[^}]*visibility/g) ?? []).toEqual([]);
  });
  it('the push and the panel agree on the width token and the 1024px breakpoint', () => {
    expect(css).toContain('--chat-w: 26rem');
    expect(css.match(/padding-right: var\(--chat-w\)/g)).toHaveLength(1);
    expect(css).toContain('@media (min-width: 1024px)');
  });
  it('forced colors: the ask prompt, the source buttons and the section keep a real border', () => {
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
    for (const sel of ['.ask-prompt', '.chat-cite', '.ask {', '.ask-go', 'border-style: dashed']) expect(forced).toContain(sel);
    expect(forced).toMatch(/border: 2px solid ButtonText/);
  });
  it('the header (panel and sheet) has the composer\'s dashed rule on its bottom edge, and CanvasText when colours are forced', () => {
    expect(css).toMatch(/\.chat-composer \{[^}]*border-top: 2px dashed var\(--fg\)/);
    expect(css).toMatch(/\.chat-aside > \.chat-header,\s*\.px-sheet\[data-chat-sheet\] > header \{\s*border-bottom: 2px dashed var\(--fg\);/);
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
    expect(forced).toMatch(/\.chat-aside > \.chat-header,\s*\.px-sheet\[data-chat-sheet\] > header,\s*\.chat-composer \{\s*border-color: CanvasText;/);
  });
});
