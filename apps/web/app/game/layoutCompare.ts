// Fixture staleness check (Task 9.3, from the 9.2 review): compares a committed layout-*.json with a fresh measurement of
// the built page. Import-free: scripts/game-measure.ts runs under plain Node and imports this file directly.
type R = { x: number; y: number; w: number; h: number };
export type LayoutLike = {
  viewport: { w: number; h: number };
  panelOpen: boolean;
  panelLeft: number | null;
  pageHeight: number;
  content: { x: number; w: number };
  anchors: Record<string, R>;
  elements: (R & { excluded: boolean })[];
};

/** Rect values may differ by this many px (rounding, sub-pixel text layout) before a fixture counts as stale. */
export const LAYOUT_TOLERANCE_PX = 2;

/**
 * Human-readable differences between the committed layout and a fresh one (empty = fresh enough). Numbers within `tolerance` px
 * are equal; a different element count is reported once (the elements no longer line up); at most `maxMessages` are returned,
 * then a "... N more" line.
 */
export function compareLayouts(committed: LayoutLike, fresh: LayoutLike, tolerance: number = LAYOUT_TOLERANCE_PX, maxMessages: number = 25): string[] {
  const out: string[] = [];
  const num = (path: string, a: number, b: number) => {
    if (!(Math.abs(a - b) <= tolerance)) out.push(`${path}: committed ${a}, now ${b}`);
  };
  const exact = (path: string, a: unknown, b: unknown) => {
    if (a !== b) out.push(`${path}: committed ${String(a)}, now ${String(b)}`);
  };
  const rect = (path: string, a: R, b: R) => {
    for (const k of ['x', 'y', 'w', 'h'] as const) num(`${path}.${k}`, a[k], b[k]);
  };
  exact('viewport.w', committed.viewport.w, fresh.viewport.w);
  exact('viewport.h', committed.viewport.h, fresh.viewport.h);
  exact('panelOpen', committed.panelOpen, fresh.panelOpen);
  if (committed.panelLeft === null || fresh.panelLeft === null) exact('panelLeft', committed.panelLeft, fresh.panelLeft);
  else num('panelLeft', committed.panelLeft, fresh.panelLeft);
  num('pageHeight', committed.pageHeight, fresh.pageHeight);
  num('content.x', committed.content.x, fresh.content.x);
  num('content.w', committed.content.w, fresh.content.w);
  for (const id of new Set([...Object.keys(committed.anchors), ...Object.keys(fresh.anchors)])) {
    const a = committed.anchors[id];
    const b = fresh.anchors[id];
    if (!a || !b) out.push(`anchors.${id}: ${a ? 'missing from the fresh measurement' : 'new on the page, not in the fixture'}`);
    else rect(`anchors.${id}`, a, b);
  }
  if (committed.elements.length !== fresh.elements.length) {
    out.push(`elements: committed ${committed.elements.length}, now ${fresh.elements.length} (the markup changed; the elements no longer line up)`);
  } else {
    committed.elements.forEach((a, i) => {
      const b = fresh.elements[i]!;
      rect(`elements[${i}]`, a, b);
      exact(`elements[${i}].excluded`, a.excluded, b.excluded);
    });
  }
  if (out.length <= maxMessages) return out;
  return [...out.slice(0, maxMessages), `... ${out.length - maxMessages} more`];
}
