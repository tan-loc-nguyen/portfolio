// Collectibles (D33, D25, round B): placed at RUNTIME from the measured page, nothing hand-tuned. One per content section that exists,
// floating about one jump above a platform near the top of its section, inside that platform's ink extent. The id is
// `${sectionId}:0`, so it is anchored to the section: every re-measure recomputes the position from the page, and the run (which keys
// its facts by id) is never confused by a layout shift. A section that is absent (D29) simply has none: N is whatever was placed.
import { JUMP_HEIGHT_PX, type Bounds, type Rect } from './physics';
import { CLIMB_FRACTION } from './platforms';
import type { PlatformSample } from './visibleThings';

/** The gem: 8 x 8 sprite px at x3 (sprites.ts GEM_FRAMES). */
export const COLLECTIBLE = { w: 24, h: 24 } as const;

/** A collectible box plus its STABLE id (`${sectionId}:0`). */
export type Collectible = Rect & { id: string };

/** The sections that get one, in page order. */
export const COLLECTIBLE_SECTIONS = ['experience', 'skills', 'projects', 'contact'] as const;

/** Gap between the gem's bottom and the platform top: one jump by the design rule (0.8 of the jump height), so a normal jump always reaches it. */
export function collectibleRise(jumpHeight: number = JUMP_HEIGHT_PX): number {
  return Math.floor(CLIMB_FRACTION * jumpHeight);
}

/** The platform's ink extent inside the slime column, or null when the gem would not fit on it. */
function extent(p: Rect, bounds: Bounds): { x0: number; x1: number } | null {
  const x0 = Math.max(p.x, bounds.minX);
  const x1 = Math.min(p.x + p.w, bounds.maxX);
  return x1 - x0 >= COLLECTIBLE.w ? { x0, x1 } : null;
}

const isHeading = (p: PlatformSample) => /^h[1-6]$/.test(p.tag);
const isDivider = (p: PlatformSample) => p.label === 'divider';

/**
 * The platform a section's collectible floats above: the first heading of the section (it is the top of the section and has the page's
 * widest ink among the first lines), else the first element that is not a divider, else the divider. Elements outside the section's
 * vertical range, below the castle ground or too narrow for the gem are not candidates.
 */
export function collectiblePlatform(elements: readonly PlatformSample[], section: Rect, bounds: Bounds): PlatformSample | null {
  const inside = elements.filter((p) => p.y >= section.y && p.y < section.y + section.h && p.y < bounds.floorY && extent(p, bounds) !== null);
  return inside.find(isHeading) ?? inside.find((p) => !isDivider(p)) ?? inside[0] ?? null;
}

/** One collectible per section in `anchors` that has a usable platform, in page order. */
export function placeCollectibles(
  elements: readonly PlatformSample[],
  anchors: Record<string, Rect>,
  bounds: Bounds,
  jumpHeight: number = JUMP_HEIGHT_PX,
): Collectible[] {
  const out: Collectible[] = [];
  for (const id of COLLECTIBLE_SECTIONS) {
    const section = anchors[id];
    if (!section) continue;
    const p = collectiblePlatform(elements, section, bounds);
    const ext = p && extent(p, bounds);
    if (!p || !ext) continue;
    out.push({ id: `${id}:0`, x: ext.x0 + (ext.x1 - ext.x0 - COLLECTIBLE.w) / 2, y: p.y - collectibleRise(jumpHeight) - COLLECTIBLE.h, w: COLLECTIBLE.w, h: COLLECTIBLE.h });
  }
  return out;
}
