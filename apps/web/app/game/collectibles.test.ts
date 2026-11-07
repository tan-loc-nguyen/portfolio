import { describe, expect, it } from 'vitest';
import { COLLECTIBLE, COLLECTIBLE_SECTIONS, collectibleRise, placeCollectibles, type Collectible } from './collectibles';
import { JUMP_HEIGHT_PX, SLIME, type Rect } from './physics';
import { LAYOUTS, type LayoutFixture } from './layoutFixtures';
import { collectibleReachable, collectibleJumpReachable, reachablePlatforms } from './simulate';
import { buildWorld } from './world';

// D33 / round B: one collectible per content section, placed at RUNTIME from the measured page: floating about one jump above a
// platform near the top of its section, anchored to the section id (a layout shift moves it, nothing is hand-tuned).

const SECTIONS = ['experience', 'projects', 'skills', 'contact'];

/** The page with everything from `fromY` down moved by `dy` (a layout shift above the sections: more copy, another font). */
function shift(l: LayoutFixture, fromY: number, dy: number): LayoutFixture {
  const mv = <T extends { y: number }>(r: T): T => (r.y >= fromY ? { ...r, y: r.y + dy } : r);
  return { ...l, pageHeight: l.pageHeight + dy, anchors: Object.fromEntries(Object.entries(l.anchors).map(([k, v]) => [k, mv(v)])), elements: l.elements.map(mv) };
}

/** A page without some sections: their elements are cut out and everything below moves up. */
function without(l: LayoutFixture, ids: string[]): LayoutFixture {
  let out = l;
  for (const id of ids) {
    const a = out.anchors[id]!;
    const inside = (y: number) => y >= a.y && y < a.y + a.h;
    const up = <T extends { y: number }>(r: T): T => (r.y >= a.y + a.h ? { ...r, y: r.y - a.h } : r);
    out = {
      ...out,
      pageHeight: out.pageHeight - a.h,
      anchors: Object.fromEntries(Object.entries(out.anchors).filter(([k]) => k !== id).map(([k, v]) => [k, up(v)])),
      elements: out.elements.filter((e) => !inside(e.y)).map(up),
    };
  }
  return out;
}

/** The platform a collectible floats above: one whose ink extent holds it, one jump (collectibleRise) under its bottom. */
const anchorOf = (c: Collectible, platforms: Rect[]): Rect => {
  const p = platforms.find((q) => c.x >= q.x - 1e-6 && c.x + c.w <= q.x + q.w + 1e-6 && Math.abs(q.y - (c.y + c.h) - collectibleRise()) < 1e-6);
  if (!p) throw new Error(`${c.id} floats above no platform`);
  return p;
};

describe('the section list', () => {
  it('is the four content sections', () => {
    expect([...COLLECTIBLE_SECTIONS]).toEqual(SECTIONS);
  });
});

describe.each(LAYOUTS)('$name', ({ layout }) => {
  const world = buildWorld(layout);

  it('places one collectible per section that exists, with the stable id `${sectionId}:0`, in section order', () => {
    expect(world.collectibles.map((c) => c.id)).toEqual(SECTIONS.filter((s) => layout.anchors[s]).map((s) => `${s}:0`));
    expect(world.collectibles).toHaveLength(4); // the fixture corpus has all four
  });

  it('each one sits inside its section, above a platform near the top of it, within that platform ink extent', () => {
    for (const c of world.collectibles) {
      const a = layout.anchors[c.id.split(':')[0]!]!;
      expect(c.w).toBe(COLLECTIBLE.w);
      expect(c.h).toBe(COLLECTIBLE.h);
      const p = anchorOf(c, world.platforms);
      expect(p.y, `${c.id}: the platform is in its section`).toBeGreaterThanOrEqual(a.y);
      expect(p.y, `${c.id}: the platform is in its section`).toBeLessThan(a.y + a.h);
      expect(p.y - a.y, `${c.id}: near the top of the section`).toBeLessThan(200);
    }
  });

  it('floats about one jump (0.8 of the jump height) above that platform, and stays inside the slime column', () => {
    for (const c of world.collectibles) {
      const gap = anchorOf(c, world.platforms).y - (c.y + c.h);
      expect(gap).toBeGreaterThan(0.7 * JUMP_HEIGHT_PX);
      expect(gap).toBeLessThanOrEqual(0.8 * JUMP_HEIGHT_PX + 1e-6);
      expect(c.x).toBeGreaterThanOrEqual(world.bounds.minX);
      expect(c.x + c.w).toBeLessThanOrEqual(world.bounds.maxX);
    }
  });

  it('is reachable by a normal jump: real physics from the platform top touches it', () => {
    for (const c of world.collectibles) expect(collectibleJumpReachable(c, anchorOf(c, world.platforms), world.bounds), c.id).toBe(true);
  });

  it('is reachable from the start of the run (drop and jump the page, the same physics graph the gap report uses)', () => {
    const floor: Rect = { x: world.bounds.minX, y: world.bounds.floorY, w: world.bounds.maxX - world.bounds.minX, h: 10 };
    const all = [...world.platforms, floor];
    const reach = reachablePlatforms(all, world.bounds, world.start);
    for (const c of world.collectibles) expect(collectibleReachable(c, all, reach, world.bounds), c.id).toBe(true);
  });

  it('is anchored to its section: a layout shift above it moves it by the same amount and keeps the ids', () => {
    const dy = 137;
    const from = layout.anchors['projects']!.y; // sections from projects on move down; experience stays
    const moved = buildWorld(shift(layout, from, dy));
    expect(moved.collectibles.map((c) => c.id)).toEqual(world.collectibles.map((c) => c.id));
    for (const [i, c] of world.collectibles.entries()) {
      const m = moved.collectibles[i]!;
      expect(m.y - c.y).toBe(c.id.startsWith('experience') ? 0 : dy);
      expect(m.x).toBe(c.x);
    }
  });

  it('a page without skills and projects has two collectibles (no section, none), still reachable', () => {
    const w = buildWorld(without(layout, ['skills', 'projects']));
    expect(w.collectibles.map((c) => c.id)).toEqual(['experience:0', 'contact:0']);
    for (const c of w.collectibles) expect(collectibleJumpReachable(c, anchorOf(c, w.platforms), w.bounds)).toBe(true);
  });

  it('a page with no content sections has none (N = 0)', () => {
    expect(buildWorld(without(layout, SECTIONS)).collectibles).toEqual([]);
  });
});

describe('placeCollectibles (synthetic page)', () => {
  const bounds = { minX: 100, maxX: 900, floorY: 2000 };
  const sample = (x: number, y: number, w: number, tag: string, label = tag) => ({ x, y, w, h: 20, kind: 'text' as const, tag, label });
  const anchors = { experience: { x: 100, y: 500, w: 800, h: 400 } };

  it('prefers the section heading over an earlier divider or text, and centres on its ink', () => {
    const [c] = placeCollectibles([sample(100, 500, 800, 'div', 'divider'), sample(100, 600, 300, 'p'), sample(140, 620, 200, 'h2')], anchors, bounds);
    expect(c!.id).toBe('experience:0');
    expect(c!.x).toBe(140 + (200 - COLLECTIBLE.w) / 2);
    expect(c!.y + c!.h).toBe(620 - Math.floor(0.8 * JUMP_HEIGHT_PX));
  });

  it('without a heading uses the first element that is not a divider, else the divider', () => {
    expect(placeCollectibles([sample(100, 500, 800, 'div', 'divider'), sample(120, 600, 100, 'p')], anchors, bounds)[0]!.x).toBe(120 + (100 - COLLECTIBLE.w) / 2);
    expect(placeCollectibles([sample(100, 500, 800, 'div', 'divider')], anchors, bounds)[0]!.x).toBe(100 + (800 - COLLECTIBLE.w) / 2);
  });

  it('skips platforms too narrow to hold it (inside the bounds) and elements outside the section', () => {
    const els = [sample(100, 520, 10, 'h2'), sample(100, 300, 400, 'h2'), sample(880, 540, 100, 'p'), sample(300, 700, 200, 'p')];
    const [c] = placeCollectibles(els, anchors, bounds);
    expect(c!.x).toBe(300 + (200 - COLLECTIBLE.w) / 2); // only the last one qualifies: 880..980 is clamped to 880..900 (20 px < 24)
  });

  it('clamps the ink extent into the bounds (the chat panel open)', () => {
    const [c] = placeCollectibles([sample(700, 560, 400, 'h2')], anchors, { ...bounds, maxX: 800 });
    expect(c!.x).toBe(700 + (100 - COLLECTIBLE.w) / 2);
    expect(c!.x + c!.w).toBeLessThanOrEqual(800);
  });

  it('a section without a usable platform has no collectible', () => {
    expect(placeCollectibles([], anchors, bounds)).toEqual([]);
    expect(placeCollectibles([sample(100, 520, 10, 'h2')], anchors, bounds)).toEqual([]);
  });

  it('the slime can stand under it: the jump from the platform touches it at every platform width that holds it', () => {
    for (const w of [24, 40, 120, 600]) {
      const p = sample(300, 800, w, 'h2');
      const [c] = placeCollectibles([p], { experience: { x: 100, y: 700, w: 800, h: 400 } }, bounds);
      expect(collectibleJumpReachable(c!, p, bounds), `w=${w}`).toBe(true);
    }
    expect(SLIME.w).toBe(48); // the box is wider than the gem: it overlaps it whenever it stands under it
  });
});

describe('collectibleJumpReachable (the helper has teeth)', () => {
  const bounds = { minX: 0, maxX: 1000, floorY: 5000 };
  const p: Rect = { x: 300, y: 1000, w: 200, h: 20 };
  const gem = (x: number, bottomAbove: number): Rect => ({ x, y: 1000 - bottomAbove - COLLECTIBLE.h, w: COLLECTIBLE.w, h: COLLECTIBLE.h });
  it('reaches a gem one jump up, not one a jump and a half up, nor one off to the side', () => {
    expect(collectibleJumpReachable(gem(390, collectibleRise()), p, bounds)).toBe(true);
    expect(collectibleJumpReachable(gem(390, Math.round(1.5 * JUMP_HEIGHT_PX)), p, bounds)).toBe(false);
    expect(collectibleJumpReachable(gem(800, collectibleRise()), p, bounds)).toBe(false);
  });
});
