import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Guards on what ships in chat.css (the no-hex test covers colour literals for every css file).
const css = readFileSync(new URL('./chat.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const decls = (prop: string) => [...css.matchAll(new RegExp(`(?<![\\w-])${prop}\\s*:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());

describe('chat.css', () => {
  it('every animation uses a motion token (no ad-hoc durations), or is switched off', () => {
    const anims = decls('animation');
    expect(anims.length).toBeGreaterThan(5);
    for (const a of anims) expect(a, a).toMatch(/^(none( !important)?|[\w-]+ var\(--(move|ping|blink|flash|nudge)\)( infinite)?(\s+both)?)$/);
  });
  it('the only transition is the page push, on the --move token', () => {
    expect(decls('transition')).toEqual(['padding-right var(--move)']);
  });
  it('no literal durations anywhere', () => {
    expect(css).not.toMatch(/\b\d+(\.\d+)?m?s\b(?![\w-])/);
  });
  it('text on the --bg2 panel is only --fg-strong or --fg-on-bg2 (plain --fg and --muted fail AA in light), plus --on-accent/--bg on their own fills', () => {
    for (const c of decls('color')) expect(c, c).toMatch(/^(var\(--(fg-strong|fg-on-bg2|on-accent|bg)\)|inherit|ButtonText|GrayText)$/);
  });
  it('reduced motion switches the animations off', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/);
    expect(css).toMatch(/\[data-chat-flash\][\s\S]*outline: 3px solid var\(--fg-strong\)/);
  });
  it('the push and the panel agree on the width token and the 1024px breakpoint', () => {
    expect(css).toContain('--chat-w: 26rem');
    expect(css.match(/padding-right: var\(--chat-w\)/g)).toHaveLength(1);
    expect(css).toContain('@media (min-width: 1024px)');
  });
  it('forced colors: the ask prompt, the source buttons and the section keep a real border', () => {
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'));
    for (const sel of ['.ask-prompt', '.chat-cite', '.ask {']) expect(forced).toContain(sel);
    expect(forced).toMatch(/border: 2px solid ButtonText/);
  });
});
