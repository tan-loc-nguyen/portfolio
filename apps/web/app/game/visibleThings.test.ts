import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  GAME_UI_SELECTOR,
  isTransparent,
  MIN_INK_W,
  NO_PLATFORM_ATTR,
  PLATFORM_ATTR,
  platformFromCandidate,
  paintsOwnBox,
  platformsFromCandidates,
  unionBox,
  untransformedBox,
  type PaintFacts,
  type PlatformCandidate,
} from './visibleThings';

// D33: the PURE half of "what is a platform". The DOM layer (collectPlatformSamples) only extracts these facts from the real page
// and is covered by e2e/game.spec.ts; everything it decides is decided here from plain numbers.

const text = (over: Partial<PlatformCandidate> = {}): PlatformCandidate => ({
  tag: 'p',
  label: 'hello',
  kind: 'text',
  textBoxes: [{ x: 100, y: 200, w: 120, h: 24 }],
  box: { x: 100, y: 200, w: 600, h: 24 },
  glyphGap: 0,
  visible: true,
  excluded: false,
  decorative: false,
  ...over,
});

describe('ink bounds: the platform is the visible extent, not the container', () => {
  it('a short heading inside a wide container is only as wide as its text', () => {
    const s = platformFromCandidate(text({ tag: 'h3', label: 'Acme', textBoxes: [{ x: 300, y: 500, w: 92, h: 48 }], box: { x: 300, y: 500, w: 540, h: 48 } }));
    expect(s).toMatchObject({ x: 300, y: 500, w: 92, label: 'Acme', kind: 'text' });
  });

  it('a paragraph is ONE block: top = its first line, width = its widest line, left = the leftmost line', () => {
    const s = platformFromCandidate(
      text({
        textBoxes: [
          { x: 100, y: 300, w: 560, h: 24 },
          { x: 100, y: 324, w: 540, h: 24 },
          { x: 100, y: 348, w: 210, h: 24 },
        ],
        box: { x: 100, y: 300, w: 620, h: 72 },
      }),
    )!;
    expect(s).toMatchObject({ x: 100, y: 300, w: 560 });
    expect(s.h).toBe(72);
  });

  it('wrapped text that is indented on a later line still spans the union (one platform, not three)', () => {
    const s = platformFromCandidate(text({ textBoxes: [{ x: 120, y: 10, w: 300, h: 20 }, { x: 100, y: 30, w: 200, h: 20 }] }))!;
    expect(s).toMatchObject({ x: 100, y: 10, w: 320 });
  });

  it('the top is the visual top of the glyphs: the text box top plus the gap above the letters', () => {
    const s = platformFromCandidate(text({ textBoxes: [{ x: 0, y: 1000, w: 300, h: 56 }], glyphGap: 11 }))!;
    expect(s.y).toBe(1011);
    expect(s.h).toBe(45);
  });

  it('a gap that would swallow the whole line is clamped (the platform never ends above its own bottom)', () => {
    const s = platformFromCandidate(text({ textBoxes: [{ x: 0, y: 1000, w: 300, h: 10 }], glyphGap: 40 }))!;
    expect(s.y).toBeLessThan(1010);
    expect(s.h).toBeGreaterThan(0);
  });

  it('a control or anything that paints its own box (button, chip, input, image) uses its border box, not its text', () => {
    const s = platformFromCandidate(
      text({ tag: 'button', kind: 'box', label: 'go to chat', textBoxes: [{ x: 120, y: 410, w: 90, h: 20 }], box: { x: 100, y: 400, w: 140, h: 40 } }),
    )!;
    expect(s).toMatchObject({ x: 100, y: 400, w: 140, h: 40, kind: 'box' });
  });

  it('a decorative marked line (the divider) is its border box, even only 3 px tall', () => {
    const s = platformFromCandidate(text({ tag: 'div', kind: 'box', label: 'divider', textBoxes: [], box: { x: 96, y: 1200, w: 832, h: 3 } }));
    expect(s).toMatchObject({ x: 96, y: 1200, w: 832, h: 3, label: 'divider' });
  });
});

describe('what is NOT a platform', () => {
  it.each<[string, Partial<PlatformCandidate>]>([
    ['inside the header, nav, chat aside, footer or game UI (excluded)', { excluded: true }],
    ['aria-hidden decorative content that is not marked data-platform', { decorative: true }],
    ['display:none / visibility:hidden / opacity 0 (not visible)', { visible: false }],
    ['a clipped sr-only element (its own box is 1 x 1)', { box: { x: 0, y: 0, w: 1, h: 1 } }],
    ['a text node with no text boxes (collapsed whitespace)', { textBoxes: [] }],
    ['a sliver narrower than 4 px', { textBoxes: [{ x: 10, y: 10, w: MIN_INK_W - 1, h: 20 }] }],
    ['a zero-height box', { textBoxes: [{ x: 10, y: 10, w: 100, h: 0 }] }],
  ])('%s', (_name, over) => {
    expect(platformFromCandidate(text(over))).toBeNull();
  });

  it('a zero-size box-kind element (an empty divider, an image that has not loaded) is dropped', () => {
    expect(platformFromCandidate(text({ kind: 'box', textBoxes: [], box: { x: 10, y: 10, w: 0, h: 0 } }))).toBeNull();
    expect(platformFromCandidate(text({ kind: 'box', textBoxes: [], box: { x: 10, y: 10, w: 300, h: 0 } }))).toBeNull();
  });

  it('the opt-out vocabulary is one place: header, nav, aside, footer, [data-game-ui] and data-no-platform', () => {
    for (const part of ['header', 'nav', 'aside', 'footer', '[data-game-ui]', `[${NO_PLATFORM_ATTR}]`]) expect(GAME_UI_SELECTOR).toContain(part);
    expect(PLATFORM_ATTR).toBe('data-platform');
    expect(NO_PLATFORM_ATTR).toBe('data-no-platform');
  });
});

describe('platformsFromCandidates', () => {
  it('keeps DOM order and drops everything that is not a platform', () => {
    const list = platformsFromCandidates([
      text({ label: 'one' }),
      text({ label: 'nav', excluded: true }),
      text({ label: 'two', textBoxes: [{ x: 5, y: 5, w: 50, h: 20 }] }),
      text({ label: 'ghost', visible: false }),
    ]);
    expect(list.map((s) => s.label)).toEqual(['one', 'two']);
  });
});

describe('unionBox', () => {
  it('is null for nothing and the box itself for one box', () => {
    expect(unionBox([])).toBeNull();
    expect(unionBox([{ x: 1, y: 2, w: 3, h: 4 }])).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });
  it('covers every box', () => {
    expect(unionBox([{ x: 10, y: 10, w: 10, h: 10 }, { x: 0, y: 30, w: 5, h: 5 }])).toEqual({ x: 0, y: 10, w: 20, h: 25 });
  });
});

describe('single source of truth', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

  it('visibleThings.ts is import-free (the measuring script injects it into the page as plain JS, and the app bundles it)', () => {
    expect(read('./visibleThings.ts')).not.toMatch(/^\s*import\s/m);
  });
  it('the game (domHost) and the page scripts (game:measure, game:report, via game-page.ts) all use collectPlatformSamples from it, with no platform literals of their own', () => {
    const host = read('./domHost.ts');
    expect(host).toMatch(/from '\.\/visibleThings'/);
    expect(host).toContain('collectPlatformSamples');
    const script = read('../../scripts/game-page.ts');
    expect(script).toMatch(/visibleThings\.ts/);
    expect(script).toContain('collectPlatformSamples');
    for (const f of ['game-measure.ts', 'game-report.ts']) expect(read(`../../scripts/${f}`)).toMatch(/from '\.\/game-page\.ts'/);
    for (const src of [host, script, read('../../scripts/game-measure.ts'), read('../../scripts/game-report.ts')]) {
      expect(src).not.toMatch(/'h1,h2,h3/);
      expect(src).not.toMatch(/'header, nav/);
      expect(src).not.toContain('PLATFORM_SELECTOR');
    }
  });
  it('the old tag-list selectors and size filters are gone', () => {
    const platforms = read('./platforms.ts');
    expect(platforms).not.toContain('filterPlatforms');
    expect(platforms).not.toContain('MIN_PLATFORM_W');
    expect(platforms).not.toContain('MAX_PLATFORM_H');
  });
});

describe('paintsOwnBox: an element that draws a box is a platform at that box, not at its text', () => {
  const NONE = 'transparent';
  const INK = 'ink'; // any non-transparent computed colour
  const plain: PaintFacts = {
    backgroundColor: NONE,
    backgroundImage: 'none',
    borders: Array.from({ length: 4 }, () => ({ width: '0px', style: 'none', color: INK })),
    pseudos: [
      { content: 'none', position: 'static', backgroundColor: NONE, backgroundImage: 'none' },
      { content: 'none', position: 'static', backgroundColor: NONE, backgroundImage: 'none' },
    ],
  };
  const withPseudo = (over: Partial<PaintFacts['pseudos'][number]>): PaintFacts => ({ ...plain, pseudos: [{ ...plain.pseudos[0]!, ...over }, plain.pseudos[1]!] });

  it('plain text paints nothing', () => {
    expect(paintsOwnBox(plain)).toBe(false);
  });
  it('a background colour, a background image, or a visible border paints a box (chips)', () => {
    expect(paintsOwnBox({ ...plain, backgroundColor: INK })).toBe(true);
    expect(paintsOwnBox({ ...plain, backgroundImage: 'linear-gradient(red, blue)' })).toBe(true);
    expect(paintsOwnBox({ ...plain, borders: [{ width: '1px', style: 'solid', color: INK }, ...plain.borders.slice(1)] })).toBe(true);
    expect(paintsOwnBox({ ...plain, borders: [{ width: '1px', style: 'solid', color: NONE }, ...plain.borders.slice(1)] })).toBe(false);
    expect(paintsOwnBox({ ...plain, borders: [{ width: '0px', style: 'solid', color: INK }, ...plain.borders.slice(1)] })).toBe(false);
  });
  it('the pixel button / field / panel (D7): a transparent, borderless element whose ::before paints the fill counts', () => {
    expect(paintsOwnBox(withPseudo({ content: '""', position: 'absolute', backgroundColor: INK }))).toBe(true);
    expect(paintsOwnBox(withPseudo({ content: '""', position: 'absolute', backgroundColor: NONE, backgroundImage: 'linear-gradient(red, blue)' }))).toBe(true);
  });
  it('a pseudo-element that is in flow, has no content, or paints nothing does not (an icon glyph, a clearfix)', () => {
    expect(paintsOwnBox(withPseudo({ content: '""', position: 'static', backgroundColor: INK }))).toBe(false);
    expect(paintsOwnBox(withPseudo({ content: 'none', position: 'absolute', backgroundColor: INK }))).toBe(false);
    expect(paintsOwnBox(withPseudo({ content: '""', position: 'absolute', backgroundColor: NONE }))).toBe(false);
  });
  it('isTransparent reads the colour syntaxes the browser returns (and not a colour that merely ends in a 0 channel)', () => {
    const fn = (name: string, args: string) => `${name}(${args})`;
    for (const c of ['transparent', fn('rgba', '0, 0, 0, 0'), fn('rgba', '12, 34, 56, 0.0'), fn('color', 'srgb 0 0 0 / 0'), '']) expect(isTransparent(c), c).toBe(true);
    for (const c of [fn('rgb', '133, 153, 0'), fn('rgb', '0, 0, 0'), fn('rgba', '0, 0, 0, 0.5'), fn('color', 'srgb 0 0 0 / 0.4'), 'ink']) expect(isTransparent(c), c).toBe(false);
  });
});

describe('untransformedBox: a decorative animation never moves a platform', () => {
  // the idle slime: a 48 x 33 sprite at (864, 747), `transform-origin: 50% 100%`, `slime-bob` squashes it to scaleY(0.909) every other second
  const rest = { x: 864, y: 747, w: 48, h: 33 };
  const origin = { x: 24, y: 33 };
  const ident = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const squash = { ...ident, d: 0.909 };
  // what getBoundingClientRect reports for each phase
  const reported = { x: 864, y: 747 + 33 - 33 * 0.909, w: 48, h: 33 * 0.909 };

  it('gives the same box in both phases of the bob', () => {
    expect(untransformedBox(rest, ident, origin)).toEqual(rest);
    const squashed = untransformedBox(reported, squash, origin);
    expect(squashed.x).toBeCloseTo(rest.x, 6);
    expect(squashed.y).toBeCloseTo(rest.y, 6);
    expect(squashed.w).toBeCloseTo(rest.w, 6);
    expect(squashed.h).toBeCloseTo(rest.h, 6);
  });
  it('undoes a translate and a scale about any origin, and a mirrored scale', () => {
    const m = { a: 1.5, b: 0, c: 0, d: 0.5, e: 10, f: -4 };
    const o = { x: 5, y: 20 };
    const base = { x: 100, y: 200, w: 40, h: 60 };
    const img = (x: number, y: number) => ({ x: o.x + m.a * (x - o.x) + m.e, y: o.y + m.d * (y - o.y) + m.f });
    const p0 = img(0, 0);
    const p1 = img(40, 60);
    const seen = { x: base.x + p0.x, y: base.y + p0.y, w: p1.x - p0.x, h: Math.abs(p1.y - p0.y) };
    expect(untransformedBox(seen, m, o)).toEqual(base);
    const flip = { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const o2 = { x: 20, y: 0 };
    expect(untransformedBox({ x: 100, y: 5, w: 40, h: 10 }, flip, o2)).toEqual({ x: 100, y: 5, w: 40, h: 10 });
  });
  it('a rotation or skew cannot be undone from a bounding box: the reported box is returned', () => {
    expect(untransformedBox(reported, { a: 0.7, b: 0.7, c: -0.7, d: 0.7, e: 0, f: 0 }, origin)).toBe(reported);
  });
});
