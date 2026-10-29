// Opt-in safety net for the climb-back rule (Task 9.3, D31). D33 made the page the level and turned the net OFF by default
// (`createGame(..., { autoStones: true })` switches it on; `pnpm -F @portfolio/web game:report` lists the gaps it would fill, the
// to-do list for designing stones once the content is final). When on, the controller runs this pure function on the resolved world
// after every measure: it checks D31's rule (`findUnclimbable`) and, for each offender, inserts a fallback stepping stone, then drops
// collectibles nobody could touch. No DOM, deterministic.
import { JUMP_HEIGHT_PX, type Bounds, type Rect } from './physics';
import { CLIMB_FRACTION, findUnclimbable } from './platforms';

/** Drawn thickness of a stone (physics ignores it: platforms are one-way tops). */
export const EXTRA_PLATFORM_H = 10;
/** Fallback stone width. */
export const STONE_W = 140;
/** A stone sits this fraction of the jump height above the offender's top (inside the 0.8 climb rule). */
export const STONE_RISE_FRACTION = 0.6;
/**
 * A stone's top keeps at least this much vertical distance from the top of any platform it overlaps horizontally: closer than
 * DROP_TOLERANCE_PX (6) and a drop through one would treat the other as the same ledge (physics.ts); 12 leaves a margin.
 */
export const STONE_CLEARANCE_PX = 12;
/** Upper bound on added stones: a hopeless layout stops here instead of looping (the result is then best effort). */
export const MAX_STONES = 60;

/** Rises and sideways shifts tried, in order, when the default spot is crowded. */
const RISE_TRIES = [0.6, 0.5, 0.7, 0.55, 0.65, 0.75];
const SHIFT_TRIES = [0, -80, 80, -160, 160];

/** `collectibles` may carry extra fields (the stable `id` of collectibles.ts): the same objects come back, so ids are preserved. */
export type SafetyWorld<C extends Rect = Rect> = { platforms: Rect[]; collectibles: C[]; bounds: Bounds; floorY?: number };
export type SafetyResult<C extends Rect = Rect> = {
  /** The input platforms followed by the added stones. */
  platforms: Rect[];
  /** The input collectibles minus the dropped ones, the same objects (so each keeps its id; drop is by identity, never by position). */
  collectibles: C[];
  added: Rect[];
  droppedCollectibles: number;
  /** False when the rule still fails at the end (the stone cap was hit): 9.4 should log it. */
  climbable: boolean;
};

/** A collectible can be touched from platform `p` when it overlaps p's x-range and floats at most 0.8 jump heights above its top (a little below it still counts). */
export function collectibleTouchable(c: Rect, p: Rect, jumpHeight: number = JUMP_HEIGHT_PX): boolean {
  const overlap = Math.min(c.x + c.w, p.x + p.w) - Math.max(c.x, p.x);
  const above = p.y - (c.y + c.h);
  return overlap > 0 && above >= -c.h && above <= CLIMB_FRACTION * jumpHeight;
}

const xOverlap = (a: Rect, b: Rect) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
const centre = (r: Rect) => r.x + r.w / 2;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function placeStone(offender: Rect, all: Rect[], bounds: Bounds, jumpHeight: number): Rect {
  const w = Math.max(1, Math.min(STONE_W, bounds.maxX - bounds.minX));
  // Lean toward the nearest platform above, so a chain of stones climbs toward it instead of straight up.
  let target: Rect | null = null;
  let best = Infinity;
  for (const q of all) {
    if (q.y >= offender.y - 1) continue;
    const d = Math.hypot(centre(q) - centre(offender), q.y - offender.y);
    if (d < best) {
      best = d;
      target = q;
    }
  }
  const preferred = clamp(target ? centre(target) : centre(offender), offender.x, offender.x + offender.w);
  const make = (rise: number, shift: number): Rect => ({
    x: clamp(preferred + shift - w / 2, bounds.minX, Math.max(bounds.minX, bounds.maxX - w)),
    y: offender.y - rise * jumpHeight,
    w,
    h: EXTRA_PLATFORM_H,
  });
  for (const rise of RISE_TRIES) {
    for (const shift of SHIFT_TRIES) {
      const s = make(rise, shift);
      if (s.y < 0 || xOverlap(s, offender) <= 0) continue;
      if (all.every((p) => xOverlap(s, p) <= 0 || Math.abs(p.y - s.y) >= STONE_CLEARANCE_PX)) return s;
    }
  }
  return make(STONE_RISE_FRACTION, 0); // crowded everywhere: still make progress rather than loop
}

/**
 * Makes the world climbable and its collectibles touchable. Platforms that break the rule (`findUnclimbable`, the castle floor
 * included as a virtual platform at `floorY`) get a stone about 0.6 jump heights above them, horizontally over the offender
 * (leaning toward the nearest platform above), STONE_W wide, clamped into the column and kept STONE_CLEARANCE_PX clear of
 * overlapping platforms' tops. The topmost offender is fixed first, and a stone can itself need a stone above it, so chains form
 * until the rule holds (at most `maxStones`, default MAX_STONES; `climbable` is false when the cap stopped it). Then collectibles that no platform can touch are dropped. A world that already
 * satisfies the rule comes back unchanged (`added` empty, `droppedCollectibles` 0 unless a collectible floats free).
 */
export function ensureClimbable<C extends Rect = Rect>(world: SafetyWorld<C>, jumpHeight: number = JUMP_HEIGHT_PX, maxStones: number = MAX_STONES): SafetyResult<C> {
  const { bounds } = world;
  const floorY = world.floorY ?? bounds.floorY;
  const floor: Rect = { x: bounds.minX, y: floorY, w: Math.max(1, bounds.maxX - bounds.minX), h: EXTRA_PLATFORM_H };
  const added: Rect[] = [];
  while (added.length < maxStones) {
    const all = [...world.platforms, ...added, floor];
    const offenders = findUnclimbable(all, jumpHeight);
    if (offenders.length === 0) break;
    const offender = offenders.reduce((a, b) => (b.y < a.y || (b.y === a.y && b.x < a.x) ? b : a));
    added.push(placeStone(offender, all, bounds, jumpHeight));
  }
  const platforms = [...world.platforms, ...added];
  const touch = [...platforms, floor];
  const collectibles = world.collectibles.filter((c) => touch.some((p) => collectibleTouchable(c, p, jumpHeight)));
  const climbable = findUnclimbable(touch, jumpHeight).length === 0;
  return { platforms, collectibles, added, droppedCollectibles: world.collectibles.length - collectibles.length, climbable };
}
