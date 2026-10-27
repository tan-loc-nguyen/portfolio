import { describe, expect, it } from 'vitest';
import { DROP_TOLERANCE_PX, JUMP_HEIGHT_PX, SLIME, type Rect } from './physics';
import { canClimbBack, findUnclimbable } from './platforms';
import { COLLECTIBLE, PLACEMENT_SETS } from './placementSets';
import { buildWorld, type World } from './world';
import { LAYOUTS, type LayoutFixture } from './layoutFixtures';
import { collect, startRun } from './run';
import { collectibleReachable, reachablePlatforms } from './simulate';
import { ensureClimbable, MAX_STONES, STONE_CLEARANCE_PX, STONE_W, collectibleTouchable } from './safetyNet';

/** The page with its vertical spacing stretched by `factor` (heights and widths unchanged): longer gaps between text lines, as with other fonts or copy. */
function stretch(l: LayoutFixture, factor: number): LayoutFixture {
  const sy = <T extends { y: number }>(r: T): T => ({ ...r, y: Math.round(r.y * factor) });
  return {
    ...l,
    pageHeight: Math.round(l.pageHeight * factor),
    anchors: Object.fromEntries(Object.entries(l.anchors).map(([k, v]) => [k, sy(v)])),
    elements: l.elements.map(sy),
  };
}

/** D29: a corpus without skills and projects: those sections' elements are gone and everything below moves up. */
function withoutSections(l: LayoutFixture): LayoutFixture {
  const from = l.anchors['skills']!.y;
  const to = l.anchors['contact']!.y;
  const cut = to - from;
  const up = <T extends { y: number }>(r: T): T => (r.y >= to ? { ...r, y: r.y - cut } : r);
  const anchors = Object.fromEntries(Object.entries(l.anchors).filter(([k]) => k !== 'skills' && k !== 'projects').map(([k, v]) => [k, up(v)]));
  return { ...l, pageHeight: l.pageHeight - cut, anchors, elements: l.elements.filter((e) => e.y < from || e.y >= to).map(up) };
}

/**
 * Indices of platforms that the real-physics graph (walk / jump / drop from 4 sample x per platform) cannot reach. A stone is allowed
 * to be reachable only from ABOVE: when a full-height jump from the offender would overshoot a wide platform just above the stone,
 * that platform catches the descent (one-way rule), and the stone is then a drop-down target (hold down over it; the graph samples
 * only 4 x per platform, which can miss a 140 px stone). Original platforms and collectibles never get this allowance.
 */
function unreachable(all: Rect[], added: Rect[], reach: Set<number>): Rect[] {
  return all.filter((p, i) => {
    if (reach.has(i)) return false;
    if (!added.includes(p)) return true;
    return !all.some((q, j) => reach.has(j) && q.y < p.y && p.y - q.y <= 1.3 * JUMP_HEIGHT_PX && Math.min(q.x + q.w, p.x + p.w) - Math.max(q.x, p.x) >= 6);
  });
}

const floorOf = (w: Pick<World, 'bounds'>): Rect => ({ x: w.bounds.minX, y: w.bounds.floorY, w: w.bounds.maxX - w.bounds.minX, h: 10 });
const run = (w: World, jump?: number) => ensureClimbable({ platforms: w.platforms, collectibles: w.collectibles, floorY: w.bounds.floorY, bounds: w.bounds }, jump);

const cases = PLACEMENT_SETS.flatMap((s) => LAYOUTS.map((l) => ({ set: s, l, label: `set ${s.id} @ ${l.name}` })));

describe('ensureClimbable: leaves a good world alone', () => {
  it.each(cases)('$label at factor 1.0: nothing added, nothing dropped, same objects', ({ set, l, label }) => {
    const w = buildWorld(set, l.layout);
    const r = run(w);
    expect(r.added, label).toEqual([]);
    expect(r.droppedCollectibles, label).toBe(0);
    expect(r.platforms, label).toEqual(w.platforms);
    expect(r.collectibles, label).toEqual(w.collectibles);
  });
  it('does not mutate its input', () => {
    const w = buildWorld(PLACEMENT_SETS[0]!, stretch(LAYOUTS[1]!.layout, 1.6));
    const before = structuredClone({ p: w.platforms, c: w.collectibles });
    run(w);
    expect({ p: w.platforms, c: w.collectibles }).toEqual(before);
  });
});

describe.each([1.15, 1.3, 1.6])('ensureClimbable on layouts stretched by %s', (factor) => {
  it.each(cases)('$label: climbable afterwards, and (real physics, from the castle ground) every platform and collectible is reachable', ({ set, l, label }) => {
    const w = buildWorld(set, stretch(l.layout, factor));
    const r = run(w);
    const all = [...r.platforms, floorOf(w)];
    expect(findUnclimbable(all, JUMP_HEIGHT_PX), `${label} x${factor}`).toEqual([]);
    expect(canClimbBack(all)).toBe(true);
    const start = { ...w.start, x: w.bounds.minX + 100, y: w.bounds.floorY - SLIME.h };
    const reach = reachablePlatforms(all, w.bounds, start);
    const missing = unreachable(all, r.added, reach);
    expect(missing, `${label} x${factor}: unreachable ${JSON.stringify(missing.slice(0, 3))}`).toEqual([]);
    for (const c of r.collectibles) expect(collectibleReachable(c, all, reach), `${label} x${factor}: ${JSON.stringify(c)}`).toBe(true);
    expect(r.collectibles.length + r.droppedCollectibles).toBe(w.collectibles.length);
    expect(r.platforms.length).toBe(w.platforms.length + r.added.length);
  });
});

describe('ensureClimbable: where the stones go', () => {
  const stretched = cases.map((c) => ({ ...c, w: buildWorld(c.set, stretch(c.l.layout, 1.6)) }));
  it('stretching really breaks the rule for some cases (the test has teeth) and the net adds stones there', () => {
    const broken = stretched.filter(({ w }) => !canClimbBack([...w.platforms, floorOf(w)]));
    expect(broken.length).toBeGreaterThan(5);
    for (const { w } of broken) expect(run(w).added.length).toBeGreaterThan(0);
  });
  it.each(stretched)('$label x1.6: every stone is inside the column, above the floor, EXTRA-thick, STONE_W wide (or the column), and clear of other platforms', ({ w, label }) => {
    const r = run(w);
    const others = (s: Rect) => r.platforms.filter((p) => p !== s);
    for (const s of r.added) {
      expect(s.x, label).toBeGreaterThanOrEqual(w.bounds.minX);
      expect(s.x + s.w, label).toBeLessThanOrEqual(w.bounds.maxX);
      expect(s.y, label).toBeLessThan(w.bounds.floorY);
      expect(s.w, label).toBe(Math.min(STONE_W, w.bounds.maxX - w.bounds.minX));
      expect(s.h, label).toBe(10);
      for (const p of others(s)) {
        const overlapX = Math.min(s.x + s.w, p.x + p.w) - Math.max(s.x, p.x);
        // The one-way rules: a platform whose top is within the drop tolerance of another's (and overlapping it) would be skipped
        // while dropping, or confuse landing. Stones keep STONE_CLEARANCE_PX of vertical clearance from overlapping platforms.
        if (overlapX > 0) expect(Math.abs(p.y - s.y), `${label}: stone ${JSON.stringify(s)} vs ${JSON.stringify(p)}`).toBeGreaterThanOrEqual(STONE_CLEARANCE_PX);
      }
    }
    expect(STONE_CLEARANCE_PX).toBeGreaterThan(DROP_TOLERANCE_PX);
  });
  it('is deterministic: the same input gives the same output', () => {
    for (const { w } of stretched.slice(0, 10)) expect(run(w)).toEqual(run(w));
  });
  it('the number of stones stays bounded (never more than MAX_STONES), even for a hopeless layout', () => {
    const bounds = { minX: 0, maxX: 700, floorY: 100000 };
    const tall: Rect[] = Array.from({ length: 40 }, (_, i) => ({ x: 10, y: i * 2500, w: 100, h: 20 }));
    const r = ensureClimbable({ platforms: tall, collectibles: [], floorY: bounds.floorY, bounds });
    expect(r.added.length).toBeLessThanOrEqual(MAX_STONES);
  });
  it('a stone is placed above the offender: about 0.6 jump heights, within the climb rule', () => {
    const bounds = { minX: 0, maxX: 700, floorY: 2000 };
    // A lone platform far under the topmost one: the stone chain climbs from it.
    const r = ensureClimbable({ platforms: [{ x: 300, y: 1000, w: 100, h: 20 }, { x: 300, y: 100, w: 100, h: 20 }], collectibles: [], floorY: 2000, bounds });
    const first = r.added.find((s) => s.y < 1000 && s.y > 1000 - JUMP_HEIGHT_PX)!;
    expect(first).toBeDefined();
    expect(1000 - first.y).toBeGreaterThanOrEqual(0.5 * JUMP_HEIGHT_PX);
    expect(1000 - first.y).toBeLessThanOrEqual(0.8 * JUMP_HEIGHT_PX);
    expect(first.x + first.w).toBeGreaterThan(300);
    expect(first.x).toBeLessThan(400);
  });
  it('keeps a stone STONE_CLEARANCE_PX clear of the top of a platform it overlaps (tries another rise)', () => {
    // jump height 50: the climb limit is 40 px. q is 41 px above p (too far to count), and exactly where the default stone (0.6 x 50 = 30 px up) would sit within 11 px of its top.
    const bounds = { minX: 0, maxX: 700, floorY: 1100 };
    const p: Rect = { x: 300, y: 1000, w: 100, h: 20 };
    const q: Rect = { x: 300, y: 959, w: 100, h: 20 };
    const r = ensureClimbable({ platforms: [p, q], collectibles: [], floorY: 1100, bounds }, 50);
    const stones = r.added.filter((s) => s.y > q.y && s.y < p.y);
    expect(stones.length).toBeGreaterThan(0);
    for (const s of stones) expect(Math.abs(s.y - q.y)).toBeGreaterThanOrEqual(STONE_CLEARANCE_PX);
  });
  it('clamps stones into a narrow column', () => {
    const bounds = { minX: 50, maxX: 150, floorY: 2000 };
    const r = ensureClimbable({ platforms: [{ x: 60, y: 1000, w: 80, h: 20 }, { x: 60, y: 100, w: 80, h: 20 }], collectibles: [], floorY: 2000, bounds });
    for (const s of r.added) {
      expect(s.x).toBeGreaterThanOrEqual(50);
      expect(s.x + s.w).toBeLessThanOrEqual(150);
    }
  });
});

describe('ensureClimbable: collectibles', () => {
  it('drops a collectible that cannot be touched from any platform (nothing under it) and reports the count', () => {
    const bounds = { minX: 0, maxX: 700, floorY: 1000 };
    const platforms: Rect[] = [{ x: 100, y: 500, w: 200, h: 10 }];
    const ok: Rect = { x: 150, y: 500 - COLLECTIBLE.h - 6, w: COLLECTIBLE.w, h: COLLECTIBLE.h };
    const floating: Rect = { x: 150, y: 500 - 400, w: COLLECTIBLE.w, h: COLLECTIBLE.h };
    const offside: Rect = { x: 500, y: 500 - 30, w: COLLECTIBLE.w, h: COLLECTIBLE.h };
    const r = ensureClimbable({ platforms, collectibles: [ok, floating, offside], floorY: 1000, bounds });
    expect(r.collectibles).toEqual([ok]);
    expect(r.droppedCollectibles).toBe(2);
  });
  it('collectibleTouchable: overlaps the x-range and floats at most 0.8 jump heights above the top (not below it)', () => {
    const p: Rect = { x: 100, y: 500, w: 100, h: 10 };
    const at = (x: number, bottom: number): Rect => ({ x, y: bottom - COLLECTIBLE.h, w: COLLECTIBLE.w, h: COLLECTIBLE.h });
    expect(collectibleTouchable(at(120, 494), p)).toBe(true);
    expect(collectibleTouchable(at(120, 500 - 0.8 * JUMP_HEIGHT_PX), p)).toBe(true);
    expect(collectibleTouchable(at(120, 500 - 0.8 * JUMP_HEIGHT_PX - 1), p)).toBe(false);
    expect(collectibleTouchable(at(300, 494), p)).toBe(false);
    expect(collectibleTouchable(at(120, 500 + COLLECTIBLE.h + 5), p)).toBe(false);
  });
  it('missing sections (D29: no skills, no projects) stay climbable with fewer collectibles', () => {
    for (const { set, l, label } of cases) {
      for (const factor of [1, 1.3]) {
        const w = buildWorld(set, stretch(withoutSections(l.layout), factor));
        expect(w.collectibles.length, label).toBeLessThan(5);
        const r = run(w);
        const all = [...r.platforms, floorOf(w)];
        expect(canClimbBack(all), `${label} x${factor}`).toBe(true);
        const start = { ...w.start, x: w.bounds.minX + 100, y: w.bounds.floorY - SLIME.h };
        const reach = reachablePlatforms(all, w.bounds, start);
        expect(unreachable(all, r.added, reach), `${label} x${factor}: unreachable`).toEqual([]);
        for (const c of r.collectibles) expect(collectibleReachable(c, all, reach), label).toBe(true);
        expect(r.collectibles.length).toBeLessThan(5);
      }
    }
  });
});

describe('ensureClimbable: climbable flag and stable collectible ids', () => {
  it('reports climbable: true when the rule holds at the end (untouched and repaired worlds alike)', () => {
    const fine = buildWorld(PLACEMENT_SETS[0]!, LAYOUTS[1]!.layout);
    expect(run(fine).climbable).toBe(true);
    const stretched = buildWorld(PLACEMENT_SETS[0]!, stretch(LAYOUTS[1]!.layout, 1.6));
    const r = run(stretched);
    expect(r.added.length).toBeGreaterThan(0);
    expect(r.climbable).toBe(true);
  });
  it('reports climbable: false when the stone cap is hit (an artificially tiny cap), with at most that many stones', () => {
    const w = buildWorld(PLACEMENT_SETS[0]!, stretch(LAYOUTS[1]!.layout, 1.6));
    const full = run(w);
    expect(full.added.length).toBeGreaterThan(2);
    const capped = ensureClimbable({ platforms: w.platforms, collectibles: w.collectibles, bounds: w.bounds }, JUMP_HEIGHT_PX, 2);
    expect(capped.added).toHaveLength(2);
    expect(capped.climbable).toBe(false);
    expect(findUnclimbable([...capped.platforms, floorOf(w)], JUMP_HEIGHT_PX).length).toBeGreaterThan(0);
    const bounds = { minX: 0, maxX: 700, floorY: 100000 };
    const tall: Rect[] = Array.from({ length: 40 }, (_, i) => ({ x: 10, y: i * 2500, w: 100, h: 20 }));
    const hopeless = ensureClimbable({ platforms: tall, collectibles: [], floorY: bounds.floorY, bounds });
    expect(hopeless.added).toHaveLength(MAX_STONES);
    expect(hopeless.climbable).toBe(false);
  });
  it('keeps ids: collectibles come back as the SAME objects, dropped ones are removed by id', () => {
    const bounds = { minX: 0, maxX: 700, floorY: 1000 };
    const platforms: Rect[] = [{ x: 100, y: 500, w: 200, h: 10 }];
    const mk = (id: string, x: number, y: number) => ({ id, x, y, w: COLLECTIBLE.w, h: COLLECTIBLE.h });
    const a = mk('A:0', 150, 500 - COLLECTIBLE.h - 6);
    const b = mk('A:1', 150, 100); // floating
    const c = mk('A:2', 200, 500 - COLLECTIBLE.h - 6);
    const r = ensureClimbable({ platforms, collectibles: [a, b, c], floorY: 1000, bounds });
    expect(r.collectibles.map((x) => x.id)).toEqual(['A:0', 'A:2']);
    expect(r.collectibles[0]).toBe(a);
    expect(r.droppedCollectibles).toBe(1);
  });
  it('a re-resolve with a different layout (stretch 1.0 -> 1.15 -> 1.6, or sections missing) keeps every id on the same fact', () => {
    for (const { set, l, label } of cases) {
      const resolve = (layout: LayoutFixture) => {
        const w = buildWorld(set, layout);
        return ensureClimbable({ platforms: w.platforms, collectibles: w.collectibles, floorY: w.bounds.floorY, bounds: w.bounds });
      };
      const first = resolve(l.layout);
      let state = startRun(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], () => 0.37, 0, first.collectibles.map((c) => c.id));
      const dealt = { ...state.facts };
      for (const layout of [stretch(l.layout, 1.15), stretch(l.layout, 1.6), withoutSections(l.layout), l.layout]) {
        for (const c of resolve(layout).collectibles) {
          expect(c.id, label).toMatch(new RegExp(`^${set.id}:\\d$`));
          const got = collect(state, c.id);
          if (got.fact !== '') {
            expect(got.fact, `${label} ${c.id}`).toBe(dealt[c.id]);
            state = got.state;
          }
        }
        expect(state.facts, label).toEqual(dealt);
      }
    }
  });
});

describe('ensureClimbable: jumpHeight parameter', () => {
  it('a smaller jump height demands more stones (the rule scales with it)', () => {
    const w = buildWorld(PLACEMENT_SETS[0]!, LAYOUTS[1]!.layout);
    expect(run(w, JUMP_HEIGHT_PX * 0.6).added.length).toBeGreaterThan(0);
    const r = run(w, JUMP_HEIGHT_PX * 0.6);
    expect(findUnclimbable([...r.platforms, floorOf(w)], JUMP_HEIGHT_PX * 0.6)).toEqual([]);
  });
});
