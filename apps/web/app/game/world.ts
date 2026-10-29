// One run's world (Task 9.2, D33): everything 9.4 hands to physics, from one measurement. Pure.
// The platforms ARE the page: every visible element at its ink bounds (visibleThings.ts). There is nothing else: no stones, no
// invisible ledge. The slime starts standing on the idle slime button. The collectibles are placed from the same measurement
// (collectibles.ts), one per content section, so a re-measure moves them with their sections.
import { placeCollectibles, type Collectible } from './collectibles';
import type { Body, Bounds, Rect } from './physics';
import { SLIME } from './physics';
import { castleRect, gameBounds, startBody } from './platforms';
import { ensureClimbable, EXTRA_PLATFORM_H } from './safetyNet';
import type { PlatformSample } from './visibleThings';

/** What 9.4 measures from the DOM, in page coordinates. */
export type Measured = {
  elements: PlatformSample[]; // every visible element at its ink bounds, in DOM order (collectPlatformSamples)
  anchors: Record<string, Rect>; // section ids + 'footer' + 'start' (the idle slime button) when present
  content: { x: number; w: number };
  panelLeft: number | null; // the chat panel's left edge while it is open
};

export type World = {
  platforms: PlatformSample[];
  /** One per content section that exists, anchored to it (`${sectionId}:0`); N for the run is how many were placed. */
  collectibles: Collectible[];
  /** Stepping stones added by the opt-in safety net (`autoStones`); always empty by default. Drawn; also in `platforms`. */
  stones: Rect[];
  bounds: Bounds;
  castle: Rect;
  start: Body;
  /** The platform the run starts on (the idle slime button), so a layout shift can keep a standing slime on it. */
  startPlatform: Rect | null;
};

/** Needs the `footer` anchor (the castle ground) and a start spot: the idle slime button, or else the bottom of the ask section. */
export function buildWorld(m: Measured): World {
  const footer = m.anchors['footer'];
  const ask = m.anchors['ask'];
  const button = m.anchors['start'] ?? null;
  if (!footer || (!button && !ask)) throw new Error('buildWorld needs the "footer" anchor and the idle slime button (or the "ask" anchor)');
  const bounds = gameBounds(m.content, m.panelLeft, footer);
  // Text below the ground line (nothing should be: the footer is excluded) can never be reached; leave it out.
  const platforms = m.elements.filter((p) => p.y < bounds.floorY);
  const spot = button ?? { x: ask!.x + ask!.w - SLIME.w - 16, y: ask!.y + ask!.h, w: SLIME.w, h: 0 };
  return { platforms, collectibles: placeCollectibles(platforms, m.anchors, bounds), stones: [], bounds, castle: castleRect(footer), start: startBody(spot), startPlatform: button };
}

/**
 * The opt-in safety net (`autoStones`): D31's climb-back rule repaired with stepping stones (safetyNet.ts). The stones are platforms like
 * any other (`label: 'stone'`) and are also listed in `stones` so the renderer can draw them; collectibles nobody could touch are dropped.
 * Without the flag nothing calls this and the world has no stones.
 */
export function withStones(world: World): World {
  const r = ensureClimbable({ platforms: world.platforms, collectibles: world.collectibles, bounds: world.bounds });
  const stones = r.added.map((s): PlatformSample => ({ x: s.x, y: s.y, w: s.w, h: EXTRA_PLATFORM_H, kind: 'box', label: 'stone', tag: 'stone' }));
  return { ...world, platforms: [...world.platforms, ...stones], stones, collectibles: r.collectibles };
}
