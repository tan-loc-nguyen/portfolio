// One run's world (Task 9.2): everything 9.4 hands to physics, from one measurement. Pure.
import { resolveSet, type Collectible, type PlacementSet } from './placementSets';
import { castleRect, filterPlatforms, gameBounds, startBody, startLedge, type MeasuredRect } from './platforms';
import type { Body, Bounds, Rect } from './physics';

/** What 9.4 measures from the DOM, in page coordinates. */
export type Measured = {
  elements: MeasuredRect[]; // everything matching PLATFORM_SELECTOR, with `excluded` set for header/nav/aside/footer/[data-game-ui]
  anchors: Record<string, Rect>; // STABLE_ANCHORS present on the page
  content: { x: number; w: number };
  panelLeft: number | null; // the chat panel's left edge while it is open
};

export type World = {
  platforms: Rect[]; // DOM platforms + start ledge + the set's stones
  collectibles: Collectible[]; // each with its stable id (`${set.id}:${n}`)
  bounds: Bounds;
  castle: Rect;
  start: Body;
};

/** Combines the DOM platforms, the start ledge (the ground line at the bottom of the ask section) and the placement set. Needs the `ask` and `footer` anchors. */
export function buildWorld(set: PlacementSet, m: Measured): World {
  const ask = m.anchors['ask'];
  const footer = m.anchors['footer'];
  if (!ask || !footer) throw new Error('buildWorld needs the "ask" and "footer" anchors');
  const bounds = gameBounds(m.content, m.panelLeft, footer);
  const extra = resolveSet(set, m.anchors, m.content);
  // Text below the ground line (nothing should be: the footer is excluded) can never be reached; leave it out.
  const dom = filterPlatforms(m.elements).filter((p) => p.y < bounds.floorY);
  return {
    platforms: [...dom, startLedge(ask), ...extra.platforms],
    collectibles: extra.collectibles,
    bounds,
    castle: castleRect(footer),
    start: startBody(ask),
  };
}
