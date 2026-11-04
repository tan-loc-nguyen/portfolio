// One run's world (D33): everything physics needs, from one measurement. Pure.
// Platforms are the page's visible elements at ink bounds; the idle slime button is not one (`data-no-platform`).
import { placeCollectibles, type Collectible } from './collectibles';
import type { Body, Bounds, Rect } from './physics';
import { SLIME } from './physics';
import { castleRect, gameBounds, startBody } from './platforms';
import { ensureClimbable, EXTRA_PLATFORM_H } from './safetyNet';
import type { PlatformSample } from './visibleThings';

/** DOM measurements in page coordinates. */
export type Measured = {
  elements: PlatformSample[]; // in DOM order
  anchors: Record<string, Rect>; // section ids, 'footer', 'start'
  content: { x: number; w: number };
  panelLeft: number | null; // while the chat panel is open
};

export type World = {
  platforms: PlatformSample[];
  /** One per content section (`${sectionId}:0`); N is how many were placed. */
  collectibles: Collectible[];
  /** Stones from the opt-in safety net; empty by default, also in `platforms`. */
  stones: Rect[];
  bounds: Bounds;
  castle: Rect;
  start: Body;
  /** Platform the run starts on, so a layout shift can keep a standing slime on it. */
  startPlatform: Rect | null;
};

/** Needs the `footer` anchor and a start spot: the idle sprite, else the bottom of the ask section. */
export function buildWorld(m: Measured): World {
  const footer = m.anchors['footer'];
  const ask = m.anchors['ask'];
  const button = m.anchors['start'] ?? null;
  if (!footer || (!button && !ask)) throw new Error('buildWorld needs the "footer" anchor and the idle slime button (or the "ask" anchor)');
  const bounds = gameBounds(m.content, m.panelLeft, footer);
  // below the ground line is unreachable (footer excluded)
  const platforms = m.elements.filter((p) => p.y < bounds.floorY);
  // start at the idle sprite: its x, feet on its bottom edge (no vertical jump)
  const spot = button ? { x: button.x, y: button.y + button.h, w: button.w, h: 0 } : { x: ask!.x + ask!.w - SLIME.w - 16, y: ask!.y + ask!.h, w: SLIME.w, h: 0 };
  const start = startBody(spot);
  const feet = start.y + SLIME.h;
  const startPlatform = platforms.find((p) => Math.abs(p.y - feet) < 1.5 && Math.min(start.x + SLIME.w, p.x + p.w) - Math.max(start.x, p.x) > 0) ?? null;
  return { platforms, collectibles: placeCollectibles(platforms, m.anchors, bounds), stones: [], bounds, castle: castleRect(footer), start, startPlatform };
}

/** Opt-in (`autoStones`): fixes D31's climb-back rule with stones (safetyNet.ts). */
export function withStones(world: World): World {
  const r = ensureClimbable({ platforms: world.platforms, collectibles: world.collectibles, bounds: world.bounds });
  const stones = r.added.map((s): PlatformSample => ({ x: s.x, y: s.y, w: s.w, h: EXTRA_PLATFORM_H, kind: 'box', label: 'stone', tag: 'stone' }));
  return { ...world, platforms: [...world.platforms, ...stones], stones, collectibles: r.collectibles };
}
