import { describe, expect, it } from 'vitest';
import type { Rect } from './physics';
import {
  COLLECTIBLE,
  nextSetIndex,
  PLACEMENT_SETS,
  resolveSet,
  SET_COUNT,
  SET_STORAGE_KEY,
  STABLE_ANCHORS,
  type PlacementSet,
} from './placementSets';
import { LAYOUTS } from './layoutFixtures';

const REGEN = 'Regenerate with `pnpm -F @portfolio/web game:measure` (see apps/web/scripts/game-measure.ts).';

describe('layout fixtures (generated from the real prerendered page)', () => {
  it.each(LAYOUTS)('$name has every stable anchor, ordered top to bottom, and a plausible content column', ({ layout, width, panel }) => {
    expect(layout.viewport.w, REGEN).toBe(width);
    expect(layout.panelOpen, REGEN).toBe(panel);
    for (const id of STABLE_ANCHORS) expect(layout.anchors[id], `anchor "${id}" missing. ${REGEN}`).toBeDefined();
    const ys = STABLE_ANCHORS.map((id) => layout.anchors[id]!.y);
    expect([...ys].sort((a, b) => a - b), `anchors out of order. ${REGEN}`).toEqual(ys);
    expect(layout.content.w, REGEN).toBeGreaterThan(300);
    expect(layout.content.w, REGEN).toBeLessThanOrEqual(832);
    expect(layout.elements.length, REGEN).toBeGreaterThan(40);
    expect(layout.anchors['start'], `the idle slime button (the start) is missing. ${REGEN}`).toBeDefined();
    expect(layout.elements.filter((e) => e.label === 'divider').length, `one divider per section. ${REGEN}`).toBeGreaterThanOrEqual(4);
    expect(layout.elements.some((e) => e.label === 'experience'), `the experience heading is a platform. ${REGEN}`).toBe(true);
    expect(layout.elements.every((e) => e.w >= 4 && e.h >= 1), `no slivers. ${REGEN}`).toBe(true);
    if (panel) {
      expect(layout.panelLeft, REGEN).not.toBeNull();
      expect(layout.content.x + layout.content.w, 'the column must end at the panel').toBeLessThanOrEqual(layout.panelLeft!);
    } else {
      expect(layout.panelLeft).toBeNull();
    }
  });
});

describe('PLACEMENT_SETS: static design rules', () => {
  it('there are five sets, ids A to E in order', () => {
    expect(PLACEMENT_SETS.map((s) => s.id)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(SET_COUNT).toBe(PLACEMENT_SETS.length);
  });
  it('anchors are only the stable section ids (the real corpus has other per-item anchors)', () => {
    for (const s of PLACEMENT_SETS) {
      for (const p of [...s.platforms, ...s.collectibles]) expect(STABLE_ANCHORS as readonly string[], `${s.id}: ${p.anchor}`).toContain(p.anchor);
    }
  });
  it.each(PLACEMENT_SETS)('$id: exactly 5 collectibles; stones 120-220 px wide; every dxPct in [0, 100]', (s) => {
    expect(s.collectibles).toHaveLength(5);
    for (const p of s.platforms) {
      expect(p.w).toBeGreaterThanOrEqual(120);
      expect(p.w).toBeLessThanOrEqual(220);
      expect(p.dxPct).toBeGreaterThanOrEqual(0);
      expect(p.dxPct).toBeLessThanOrEqual(100);
    }
    for (const c of s.collectibles) {
      expect(c.dxPct).toBeGreaterThanOrEqual(0);
      expect(c.dxPct).toBeLessThanOrEqual(100);
    }
  });
  it('the five sets differ from each other (different rhythm)', () => {
    const shapes = new Set(PLACEMENT_SETS.map((s) => JSON.stringify(s.platforms)));
    expect(shapes.size).toBe(5);
  });
});

describe('resolveSet', () => {
  const anchors: Record<string, Rect> = { ask: { x: 0, y: 1000, w: 800, h: 200 }, experience: { x: 0, y: 1500, w: 800, h: 500 } };
  const set: PlacementSet = {
    id: 'A',
    platforms: [
      { anchor: 'ask', dxPct: 10, dy: -50, w: 150 },
      { anchor: 'experience', dxPct: 95, dy: 20, w: 200 },
      { anchor: 'skills', dxPct: 10, dy: 0, w: 150 }, // not on this page
    ],
    collectibles: [
      { anchor: 'ask', dxPct: 12, dy: -80 },
      { anchor: 'skills', dxPct: 12, dy: -80 },
    ],
  };
  it('places relative to the anchor top and the column, clamps inside the column, skips missing anchors', () => {
    const out = resolveSet(set, anchors, { x: 100, w: 600 });
    expect(out.platforms).toHaveLength(2);
    expect(out.platforms[0]).toMatchObject({ x: 160, y: 950, w: 150 });
    expect(out.platforms[1]!.x + out.platforms[1]!.w).toBe(700); // 95 % would stick out: clamped to the column's right edge
    expect(out.platforms[1]!.y).toBe(1520);
    expect(out.collectibles).toEqual([{ id: 'A:0', x: 172, y: 920, w: COLLECTIBLE.w, h: COLLECTIBLE.h }]);
  });
  it('collectible ids are STABLE: `${set.id}:${index within the set}`, kept when an earlier one is skipped for a missing anchor', () => {
    const skippedFirst: PlacementSet = { ...set, collectibles: [set.collectibles[1]!, set.collectibles[0]!] };
    expect(resolveSet(skippedFirst, anchors, { x: 100, w: 600 }).collectibles.map((c) => c.id)).toEqual(['A:1']);
    for (const s of PLACEMENT_SETS) {
      const ids = resolveSet(s, LAYOUTS[1]!.layout.anchors, LAYOUTS[1]!.layout.content).collectibles.map((c) => c.id);
      expect(ids, s.id).toEqual(s.collectibles.map((_, n) => `${s.id}:${n}`));
    }
    const all = PLACEMENT_SETS.flatMap((s) => s.collectibles.map((_, n) => `${s.id}:${n}`));
    expect(new Set(all).size).toBe(all.length);
  });
  it('a column narrower than the stone shrinks the stone to the column', () => {
    const out = resolveSet(set, anchors, { x: 50, w: 100 });
    expect(out.platforms[0]).toMatchObject({ x: 50, w: 100 });
  });
  it.each(PLACEMENT_SETS)('$id: platforms stay inside the content column at any width and never overlap each other', (s) => {
    for (const w of [320, 480, 544, 704, 832, 1000]) {
      const content = { x: 40, w };
      const anchorsAt: Record<string, Rect> = Object.fromEntries(STABLE_ANCHORS.map((id, i) => [id, { x: 40, y: 200 + i * 450, w, h: 400 }]));
      const { platforms, collectibles } = resolveSet(s, anchorsAt, content);
      expect(platforms).toHaveLength(s.platforms.length);
      for (const p of platforms) {
        expect(p.x, `${s.id} @${w}`).toBeGreaterThanOrEqual(content.x);
        expect(p.x + p.w, `${s.id} @${w}`).toBeLessThanOrEqual(content.x + content.w);
      }
      for (const c of collectibles) {
        expect(c.x).toBeGreaterThanOrEqual(content.x);
        expect(c.x + c.w).toBeLessThanOrEqual(content.x + content.w);
      }
    }
    for (const { name, layout } of LAYOUTS) {
      const { platforms } = resolveSet(s, layout.anchors, layout.content);
      platforms.forEach((a, i) => {
        platforms.slice(i + 1).forEach((b) => {
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, `${s.id} @${name}: ${JSON.stringify(a)} overlaps ${JSON.stringify(b)}`).toBe(false);
        });
      });
    }
  });
});

// D33: the sets are deferred (unused by the run). The old "every set at every layout" design tests asserted the stones against the
// tag-list platform model (text blocks 60-100 px wide, the invisible start ledge); they no longer describe anything the game does.
// When the stones are designed again (content final), start from `pnpm -F @portfolio/web game:report`.

describe('nextSetIndex', () => {
  const fake = (initial: string | null = null) => {
    const data = new Map<string, string>();
    if (initial !== null) data.set(SET_STORAGE_KEY, initial);
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
  };

  it('cycles 0 -> 4 -> 0 across runs and persists the next index', () => {
    const s = fake();
    const seq = Array.from({ length: 11 }, () => nextSetIndex(s));
    expect(seq).toEqual([0, 1, 2, 3, 4, 0, 1, 2, 3, 4, 0]);
    expect(s.data.get(SET_STORAGE_KEY)).toBe('1');
  });
  it('continues from what an earlier page load stored', () => {
    expect(nextSetIndex(fake('3'))).toBe(3);
    const s = fake('4');
    expect([nextSetIndex(s), nextSetIndex(s)]).toEqual([4, 0]);
  });
  it.each(['7', 'abc', '-1', '', '2.5', '1e1', '5', '  3', 'NaN', '99999999999999999999'])('garbage %j in storage is safe: a valid index comes back', (raw) => {
    const s = fake(raw);
    const i = nextSetIndex(s);
    expect(Number.isInteger(i) && i >= 0 && i < SET_COUNT, `${raw} -> ${i}`).toBe(true);
    expect(i).toBe(0);
    expect(s.data.get(SET_STORAGE_KEY)).toBe('1');
  });
  it('survives a storage that throws on read and/or write, and still cycles within the session', () => {
    const throwing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const seq = Array.from({ length: 7 }, () => nextSetIndex(throwing));
    for (const i of seq) expect(i >= 0 && i < SET_COUNT).toBe(true);
    seq.slice(1).forEach((i, k) => expect(i).toBe((seq[k]! + 1) % SET_COUNT));
    const writeOnly = { getItem: () => null, setItem: () => { throw new Error('full'); } };
    expect(() => nextSetIndex(writeOnly)).not.toThrow();
  });
  it('a storage that reads fine but throws on write still cycles within the session (in-memory counter), never repeating a set', () => {
    const data = new Map<string, string>([[SET_STORAGE_KEY, '3']]);
    const readOnly = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const seq = Array.from({ length: 11 }, () => nextSetIndex(readOnly));
    expect(seq[0]).toBe(3); // the first run honours what an earlier visit stored
    seq.slice(1).forEach((i, k) => expect(i, `run ${k + 2}`).toBe((seq[k]! + 1) % SET_COUNT));
  });
  it('survives no storage at all (null / undefined)', () => {
    const a = nextSetIndex(null);
    const b = nextSetIndex(undefined);
    expect(b).toBe((a + 1) % SET_COUNT);
  });
});
