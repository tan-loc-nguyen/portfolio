// DOM platforms and the pure geometry around them (Task 9.2, D31). No DOM access here: 9.4 queries the DOM
// (PLATFORM_SELECTOR, GAME_UI_SELECTOR) and passes plain numbers in. Page coordinates, y down.
import { JUMP_HEIGHT_PX, MIN_STAND_OVERLAP_PX, SLIME, type Body, type Bounds, type Rect } from './physics';

/** What counts as a text-block platform (D31). The sections already use these tags, so no `data-platform` attribute is needed on today's markup. */
export const PLATFORM_SELECTOR = 'h1,h2,h3,[data-platform],p,li';
/** An element inside one of these is never a platform (nav, chat panel, the game's own UI; the footer is below the floor anyway). */
export const GAME_UI_SELECTOR = 'header, nav, aside, footer, [data-game-ui]';

/** Gazi-like filters (D31): narrower than this cannot be stood on, taller is a container rather than a line of text. */
export const MIN_PLATFORM_W = 60;
export const MAX_PLATFORM_H = 100;

/** The 0.8 safety factor of D31's design rule: the largest rise between platforms. */
export const CLIMB_FRACTION = 0.8;
/** "Near horizontally" in the climb rule: the gap between two platforms' x-ranges, in px, that a jump still bridges comfortably. */
export const CLIMB_NEAR_PX = 80;
/** A platform must be at least this much higher to count as "above". */
const MIN_RISE_PX = 1;

export type MeasuredRect = Rect & { excluded: boolean };

export function filterPlatforms(rects: MeasuredRect[]): Rect[] {
  return rects.filter((r) => !r.excluded && r.w >= MIN_PLATFORM_W && r.h <= MAX_PLATFORM_H).map(({ x, y, w, h }) => ({ x, y, w, h }));
}

/** A getBoundingClientRect-like box, in viewport coordinates. */
export type ClientBox = { left: number; top: number; width: number; height: number };
export type ElementSample = { rect: ClientBox; excluded: boolean };

/** Viewport box -> page rect (adds the scroll offsets). */
export function pageRect(box: ClientBox, scroll: { x: number; y: number }): Rect {
  return { x: box.left + scroll.x, y: box.top + scroll.y, w: box.width, h: box.height };
}

/** The pure half of measuring (the DOM query is 9.4's): element boxes + scroll -> filtered platforms in page coordinates. */
export function measurePlatforms(samples: ElementSample[], scroll: { x: number; y: number }): Rect[] {
  return filterPlatforms(samples.map((s) => ({ ...pageRect(s.rect, scroll), excluded: s.excluded })));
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

export const LEDGE_H = 10;

/** The "ground line at the bottom of the ask section" (D31) as a platform spanning the section, so the idle slime has something to stand on. */
export function startLedge(ask: Rect): Rect {
  return { x: ask.x, y: ask.y + ask.h, w: ask.w, h: LEDGE_H };
}

/** Where a run starts: standing on the start ledge near the right end of the ask section. */
export function startBody(ask: Rect): Body {
  const x = Math.max(ask.x, ask.x + ask.w - SLIME.w - 16);
  return { x, y: ask.y + ask.h - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0 };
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
