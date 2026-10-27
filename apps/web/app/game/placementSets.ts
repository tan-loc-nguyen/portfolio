// Placement sets (Task 9.2, D31): hand-designed "stepping stones" that cycle per run (A -> B -> ... -> E -> A), so the
// whole page can be crossed (and climbed back) even where the text blocks are sparse, and the five collectibles (D25)
// have a place to sit. Pure data plus pure geometry; no DOM.
//
// DESIGN RULES (enforced by placementSets.test.ts at 768/1024/1440 px and with the chat panel open):
//  1. Anchors: ONLY the stable ids below. The real corpus has other experience/project anchors than the fixture corpus,
//     and sections can be missing (D29), so a set never names a per-item anchor. A platform or collectible whose anchor is
//     missing from the page is skipped by `resolveSet`.
//  2. `dy` is px from the TOP of the anchor (negative = above it). The stones live in the padding between sections
//     (`py-14/20` around the headings), in free space, because that is where text platforms are sparse: a stone about 45 px
//     above a section top and one about 25 px below it, so the gap between the last text of a section and the next heading
//     (160 to 210 px) is crossed in steps of at most ~80 px (D31: <= 80 % of the jump height).
//  3. `dxPct` is the stone's LEFT edge in % of the content width; `w` is in px (120 to 220), so the stone is never wider than
//     the column and `resolveSet` clamps it inside the column at any width.
//  4. A collectible sits ~6 px above the top of one of its set's stones, inside the stone's x-range at every width.
//  5. Every platform has one above it within 0.8 jump heights and near horizontally (`canClimbBack`), the floor and the
//     start ledge included; the heading chain is closed by the stones, never by luck.
import type { Rect } from './physics';

/** Stable page anchors: section ids from the prerendered page, plus the footer element (its top is the castle ground). */
export const STABLE_ANCHORS = ['top', 'ask', 'experience', 'skills', 'projects', 'contact', 'footer'] as const;

export type PlacementSet = {
  id: 'A' | 'B' | 'C' | 'D' | 'E';
  platforms: { anchor: string; dxPct: number; dy: number; w: number }[];
  collectibles: { anchor: string; dxPct: number; dy: number }[];
};

/** Drawn thickness of an extra platform (physics ignores it: platforms are one-way tops). */
export const EXTRA_PLATFORM_H = 10;
/** Collectible box. */
export const COLLECTIBLE = { w: 24, h: 24 } as const;
export const COLLECTIBLE_HOVER_PX = 6;

/**
 * A resolved collectible: its box plus a STABLE id, `${set.id}:${n}` with n = its index in `PlacementSet.collectibles`, assigned
 * before anything is skipped or dropped. A run keys its facts by this id, so a re-measure that skips (missing anchor) or drops
 * (safety net) collectibles never changes which fact belongs to which collectible.
 */
export type Collectible = Rect & { id: string };

type Stone = PlacementSet['platforms'][number];
/** A collectible centred (at ~700 px column width) on `stone`, hovering COLLECTIBLE_HOVER_PX above its top. */
const on = (s: Stone): PlacementSet['collectibles'][number] => ({
  anchor: s.anchor,
  dxPct: Math.round((s.dxPct + (s.w - COLLECTIBLE.w) / 14) * 10) / 10,
  dy: s.dy - COLLECTIBLE.h - COLLECTIBLE_HOVER_PX,
});
const S = (anchor: string, dxPct: number, dy: number, w: number): Stone => ({ anchor, dxPct, dy, w });

// Every set has the same SKELETON (two stones around each section boundary, one inside the experience section where the
// narrow layouts have the longest runs of tall text), because that is where the page is sparse; the sets differ in rhythm.

/** A: ZIG-ZAG. 150 px stones that swing left, right, left around each boundary; the collectible is on the second stone of a boundary. */
const A_STONES = [
  S('ask', 20, -55, 150),
  S('ask', 42, 22, 150),
  S('experience', 62, -45, 150),
  S('experience', 40, 25, 150),
  S('experience', 56, 318, 150),
  S('skills', 18, -45, 150),
  S('skills', 40, 25, 150),
  S('projects', 62, -45, 150),
  S('projects', 40, 25, 150),
  S('contact', 18, -45, 150),
  S('contact', 40, 25, 150),
];
const A: PlacementSet = { id: 'A', platforms: A_STONES, collectibles: [1, 3, 6, 8, 10].map((i) => on(A_STONES[i]!)) };

/** B: STAIR. 180 px stones that climb down to the right in even steps (14 % per stone), restarting at the left edge after each section. */
const B_STONES = [
  S('ask', 14, -52, 180),
  S('ask', 30, 20, 180),
  S('experience', 14, -50, 180),
  S('experience', 30, 22, 180),
  S('experience', 46, 318, 180),
  S('skills', 28, -50, 180),
  S('skills', 44, 22, 180),
  S('projects', 14, -50, 180),
  S('projects', 30, 22, 180),
  S('contact', 28, -50, 180),
  S('contact', 44, 22, 180),
];
const B: PlacementSet = { id: 'B', platforms: B_STONES, collectibles: [1, 4, 6, 8, 10].map((i) => on(B_STONES[i]!)) };

/** C: ALTERNATING SIDES. 130 px stones that hug the left edge of the column at one boundary and the right side at the next. */
const C_STONES = [
  S('ask', 8, -55, 130),
  S('ask', 30, 25, 130),
  S('experience', 70, -45, 130),
  S('experience', 56, 28, 130),
  S('experience', 62, 318, 130),
  S('skills', 4, -45, 130),
  S('skills', 18, 28, 130),
  S('projects', 70, -45, 130),
  S('projects', 56, 28, 130),
  S('contact', 4, -45, 130),
  S('contact', 18, 28, 130),
];
const C: PlacementSet = { id: 'C', platforms: C_STONES, collectibles: [1, 2, 5, 8, 10].map((i) => on(C_STONES[i]!)) };

/** D: CLUSTERS. Three 120 px stones in a row (23 % of the column apart: a few px between them at 544 px, 70 px at 832 px), each 8 px lower than the last, before every boundary, one after it, and a lone one in the middle of experience. */
const D_STONES = [
  S('ask', 8, -60, 120),
  S('ask', 31, -52, 120),
  S('ask', 54, -44, 120),
  S('ask', 30, 24, 120),
  S('experience', 30, -60, 120),
  S('experience', 53, -52, 120),
  S('experience', 76, -44, 120),
  S('experience', 30, 22, 120),
  S('experience', 50, 318, 120),
  S('skills', 28, -60, 120),
  S('skills', 51, -52, 120),
  S('skills', 74, -44, 120),
  S('skills', 52, 24, 120),
  S('projects', 4, -60, 120),
  S('projects', 27, -52, 120),
  S('projects', 50, -44, 120),
  S('projects', 22, 24, 120),
  S('contact', 28, -60, 120),
  S('contact', 51, -52, 120),
  S('contact', 74, -44, 120),
  S('contact', 52, 24, 120),
];
const D: PlacementSet = { id: 'D', platforms: D_STONES, collectibles: [3, 6, 11, 16, 19].map((i) => on(D_STONES[i]!)) };

/** E: WIDE LEDGES. 220 px ledges, two per boundary, staggered by about 20 % of the column; the fewest and most generous stones. */
const E_STONES = [
  S('ask', 10, -55, 220),
  S('ask', 30, 25, 220),
  S('experience', 40, -45, 220),
  S('experience', 20, 25, 220),
  S('experience', 36, 318, 220),
  S('skills', 10, -45, 220),
  S('skills', 30, 25, 220),
  S('projects', 40, -45, 220),
  S('projects', 20, 25, 220),
  S('contact', 10, -45, 220),
  S('contact', 30, 25, 220),
];
const E: PlacementSet = { id: 'E', platforms: E_STONES, collectibles: [1, 3, 6, 8, 10].map((i) => on(E_STONES[i]!)) };

export const PLACEMENT_SETS: PlacementSet[] = [A, B, C, D, E];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Set + measured anchors + content column -> concrete rects (page coordinates). Items whose anchor is missing on this page are skipped. */
export function resolveSet(
  set: PlacementSet,
  anchors: Record<string, Rect>,
  content: { x: number; w: number },
): { platforms: Rect[]; collectibles: Collectible[] } {
  const at = (anchor: string, dxPct: number, dy: number, w: number, h: number): Rect | null => {
    const a = anchors[anchor];
    if (!a) return null;
    const width = Math.min(w, content.w);
    const x = clamp(content.x + (dxPct / 100) * content.w, content.x, content.x + content.w - width);
    return { x, y: a.y + dy, w: width, h };
  };
  const platforms: Rect[] = [];
  for (const p of set.platforms) {
    const r = at(p.anchor, p.dxPct, p.dy, p.w, EXTRA_PLATFORM_H);
    if (r) platforms.push(r);
  }
  const collectibles: Collectible[] = [];
  set.collectibles.forEach((c, n) => {
    const r = at(c.anchor, c.dxPct, c.dy, COLLECTIBLE.w, COLLECTIBLE.h);
    if (r) collectibles.push({ id: `${set.id}:${n}`, ...r });
  });
  return { platforms, collectibles };
}

export const SET_COUNT = 5;
export const SET_STORAGE_KEY = 'portfolio:game-set';

type SetStorage = Pick<Storage, 'getItem' | 'setItem'>;

// Used only when localStorage is unusable (blocked, private mode): the sets still cycle within the page session.
let memoryNext = 0;
// Storages whose setItem threw (quota, private mode): a write-only failure would otherwise hand out the same stored index every time.
const writeBroken = new WeakSet<object>();

/**
 * The set index for THIS run (0..4); the next run gets the following one. Persisted in localStorage; a missing, throwing or
 * garbage value (not an integer 0..4) is treated as 0, and a storage that cannot be read or written falls back to an in-memory counter.
 */
export function nextSetIndex(storage: SetStorage | null | undefined): number {
  let current: number | null = null;
  let usable = false;
  try {
    if (storage) {
      const raw = storage.getItem(SET_STORAGE_KEY);
      usable = true;
      const n = raw !== null && /^\d+$/.test(raw) ? Number(raw) : 0;
      current = n < SET_COUNT ? n : 0;
    }
  } catch {
    usable = false;
  }
  const index = usable && current !== null && !(storage && writeBroken.has(storage)) ? current : memoryNext;
  const next = (index + 1) % SET_COUNT;
  memoryNext = next;
  try {
    storage?.setItem(SET_STORAGE_KEY, String(next));
  } catch {
    if (storage) writeBroken.add(storage); // the in-memory counter keeps cycling from now on
  }
  return index;
}
