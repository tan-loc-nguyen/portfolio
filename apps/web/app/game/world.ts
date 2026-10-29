// One run's world (Task 9.2, D33): everything 9.4 hands to physics, from one measurement. Pure.
// The platforms ARE the page: every visible element at its ink bounds (visibleThings.ts). There is nothing else: no stones, no
// invisible ledge. The slime starts standing on the idle slime button.
import type { Collectible } from './placementSets';
import type { Body, Bounds, Rect } from './physics';
import { SLIME } from './physics';
import { castleRect, gameBounds, startBody } from './platforms';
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
  /** Round B places collectibles at runtime above the platforms; none until then. */
  collectibles: Collectible[];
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
  return { platforms, collectibles: [], bounds, castle: castleRect(footer), start: startBody(spot), startPlatform: button };
}
