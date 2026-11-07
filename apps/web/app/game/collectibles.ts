// Collectibles (D33, D25): placed at runtime, one per existing section (D29), id `${sectionId}:0`.
import { JUMP_HEIGHT_PX, type Bounds, type Rect } from './physics';
import { CLIMB_FRACTION } from './platforms';
import type { PlatformSample } from './visibleThings';

/** 8 x 8 sprite px at x3 (sprites.ts GEM_FRAMES). */
export const COLLECTIBLE = { w: 24, h: 24 } as const;

/** Box plus STABLE id. */
export type Collectible = Rect & { id: string };

/** In page order. */
export const COLLECTIBLE_SECTIONS = ['experience', 'projects', 'skills', 'contact'] as const;

/** Gap above the platform: 0.8 jump heights (D31), so a normal jump reaches it. */
export function collectibleRise(jumpHeight: number = JUMP_HEIGHT_PX): number {
  return Math.floor(CLIMB_FRACTION * jumpHeight);
}

/** Ink extent inside the column, or null when the gem would not fit. */
function extent(p: Rect, bounds: Bounds): { x0: number; x1: number } | null {
  const x0 = Math.max(p.x, bounds.minX);
  const x1 = Math.min(p.x + p.w, bounds.maxX);
  return x1 - x0 >= COLLECTIBLE.w ? { x0, x1 } : null;
}

const isHeading = (p: PlatformSample) => /^h[1-6]$/.test(p.tag);
const isDivider = (p: PlatformSample) => p.label === 'divider';

/** First heading in the section, else first non-divider, else the divider. */
export function collectiblePlatform(elements: readonly PlatformSample[], section: Rect, bounds: Bounds): PlatformSample | null {
  const inside = elements.filter((p) => p.y >= section.y && p.y < section.y + section.h && p.y < bounds.floorY && extent(p, bounds) !== null);
  return inside.find(isHeading) ?? inside.find((p) => !isDivider(p)) ?? inside[0] ?? null;
}

/** One per section in `anchors` with a usable platform. */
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
