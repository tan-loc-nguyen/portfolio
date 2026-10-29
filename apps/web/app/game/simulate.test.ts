import { describe, expect, it } from 'vitest';
import { IDLE_INPUT, JUMP_HEIGHT_PX, SLIME, type Body, type Rect } from './physics';
import { startBody } from './platforms';
import { buildWorld } from './world';
import { botInput, climbGaps, newBotMemory, reachablePlatforms, runBot } from './simulate';
import { LAYOUTS } from './layoutFixtures';

// D33: the world is the page itself (every visible element at its ink bounds) and nothing else. A scripted bot driven through the REAL
// physics must always be able to reach the castle by dropping, from the start and from anywhere on the page (climbing back up is
// never required to finish). The bot only goes DOWN (the castle is at the bottom). Which places cannot be climbed back from is a
// separate, documented fact (`climbGaps`), the to-do list for designing stones once the content is final.

const MAX_SECONDS = 120;
/** The most gaps (platforms with nothing within climbing reach above) a page may have, as a share of its platforms. */
const MAX_GAP_SHARE = 0.15;
const cases = LAYOUTS.map((l) => ({ label: l.name, layout: l.layout }));

describe('bot reaches the castle', () => {
  it.each(cases)('$label: from the start (the idle slime button) within 120 s of simulated time', ({ layout, label }) => {
    const world = buildWorld(layout);
    const run = runBot(world, MAX_SECONDS);
    expect(run.reached, `${label}: bot did not reach the castle in ${MAX_SECONDS} s; last position (${run.last.x.toFixed(0)}, ${run.last.y.toFixed(0)}), phase ${run.phase}`).toBe(true);
    expect(run.seconds).toBeLessThan(MAX_SECONDS);
  });

  it.each(cases)('$label: from EVERY platform (left end and middle), the castle is reached by dropping', ({ layout, label }) => {
    const world = buildWorld(layout);
    let worst = 0;
    for (const p of world.platforms) {
      for (const f of [0, 0.5]) {
        const x = Math.min(Math.max(p.x + (p.w - SLIME.w) * f, world.bounds.minX), world.bounds.maxX - SLIME.w);
        const start: Body = { ...startBody({ x, y: p.y, w: SLIME.w, h: p.h }) };
        const run = runBot({ ...world, start }, MAX_SECONDS);
        expect(run.reached, `${label}: stuck on "${p.label}" at (${p.x.toFixed(0)}, ${p.y.toFixed(0)}): last (${run.last.x.toFixed(0)}, ${run.last.y.toFixed(0)}), phase ${run.phase}`).toBe(true);
        worst = Math.max(worst, run.seconds);
      }
    }
    expect(worst).toBeLessThan(MAX_SECONDS);
  });

  it('the whole matrix is fast (pure): under 20 s of test time, and deterministic', () => {
    const t0 = performance.now();
    const first = cases.map((c) => runBot(buildWorld(c.layout), MAX_SECONDS));
    expect(performance.now() - t0).toBeLessThan(20_000);
    const second = cases.map((c) => runBot(buildWorld(c.layout), MAX_SECONDS));
    expect(second).toEqual(first);
  });

  it('the failure message names layout and last position (a run with too little time fails)', () => {
    const c = cases[0]!;
    const run = runBot(buildWorld(c.layout), 0.5);
    expect(run.reached).toBe(false);
    expect(`${c.label}: last position (${run.last.x.toFixed(0)}, ${run.last.y.toFixed(0)}), phase ${run.phase}`).toMatch(/768: last position \(\d+, \d+\), phase \w+/);
  });
});

describe('botInput', () => {
  const castle: Rect = { x: 800, y: 1000, w: 96, h: 72 };
  const at = (x: number, feet: number, onGround = true) => ({ x, y: feet - SLIME.h, vx: 0, vy: 0, onGround, dropping: 0 });

  it('is idle once it has reached the castle', () => {
    const mem = newBotMemory();
    expect(botInput(at(820, 1072), [], castle, mem)).toEqual(IDLE_INPUT);
    expect(mem.phase).toBe('done');
  });
  it('walks toward the castle when a platform edge is close, drops (down) when it is far', () => {
    const near = [{ x: 100, y: 500, w: 220, h: 20 }];
    expect(botInput(at(200, 500), near, castle)).toMatchObject({ right: true, down: false });
    const far = [{ x: 100, y: 500, w: 700, h: 20 }];
    expect(botInput(at(150, 500), far, castle)).toMatchObject({ right: true, down: true });
  });
  it('presses down after standing still for 1 s (a platform running into the column wall)', () => {
    const wall = [{ x: 100, y: 500, w: 700, h: 20 }];
    const mem = newBotMemory();
    const b = at(752, 500); // against the right wall (maxX 800), edge "close" but unreachable
    let last = botInput(b, wall, castle, mem);
    for (let i = 0; i < 70 && !last.down; i++) last = botInput(b, wall, castle, mem);
    expect(last.down).toBe(true);
    expect(mem.phase).toBe('unstick');
  });
  it('steers toward the castle in the air and walks on the castle ground', () => {
    expect(botInput(at(300, 600, false), [], castle)).toMatchObject({ right: true, down: false, jump: false });
    expect(botInput(at(300, 1072), [], castle)).toMatchObject({ right: true });
  });
  it('never jumps (going down needs no jump)', () => {
    for (const c of cases) {
      const world = buildWorld(c.layout);
      const mem = newBotMemory();
      expect(botInput(world.start, world.platforms, world.castle, mem).jump).toBe(false);
    }
  });
});

describe('which gaps exist (documented for the gap report: where climbing back up is impossible)', () => {
  it.each(cases)('$label: the page as it is has a handful of gaps, each described by label, place and the rise to the nearest platform above', ({ layout, label }) => {
    const world = buildWorld(layout);
    const gaps = climbGaps(world.platforms, world.bounds);
    // Every visible element is a platform, so the page is dense: gaps are the exception. The guard is RELATIVE (a share of the platform
    // count, 15 %; the fixtures have about 9 %), so it does not break when the copy or markup adds or removes elements. A change that
    // makes a large share of the page un-climbable is a regression of the model (e.g. platforms collapsing to a few boxes, or the
    // climb rule's 0.8 factor changing). Having NO gaps at all is fine too (stones or content now cover them all).
    expect(gaps.length, `${label}: ${gaps.length} gaps of ${world.platforms.length} platforms: ${JSON.stringify(gaps)}`).toBeLessThanOrEqual(Math.ceil(MAX_GAP_SHARE * world.platforms.length));
    for (const g of gaps) {
      expect(g.label, `${label}: a gap without a label ${JSON.stringify(g)}`).not.toBe('');
      // a gap means: nothing near enough above (none at all, or farther than 0.8 jump heights)
      expect(g.rise === null || g.rise > 0.8 * JUMP_HEIGHT_PX, `${label}: ${JSON.stringify(g)}`).toBe(true);
    }
    expect([...gaps].sort((a, b) => a.y - b.y)).toEqual(gaps); // top to bottom, for the report
  });

  it('the gaps are real: from the castle ground, real jump physics cannot reach those platforms (and can reach most of the page)', () => {
    for (const { layout, label } of cases) {
      const world = buildWorld(layout);
      const floor: Rect = { x: world.bounds.minX, y: world.bounds.floorY, w: world.bounds.maxX - world.bounds.minX, h: 10 };
      const all = [...world.platforms, floor];
      const start = { ...world.start, x: world.bounds.minX + 100, y: world.bounds.floorY - SLIME.h };
      const reach = reachablePlatforms(all, world.bounds, start);
      expect(reach.size, `${label}: most of the page can be climbed back to`).toBeGreaterThan(all.length / 3);
      // gaps are what keeps a platform out of reach from below; with no gaps nothing is claimed
      if (climbGaps(world.platforms, world.bounds).length > 0) expect(reach.size, `${label}: but not all of it (there are gaps)`).toBeLessThan(all.length);
    }
  });
});
