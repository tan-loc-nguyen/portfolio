import { describe, expect, it } from 'vitest';
import {
  advance,
  GRAVITY,
  IDLE_INPUT,
  JUMP_HEIGHT_PX,
  JUMP_SPEED,
  MAX_SUBSTEPS,
  MIN_STAND_OVERLAP_PX,
  RIDE_UP_PX,
  MOVE_SPEED,
  newBody,
  SLIME,
  STEP_MS,
  step,
  type Body,
  type Bounds,
  type Input,
  type Rect,
} from './physics.ts';

const BOUNDS: Bounds = { minX: 0, maxX: 1000, floorY: 1000 };
const FLOOR_Y = BOUNDS.floorY - SLIME.h;
const input = (o: Partial<Input> = {}): Input => ({ ...IDLE_INPUT, ...o });
const rect = (x: number, top: number, w = 200, h = 20): Rect => ({ x, y: top, w, h });

function run(body: Body, inp: Input, platforms: Rect[], steps: number, bounds = BOUNDS): Body {
  let b = body;
  for (let i = 0; i < steps; i++) b = step(b, inp, platforms, bounds);
  return b;
}
/** Settles a body dropped from `y` (no input) until it rests. */
const settle = (b: Body, platforms: Rect[], bounds = BOUNDS) => run(b, IDLE_INPUT, platforms, 240, bounds);
const onFloor = (x = 100): Body => settle(newBody(x, 0), []);

describe('constants', () => {
  it('has the tuned values', () => {
    expect(STEP_MS).toBeCloseTo(1000 / 60, 12);
    expect(SLIME).toEqual({ w: 48, h: 33 });
    expect(JUMP_HEIGHT_PX).toBeGreaterThanOrEqual(140);
    expect(JUMP_HEIGHT_PX).toBeLessThanOrEqual(170);
    expect(MOVE_SPEED).toBeGreaterThanOrEqual(280);
    expect(MOVE_SPEED).toBeLessThanOrEqual(340);
    expect(JUMP_HEIGHT_PX).toBeCloseTo(JUMP_SPEED ** 2 / (2 * GRAVITY), 9);
  });
});

describe('floor and bounds', () => {
  it('lands on the floor, onGround, snapped to floorY - h', () => {
    const b = onFloor();
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(FLOOR_Y);
    expect(b.vy).toBe(0);
  });

  it('never falls below the floor, even from far below it or at absurd speed', () => {
    expect(settle({ ...newBody(100, 5000) }, []).y).toBe(FLOOR_Y);
    const fast = step({ ...newBody(100, 0), vy: 1e7 }, IDLE_INPUT, [], BOUNDS);
    expect(fast.y).toBe(FLOOR_Y);
    expect(fast.onGround).toBe(true);
  });

  it('clamps x to [minX, maxX] (the box, not just its corner) and zeroes vx', () => {
    const left = run(onFloor(10), input({ left: true }), [], 60);
    expect(left.x).toBe(BOUNDS.minX);
    expect(left.vx).toBe(0);
    const right = run(onFloor(900), input({ right: true }), [], 60);
    expect(right.x).toBe(BOUNDS.maxX - SLIME.w);
    expect(right.vx).toBe(0);
  });

  it('handles a column narrower than the slime without NaN', () => {
    const b = run(onFloor(0), input({ right: true }), [], 30, { minX: 100, maxX: 120, floorY: 1000 });
    expect(b.x).toBe(100);
    expect(Number.isFinite(b.y)).toBe(true);
  });
});

describe('horizontal control', () => {
  it('ramps to MOVE_SPEED within ~0.15 s, then stays there', () => {
    const b0 = onFloor(100);
    const one = step(b0, input({ right: true }), [], BOUNDS);
    expect(one.vx).toBeGreaterThan(0);
    expect(one.vx).toBeLessThan(MOVE_SPEED);
    const later = run(b0, input({ right: true }), [], 10);
    expect(later.vx).toBe(MOVE_SPEED);
    expect(run(b0, input({ left: true }), [], 10).vx).toBe(-MOVE_SPEED);
  });

  it('left and right together cancel', () => {
    const b0 = onFloor(100);
    const b = run(b0, input({ left: true, right: true }), [], 30);
    expect(b.x).toBe(b0.x);
    expect(b.vx).toBe(0);
  });

  it('stops quickly on release (no ice)', () => {
    const moving = run(onFloor(100), input({ right: true }), [], 20);
    const stopped = run(moving, IDLE_INPUT, [], 10);
    expect(stopped.vx).toBe(0);
  });
});

describe('jump', () => {
  it('apex height equals JUMP_HEIGHT_PX within 1 px', () => {
    let b = step(onFloor(100), input({ jump: true }), [], BOUNDS);
    const startY = FLOOR_Y;
    let minY = b.y;
    for (let i = 0; i < 120 && !(b.onGround && i > 0); i++) {
      b = step(b, IDLE_INPUT, [], BOUNDS);
      minY = Math.min(minY, b.y);
    }
    expect(Math.abs(startY - minY - JUMP_HEIGHT_PX)).toBeLessThan(1);
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(FLOOR_Y);
  });

  it('only jumps from the ground (an airborne press does nothing)', () => {
    let b = step(onFloor(100), input({ jump: true }), [], BOUNDS);
    b = run(b, IDLE_INPUT, [], 30); // well past coyote, near the apex
    const vyBefore = b.vy;
    const after = step(b, input({ jump: true }), [], BOUNDS);
    expect(after.vy).toBeGreaterThan(vyBefore); // still just gravity
  });

  it('jump + down on the ground drops instead of jumping', () => {
    const p = rect(0, 700);
    const b = settle({ ...newBody(100, 700 - SLIME.h) }, [p]);
    const after = step(b, input({ jump: true, down: true }), [p], BOUNDS);
    expect(after.vy).toBeGreaterThanOrEqual(0);
    expect(after.dropping).toBeGreaterThan(0);
  });

  it('coyote time: can still jump shortly after walking off an edge, not long after', () => {
    const p = rect(0, 700, 300);
    const edge = (): Body => ({ ...settle(newBody(100, 700 - SLIME.h), [p]), x: 300 - SLIME.w / 2 });
    // walk right until clear of the platform
    let b = edge();
    for (let i = 0; i < 60; i++) {
      b = step(b, input({ right: true }), [p], BOUNDS);
      if (!b.onGround) break;
    }
    expect(b.onGround).toBe(false);
    const soon = run(b, IDLE_INPUT, [p], 1);
    expect(step(soon, input({ jump: true }), [p], BOUNDS).vy).toBeLessThan(0);
    const late = run(b, IDLE_INPUT, [p], 10); // ~170 ms
    expect(step(late, input({ jump: true }), [p], BOUNDS).vy).toBeGreaterThan(0);
  });

  it('jump buffering: a press just before landing jumps on landing, an early press does not', () => {
    const fall = (framesBeforeLand: number) => {
      // a body falling from a height; press jump for one frame `framesBeforeLand` frames before touchdown
      let b: Body = { ...newBody(100, FLOOR_Y - 60), vy: 0 };
      let landAt = 0; // number of steps until the landing step
      for (let probe = b; !probe.onGround && landAt < 200; ) {
        probe = step(probe, IDLE_INPUT, [], BOUNDS);
        landAt++;
      }
      const pressAt = landAt - 1 - framesBeforeLand;
      for (let i = 0; i < landAt; i++) b = step(b, input({ jump: i === pressAt }), [], BOUNDS);
      expect(b.onGround).toBe(true);
      return step(b, IDLE_INPUT, [], BOUNDS); // the frame after landing
    };
    expect(fall(2).vy).toBeLessThan(0); // 33 ms early: buffered
    expect(fall(12).vy).toBe(0); // 200 ms early: forgotten
  });

  /** Number of times the body leaves the ground upwards. */
  function countJumps(b0: Body, inputs: Input[], platforms: Rect[] = []): { jumps: number; body: Body } {
    let b = b0;
    let jumps = 0;
    for (const inp of inputs) {
      const next = step(b, inp, platforms, BOUNDS);
      if (b.onGround && !next.onGround && next.vy < 0) jumps++;
      b = next;
    }
    return { jumps, body: b };
  }

  it('is edge-triggered: holding jump jumps once, until it is released and pressed again', () => {
    const held = Array.from({ length: 200 }, () => input({ jump: true }));
    const first = countJumps(onFloor(100), held);
    expect(first.jumps).toBe(1);
    expect(first.body.onGround).toBe(true); // it landed and did not bounce
    const again = countJumps(first.body, [IDLE_INPUT, ...Array.from({ length: 100 }, () => input({ jump: true }))]);
    expect(again.jumps).toBe(1);
  });

  it('a one-step tap is one jump at 30, 60 and 120 Hz when the key-down is kept until a step ran', () => {
    for (const hz of [30, 60, 120, 144]) {
      let body = onFloor(100);
      let acc = 0;
      let latched = true; // key-down at frame 0
      let jumps = 0;
      for (let frame = 0; frame < hz; frame++) {
        const prev = body;
        const r = advance(body, input({ jump: latched }), [], BOUNDS, 1000 / hz, acc);
        body = r.body;
        acc = r.acc;
        if (r.steps > 0) latched = false; // 9.4's rule: release the latch after a call that ran a step
        if (prev.onGround && !body.onGround && body.vy < 0) jumps++;
        // a frame with several steps must not jump twice either
        expect(jumps).toBeLessThanOrEqual(1);
      }
      expect(jumps).toBe(1);
    }
  });

  it('a jump pressed while dropping is ignored; one pressed shortly before landing from a drop is buffered', () => {
    const upper = rect(0, 600, 400, 20);
    const lower = rect(0, 640, 400, 20);
    const ps = [upper, lower];
    const start = settle({ ...newBody(100, 300) }, ps);
    const dropped = step(start, input({ down: true }), ps, BOUNDS);
    // mid-drop press: still falling, no upward velocity
    const mid = step(dropped, input({ jump: true }), ps, BOUNDS);
    expect(mid.vy).toBeGreaterThan(0);
    expect(mid.onGround).toBe(false);
    // a press a few frames before touchdown: jumps right after landing on the lower platform
    let landAt = 0;
    for (let p = dropped; !p.onGround && landAt < 100; ) {
      p = step(p, IDLE_INPUT, ps, BOUNDS);
      landAt++;
    }
    let b = dropped;
    for (let i = 0; i < landAt; i++) b = step(b, input({ jump: i === landAt - 3 }), ps, BOUNDS);
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(640 - SLIME.h);
    expect(step(b, IDLE_INPUT, ps, BOUNDS).vy).toBeLessThan(0);
  });
});

describe('one-way platforms', () => {
  it('jumping up through a platform from below does not collide, then lands on top of it', () => {
    const top = FLOOR_Y + SLIME.h - 100; // 100 px above the floor; the apex (~150 px) clears it
    const p = rect(0, top, 400, 20);
    let b = step(onFloor(100), input({ jump: true }), [p], BOUNDS);
    let wasBelow = false;
    let wasAbove = false;
    for (let i = 0; i < 200; i++) {
      const bottom = b.y + SLIME.h;
      if (b.vy < 0) {
        expect(b.onGround).toBe(false); // never snapped while rising
        if (bottom > top) wasBelow = true;
        else wasAbove = true;
      }
      if (b.onGround) break;
      b = step(b, IDLE_INPUT, [p], BOUNDS);
    }
    expect(wasBelow && wasAbove).toBe(true);
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(top - SLIME.h);
  });

  it('a platform whose top is between the standing body\'s head and feet does not catch it when it jumps', () => {
    const p = rect(0, BOUNDS.floorY - SLIME.h + 5, 400, 20);
    const b = step(onFloor(100), input({ jump: true }), [p], BOUNDS);
    expect(b.vy).toBeLessThan(0);
    expect(b.onGround).toBe(false);
  });

  it('falling onto a platform lands exactly on its top', () => {
    const p = rect(0, 700, 400, 20);
    const b = settle({ ...newBody(100, 300) }, [p]);
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(700 - SLIME.h);
    expect(b.vy).toBe(0);
  });

  it('stays grounded while standing, step after step', () => {
    const p = rect(0, 700, 400, 20);
    let b = settle({ ...newBody(100, 300) }, [p]);
    for (let i = 0; i < 100; i++) {
      b = step(b, IDLE_INPUT, [p], BOUNDS);
      expect(b.onGround).toBe(true);
      expect(b.y).toBe(700 - SLIME.h);
    }
  });

  it('walking off the edge makes the body fall (to the floor here)', () => {
    const p = rect(0, 700, 300, 20);
    let b = settle({ ...newBody(200, 300) }, [p]);
    expect(b.onGround).toBe(true);
    let leftGround = false;
    for (let i = 0; i < 300; i++) {
      b = step(b, input({ right: true }), [p], BOUNDS);
      if (!b.onGround) leftGround = true;
    }
    expect(leftGround).toBe(true);
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(FLOOR_Y);
    expect(b.x).toBeGreaterThan(300);
  });

  it('down drops through the platform and lands on the next one', () => {
    const upper = rect(0, 600, 400, 20);
    const lower = rect(0, 800, 400, 20);
    let b = settle({ ...newBody(100, 300) }, [upper, lower]);
    expect(b.y).toBe(600 - SLIME.h);
    b = step(b, input({ down: true }), [upper, lower], BOUNDS);
    expect(b.dropping).toBeGreaterThan(0);
    expect(b.onGround).toBe(false);
    b = settle(b, [upper, lower]);
    expect(b.onGround).toBe(true);
    expect(b.y).toBe(800 - SLIME.h);
    // and from the lowest platform to the floor
    b = run(b, input({ down: true }), [upper, lower], 1);
    b = settle(b, [upper, lower]);
    expect(b.y).toBe(FLOOR_Y);
  });

  it('a platform less than DROP_TOLERANCE_PX below the origin is the same ledge and is skipped (2 px case)', () => {
    const upper = rect(0, 600, 400, 20);
    const nearLower = rect(0, 602, 400, 20);
    const far = rect(0, 800, 400, 20);
    let b = settle({ ...newBody(100, 300) }, [upper, nearLower, far]);
    expect(b.y).toBe(600 - SLIME.h); // the first one hit is the upper
    b = step(b, input({ down: true }), [upper, nearLower, far], BOUNDS);
    b = settle(b, [upper, nearLower, far]);
    expect(b.y).toBe(800 - SLIME.h);
  });

  it('drop lands on the next platform whatever the gap (8, 12, 20, 28, 34, 40, 60 px), a third 300 px further down', () => {
    for (const gap of [8, 12, 20, 28, 34, 40, 60]) {
      const ps = [rect(0, 600, 400, 20), rect(0, 600 + gap, 400, 20), rect(0, 900, 400, 20)];
      let b = settle({ ...newBody(100, 300) }, ps);
      expect(b.y).toBe(600 - SLIME.h);
      b = step(b, input({ down: true }), ps, BOUNDS);
      b = settle(b, ps);
      expect(b.y, `gap ${gap}`).toBe(600 + gap - SLIME.h);
    }
  });

  it('on a 34 px line pitch, each ↓ press moves down exactly one platform', () => {
    const ps = Array.from({ length: 6 }, (_, i) => rect(0, 300 + i * 34, 400, 20));
    let b = settle({ ...newBody(100, 100) }, ps);
    for (let i = 0; i < 5; i++) {
      expect(b.y).toBe(300 + i * 34 - SLIME.h);
      b = settle(step(b, input({ down: true }), ps, BOUNDS), ps);
    }
    expect(b.y).toBe(300 + 5 * 34 - SLIME.h);
  });

  it('a drop that lands clears the drop state', () => {
    const ps = [rect(0, 600, 400, 20), rect(0, 640, 400, 20)];
    let b = settle({ ...newBody(100, 300) }, ps);
    b = settle(step(b, input({ down: true }), ps, BOUNDS), ps);
    expect(b.dropping).toBe(0);
    expect(b.dropFrom).toBeUndefined();
  });

  it('dropping counts down and then platforms collide again', () => {
    const p = rect(0, 600, 400, 20);
    let b = settle({ ...newBody(100, 300) }, [p]);
    b = step(b, input({ down: true }), [p], BOUNDS);
    expect(b.dropping).toBeCloseTo(200, 9);
    const b2 = step(b, IDLE_INPUT, [p], BOUNDS);
    expect(b2.dropping).toBeLessThan(b.dropping);
    expect(settle(b, [p]).dropping).toBe(0);
  });

  it('down does nothing in the air', () => {
    const b = step({ ...newBody(100, 100) }, input({ down: true }), [], BOUNDS);
    expect(b.dropping).toBe(0);
  });

  it('a fast fall does not tunnel through a 1 px platform, a thick one, or a stack', () => {
    for (const h of [1, 20, 100]) {
      const p = rect(0, 500, 400, h);
      const b = step({ ...newBody(100, 500 - SLIME.h - 5), vy: 3000 }, IDLE_INPUT, [p], BOUNDS); // ~50 px in one step
      expect(b.onGround).toBe(true);
      expect(b.y).toBe(500 - SLIME.h);
    }
    const stack = [rect(0, 540, 400, 1), rect(0, 500, 400, 1), rect(0, 520, 400, 1)];
    const b = step({ ...newBody(100, 407), vy: 6000 }, IDLE_INPUT, stack, BOUNDS); // dy ~100: crosses all three tops
    expect(b.y).toBe(500 - SLIME.h); // lands on the highest one it crossed
  });

  it('a body that starts below the top of a platform (inside it) is not pulled up onto it', () => {
    const p = rect(0, 600, 400, 100);
    const b = step({ ...newBody(100, 600 - SLIME.h + 10) }, IDLE_INPUT, [p], BOUNDS);
    expect(b.onGround).toBe(false);
  });

  it('platforms at the same height side by side: walking across keeps the body grounded', () => {
    const ps = [rect(0, 700, 200, 20), rect(200, 700, 200, 20)];
    let b = settle({ ...newBody(100, 300) }, ps);
    for (let i = 0; i < 40; i++) {
      b = step(b, input({ right: true }), ps, BOUNDS);
      expect(b.onGround).toBe(true);
      expect(b.y).toBe(700 - SLIME.h);
    }
    expect(b.x).toBeGreaterThan(200);
  });

  it('exactly touching an edge is not standing on it', () => {
    const p = rect(100, 700, 200, 20);
    const touchingRight = step({ ...newBody(100 - SLIME.w, 600) }, IDLE_INPUT, [p], BOUNDS); // box right edge == platform left edge
    expect(touchingRight.onGround).toBe(false);
    const touchingLeft = step({ ...newBody(300, 600 - 30) }, IDLE_INPUT, [p], BOUNDS); // box left edge == platform right edge
    expect(touchingLeft.onGround).toBe(false);
    const sliver = settle({ ...newBody(300 - 1, 300) }, [p]); // 1 px on it: less than MIN_STAND_OVERLAP_PX, no levitating
    expect(sliver.y).toBe(FLOOR_Y);
    const enough = settle({ ...newBody(300 - MIN_STAND_OVERLAP_PX, 300) }, [p]);
    expect(enough.y).toBe(700 - SLIME.h);
    const left = settle({ ...newBody(100 - SLIME.w + MIN_STAND_OVERLAP_PX, 300) }, [p]);
    expect(left.y).toBe(700 - SLIME.h);
    const narrow = rect(500, 700, 4, 20); // narrower than the minimum: fully covering it counts
    expect(settle({ ...newBody(490, 300) }, [narrow]).y).toBe(700 - SLIME.h);
  });

  it('rides up: a platform that moves up by up to RIDE_UP_PX under a standing body carries it; more makes it fall through', () => {
    const p = rect(0, 700, 400, 20);
    const standing = settle({ ...newBody(100, 300) }, [p]);
    const up3 = step(standing, IDLE_INPUT, [rect(0, 700 - RIDE_UP_PX + 1, 400, 20)], BOUNDS);
    expect(up3.onGround).toBe(true);
    expect(up3.y).toBe(700 - RIDE_UP_PX + 1 - SLIME.h);
    const upMore = step(standing, IDLE_INPUT, [rect(0, 700 - RIDE_UP_PX - 3, 400, 20)], BOUNDS);
    expect(upMore.onGround).toBe(false);
    // an airborne body (falling) is not pulled up by the tolerance
    const falling = step({ ...newBody(100, 700 - SLIME.h + 2), vy: 100 }, IDLE_INPUT, [p], BOUNDS);
    expect(falling.onGround).toBe(false);
  });

  it('non-finite body fields are reset to a finite state instead of poisoning the run', () => {
    const bad: Body = { x: NaN, y: Infinity, vx: NaN, vy: -Infinity, onGround: true, dropping: NaN, coyote: NaN, buffer: NaN };
    let b = step(bad, input({ right: true, jump: true }), [], BOUNDS);
    for (let i = 0; i < 100; i++) b = step(b, input({ right: true }), [], BOUNDS);
    for (const v of [b.x, b.y, b.vx, b.vy, b.dropping]) expect(Number.isFinite(v)).toBe(true);
    expect(b.y).toBe(FLOOR_Y);
  });
});

describe('advance (fixed timestep)', () => {
  const platforms = [rect(0, 800, 500, 20), rect(300, 650, 400, 20)];
  const start = (): Body => settle({ ...newBody(100, 300) }, platforms);
  const hop = input({ right: true, jump: true });

  function simulate(deltas: number[], inp = hop): Body {
    let body = start();
    let acc = 0;
    for (const d of deltas) ({ body, acc } = advance(body, inp, platforms, BOUNDS, d, acc));
    return body;
  }
  const uniform = (hz: number) => Array.from({ length: hz }, () => 1000 / hz);

  it('gives the same position for 60, 120 and 30 Hz frame deltas over 1 s', () => {
    const ref = simulate(uniform(60));
    expect(ref.x).toBeGreaterThan(start().x); // it actually moved
    for (const hz of [120, 30, 144, 50]) {
      const b = simulate(uniform(hz));
      expect(b).toEqual(ref); // same number of identical steps: bit-equal
    }
  });

  it('gives the same position for irregular deltas that sum to 1 s', () => {
    const ref = simulate(uniform(60));
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const deltas: number[] = [];
    let sum = 0;
    while (sum < 990) {
      const d = 1 + rnd() * 30;
      deltas.push(d);
      sum += d;
    }
    deltas.push(1000 - sum);
    expect(simulate(deltas)).toEqual(ref);
  });

  it('carries the remainder: sub-step deltas accumulate into steps', () => {
    const a = advance(start(), hop, platforms, BOUNDS, 10, 0);
    expect(a.body).toEqual(start());
    expect(a.acc).toBe(10);
    const b = advance(a.body, hop, platforms, BOUNDS, 10, a.acc);
    expect(b.body).toEqual(step(start(), hop, platforms, BOUNDS));
    expect(b.acc).toBeCloseTo(20 - STEP_MS, 9);
  });

  it('caps the substeps for a huge elapsedMs (hidden tab) and drops the backlog', () => {
    const r = advance(start(), hop, platforms, BOUNDS, 5000, 0);
    expect(r.body).toEqual(run(start(), hop, platforms, MAX_SUBSTEPS));
    expect(r.acc).toBeLessThan(STEP_MS);
    expect(r.steps).toBe(MAX_SUBSTEPS);
    expect(MAX_SUBSTEPS).toBe(5);
    const r2 = advance(r.body, hop, platforms, BOUNDS, 0, r.acc);
    expect(r2.body).toEqual(r.body); // no hidden backlog replayed
  });

  it('ignores NaN, Infinity and negative elapsed values', () => {
    for (const d of [NaN, -50, Infinity]) {
      const r = advance(start(), hop, platforms, BOUNDS, d, 3);
      expect(Number.isFinite(r.acc)).toBe(true);
      expect(Number.isFinite(r.body.x) && Number.isFinite(r.body.y)).toBe(true);
    }
    expect(advance(start(), hop, platforms, BOUNDS, NaN, 3)).toEqual({ body: start(), acc: 3, steps: 0 });
  });
});

describe('property: random inputs for 10 000 steps', () => {
  function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  for (const seed of [1, 2, 3, 42, 2026]) {
    it(`seed ${seed}: finite, inside bounds, never below the floor`, () => {
      const rnd = mulberry32(seed);
      const bounds: Bounds = { minX: 50, maxX: 950, floorY: 2000 };
      const platforms: Rect[] = Array.from({ length: 40 }, () => ({
        x: rnd() * 900,
        y: 100 + rnd() * 1850,
        w: 60 + rnd() * 340,
        h: rnd() < 0.3 ? 1 : 1 + rnd() * 99,
      }));
      let body: Body = newBody(100 + rnd() * 700, 0);
      let inp = IDLE_INPUT;
      for (let i = 0; i < 10_000; i++) {
        if (i % 7 === 0) inp = { left: rnd() < 0.4, right: rnd() < 0.4, jump: rnd() < 0.3, down: rnd() < 0.2 };
        body = step(body, inp, platforms, bounds);
        for (const v of [body.x, body.y, body.vx, body.vy, body.dropping]) {
          expect(Number.isFinite(v)).toBe(true);
        }
        expect(body.x).toBeGreaterThanOrEqual(bounds.minX);
        expect(body.x + SLIME.w).toBeLessThanOrEqual(bounds.maxX + 1e-9);
        expect(body.y + SLIME.h).toBeLessThanOrEqual(bounds.floorY + 1e-9);
        if (body.onGround) {
          // no phantom grounding: the feet are on the floor or on the top of a platform under the box
          const bottom = body.y + SLIME.h;
          const supported =
            Math.abs(bottom - bounds.floorY) < 1e-9 ||
            platforms.some((p) => Math.abs(bottom - p.y) < 1e-9 && body.x < p.x + p.w && body.x + SLIME.w > p.x);
          expect(supported).toBe(true);
        }
      }
    });
  }

  it('the same seed gives the same final body (deterministic)', () => {
    const go = () => {
      const rnd = mulberry32(99);
      let body: Body = newBody(300, 0);
      let inp = IDLE_INPUT;
      for (let i = 0; i < 5000; i++) {
        if (i % 5 === 0) inp = { left: rnd() < 0.4, right: rnd() < 0.4, jump: rnd() < 0.3, down: rnd() < 0.2 };
        body = step(body, inp, [rect(100, 500), rect(400, 800)], BOUNDS);
      }
      return body;
    };
    expect(go()).toEqual(go());
  });
});
