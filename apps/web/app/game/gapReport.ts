// The logic behind `pnpm -F @portfolio/web game:report` (D33): given one measured layout (the same shape the game measures: the
// platforms at their ink bounds, the section anchors, the column), build the world exactly as the game does and report
//  (a) the platform count,
//  (b) every EMPTY SPACE where climbing back is impossible: a platform with nothing within 0.8 jump heights above it (near
//      horizontally), with its section and page y. This is the to-do list for designing stones once the content is final,
//  (c) every collectible and whether the player can reach it (real jump physics, from the start of the run).
// Pure: no DOM, no Playwright. scripts/game-report.ts loads the built page and prints `formatReport`.
import { JUMP_HEIGHT_PX, type Rect } from './physics';
import { climbGaps, collectibleReachable, reachablePlatforms } from './simulate';
import { buildWorld, type Measured } from './world';

export type ReportLayout = Measured;

export type ReportGap = {
  /** The section the platform is in (an anchor id), or null when it is outside every anchor. */
  section: string | null;
  label: string;
  x: number;
  y: number;
  w: number;
  /** Vertical distance to the nearest platform above; null when there is none. */
  rise: number | null;
  above: string | null;
};

export type ReportCollectible = { id: string; x: number; y: number; reachable: boolean };

export type LayoutReport = {
  name: string;
  platforms: number;
  gaps: ReportGap[];
  collectibles: ReportCollectible[];
};

/** Anchors that are not sections of the page (the start spot and the castle ground). */
const NOT_SECTIONS = new Set(['start', 'footer']);

function sectionOf(y: number, anchors: Record<string, Rect>): string | null {
  for (const [id, a] of Object.entries(anchors)) {
    if (!NOT_SECTIONS.has(id) && y >= a.y && y < a.y + a.h) return id;
  }
  return anchors['footer'] && y >= anchors['footer'].y ? 'footer' : null;
}

export function analyseLayout(name: string, layout: ReportLayout, jumpHeight: number = JUMP_HEIGHT_PX): LayoutReport {
  const world = buildWorld(layout);
  const gaps: ReportGap[] = climbGaps(world.platforms, world.bounds, jumpHeight).map((g) => ({ ...g, section: g.label === 'castle ground' ? 'footer' : sectionOf(g.y, layout.anchors) }));
  const floor: Rect = { x: world.bounds.minX, y: world.bounds.floorY, w: Math.max(1, world.bounds.maxX - world.bounds.minX), h: 10 };
  const all = [...world.platforms, floor];
  const reach = reachablePlatforms(all, world.bounds, world.start);
  const collectibles = world.collectibles.map((c) => ({ id: c.id, x: Math.round(c.x), y: Math.round(c.y), reachable: collectibleReachable(c, all, reach, world.bounds) }));
  return { name, platforms: world.platforms.length, gaps, collectibles };
}

export const hasUnreachable = (reports: readonly LayoutReport[]): boolean => reports.some((r) => r.collectibles.some((c) => !c.reachable));

/** Human-readable report of one layout. */
export function formatReport(r: LayoutReport): string {
  const lines: string[] = [];
  lines.push(`== ${r.name}: ${r.platforms} platforms, ${r.gaps.length} gaps, ${r.collectibles.length} collectibles ==`);
  lines.push(`Gaps (climb-back impossible: nothing within 0.8 jump heights above), top to bottom:`);
  if (r.gaps.length === 0) lines.push('  none');
  for (const g of r.gaps) {
    const up = g.rise === null ? 'nothing above' : `${Math.round(g.rise)} px up to "${g.above ?? ''}"`;
    lines.push(`  y ${Math.round(g.y)}  [${g.section ?? '?'}]  "${g.label}"  x ${Math.round(g.x)} w ${Math.round(g.w)}  (${up})`);
  }
  lines.push('Collectibles:');
  if (r.collectibles.length === 0) lines.push('  none (no content sections on this page)');
  for (const c of r.collectibles) lines.push(`  ${c.id}  at (${c.x}, ${c.y})  ${c.reachable ? 'reachable' : 'UNREACHABLE'}`);
  return lines.join('\n');
}
