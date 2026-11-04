// Opt-in safety net for D31's climb-back rule (off since D33; `autoStones: true`). Pure.
// Pure: adds stepping stones for unclimbable platforms, then drops collectibles nobody can touch.
import { JUMP_HEIGHT_PX, type Bounds, type Rect } from './physics';
import { CLIMB_FRACTION, findUnclimbable } from './platforms';

/** Drawn thickness only (platforms are one-way tops). */
export const EXTRA_PLATFORM_H = 10;
/** Fallback stone width. */
export const STONE_W = 140;
/** Fraction of jump height above the offender (inside the 0.8 climb rule). */
export const STONE_RISE_FRACTION = 0.6;
/** Min vertical gap to overlapping platform tops: under DROP_TOLERANCE_PX a drop would treat them as one ledge. */
export const STONE_CLEARANCE_PX = 12;
/** Cap so a hopeless layout stops instead of looping (best effort). */
export const MAX_STONES = 60;

/** Tried in order when the default spot is crowded. */
const RISE_TRIES = [0.6, 0.5, 0.7, 0.55, 0.65, 0.75];
const SHIFT_TRIES = [0, -80, 80, -160, 160];

/** Extra collectible fields (ids) survive: the same objects come back. */
export type SafetyWorld<C extends Rect = Rect> = { platforms: Rect[]; collectibles: C[]; bounds: Bounds; floorY?: number };
export type SafetyResult<C extends Rect = Rect> = {
  /** The input platforms followed by the added stones. */
  platforms: Rect[];
  /** Same objects (ids kept); dropped by identity, not position. */
  collectibles: C[];
  added: Rect[];
  droppedCollectibles: number;
  /** False when the stone cap stopped it. */
  climbable: boolean;
};

/** Touchable from `p`: overlaps its x-range and floats at most 0.8 jump heights above its top. */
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
  // lean toward the nearest platform above so chains climb toward it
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
  return make(STONE_RISE_FRACTION, 0); // crowded everywhere: make progress rather than loop
}

/** Adds stones until the climb rule holds (capped), then drops untouchable collectibles. */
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
