// Game physics (D24, D31): pure, deterministic, no DOM, no imports.
//
// Coordinates: PAGE coordinates in CSS pixels, y grows downward. `Body.x, Body.y` is the TOP-LEFT of the slime's
// collision box (SLIME.w x SLIME.h). Positions may be fractional; the renderer rounds.
//
// The world is advanced in fixed STEP_MS steps (`step`), so the jump feels the same at 60 and 120 Hz. `advance` turns
// variable frame times into whole steps. Velocity is in px/s, timers in ms.

export type Rect = { x: number; y: number; w: number; h: number };

export type Body = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  /** Countdown in ms. While > 0, platforms less than DROP_TOLERANCE_PX below `dropFrom` (the ledge being left) are ignored. */
  dropping: number;
  /** Optional (Task 9.1 addition): ms left in which a jump is still allowed after leaving a ledge. Absent = 0. */
  coyote?: number;
  /** Optional (Task 9.1 addition): ms left in which an earlier jump press is still honoured on landing. Absent = 0. */
  buffer?: number;
  /** Optional (fix round 1): the body's bottom y when the current drop started; absent when not dropping. */
  dropFrom?: number;
  /** Optional (fix round 1): `input.jump` of the previous step, for edge-triggered jumps. Absent = false. */
  jumpHeld?: boolean;
};

/**
 * Keys for the step. `jump` is EDGE-triggered by the physics (the Body remembers the previous value): holding it jumps
 * once, never bunny-hops. The game layer must therefore latch each key-down for at least one step: keep `jump: true`
 * until an `advance` call reports `steps > 0` (at 120 Hz a frame can run no step).
 */
export type Input = { left: boolean; right: boolean; jump: boolean; down: boolean };

/** `minX`/`maxX`: the slime's box (left edge >= minX, right edge <= maxX). `floorY`: the castle ground, the box's bottom never passes it. */
export type Bounds = { minX: number; maxX: number; floorY: number };

export const STEP_MS = 1000 / 60;
const DT = STEP_MS / 1000;

export const SLIME = { w: 48, h: 33 } as const;

/** px/s^2 */
export const GRAVITY = 2400;
/** Launch speed, px/s (upwards). */
export const JUMP_SPEED = 850;
/** The apex of a jump from flat ground: v^2 / 2g (about 150.5). Positions are integrated exactly (see `step`), so sampled apexes match within 0.1 px. */
export const JUMP_HEIGHT_PX = (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY);
/** Horizontal speed, px/s. */
export const MOVE_SPEED = 310;
/** Horizontal acceleration and deceleration, px/s^2: full speed in 0.1 s (a short ramp, still arcade-like). */
export const MOVE_ACCEL = 3100;
/** Terminal fall speed, px/s. The clamp is applied to the velocity after a step, so the effective maximum is about 1520 px/s (about 25 px per step). */
export const MAX_FALL_SPEED = 1500;

export const DROP_MS = 200;
/**
 * A drop ignores the ledge the slime stands on and any platform whose top is LESS than this below the feet at the
 * moment of the drop ("the same ledge"). A platform 6 px or more below is a different one and is landable, so a
 * single ↓ always lands on the next text line (28 to 40 px pitch).
 */
export const DROP_TOLERANCE_PX = 6;
/** The box must overlap a platform by at least this many px (or all of a narrower platform) to land on it: no levitating on text ends. */
export const MIN_STAND_OVERLAP_PX = 6;
/** A grounded body whose platform moved up by this much or less is carried up instead of falling through (layout shifts, 9.2). */
export const RIDE_UP_PX = 4;
export const COYOTE_MS = 80;
export const JUMP_BUFFER_MS = 100;

/** Most steps one `advance` call runs (5 frames' worth); the rest of a long frame is dropped, not replayed (no spiral of death). */
export const MAX_SUBSTEPS = 5;

/** Slack for float comparisons of "was above the platform top". */
const EPS = 1e-6;

export const IDLE_INPUT: Input = { left: false, right: false, jump: false, down: false };

/** A body at rest in the air at (x, y); it settles on the first platform or the floor below it. */
export function newBody(x: number, y: number): Body {
  return { x, y, vx: 0, vy: 0, onGround: false, dropping: 0, coyote: 0, buffer: 0 };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * One fixed step. One-way platforms: a platform is hit only by a body that is moving down and whose previous bottom was
 * at or above its top, tested on the segment between the previous and new bottom (so a fast fall cannot tunnel, and
 * the platform's height does not matter). Platforms have no sides or undersides. Horizontal overlap is strict: a box
 * that only touches an edge is not on the platform. The floor is hard and always on.
 */
export function step(body: Body, input: Input, platforms: Rect[], bounds: Bounds): Body {
  // A non-finite field (a bug upstream) is reset to a finite state so one bad value cannot poison the run: x -> minX, y -> standing on the floor, velocities and timers -> 0.
  const fin = (v: number | undefined, d: number) => (v !== undefined && Number.isFinite(v) ? v : d);
  const bx = fin(body.x, bounds.minX);
  const by = fin(body.y, bounds.floorY - SLIME.h);
  const bvx = fin(body.vx, 0);
  const bvy = fin(body.vy, 0);
  const prevBottom = by + SLIME.h;

  // Timers. A jump press is an EDGE (up -> down); it is remembered for JUMP_BUFFER_MS.
  let coyote = body.onGround ? COYOTE_MS : Math.max(0, fin(body.coyote, 0) - STEP_MS);
  const edge = input.jump && !body.jumpHeld;
  let buffer = edge ? JUMP_BUFFER_MS : Math.max(0, fin(body.buffer, 0) - STEP_MS);
  let dropping = Math.max(0, fin(body.dropping, 0));
  let dropFrom: number | undefined = body.dropFrom !== undefined && Number.isFinite(body.dropFrom) ? body.dropFrom : undefined;
  let dropStarted = false;
  if (input.down && body.onGround) {
    dropping = DROP_MS;
    dropFrom = prevBottom;
    dropStarted = true;
    coyote = 0;
    buffer = 0;
  } else {
    dropping = Math.max(0, dropping - STEP_MS);
    if (dropping === 0) dropFrom = undefined;
  }

  // Horizontal: approach the target speed (left and right cancel), then clamp to the column.
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const target = dir * MOVE_SPEED;
  const dv = MOVE_ACCEL * DT;
  let vx = bvx < target ? Math.min(bvx + dv, target) : Math.max(bvx - dv, target);
  let x = bx + vx * DT;
  const lo = bounds.minX;
  const hi = Math.max(bounds.minX, bounds.maxX - SLIME.w);
  const cx = clamp(x, lo, hi);
  if (cx !== x) vx = 0;
  x = cx;

  // Jump.
  let vy = bvy;
  if (!dropStarted && coyote > 0 && buffer > 0) {
    vy = -JUMP_SPEED;
    coyote = 0;
    buffer = 0;
  }

  // Vertical: exact integration of constant acceleration over the step, so sampled positions lie on the parabola.
  // (The terminal-speed clamp comes after the position update: see MAX_FALL_SPEED.)
  const dy = vy * DT + 0.5 * GRAVITY * DT * DT;
  vy = Math.min(vy + GRAVITY * DT, MAX_FALL_SPEED);
  const newBottom = prevBottom + dy;

  // Landing: the highest surface crossed this step. The floor is the fallback.
  let landTop = Infinity;
  if (dy > 0) {
    const left = x;
    const right = x + SLIME.w;
    for (const p of platforms) {
      const top = p.y;
      const overlap = Math.min(right, p.x + p.w) - Math.max(left, p.x);
      if (!(overlap > 0 && overlap >= Math.min(MIN_STAND_OVERLAP_PX, p.w))) continue;
      if (!(prevBottom <= top + (body.onGround ? RIDE_UP_PX : 0) + EPS && newBottom >= top)) continue;
      if (dropping > 0 && dropFrom !== undefined && top < dropFrom + DROP_TOLERANCE_PX) continue;
      if (top < landTop) landTop = top;
    }
  }
  if (newBottom >= bounds.floorY && bounds.floorY < landTop) landTop = bounds.floorY;

  if (landTop !== Infinity) {
    return { x, y: landTop - SLIME.h, vx, vy: 0, onGround: true, dropping: 0, coyote, buffer, jumpHeld: input.jump };
  }
  const airborne: Body = { x, y: by + dy, vx, vy, onGround: false, dropping, coyote, buffer, jumpHeld: input.jump };
  if (dropFrom !== undefined) airborne.dropFrom = dropFrom;
  return airborne;
}

/**
 * Fixed-timestep accumulator. Adds `elapsedMs` to `acc`, runs as many whole steps as fit with `input` held for the
 * whole call, and returns the remainder. At most MAX_SUBSTEPS steps run; a longer backlog (hidden tab, long GC
 * pause) is discarded, so the body never catches up in one go. `steps` is how many ran: the caller keeps a key-down latched (esp. `jump`) until a call with `steps > 0`. Non-finite or negative `elapsedMs` counts as 0.
 */
export function advance(
  body: Body,
  input: Input,
  platforms: Rect[],
  bounds: Bounds,
  elapsedMs: number,
  acc: number,
): { body: Body; acc: number; steps: number } {
  const add = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  let a = Number.isFinite(acc) && acc > 0 ? acc : 0;
  a += add;
  let b = body;
  let n = 0;
  // 1e-9 so that 60 deltas of 1000/60 ms always make 60 steps despite float error.
  while (a >= STEP_MS - 1e-9) {
    if (n === MAX_SUBSTEPS) return { body: b, acc: 0, steps: n };
    b = step(b, input, platforms, bounds);
    a -= STEP_MS;
    n++;
  }
  return { body: b, acc: Math.max(0, a), steps: n };
}
