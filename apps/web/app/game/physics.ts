// Game physics (D24, D31): pure, deterministic, no DOM, no imports.
// Page coordinates in CSS px, y down; Body x/y is the top-left of the SLIME box; velocity px/s, timers ms.

export type Rect = { x: number; y: number; w: number; h: number };

export type Body = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  /** ms left in which platforms less than DROP_TOLERANCE_PX below `dropFrom` are ignored */
  dropping: number;
  /** ms left to still jump after leaving a ledge */
  coyote?: number;
  /** ms left to honour an earlier jump press on landing */
  buffer?: number;
  /** bottom y when the current drop started */
  dropFrom?: number;
  /** previous step's `input.jump`, for edge-triggered jumps */
  jumpHeld?: boolean;
};

/** `jump` is edge-triggered: the game layer must latch a key-down until `advance` reports steps > 0. */
export type Input = { left: boolean; right: boolean; jump: boolean; down: boolean };

/** The slime box must stay within minX..maxX; its bottom never passes floorY. */
export type Bounds = { minX: number; maxX: number; floorY: number };

export const STEP_MS = 1000 / 60;
const DT = STEP_MS / 1000;

export const SLIME = { w: 48, h: 33 } as const;

/** px/s^2 */
export const GRAVITY = 2400;
/** Launch speed, px/s (upwards). */
export const JUMP_SPEED = 850;
/** v^2 / 2g; positions are integrated exactly (see `step`) so sampled apexes match within 0.1 px. */
export const JUMP_HEIGHT_PX = (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY);
/** Horizontal speed, px/s. */
export const MOVE_SPEED = 310;
/** px/s^2: full speed in 0.1 s */
export const MOVE_ACCEL = 3100;
/** px/s; the clamp follows the step, so the effective max is ~1520 (about 25 px/step). */
export const MAX_FALL_SPEED = 1500;

export const DROP_MS = 200;
/** Platforms this close below the feet count as the same ledge; 6 px+ is the next text line. */
export const DROP_TOLERANCE_PX = 6;
/** Minimum overlap (or the whole narrower platform) to land: no levitating on text ends. */
export const MIN_STAND_OVERLAP_PX = 6;
/** A grounded body whose platform moved up this much or less is carried up (layout shifts). */
export const RIDE_UP_PX = 4;
export const COYOTE_MS = 80;
export const JUMP_BUFFER_MS = 100;

/** Cap per `advance` call; the rest of a long frame is dropped (no spiral of death). */
export const MAX_SUBSTEPS = 5;

/** float slack for "was above the platform top" */
const EPS = 1e-6;

export const IDLE_INPUT: Input = { left: false, right: false, jump: false, down: false };

/** A body at rest in the air at (x, y); it settles on the first platform or the floor below it. */
export function newBody(x: number, y: number): Body {
  return { x, y, vx: 0, vy: 0, onGround: false, dropping: 0, coyote: 0, buffer: 0 };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** One fixed step; one-way platforms hit by segment crossing (no tunnelling), floor hard. */
export function step(body: Body, input: Input, platforms: Rect[], bounds: Bounds): Body {
  // reset non-finite fields so one bad value cannot poison the run
  const fin = (v: number | undefined, d: number) => (v !== undefined && Number.isFinite(v) ? v : d);
  const bx = fin(body.x, bounds.minX);
  const by = fin(body.y, bounds.floorY - SLIME.h);
  const bvx = fin(body.vx, 0);
  const bvy = fin(body.vy, 0);
  const prevBottom = by + SLIME.h;

  // Timers (a jump press is an edge, buffered).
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

  // Horizontal: approach target speed, clamp to the column.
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

  // Vertical: exact integration over the step, so samples lie on the parabola (terminal clamp comes after).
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

/** Fixed-timestep accumulator: at most MAX_SUBSTEPS steps, longer backlog discarded. */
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
  // 1e-9: 60 deltas of 1000/60 ms must make 60 steps
  while (a >= STEP_MS - 1e-9) {
    if (n === MAX_SUBSTEPS) return { body: b, acc: 0, steps: n };
    b = step(b, input, platforms, bounds);
    a -= STEP_MS;
    n++;
  }
  return { body: b, acc: Math.max(0, a), steps: n };
}
