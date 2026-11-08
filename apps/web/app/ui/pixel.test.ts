import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contrastRatio, readTokens, resolve, type ThemeName } from '../../test-support/tokens';

// Reads the REAL pixel.css and tokens.css: the contrast of every control state is checked on what ships.
const ALL = readFileSync(fileURLToPath(new URL('./pixel.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The body of the first `@media <query> { ... }` block (brace matched), or null. */
function mediaBlock(css: string, query: string): string | null {
  const start = css.indexOf(`@media ${query}`);
  if (start < 0) return null;
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  return null;
}

const FORCED = mediaBlock(ALL, '(forced-colors: active)');
// The colour tests below read the normal cascade; the forced-colors block uses system colour keywords on purpose.
const CSS = FORCED ? ALL.replace(FORCED, '') : ALL;
const themes = readTokens();
const HOVER = ".px-btn:not(:disabled):not([aria-disabled='true']):hover";

/** Declarations of every rule that has exactly this selector (in a selector list, whitespace-normalised). */
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (!selectors.includes(selector)) continue;
    for (const d of m[2]!.matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)) out[d[1]!] = d[2]!.trim();
  }
  if (Object.keys(out).length === 0) throw new Error(`no rule for ${selector} in pixel.css`);
  return out;
}

/** `var(--x)` -> the theme's hex. Anything else (a literal colour) is a failure: colours come from tokens only. */
function colour(theme: ThemeName, value: string | undefined, label: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(value ?? '');
  if (!m) throw new Error(`${label} must be a token reference, got ${value}`);
  return resolve(themes[theme], m[1]!);
}

/** The declarations of `selector` on top of its base rules (later ones win), like the cascade does for one state. */
const state = (...selectors: string[]) => Object.assign({}, ...selectors.map(rule));

describe.each(['light', 'dark'] as const)('%s: control colours (WCAG 1.4.3 text 4.5:1, 1.4.11 non-text 3:1)', (theme) => {
  const map = themes[theme];
  const hex = (name: string) => resolve(map, name);
  const text = (s: Record<string, string>) => colour(theme, s['color'], 'color');
  const fill = (s: Record<string, string>) => colour(theme, s['--px-fill'], '--px-fill');
  const border = (s: Record<string, string>) => colour(theme, s['--px-border'], '--px-border');

  const states: Record<string, Record<string, string>> = {
    'button primary': state('.px-btn', '.px-btn-primary'),
    'button primary hover': state('.px-btn', '.px-btn-primary', HOVER),
    'button default': state('.px-btn', '.px-btn-default'),
    'button default hover': state('.px-btn', '.px-btn-default', HOVER),
    'button disabled': state('.px-btn', '.px-btn-default', '.px-btn:disabled'),
    chip: state('.px-chip'),
    'chip hover': state('.px-chip', '.px-chip:hover:not(:disabled)'),
    'chip disabled': state('.px-chip', '.px-chip:disabled'),
    field: state('.px-field'),
  };

  it.each(Object.keys(states))('%s: text on its fill is at least 4.5:1', (name) => {
    const s = states[name]!;
    expect(contrastRatio(text(s), fill(s))).toBeGreaterThanOrEqual(4.5);
  });

  // The boundary of a control sits on the page (--bg) or on a --bg2 panel (the ask section, the sheet).
  it.each(Object.keys(states).filter((n) => !n.includes('hover')))('%s: border is at least 3:1 on --bg and on --bg2', (name) => {
    const s = states[name]!;
    expect(contrastRatio(border(s), hex('--bg'))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(border(s), hex('--bg2'))).toBeGreaterThanOrEqual(3);
  });

  it('borders are --fg / --fg-strong (--muted when disabled), never --line', () => {
    for (const [name, s] of Object.entries(states)) {
      expect(['var(--fg)', 'var(--fg-strong)', 'var(--muted)'], name).toContain(s['--px-border']);
    }
    // --line is for the non-interactive .px-tag only
    expect(CSS.replace(/\.px-tag\s*\{[^{}]*\}/, '')).not.toMatch(/var\(--line\)/);
  });

  it('shadow is the border colour and one --px offset (D7); only the primary and default buttons have one', () => {
    expect(rule('.px-btn')['--sd']).toBe('var(--px)');
    expect(states['chip']!['--sd']).toBeUndefined();
    expect(rule('.px-btn:disabled')['--sd']).toBe('0px');
  });

  it('focus ring (--fg-strong) is at least 3:1 on --bg and on --bg2', () => {
    expect(rule(':focus-visible')['outline']).toBe('3px solid var(--fg-strong)');
    expect(contrastRatio(hex('--fg-strong'), hex('--bg'))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(hex('--fg-strong'), hex('--bg2'))).toBeGreaterThanOrEqual(3);
    // the accent would not be: 2.97:1 on the light page (WCAG 1.4.11)
    if (theme === 'light') expect(contrastRatio(hex('--accent'), hex('--bg'))).toBeLessThan(3);
  });

  it('text on a --bg2 panel (sheet, ask section) uses --fg-on-bg2 and is at least 4.5:1', () => {
    expect(contrastRatio(hex('--fg-on-bg2'), hex('--bg2'))).toBeGreaterThanOrEqual(4.5);
    expect(colour(theme, rule('.px-sheet')['color'], 'sheet color')).toBe(hex('--fg-on-bg2'));
    expect(colour(theme, rule('.px-sheet')['background'], 'sheet background')).toBe(hex('--bg2'));
  });

  it('placeholder and counter text (--muted) are at least 4.5:1 on the field fill', () => {
    expect(rule('.px-field input::placeholder')['color']).toBe('var(--muted)');
    expect(contrastRatio(hex('--muted'), fill(states['field']!))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('forced colors (Windows High Contrast, WCAG 1.4.11)', () => {
  it('has a forced-colors block', () => expect(FORCED).not.toBeNull());

  // Border and fill are backgrounds on pseudo-elements, which forced colors erase: the controls need a real border.
  it.each(['.px-btn', '.px-chip', '.px-field'])('%s gets a real 2px solid system-colour border', (selector) => {
    const re = new RegExp(`(^|[\\s,}])${selector.replace('.', '\\.')}[^{}]*\\{([^{}]*)\\}`, 'g');
    const bodies = [...(FORCED ?? '').matchAll(re)].map((m) => m[2]!);
    expect(bodies.some((b) => /border:\s*2px solid (ButtonText|CanvasText)/.test(b)), selector).toBe(true);
  });

  it('hides the pseudo-element layers so nothing is drawn twice', () => {
    expect(FORCED).toMatch(/\.px-corners::before[^{}]*\{[^{}]*display:\s*none/);
    expect(FORCED).toMatch(/\.px-corners::after[^{}]*\{[^{}]*display:\s*none/);
    expect(FORCED).toMatch(/\.px-field::before[^{}]*\{[^{}]*display:\s*none/);
  });

  it('marks disabled with GrayText and keeps a 3px real border on the sheet', () => {
    expect(FORCED).toMatch(/:disabled[^{}]*\{[^{}]*GrayText/);
    expect(FORCED).toMatch(/\.px-sheet[^{}]*\{[^{}]*border[^;]*3px solid/);
  });

  it('uses system colour keywords only (no hex, no colour functions)', () => {
    expect(FORCED).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(|var\(--/);
  });
});

describe('tag (the non-interactive skill/tech label)', () => {
  const tag = rule('.px-tag');

  it('is the chip corner at a 1px border: the notch is one pixel, the fill sits inside the border', () => {
    expect(tag['--bw']).toBe('1px');
    expect(tag['--px']).toBe('1px');
    expect(tag['--px-fill']).toBe('var(--bg)');
  });

  it('keeps the box size of a plain 1px border and 0.125rem / 0.625rem padding (no layout shift)', () => {
    expect(tag['padding']).toBe('calc(0.125rem + var(--bw)) calc(0.625rem + var(--bw))');
  });

  it('has nothing to press: no hover, focus, active or cursor rule', () => {
    expect(CSS).not.toMatch(/\.px-tag[^{}]*:(hover|active|focus)/);
    expect(tag['cursor']).toBeUndefined();
  });

  it.each(['light', 'dark'] as const)('%s: its --line border is at least 3:1 on --bg (a boundary, as before)', (theme) => {
    const m = themes[theme];
    expect(contrastRatio(colour(theme, tag['--px-border'], '--px-border'), resolve(m, '--bg'))).toBeGreaterThanOrEqual(3);
  });

  it('forced colors: a real 1px system-colour border and the original padding', () => {
    expect(FORCED).toMatch(/\.px-tag\s*\{[^{}]*border:\s*1px solid CanvasText[^{}]*padding:\s*0\.125rem 0\.625rem/);
  });
});

describe('tag with an icon', () => {
  const icon = rule('.px-tag-icon');

  it('is a 32px flex row: 24px icon, 4px above and below, 8px gap, items centred', () => {
    expect(icon).toMatchObject({ display: 'flex', 'align-items': 'center', gap: '0.5rem', 'min-height': '2rem', 'padding-block': '0.25rem' });
  });
  it('comes after .px-tag, so its block padding wins over the shorthand', () => {
    expect(CSS.indexOf('.px-tag-icon {')).toBeGreaterThan(CSS.indexOf('.px-tag {'));
  });
  it('has nothing to press either', () => {
    expect(CSS).not.toMatch(/\.px-tag-icon[^{}]*:(hover|active|focus)/);
  });
  it('forced colors: the real 1px border gives back the pixel, so the box stays 32px, after the .px-tag rule', () => {
    expect(FORCED).toMatch(/\.px-tag-icon\s*\{[^{}]*padding-block:\s*calc\(0\.25rem - 1px\)/);
    expect(FORCED!.indexOf('.px-tag-icon')).toBeGreaterThan(FORCED!.indexOf('.px-tag {'));
  });
});

describe('touch: no sticky hover', () => {
  it('every :hover rule is inside @media (hover: hover)', () => {
    let rest = ALL;
    let blocks = 0;
    for (let block = mediaBlock(rest, '(hover: hover)'); block !== null; block = mediaBlock(rest, '(hover: hover)')) {
      expect(block).toContain(':hover');
      rest = rest.replace(`@media (hover: hover) {${block}}`, '');
      blocks++;
    }
    expect(blocks).toBeGreaterThanOrEqual(3); // button, chip, and the forced-colors twin
    expect(rest).not.toContain(':hover');
  });
});

describe('motion and shape', () => {
  it('uses only the motion tokens: the sheet slides with var(--move), nothing has an ad-hoc duration', () => {
    expect(CSS).toMatch(/animation:[^;]*var\(--move\)/);
    expect(CSS).not.toMatch(/\d+m?s\b(?!\s*steps)/); // a literal duration / delay (the tokens live in tokens.css)
    expect(CSS).not.toMatch(/\btransition\b/);
  });

  it('is instant under prefers-reduced-motion', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*animation:\s*none/);
  });

  it('has no hex or colour function (colours only through tokens)', () => {
    expect(CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(CSS).not.toMatch(/\b(?:rgba?|hsla?|oklch|oklab)\(/);
  });

  it('puts clip-path on pseudo-elements only, never on the focusable element', () => {
    for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/clip-path/.test(m[2]!)) continue;
      for (const sel of m[1]!.split(',')) expect(sel.trim(), 'clip-path selector').toMatch(/::(before|after)$/);
    }
  });
});
