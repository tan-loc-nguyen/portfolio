import { describe, expect, it } from 'vitest';
import { advance, IDLE_INPUT, JUMP_HEIGHT_PX, MIN_STAND_OVERLAP_PX, SLIME, STEP_MS, type Body, type Bounds, type Rect } from './physics';
import {
  canClimbBack,
  castleRect,
  CASTLE,
  contentBounds,
  filterPlatforms,
  findUnclimbable,
  gameBounds,
  measurePlatforms,
  pageRect,
  PLATFORM_SELECTOR,
  reachesCastle,
  resnap,
  startBody,
  startLedge,
} from './platforms';
import { LAYOUTS } from './layoutFixtures';

const r = (x: number, y: number, w: number, h = 20): Rect => ({ x, y, w, h });
const m = (x: number, y: number, w: number, h: number, excluded = false) => ({ x, y, w, h, excluded });

describe('PLATFORM_SELECTOR', () => {
  it('is the plan selector verbatim', () => {
    expect(PLATFORM_SELECTOR).toBe('h1,h2,h3,[data-platform],p,li');
  });
});

describe('filterPlatforms', () => {
  it('drops a 40 px wide rect, a 150 px tall rect and anything excluded; keeps 60 px wide and 100 px tall', () => {
    const kept = filterPlatforms([m(0, 0, 40, 20), m(0, 50, 300, 150), m(0, 100, 300, 20, true), m(0, 150, 60, 20), m(0, 200, 300, 100), m(0, 300, 59.9, 20)]);
    expect(kept).toEqual([r(0, 150, 60), r(0, 200, 300, 100)]);
  });
  it('returns plain rects (no excluded flag)', () => {
    expect(Object.keys(filterPlatforms([m(1, 2, 100, 20)])[0]!).sort()).toEqual(['h', 'w', 'x', 'y']);
  });
});

describe('measurePlatforms / pageRect (the pure half of measuring)', () => {
  it('adds the scroll offsets to viewport boxes, then filters', () => {
    const rects = measurePlatforms(
      [
        { rect: { left: 10, top: 20, width: 200, height: 30 }, excluded: false },
        { rect: { left: 10, top: 80, width: 200, height: 30 }, excluded: true },
        { rect: { left: 10, top: 90, width: 30, height: 30 }, excluded: false },
      ],
      { x: 5, y: 1000 },
    );
    expect(rects).toEqual([{ x: 15, y: 1020, w: 200, h: 30 }]);
    expect(pageRect({ left: 1, top: 2, width: 3, height: 4 }, { x: 10, y: 20 })).toEqual({ x: 11, y: 22, w: 3, h: 4 });
  });
});

describe('contentBounds / gameBounds / castle / start', () => {
  it('is the content column, cut at the chat panel edge when it is open', () => {
    expect(contentBounds({ x: 96, w: 832 }, null)).toEqual({ minX: 96, maxX: 928 });
    expect(contentBounds({ x: 96, w: 832 }, 700)).toEqual({ minX: 96, maxX: 700 });
    expect(contentBounds({ x: 96, w: 832 }, 2000)).toEqual({ minX: 96, maxX: 928 }); // a panel beyond the column changes nothing
    expect(contentBounds({ x: 96, w: 832 }, 10)).toEqual({ minX: 96, maxX: 96 }); // never an inverted range
  });
  it('gameBounds uses the footer top as the castle ground', () => {
    expect(gameBounds({ x: 96, w: 832 }, null, r(96, 2776, 832, 104))).toEqual({ minX: 96, maxX: 928, floorY: 2776 });
  });
  it.each(LAYOUTS)('castle stands on the ground line inside the column and is reachable on foot ($name)', ({ layout }) => {
    const bounds = gameBounds(layout.content, layout.panelLeft, layout.anchors['footer']!);
    const castle = castleRect(layout.anchors['footer']!);
    expect(castle.y + castle.h).toBe(bounds.floorY);
    expect(castle.w).toBe(CASTLE.w);
    expect(castle.x).toBeGreaterThanOrEqual(bounds.minX);
    expect(castle.x + castle.w).toBeLessThanOrEqual(bounds.maxX);
    // a slime on the floor at the castle's left edge walks in
    const body: Body = { x: castle.x - SLIME.w / 2 + 1, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0 };
    expect(reachesCastle({ ...body, x: castle.x - SLIME.w }, castle)).toBe(false);
    expect(reachesCastle(body, castle)).toBe(true);
  });
  it('reachesCastle needs the slime centre inside the castle and the box on the castle height', () => {
    const castle = r(500, 700, 96, 72);
    const at = (x: number, y: number): Body => ({ x, y, vx: 0, vy: 0, onGround: false, dropping: 0 });
    expect(reachesCastle(at(520, 700), castle)).toBe(true);
    expect(reachesCastle(at(520, 600), castle)).toBe(false); // above the roof
    expect(reachesCastle(at(400, 700), castle)).toBe(false); // beside it
  });
  it.each(LAYOUTS)('the run starts standing on the ground line of the ask section ($name)', ({ layout }) => {
    const ask = layout.anchors['ask']!;
    const body = startBody(ask);
    const ledge = startLedge(ask);
    expect(ledge.y).toBe(ask.y + ask.h);
    expect(body.y + SLIME.h).toBe(ledge.y);
    expect(body.onGround).toBe(true);
    expect(body.x).toBeGreaterThanOrEqual(ask.x);
    expect(body.x + SLIME.w).toBeLessThanOrEqual(ask.x + ask.w);
    // it really stays put under physics
    const bounds = gameBounds(layout.content, layout.panelLeft, layout.anchors['footer']!);
    let b = body;
    let acc = 0;
    for (let i = 0; i < 60; i++) ({ body: b, acc } = advance(b, IDLE_INPUT, [ledge], bounds, STEP_MS, acc));
    expect(b.y).toBe(body.y);
    expect(b.onGround).toBe(true);
  });
});

describe('canClimbBack', () => {
  const J = JUMP_HEIGHT_PX;
  it('is true for a staircase with rises under 0.8 jump heights (the top is exempt)', () => {
    expect(canClimbBack([r(0, 0, 100), r(0, 100, 100), r(0, 200, 100), r(0, 300, 100)], J)).toBe(true);
  });
  it('is false when one platform has nothing within 0.8 * jumpHeight above it', () => {
    const rise = 0.8 * J + 1;
    expect(canClimbBack([r(0, 0, 100), r(0, rise, 100)], J)).toBe(false);
    expect(canClimbBack([r(0, 0, 100), r(0, 0.8 * J, 100)], J)).toBe(true); // exactly 0.8 is fine
    expect(findUnclimbable([r(0, 0, 100), r(0, rise, 100)], J)).toEqual([r(0, rise, 100)]);
  });
  it('needs the platform above to be near horizontally (overlapping or within 80 px)', () => {
    expect(canClimbBack([r(0, 0, 100), r(150, 100, 100)], J)).toBe(true); // 50 px gap
    expect(canClimbBack([r(0, 0, 100), r(180, 100, 100)], J)).toBe(true); // exactly 80 px
    expect(canClimbBack([r(0, 0, 100), r(181, 100, 100)], J)).toBe(false);
    expect(canClimbBack([r(0, 0, 100), r(40, 100, 100)], J)).toBe(true); // overlapping
  });
  it('a platform at the same height does not count as above, and the highest ones are exempt', () => {
    expect(canClimbBack([r(0, 50, 100), r(120, 50, 100)], J)).toBe(true); // both are "the top"
    expect(canClimbBack([r(0, 0, 100), r(0, 100, 100), r(150, 100, 100), r(0, 300, 100)], J)).toBe(false); // 300 has nothing within 120 above
  });
  it('any one platform without a way up fails the whole list; empty and single lists pass', () => {
    expect(canClimbBack([], J)).toBe(true);
    expect(canClimbBack([r(0, 0, 100)], J)).toBe(true);
    expect(canClimbBack([r(0, 0, 100), r(0, 90, 100), r(500, 120, 100)], J)).toBe(false);
  });
  it('defaults the jump height to the physics constant', () => {
    expect(canClimbBack([r(0, 0, 100), r(0, 0.8 * JUMP_HEIGHT_PX + 1, 100)])).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('resnap', () => {
  const bounds: Bounds = { minX: 100, maxX: 900, floorY: 1000 };
  const body = (x: number, feet: number, over: Partial<Body> = {}): Body => ({ x, y: feet - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0, ...over });
  const feetOf = (b: Body) => b.y + SLIME.h;

  /** After resnap the body must be stable under real physics: idle for half a second changes nothing. */
  const stable = (b: Body, platforms: Rect[]) => {
    let c = b;
    let acc = 0;
    for (let i = 0; i < 30; i++) ({ body: c, acc } = advance(c, IDLE_INPUT, platforms, bounds, STEP_MS, acc));
    return c.y === b.y && c.onGround;
  };

  it('platforms moved DOWN (text reflowed): the standing body is put on the platform at its new place', () => {
    const platforms = [r(200, 540, 300)];
    const out = resnap(body(250, 500), platforms, bounds);
    expect(feetOf(out)).toBe(540);
    expect(out.onGround).toBe(true);
    expect(out.vy).toBe(0);
    expect(stable(out, platforms)).toBe(true);
  });

  it('platforms moved UP past the feet: the body drops to the nearest platform below, not into the one above', () => {
    const platforms = [r(200, 460, 300), r(200, 600, 300), r(200, 800, 300)];
    const out = resnap(body(250, 500), platforms, bounds);
    expect(feetOf(out)).toBe(600);
    expect(stable(out, platforms)).toBe(true);
  });

  it('embedded by a few px (up to 8): stays on that platform; deeper than that it goes to the next one below', () => {
    const platforms = [r(200, 495, 300), r(200, 560, 300)];
    expect(feetOf(resnap(body(250, 500), platforms, bounds))).toBe(495);
    expect(feetOf(resnap(body(250, 520), platforms, bounds))).toBe(560);
  });

  it('platforms moved LEFT (no horizontal overlap any more): lands on one that is still below it, else the floor', () => {
    const platforms = [r(100, 540, 120), r(300, 700, 300)];
    expect(feetOf(resnap(body(500, 500), platforms, bounds))).toBe(700); // the 540 one moved away
    expect(feetOf(resnap(body(500, 500), [r(100, 540, 120)], bounds))).toBe(bounds.floorY);
  });

  it('needs at least MIN_STAND_OVERLAP_PX of x-overlap (a platform end touching the body does not count)', () => {
    const edge = r(100, 540, 150); // ends at x 250
    expect(feetOf(resnap(body(250 - 1, 500), [edge, r(100, 800, 800)], bounds))).toBe(800);
    expect(feetOf(resnap(body(250 - MIN_STAND_OVERLAP_PX, 500), [edge, r(100, 800, 800)], bounds))).toBe(540);
  });

  it('chat panel opening: the column shrinks, x is clamped inside it first, then the body stands on a platform there', () => {
    const narrow: Bounds = { minX: 100, maxX: 600, floorY: 1000 };
    const platforms = [r(100, 540, 500), r(650, 540, 250)]; // the second one is under the panel now
    const out = resnap(body(800, 500), platforms, narrow);
    expect(out.x).toBe(600 - SLIME.w);
    expect(feetOf(out)).toBe(540);
    expect(out.x + SLIME.w).toBeLessThanOrEqual(narrow.maxX);
    expect(resnap(body(20, 500), platforms, narrow).x).toBe(100);
  });

  it('mid-air (rising, falling, dropping) ends standing: vy 0, dropping and dropFrom cleared, timers reset', () => {
    const platforms = [r(200, 700, 300)];
    for (const air of [
      { vy: -600, onGround: false },
      { vy: 900, onGround: false },
      { vy: 100, onGround: false, dropping: 150, dropFrom: 480 },
    ]) {
      const out = resnap(body(250, 500, { ...air, vx: 200 }), platforms, bounds);
      expect(feetOf(out)).toBe(700);
      expect(out).toMatchObject({ onGround: true, vy: 0, vx: 0, dropping: 0 });
      expect(out.dropFrom).toBeUndefined();
      expect(stable(out, platforms)).toBe(true);
    }
  });

  it('inside a platform (feet far below its top): moved down to the nearest platform below', () => {
    const platforms = [r(200, 400, 300, 100), r(200, 650, 300)];
    const out = resnap(body(250, 450), platforms, bounds); // feet at 450, in the middle of the 400-500 block
    expect(feetOf(out)).toBe(650);
  });

  it('nothing below: the floor (bounds) or, without bounds, the body is left to fall', () => {
    expect(feetOf(resnap(body(250, 500), [r(200, 400, 300)], bounds))).toBe(bounds.floorY);
    const free = resnap(body(250, 500), [r(200, 400, 300)]);
    expect(free.onGround).toBe(false);
    expect(free.y).toBe(500 - SLIME.h);
  });

  it('platforms below the floor never count', () => {
    expect(feetOf(resnap(body(250, 500), [r(200, 1200, 300)], bounds))).toBe(bounds.floorY);
  });

  it('keeps the held-jump flag so a held key does not fire a second jump', () => {
    expect(resnap(body(250, 500, { jumpHeld: true }), [r(200, 540, 300)], bounds).jumpHeld).toBe(true);
  });

  it('picks the NEAREST top among several below, ties included', () => {
    const platforms = [r(200, 900, 300), r(200, 620, 300), r(200, 620, 100), r(200, 760, 300)];
    expect(feetOf(resnap(body(250, 500), platforms, bounds))).toBe(620);
  });

  // Review Focus 5: random layouts, seeded.
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('property (seed %i): the result is in bounds, on the nearest valid top, never inside it, and stable', (seed) => {
    const rand = rng(seed);
    for (let n = 0; n < 150; n++) {
      const b: Bounds = { minX: 40 + rand() * 200, maxX: 500 + rand() * 600, floorY: 1500 + rand() * 600 };
      const platforms: Rect[] = Array.from({ length: 5 + Math.floor(rand() * 40) }, () => ({
        x: rand() * 1100,
        y: rand() * 2000,
        w: 20 + rand() * 600,
        h: 8 + rand() * 90,
      }));
      const start: Body = {
        x: rand() * 1200 - 50,
        y: -100 + rand() * (b.floorY + 100 - SLIME.h), // a body is never below the castle ground
        vx: rand() * 600 - 300,
        vy: rand() * 1500 - 700,
        onGround: rand() < 0.5,
        dropping: rand() < 0.3 ? 100 : 0,
        ...(rand() < 0.3 ? { dropFrom: 500 } : {}),
      };
      const out = resnap(start, platforms, b);
      const label = `seed ${seed} #${n}`;
      expect(out.x, label).toBeGreaterThanOrEqual(b.minX);
      expect(out.x + SLIME.w, label).toBeLessThanOrEqual(Math.max(b.maxX, b.minX + SLIME.w));
      expect(out.onGround, label).toBe(true);
      expect(out.y + SLIME.h, label).toBeLessThanOrEqual(b.floorY);
      expect(out.vy).toBe(0);
      expect(out.dropping).toBe(0);
      expect(out.dropFrom).toBeUndefined();
      const feet = out.y + SLIME.h;
      // it stands exactly on the floor or on a top it overlaps by >= MIN_STAND_OVERLAP_PX (so the body rect and that platform's rect do not intersect)
      const supports = platforms.filter((p) => p.y === feet && Math.min(out.x + SLIME.w, p.x + p.w) - Math.max(out.x, p.x) >= Math.min(MIN_STAND_OVERLAP_PX, p.w));
      expect(supports.length > 0 || feet === b.floorY, label).toBe(true);
      // nothing valid is nearer: no standable platform top in [startFeet - 8, feet)
      const startFeet = start.y + SLIME.h;
      for (const p of platforms) {
        const overlap = Math.min(out.x + SLIME.w, p.x + p.w) - Math.max(out.x, p.x);
        if (overlap > 0 && overlap >= Math.min(MIN_STAND_OVERLAP_PX, p.w) && p.y >= startFeet - 8 && p.y <= b.floorY) expect(p.y, label).toBeGreaterThanOrEqual(feet);
      }
      // real physics agrees: idle steps do not move it
      let c = out;
      let acc = 0;
      for (let i = 0; i < 10; i++) ({ body: c, acc } = advance(c, IDLE_INPUT, platforms, b, STEP_MS, acc));
      // (a platform top within a px of the floor can be the surface physics lands on: ~1 px, never more)
      expect(Math.abs(c.y - out.y), label).toBeLessThan(1.5);
      expect(c.onGround, label).toBe(true);
    }
  });

  it('real layouts: after the chat panel opens (and closes) every standing position is repaired onto a platform inside the new column', () => {
    for (const [from, to] of [
      ['1024', '1024+panel'],
      ['1440', '1440+panel'],
      ['1024+panel', '1024'],
      ['1440+panel', '1440'],
    ] as const) {
      const a = LAYOUTS.find((l) => l.name === from)!.layout;
      const b = LAYOUTS.find((l) => l.name === to)!.layout;
      const newBounds = gameBounds(b.content, b.panelLeft, b.anchors['footer']!);
      const newPlatforms = filterPlatforms(b.elements);
      const oldPlatforms = filterPlatforms(a.elements);
      oldPlatforms.forEach((p, i) => {
        if (i % 3 !== 0) return;
        const standing = body(p.x + Math.min(p.w - 10, 30), p.y);
        const out = resnap(standing, newPlatforms, newBounds);
        const label = `${from} -> ${to} platform ${i}`;
        expect(out.x, label).toBeGreaterThanOrEqual(newBounds.minX);
        expect(out.x + SLIME.w, label).toBeLessThanOrEqual(newBounds.maxX);
        expect(out.onGround, label).toBe(true);
        let c = out;
        let acc = 0;
        for (let s = 0; s < 20; s++) ({ body: c, acc } = advance(c, IDLE_INPUT, newPlatforms, newBounds, STEP_MS, acc));
        expect(c.y, label).toBe(out.y);
      });
    }
  });
});
