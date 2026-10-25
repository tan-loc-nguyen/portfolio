import { describe, expect, it } from 'vitest';
import { IDLE_INPUT, SLIME, type Rect } from './physics';
import { PLACEMENT_SETS } from './placementSets';
import { buildWorld } from './world';
import { botInput, collectibleReachable, newBotMemory, reachablePlatforms, runBot } from './simulate';
import { LAYOUTS } from './layoutFixtures';

// Task 9.2 step 2b (review issue 11): a scripted bot driven through the real physics must reach the castle for every set x layout.
// The bot only goes DOWN (the castle is at the bottom). Going back UP is covered by the jump-reachability tests below, which
// run the real `step` from the floor and require every platform and every collectible to be reachable.

const MAX_SECONDS = 120;
const cases = PLACEMENT_SETS.flatMap((s) => LAYOUTS.map((l) => ({ label: `set ${s.id} @ ${l.name}`, set: s, layout: l.layout })));

describe('bot reaches the castle', () => {
  it.each(cases)('$label within 120 s of simulated time', ({ set, layout, label }) => {
    const world = buildWorld(set, layout);
    const run = runBot(world, MAX_SECONDS);
    expect(run.reached, `${label}: bot did not reach the castle in ${MAX_SECONDS} s; last position (${run.last.x.toFixed(0)}, ${run.last.y.toFixed(0)}), phase ${run.phase}`).toBe(true);
    expect(run.seconds).toBeLessThan(MAX_SECONDS);
  });

  it('the whole matrix is fast (pure): under 20 s of test time, and deterministic', () => {
    const t0 = performance.now();
    const first = cases.map((c) => runBot(buildWorld(c.set, c.layout), MAX_SECONDS));
    expect(performance.now() - t0).toBeLessThan(20_000);
    const second = cases.map((c) => runBot(buildWorld(c.set, c.layout), MAX_SECONDS));
    expect(second).toEqual(first);
  });

  it('the failure message names set, width and last position (a run with too little time fails)', () => {
    const c = cases[0]!;
    const run = runBot(buildWorld(c.set, c.layout), 0.5);
    expect(run.reached).toBe(false);
    expect(`${c.label}: last position (${run.last.x.toFixed(0)}, ${run.last.y.toFixed(0)}), phase ${run.phase}`).toMatch(/set A @ 768: last position \(\d+, \d+\), phase \w+/);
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
    for (const c of cases.slice(0, 5)) {
      const world = buildWorld(c.set, c.layout);
      const mem = newBotMemory();
      expect(botInput(world.start, world.platforms, world.castle, mem).jump).toBe(false);
    }
  });
});

describe('climbing back: real jump physics from the floor', () => {
  const withFloor = (c: (typeof cases)[number]) => {
    const world = buildWorld(c.set, c.layout);
    const floor: Rect = { x: world.bounds.minX, y: world.bounds.floorY, w: world.bounds.maxX - world.bounds.minX, h: 10 };
    return { world, all: [...world.platforms, floor] };
  };

  it.each(cases)('$label: from the castle ground every platform, stone and collectible can be reached by walking, jumping and dropping', (c) => {
    const { world, all } = withFloor(c);
    const start = { ...world.start, x: world.bounds.minX + 100, y: world.bounds.floorY - SLIME.h };
    const reach = reachablePlatforms(all, world.bounds, start);
    const missing = all.filter((_, i) => !reach.has(i));
    expect(missing, `${c.label}: unreachable from the floor: ${JSON.stringify(missing.slice(0, 3))}`).toEqual([]);
    for (const item of world.collectibles) expect(collectibleReachable(item, all, reach), `${c.label}: collectible ${JSON.stringify(item)}`).toBe(true);
  });

  it.each(cases)('$label: from the start ledge every collectible can be reached', (c) => {
    const { world, all } = withFloor(c);
    const reach = reachablePlatforms(all, world.bounds, world.start);
    for (const item of world.collectibles) expect(collectibleReachable(item, all, reach), `${c.label}: collectible ${JSON.stringify(item)}`).toBe(true);
  });

  it('the check is discriminating: without the stones the hero text cannot be climbed back to', () => {
    const c = cases.find((x) => x.label === 'set A @ 1024')!;
    const empty = buildWorld({ id: 'A', platforms: [], collectibles: [] }, c.layout);
    const floor: Rect = { x: empty.bounds.minX, y: empty.bounds.floorY, w: empty.bounds.maxX - empty.bounds.minX, h: 10 };
    const all = [...empty.platforms, floor];
    const start = { ...empty.start, x: empty.bounds.minX + 100, y: empty.bounds.floorY - SLIME.h };
    expect(reachablePlatforms(all, empty.bounds, start).size).toBeLessThan(all.length / 2);
  });
});
