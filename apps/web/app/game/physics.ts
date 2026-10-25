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
  /** Countdown in ms. While > 0 the platform under the body (and any within DROP_TOLERANCE_PX of its feet) is ignored. */
  dropping: number;
  /** Optional (Task 9.1 addition): ms left in which a jump is still allowed after leaving a ledge. Absent = 0. */
  coyote?: number;
  /** Optional (Task 9.1 addition): ms left in which an earlier jump press is still honoured on landing. Absent = 0. */
  buffer?: number;
};

/** Held keys for the step. `jump` held on the ground jumps again on landing (bunny hop); the game layer latches a tap for at least one step. */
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
/** Terminal fall speed, px/s (keeps a long fall readable and the per-step travel small). */
export const MAX_FALL_SPEED = 1500;

export const DROP_MS = 200;
/** Platforms whose top is this close below the feet when `dropping` count as "the current platform". */
export const DROP_TOLERANCE_PX = 6;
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
  // Timers.
  let coyote = body.onGround ? COYOTE_MS : Math.max(0, (body.coyote ?? 0) - STEP_MS);
  let buffer = input.jump ? JUMP_BUFFER_MS : Math.max(0, (body.buffer ?? 0) - STEP_MS);
  let dropping = body.dropping;
  let dropStarted = false;
  if (input.down && body.onGround) {
    dropping = DROP_MS;
    dropStarted = true;
    coyote = 0;
    buffer = 0;
  } else {
    dropping = Math.max(0, dropping - STEP_MS);
  }

  // Horizontal: approach the target speed (left and right cancel), then clamp to the column.
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const target = dir * MOVE_SPEED;
  const dv = MOVE_ACCEL * DT;
  let vx = body.vx < target ? Math.min(body.vx + dv, target) : Math.max(body.vx - dv, target);
  let x = body.x + vx * DT;
  const lo = bounds.minX;
  const hi = Math.max(bounds.minX, bounds.maxX - SLIME.w);
  const cx = clamp(x, lo, hi);
  if (cx !== x) vx = 0;
  x = cx;

  // Jump.
  let vy = body.vy;
  if (!dropStarted && coyote > 0 && buffer > 0) {
    vy = -JUMP_SPEED;
    coyote = 0;
    buffer = 0;
  }

  // Vertical: exact integration of constant acceleration over the step, so sampled positions lie on the parabola.
  const prevBottom = body.y + SLIME.h;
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
      if (!(left < p.x + p.w && right > p.x)) continue;
      if (!(prevBottom <= top + EPS && newBottom >= top)) continue;
      if (dropping > 0 && top < prevBottom + DROP_TOLERANCE_PX) continue;
      if (top < landTop) landTop = top;
    }
  }
  if (newBottom >= bounds.floorY && bounds.floorY < landTop) landTop = bounds.floorY;

  if (landTop !== Infinity) {
    return { x, y: landTop - SLIME.h, vx, vy: 0, onGround: true, dropping: dropStarted ? dropping : 0, coyote, buffer };
  }
  return { x, y: body.y + dy, vx, vy, onGround: false, dropping, coyote, buffer };
}

/**
 * Fixed-timestep accumulator. Adds `elapsedMs` to `acc`, runs as many whole steps as fit with `input` held for the
 * whole call, and returns the remainder. At most MAX_SUBSTEPS steps run; a longer backlog (hidden tab, long GC
 * pause) is discarded, so the body never catches up in one go. Non-finite or negative `elapsedMs` counts as 0.
 */
export function advance(
  body: Body,
  input: Input,
  platforms: Rect[],
  bounds: Bounds,
  elapsedMs: number,
  acc: number,
): { body: Body; acc: number } {
  const add = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  let a = Number.isFinite(acc) && acc > 0 ? acc : 0;
  a += add;
  let b = body;
  let n = 0;
  // 1e-9 so that 60 deltas of 1000/60 ms always make 60 steps despite float error.
  while (a >= STEP_MS - 1e-9) {
    if (n === MAX_SUBSTEPS) return { body: b, acc: 0 };
    b = step(b, input, platforms, bounds);
    a -= STEP_MS;
    n++;
  }
  return { body: b, acc: Math.max(0, a) };
}
