import { describe, expect, it } from 'vitest';
import { BURST_FRAME_MS, BURSTS, createPaletteCache, drawScene, drawSprite, flipForFacing, resolvePalette, slimeFrame, type Ctx2D, type Palette, type Scene } from './render';
import { PALETTE, SLIME_FRAMES } from './sprites';

const PAL: Palette = Object.fromEntries(Object.keys(PALETTE).map((c) => [c, `colour-${c}`]));

type Op = { op: string; args: number[]; fill?: string };
function recorder() {
  const ops: Op[] = [];
  let fill = '';
  const ctx: Ctx2D = {
    get fillStyle() {
      return fill;
    },
    set fillStyle(v) {
      fill = String(v);
    },
    fillRect: (...args) => void ops.push({ op: 'fill', args, fill }),
    clearRect: (...args) => void ops.push({ op: 'clear', args }),
    setTransform: (...args) => void ops.push({ op: 'transform', args }),
    save: () => void ops.push({ op: 'save', args: [] }),
    restore: () => void ops.push({ op: 'restore', args: [] }),
    beginPath: () => void ops.push({ op: 'beginPath', args: [] }),
    rect: (...args) => void ops.push({ op: 'rect', args }),
    clip: () => void ops.push({ op: 'clip', args: [] }),
  };
  return { ctx, ops, fills: () => ops.filter((o) => o.op === 'fill') };
}

const scene = (over: Partial<Scene> = {}): Scene => ({
  palette: PAL,
  ratio: 2,
  scrollX: 0,
  scrollY: 1000,
  viewW: 1000,
  viewH: 800,
  clipTop: 0,
  ledges: [],
  textLedges: [],
  floor: null,
  collectibles: [],
  collected: [],
  castle: null,
  body: { x: 100, y: 1200 },
  frame: 'idle',
  flip: false,
  showSlime: true,
  tick: 0,
  fireworksMs: null,
  fireworksStatic: false,
  ...over,
});

describe('palette', () => {
  it('reads every token of PALETTE once, trimmed (getComputedStyle pads custom properties)', () => {
    const asked: string[] = [];
    const p = resolvePalette((name) => (asked.push(name), `  v(${name}) `));
    expect(asked.sort()).toEqual(Object.values(PALETTE).sort());
    expect(p['b']).toBe('v(--slime-body)');
  });

  it('caches per theme and only re-reads when the theme changes', () => {
    let theme = 'light';
    let reads = 0;
    const cache = createPaletteCache((n) => (reads++, `${theme}${n}`), () => theme);
    const a = cache.get();
    cache.get();
    cache.get();
    expect(reads).toBe(Object.keys(PALETTE).length);
    theme = 'dark';
    const b = cache.get();
    expect(b).not.toBe(a);
    expect(b['b']).toBe('dark--slime-body');
    expect(reads).toBe(2 * Object.keys(PALETTE).length);
    theme = 'light';
    expect(cache.get()).toBe(a); // back to light: no re-read
    expect(reads).toBe(2 * Object.keys(PALETTE).length);
  });
});

describe('drawSprite', () => {
  it('draws runs at the scale with whole-pixel rects and only palette colours', () => {
    const r = recorder();
    drawSprite(r.ctx, ['.aa', 'b..'], PAL, 10, 20, 3);
    expect(r.fills()).toEqual([
      { op: 'fill', args: [13, 20, 6, 3], fill: 'colour-a' },
      { op: 'fill', args: [10, 23, 3, 3], fill: 'colour-b' },
    ]);
  });

  it('flips horizontally', () => {
    const r = recorder();
    drawSprite(r.ctx, ['aab.'], PAL, 0, 0, 1, true);
    expect(r.fills().map((o) => [o.args[0], o.args[2], o.fill])).toEqual([
      [2, 2, 'colour-a'], // 'aab.' mirrored is '.baa'
      [1, 1, 'colour-b'],
    ]);
  });

  it('skips a character whose token did not resolve (never draws an undefined colour) and swaps colours per burst', () => {
    const r = recorder();
    drawSprite(r.ctx, ['ab'], { a: 'x' }, 0, 0, 1);
    expect(r.fills()).toHaveLength(1);
    const s = recorder();
    drawSprite(s.ctx, ['a'], PAL, 0, 0, 1, false, { a: 'b' });
    expect(s.fills()[0]!.fill).toBe('colour-b');
  });
});

describe('which way the slime looks', () => {
  it('the artwork looks left (eyes left of centre), so moving right mirrors it and moving left does not', () => {
    const eyeCols = SLIME_FRAMES.idle[5]!.split('').flatMap((c, i) => (c === 'e' ? [i] : []));
    const centre = (SLIME_FRAMES.idle[5]!.length - 1) / 2;
    expect(eyeCols.reduce((a, b) => a + b, 0) / eyeCols.length).toBeLessThan(centre); // the eyes sit to the left
    expect(flipForFacing(-1)).toBe(false); // facing left = as drawn
    expect(flipForFacing(1)).toBe(true); // facing right = mirrored
  });
});

describe('slimeFrame (D31: idle 2-frame bob, jump stretched, land squashed, walk wobble)', () => {
  const base = { onGround: true, vx: 0, tick: 100, landedTick: -1000 };
  it('picks the frame from the physics state', () => {
    expect(slimeFrame({ ...base, onGround: false })).toBe('jump');
    expect(slimeFrame({ ...base, tick: 101, landedTick: 100 })).toBe('land');
    expect(slimeFrame({ ...base, tick: 103, landedTick: 100 })).not.toBe('land');
    expect(slimeFrame({ ...base, vx: 200 })).toMatch(/^walk[AB]$/);
    expect(slimeFrame({ ...base, vx: -200, tick: 100 })).not.toBe(slimeFrame({ ...base, vx: -200, tick: 102 }));
  });
  it('idles with a two-frame bob that alternates every 12 ticks (480 ms)', () => {
    const frames = [0, 11, 12, 23, 24].map((tick) => slimeFrame({ ...base, tick }));
    expect(frames).toEqual(['idle', 'idle', 'idleBob', 'idleBob', 'idle']);
  });
});

describe('drawScene', () => {
  it('resets the transform to the backing-store ratio, clears, and draws the slime bottom-aligned in its box with integer pixels', () => {
    const r = recorder();
    drawScene(r.ctx, scene());
    expect(r.ops[0]).toEqual({ op: 'transform', args: [2, 0, 0, 2, 0, 0] });
    expect(r.ops[1]).toEqual({ op: 'clear', args: [0, 0, 1000, 800] });
    expect(r.ops.at(-1)!.op).toBe('restore');
    const fills = r.fills();
    expect(fills.length).toBeGreaterThan(10);
    for (const f of fills) {
      for (const n of f.args) expect(Number.isInteger(n), `${f.args}`).toBe(true);
      expect(Object.values(PAL)).toContain(f.fill);
    }
    // idle is 16x11 at x3 = the 48x33 box: the lowest row ends at body.y + 33 - scrollY
    const bottom = Math.max(...fills.map((f) => f.args[1]! + f.args[3]!));
    expect(bottom).toBe(1200 + 33 - 1000);
  });

  it('clips everything above the sticky header (the page scrolls under it)', () => {
    const r = recorder();
    drawScene(r.ctx, scene({ clipTop: 57 }));
    expect(r.ops.slice(2, 6).map((o) => o.op)).toEqual(['save', 'beginPath', 'rect', 'clip']);
    expect(r.ops[4]).toEqual({ op: 'rect', args: [0, 57, 1000, 743] });
    expect(r.ops.filter((o) => o.op === 'save')).toHaveLength(r.ops.filter((o) => o.op === 'restore').length);
  });

  it('snaps fractional positions to whole pixels', () => {
    const r = recorder();
    drawScene(r.ctx, scene({ body: { x: 100.4, y: 1200.6 }, scrollY: 1000.2 }));
    for (const f of r.fills()) for (const n of f.args) expect(Number.isInteger(n)).toBe(true);
  });

  it('is deterministic for the same state and tick (stepped, nothing time-dependent inside)', () => {
    const a = recorder();
    const b = recorder();
    drawScene(a.ctx, scene({ tick: 7 }));
    drawScene(b.ctx, scene({ tick: 7 }));
    expect(a.ops).toEqual(b.ops);
  });

  it('draws ledges and the floor as an ink cap plus dashes, skips what is off screen', () => {
    const r = recorder();
    drawScene(r.ctx, scene({ body: { x: 0, y: 0 }, showSlime: false, ledges: [{ x: 50, y: 1100, w: 100, h: 10 }, { x: 50, y: 5000, w: 100, h: 10 }] }));
    const fills = r.fills();
    expect(fills[0]).toEqual({ op: 'fill', args: [50, 100, 100, 3], fill: 'colour-k' });
    expect(fills.slice(1).every((f) => f.fill === 'colour-s')).toBe(true);
    expect(fills.some((f) => f.args[1]! > 800 + 80)).toBe(false); // the ledge at y 5000 is not drawn
    const floor = recorder();
    drawScene(floor.ctx, scene({ showSlime: false, floor: { x: 10, y: 1500, w: 300, h: 10 } }));
    expect(floor.fills()[0]!.args).toEqual([10, 500, 300, 3]);
  });

  it('draws the page\'s text platforms as thin dashed lines at their top edge, so every surface is visible', () => {
    const r = recorder();
    drawScene(r.ctx, scene({ showSlime: false, textLedges: [{ x: 50, y: 1100, w: 100, h: 24 }, { x: 50, y: 9000, w: 100, h: 24 }] }));
    const fills = r.fills();
    expect(fills.length).toBe(Math.ceil(100 / 14));
    for (const f of fills) {
      expect(f.fill).toBe('colour-s');
      expect([f.args[1], f.args[3]]).toEqual([100, 2]);
    }
    expect(fills[0]!.args[2]).toBe(8);
  });

  it('draws a gem until it is collected', () => {
    const c = [{ id: 'A:0', x: 200, y: 1100 }];
    const shown = recorder();
    drawScene(shown.ctx, scene({ showSlime: false, collectibles: c }));
    expect(shown.fills().length).toBeGreaterThan(5);
    const gone = recorder();
    drawScene(gone.ctx, scene({ showSlime: false, collectibles: c, collected: ['A:0'] }));
    expect(gone.fills()).toHaveLength(0);
  });

  it('bobs the gem in steps (tick 0 vs tick 8 differ by 3 px, one sprite pixel)', () => {
    const y = (tick: number) => {
      const r = recorder();
      drawScene(r.ctx, scene({ showSlime: false, collectibles: [{ id: 'x', x: 200, y: 1100 }], tick }));
      return Math.min(...r.fills().map((f) => f.args[1]!));
    };
    expect(y(0)).toBe(100);
    expect(y(8)).toBe(97);
    expect(y(15)).toBe(97);
    expect(y(16)).toBe(100);
  });

  it('shows the castle, hides the slime once inside, and runs the fireworks only inside their window', () => {
    const castle = { x: 300, y: 1300, w: 96, h: 72 };
    const count = (s: Partial<Scene>) => {
      const r = recorder();
      drawScene(r.ctx, scene({ castle, scrollY: 1000, showSlime: false, ...s }));
      return r.fills().length;
    };
    const base = count({});
    expect(base).toBeGreaterThan(30); // the castle
    expect(count({ fireworksMs: 100 })).toBeGreaterThan(base);
    expect(count({ fireworksMs: -50 })).toBe(base); // before the first burst
    expect(count({ fireworksMs: 10_000 })).toBe(base); // after the last one
    expect(count({ fireworksStatic: true })).toBeGreaterThan(base); // the static "cleared" frame
    const both = recorder();
    drawScene(both.ctx, scene({ castle, showSlime: true }));
    expect(both.fills().length).toBeGreaterThan(base);
  });

  it('the burst timeline fits the 3 s of fireworks', () => {
    expect(Math.max(...BURSTS.map((b) => b.at)) + 4 * BURST_FRAME_MS).toBeLessThanOrEqual(3000);
  });

  it('every slime frame draws without an unmapped colour', () => {
    for (const frame of Object.keys(SLIME_FRAMES) as (keyof typeof SLIME_FRAMES)[]) {
      const r = recorder();
      drawScene(r.ctx, scene({ frame }));
      for (const f of r.fills()) expect(Object.values(PAL)).toContain(f.fill);
    }
  });
});
