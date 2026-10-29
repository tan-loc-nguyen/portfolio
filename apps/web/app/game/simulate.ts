// Test-only simulation helpers (Task 9.2, review issue 11): a scripted bot and a jump-reachability graph, both driven
// through the REAL physics (`advance` / `step`), so they cannot cheat. Nothing in the app imports this file.
import { advance, IDLE_INPUT, JUMP_HEIGHT_PX, MIN_STAND_OVERLAP_PX, SLIME, STEP_MS, step, type Body, type Bounds, type Input, type Rect } from './physics';
import { CLIMB_NEAR_PX, findUnclimbable, reachesCastle } from './platforms';

export type BotPhase = 'walk' | 'drop' | 'fall' | 'unstick' | 'done';
export type BotMemory = { x: number; y: number; still: number; phase: BotPhase };
export const newBotMemory = (): BotMemory => ({ x: NaN, y: NaN, still: 0, phase: 'fall' });

/** The bot walks to an edge only when it is this close; otherwise it presses down and drifts toward the castle. */
const EDGE_WALK_PX = 120;
/** Standing still this long (steps) on a platform: press down. */
const STUCK_STEPS = 60;

/**
 * One decision per step, from what a player can see (body, platforms, castle). The castle is at the BOTTOM of the page, so the bot
 * only travels down: toward the castle's x it walks to a platform edge and falls off it, or presses down to drop through when
 * the edge is far, and presses down after standing still for 1 s (a platform that runs into the column wall). It never jumps:
 * going down needs no jump (jumping up is the climb-back rule's job, see `reachablePlatforms`).
 */
export function botInput(body: Body, platforms: Rect[], castle: Rect, mem: BotMemory = newBotMemory()): Input {
  if (reachesCastle(body, castle)) {
    mem.phase = 'done';
    return IDLE_INPUT;
  }
  const moved = Math.abs(body.x - mem.x) > 0.01 || Math.abs(body.y - mem.y) > 0.01;
  mem.still = moved ? 0 : mem.still + 1;
  mem.x = body.x;
  mem.y = body.y;
  const castleX = castle.x + castle.w / 2;
  const cx = body.x + SLIME.w / 2;
  const toward = Math.abs(castleX - cx) < 4 ? 0 : Math.sign(castleX - cx);
  const steer = { left: toward < 0, right: toward > 0 };
  if (!body.onGround) {
    mem.phase = 'fall';
    return { ...IDLE_INPUT, ...steer };
  }
  const feet = body.y + SLIME.h;
  if (feet >= castle.y + castle.h - 1e-6) {
    mem.phase = 'walk'; // on the castle ground
    return { ...IDLE_INPUT, ...steer };
  }
  if (mem.still >= STUCK_STEPS) {
    mem.phase = 'unstick';
    return { ...IDLE_INPUT, ...steer, down: true };
  }
  // Distance to walk until the box no longer stands on any platform it is on (their union's edge in the heading).
  let edge = toward > 0 ? -Infinity : Infinity;
  for (const p of platforms) {
    if (Math.abs(p.y - feet) > 1e-6) continue;
    if (Math.min(body.x + SLIME.w, p.x + p.w) - Math.max(body.x, p.x) < Math.min(MIN_STAND_OVERLAP_PX, p.w)) continue;
    edge = toward > 0 ? Math.max(edge, p.x + p.w) : Math.min(edge, p.x);
  }
  const dist = toward > 0 ? edge - MIN_STAND_OVERLAP_PX - body.x : toward < 0 ? body.x + SLIME.w - MIN_STAND_OVERLAP_PX - edge : Infinity;
  if (toward !== 0 && dist <= EDGE_WALK_PX) {
    mem.phase = 'walk';
    return { ...IDLE_INPUT, ...steer };
  }
  mem.phase = 'drop';
  return { ...IDLE_INPUT, ...steer, down: true };
}

export type BotRun = { reached: boolean; seconds: number; last: { x: number; y: number }; phase: BotPhase };

/** Runs the bot at 60 Hz through `advance` until it reaches the castle or `maxSeconds` of simulated time pass. */
export function runBot(world: { platforms: Rect[]; bounds: Bounds; castle: Rect; start: Body }, maxSeconds = 120): BotRun {
  let body = world.start;
  let acc = 0;
  const mem = newBotMemory();
  const maxSteps = Math.ceil((maxSeconds * 1000) / STEP_MS);
  for (let i = 0; i < maxSteps; i++) {
    const input = botInput(body, world.platforms, world.castle, mem);
    if (mem.phase === 'done') return { reached: true, seconds: (i * STEP_MS) / 1000, last: { x: body.x, y: body.y }, phase: 'done' };
    ({ body, acc } = advance(body, input, world.platforms, world.bounds, STEP_MS, acc));
  }
  return { reached: false, seconds: maxSeconds, last: { x: body.x, y: body.y }, phase: mem.phase };
}

// ---------------------------------------------------------------------------------------------------------------------
// Jump reachability: which platforms can a player actually get to from the start, with walking, jumping (with air control)
// and dropping? Edges come from simulating the real `step` from sample positions on every platform.

const SAMPLE_FRACTIONS = [0, 0.3, 0.7, 1];

/** Indices (into `platforms`) of the platforms reachable from the platform the start body stands on. The floor must be in `platforms` as a rect at `floorY`. */
export function reachablePlatforms(platforms: Rect[], bounds: Bounds, start: Body): Set<number> {
  const feetOf = (b: Body) => b.y + SLIME.h;
  const supportOf = (b: Body, near: Rect[], all: Rect[]): number => {
    for (const p of near) {
      if (Math.abs(p.y - feetOf(b)) < 1e-6 && Math.min(b.x + SLIME.w, p.x + p.w) - Math.max(b.x, p.x) >= Math.min(MIN_STAND_OVERLAP_PX, p.w)) return all.indexOf(p);
    }
    return -1;
  };
  const first = supportOf(start, platforms, platforms);
  const seen = new Set<number>(first >= 0 ? [first] : []);
  const queue = first >= 0 ? [first] : [];
  while (queue.length > 0) {
    const i = queue.pop()!;
    const p = platforms[i]!;
    const near = platforms.filter((q) => q.y > p.y - 260 && q.y < p.y + 3000 && q.x < p.x + p.w + 420 && q.x + q.w > p.x - 420);
    const lo = Math.max(bounds.minX, p.x - (SLIME.w - MIN_STAND_OVERLAP_PX));
    const hi = Math.min(bounds.maxX - SLIME.w, p.x + p.w - MIN_STAND_OVERLAP_PX);
    if (hi < lo) continue;
    for (const f of SAMPLE_FRACTIONS) {
      const x = lo + (hi - lo) * f;
      for (const dir of [-1, 0, 1]) {
        for (const action of ['jump', 'walk', 'drop'] as const) {
          for (const hold of [12, 200]) {
            let b: Body = { x, y: p.y - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0 };
            let left = false;
            for (let s = 0; s < 200; s++) {
              const held = s < hold;
              const input: Input = { left: held && dir < 0, right: held && dir > 0, jump: action === 'jump' && s < 2, down: action === 'drop' && s < 2 };
              b = step(b, input, near, bounds);
              if (!b.onGround) left = true;
              if (b.onGround && (left || action === 'walk') && s > 0) {
                const j = supportOf(b, near, platforms);
                if (j >= 0 && j !== i) {
                  if (!seen.has(j)) {
                    seen.add(j);
                    queue.push(j);
                  }
                  break;
                }
                if (left) break;
              }
            }
          }
        }
      }
    }
  }
  return seen;
}

const overlaps = (b: Body, c: Rect) => b.x < c.x + c.w && b.x + SLIME.w > c.x && b.y < c.y + c.h && b.y + SLIME.h > c.y;

/**
 * True when a body standing on `p` can touch the collectible `c` with ONE jump, by the real physics: it stands on p at a few places
 * (always including the one centred under `c`), jumps with the key held or released early, steers left, right or not at all in the
 * air, and the box must overlap `c` at some step. Only `p` is in the world (a platform in between would only help).
 */
export function collectibleJumpReachable(c: Rect, p: Rect, bounds: Bounds): boolean {
  const lo = Math.max(bounds.minX, p.x - (SLIME.w - MIN_STAND_OVERLAP_PX));
  const hi = Math.min(bounds.maxX - SLIME.w, p.x + p.w - MIN_STAND_OVERLAP_PX);
  if (hi < lo) return false;
  const under = Math.min(hi, Math.max(lo, c.x + c.w / 2 - SLIME.w / 2));
  const world: Bounds = { minX: bounds.minX, maxX: bounds.maxX, floorY: p.y + 2000 };
  for (const x of [under, lo, (lo + hi) / 2, hi]) {
    for (const dir of [0, -1, 1]) {
      for (const hold of [12, 200]) {
        let b: Body = { x, y: p.y - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0 };
        for (let s = 0; s < 120; s++) {
          const held = s < hold;
          b = step(b, { left: held && dir < 0, right: held && dir > 0, jump: s < 40, down: false }, [p], world);
          if (overlaps(b, c)) return true;
          if (s > 5 && b.onGround) break;
        }
      }
    }
  }
  return false;
}

/** True when the collectible can be touched, by one real jump, from a platform the player can reach (`reachable`: indices into `platforms`, see `reachablePlatforms`). */
export function collectibleReachable(c: Rect, platforms: Rect[], reachable: Set<number>, bounds: Bounds): boolean {
  for (const i of reachable) {
    const p = platforms[i]!;
    if (p.y - c.y < 0 || p.y - c.y > 2 * JUMP_HEIGHT_PX || p.x > c.x + c.w || p.x + p.w < c.x) continue; // cheap prefilter: below the gem, within reach, under it
    if (collectibleJumpReachable(c, p, bounds)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------------
// Gaps (D33): the page is the level and there are no stones, so some platforms have nothing within climbing reach above them. That is
// allowed (climbing back is never required: the visitor can always drop to the castle), but it is the to-do list for designing stones
// once the content is final, and the input of the dev gap report.

export type Gap = {
  label: string;
  x: number;
  y: number;
  w: number;
  /** Vertical distance to the nearest platform above that is near horizontally; null when there is none. */
  rise: number | null;
  /** The label of that platform; null when there is none. */
  above: string | null;
};

const xGap = (a: Rect, b: Rect) => Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));

/** The platforms (the castle ground included) that break D31's climb rule: no platform within 0.8 jump heights above, near horizontally. Top to bottom. */
export function climbGaps(platforms: readonly (Rect & { label?: string })[], bounds: Bounds, jumpHeight: number = JUMP_HEIGHT_PX): Gap[] {
  const floor: Rect & { label?: string } = { x: bounds.minX, y: bounds.floorY, w: Math.max(1, bounds.maxX - bounds.minX), h: 10, label: 'castle ground' };
  const all = [...platforms, floor];
  return findUnclimbable(all, jumpHeight)
    .map((p) => {
      let rise: number | null = null;
      let above: string | null = null;
      for (const q of all) {
        const r = p.y - q.y;
        if (r >= 1 && xGap(p, q) <= CLIMB_NEAR_PX && (rise === null || r < rise)) {
          rise = r;
          above = q.label ?? '';
        }
      }
      return { label: (p as { label?: string }).label ?? '', x: p.x, y: p.y, w: p.w, rise, above };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);
}
