// Pure geometry around platforms (D31, D33); page coordinates, y down.
import { JUMP_HEIGHT_PX, MIN_STAND_OVERLAP_PX, SLIME, type Body, type Bounds, type Rect } from './physics';

/** D31's 0.8 safety factor: the largest rise between platforms. */
export const CLIMB_FRACTION = 0.8;
/** Max x-gap between platforms that still counts as "near" for the climb rule. */
export const CLIMB_NEAR_PX = 80;
/** A platform must be at least this much higher to count as above. */
const MIN_RISE_PX = 1;

/** A getBoundingClientRect-like box, in viewport coordinates. */
export type ClientBox = { left: number; top: number; width: number; height: number };

/** Viewport box -> page rect (adds the scroll offsets). */
export function pageRect(box: ClientBox, scroll: { x: number; y: number }): Rect {
  return { x: box.left + scroll.x, y: box.top + scroll.y, w: box.width, h: box.height };
}

/** The content column, minus the chat panel when open (D4). */
export function contentBounds(content: { x: number; w: number }, chatPanelLeft: number | null): { minX: number; maxX: number } {
  const right = content.x + content.w;
  return { minX: content.x, maxX: chatPanelLeft === null ? right : Math.max(content.x, Math.min(right, chatPanelLeft)) };
}

/** Physics bounds: the column, with the footer's top edge as the castle ground. */
export function gameBounds(content: { x: number; w: number }, chatPanelLeft: number | null, footer: Rect): Bounds {
  return { ...contentBounds(content, chatPanelLeft), floorY: footer.y };
}

export const CASTLE = { w: 96, h: 72 } as const;
const CASTLE_MARGIN_PX = 8;

/** Stands on the footer ground line at the column's right end. */
export function castleRect(footer: Rect): Rect {
  const x = Math.max(footer.x, footer.x + footer.w - CASTLE.w - CASTLE_MARGIN_PX);
  return { x, y: footer.y - CASTLE.h, w: CASTLE.w, h: CASTLE.h };
}

/** Centre inside the castle's x-range and the box touching its vertical range. */
export function reachesCastle(body: Body, castle: Rect): boolean {
  const cx = body.x + SLIME.w / 2;
  return cx >= castle.x && cx <= castle.x + castle.w && body.y + SLIME.h > castle.y && body.y < castle.y + castle.h;
}

/** Run start (D33): centred on `on`, a zero-height spot under the idle sprite, a platform like any other. */
export function startBody(on: Rect): Body {
  return { x: on.x + (on.w - SLIME.w) / 2, y: on.y - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0 };
}

const xGap = (a: Rect, b: Rect) => Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));

/** Platforms with nothing within 0.8 jump heights above and near; topmost exempt. */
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

/** D31's rule: the visitor can always climb back. */
export function canClimbBack(platforms: Rect[], jumpHeight: number = JUMP_HEIGHT_PX): boolean {
  return findUnclimbable(platforms, jumpHeight).length === 0;
}

/** Embedded by at most this much counts as standing: a few px of layout shift must not drop the slime a line. */
export const RESNAP_EMBED_PX = 8;

/** After a re-measure: stand on the nearest top at or below the feet, clamped into `bounds`. */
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
