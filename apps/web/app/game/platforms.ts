// The pure geometry around the platforms (Task 9.2, D31/D33). No DOM access here: what IS a platform is decided by
// visibleThings.ts (the one source of truth, shared with the fixture generator); domHost.ts measures the DOM and passes plain
// numbers in. Page coordinates, y down.
import { JUMP_HEIGHT_PX, MIN_STAND_OVERLAP_PX, SLIME, type Body, type Bounds, type Rect } from './physics';

/** The 0.8 safety factor of D31's design rule: the largest rise between platforms. */
export const CLIMB_FRACTION = 0.8;
/** "Near horizontally" in the climb rule: the gap between two platforms' x-ranges, in px, that a jump still bridges comfortably. */
export const CLIMB_NEAR_PX = 80;
/** A platform must be at least this much higher to count as "above". */
const MIN_RISE_PX = 1;

/** A getBoundingClientRect-like box, in viewport coordinates. */
export type ClientBox = { left: number; top: number; width: number; height: number };

/** Viewport box -> page rect (adds the scroll offsets). */
export function pageRect(box: ClientBox, scroll: { x: number; y: number }): Rect {
  return { x: box.left + scroll.x, y: box.top + scroll.y, w: box.width, h: box.height };
}

/** Horizontal limits of the slime's box: the content column, and the chat panel's left edge when the panel is open (D4). */
export function contentBounds(content: { x: number; w: number }, chatPanelLeft: number | null): { minX: number; maxX: number } {
  const right = content.x + content.w;
  return { minX: content.x, maxX: chatPanelLeft === null ? right : Math.max(content.x, Math.min(right, chatPanelLeft)) };
}

/** Physics bounds: the column plus the castle ground, which is the footer's top edge (its ground line). */
export function gameBounds(content: { x: number; w: number }, chatPanelLeft: number | null, footer: Rect): Bounds {
  return { ...contentBounds(content, chatPanelLeft), floorY: footer.y };
}

export const CASTLE = { w: 96, h: 72 } as const;
const CASTLE_MARGIN_PX = 8;

/** The castle stands on the footer's ground line, at the right end of the column (page coordinates). */
export function castleRect(footer: Rect): Rect {
  const x = Math.max(footer.x, footer.x + footer.w - CASTLE.w - CASTLE_MARGIN_PX);
  return { x, y: footer.y - CASTLE.h, w: CASTLE.w, h: CASTLE.h };
}

/** The slime has reached the castle when its centre is inside the castle's x-range and its box touches the castle's vertical range. */
export function reachesCastle(body: Body, castle: Rect): boolean {
  const cx = body.x + SLIME.w / 2;
  return cx >= castle.x && cx <= castle.x + castle.w && body.y + SLIME.h > castle.y && body.y < castle.y + castle.h;
}

/**
 * Where a run starts (D33): standing on top of `on`, centred on it. `on` is a zero-height spot at the bottom of the idle slime sprite in the ask section, a visible
 * element and so a platform like any other; no invisible ledge.
 */
export function startBody(on: Rect): Body {
  return { x: on.x + (on.w - SLIME.w) / 2, y: on.y - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0 };
}

const xGap = (a: Rect, b: Rect) => Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));

/** Platforms that break the design rule: no platform above within `CLIMB_FRACTION * jumpHeight`, near horizontally. The topmost ones are exempt. */
export function findUnclimbable(platforms: Rect[], jumpHeight: number): Rect[] {
  const maxRise = CLIMB_FRACTION * jumpHeight;
  return platforms.filter((p) => {
    let anyAbove = false;
    for (const q of platforms) {
      const rise = p.y - q.y;
      if (rise < MIN_RISE_PX) continue;
      anyAbove = true;
      if (rise <= maxRise && xGap(p, q) <= CLIMB_NEAR_PX) return false;
    }
    return anyAbove;
  });
}

/** D31's design rule: from any platform there is a way up to a platform at most 0.8 jump heights higher, so the visitor can always climb back. */
export function canClimbBack(platforms: Rect[], jumpHeight: number = JUMP_HEIGHT_PX): boolean {
  return findUnclimbable(platforms, jumpHeight).length === 0;
}

/** A body embedded in a platform by at most this much (feet below the top) counts as standing on it: a layout shift of a few px must not drop the slime to the next line. */
export const RESNAP_EMBED_PX = 8;

/**
 * After a re-measure (resize, fonts, chat panel) put the body on the nearest platform top AT OR BELOW its feet (a top up to
 * RESNAP_EMBED_PX above the feet counts: the body was embedded by a small shift), never inside one: the result stands exactly on a top
 * with onGround set, vy 0, dropping/dropFrom cleared. Physics cannot repair a moved layout (platforms that moved down make the body
 * fall, platforms that moved up more than RIDE_UP_PX let it through), so 9.4 calls this after every re-measure.
 * `bounds` (optional): x is clamped into the column first (the panel opening shrinks it); `floorY` is the fallback when no platform is below
 * and caps the search (platforms below the floor never count). Without bounds and with nothing below, the body is left to fall (onGround false).
 */
export function resnap(body: Body, platforms: Rect[], bounds?: Bounds): Body {
  const x = bounds ? Math.min(Math.max(body.x, bounds.minX), Math.max(bounds.minX, bounds.maxX - SLIME.w)) : body.x;
  const feet = body.y + SLIME.h;
  let top = Infinity;
  for (const p of platforms) {
    const overlap = Math.min(x + SLIME.w, p.x + p.w) - Math.max(x, p.x);
    if (!(overlap > 0 && overlap >= Math.min(MIN_STAND_OVERLAP_PX, p.w))) continue;
    if (p.y < feet - RESNAP_EMBED_PX) continue;
    if (bounds && p.y > bounds.floorY) continue;
    if (p.y < top) top = p.y;
  }
  if (bounds && bounds.floorY < top) top = bounds.floorY;
  const base = { x, vx: 0, vy: 0, dropping: 0, coyote: 0, buffer: 0 };
  const held = body.jumpHeld === undefined ? {} : { jumpHeld: body.jumpHeld };
  if (top === Infinity) return { ...base, y: body.y, onGround: false, ...held };
  return { ...base, y: top - SLIME.h, onGround: true, ...held };
}
