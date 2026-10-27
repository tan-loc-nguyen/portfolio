// Canvas drawing for the game (Task 9.4, D31, D10). Pure functions of a `Scene` and a 2D context: no DOM access, no state, no
// allocation in the per-frame path (sprites are memoised as colour runs). Colours come from the page's design tokens through a
// `Palette` (sprites.ts PALETTE): there is no colour literal here.
//
// Stepped (D10): positions are rounded to whole CSS px (so whole device px at ratio 1 and 2), and every animation (the gem bob and
// sparkle, the walk wobble, the idle bob, the fireworks) is chosen from `tick`, the number of `--frame` (40 ms) units elapsed.
import { SLIME } from './physics';
import type { Rect } from './physics';
import {
  CASTLE_SPRITE,
  FIREWORK_FRAMES,
  GEM_FRAMES,
  PALETTE,
  SLIME_FRAMES,
  SPRITE_SCALE,
  spriteRuns,
  spriteWidth,
  type SlimeFrame,
  type SpriteMap,
  type SpriteRun,
} from './sprites';

/** The part of CanvasRenderingContext2D the renderer uses (a test double implements just this). */
export type Ctx2D = {
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  save(): void;
  restore(): void;
  beginPath(): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
};

/** Palette character -> a resolved CSS colour string. */
export type Palette = Record<string, string>;

/** Reads every token of PALETTE with `readVar` (e.g. getComputedStyle(root).getPropertyValue). */
export function resolvePalette(readVar: (name: string) => string): Palette {
  const out: Palette = {};
  for (const [c, token] of Object.entries(PALETTE)) out[c] = readVar(token).trim();
  return out;
}

/**
 * One palette per theme, read once per theme and again only when the theme changes (data-theme on <html>): drawing never reads the
 * DOM. `themeKey` is called once per frame (a cheap attribute read).
 */
export function createPaletteCache(readVar: (name: string) => string, themeKey: () => string): { get(): Palette; clear(): void } {
  const byTheme = new Map<string, Palette>();
  return {
    get() {
      const key = themeKey();
      let p = byTheme.get(key);
      if (!p) {
        p = resolvePalette(readVar);
        byTheme.set(key, p);
      }
      return p;
    },
    clear: () => byTheme.clear(),
  };
}

/** The backing store is the CSS size times min(devicePixelRatio, 2): crisp on retina without a 3x-9x pixel bill (review issue 16A). */
export const MAX_RATIO = 2;
export function canvasSize(innerWidth: number, innerHeight: number, dpr: number): { cssW: number; cssH: number; pxW: number; pxH: number; ratio: number } {
  const ratio = Math.min(Number.isFinite(dpr) && dpr > 0 ? dpr : 1, MAX_RATIO);
  return { cssW: innerWidth, cssH: innerHeight, pxW: Math.round(innerWidth * ratio), pxH: Math.round(innerHeight * ratio), ratio };
}

const runCache = new WeakMap<SpriteMap, SpriteRun[]>();
const runsOf = (map: SpriteMap): SpriteRun[] => {
  let r = runCache.get(map);
  if (!r) {
    r = spriteRuns(map);
    runCache.set(map, r);
  }
  return r;
};

/** Draws a pixel map with its top-left at (x, y) in CSS px. `swap` redirects palette characters (a firework in another colour). */
export function drawSprite(
  ctx: Ctx2D,
  map: SpriteMap,
  palette: Palette,
  x: number,
  y: number,
  scale: number = SPRITE_SCALE,
  flip = false,
  swap?: Readonly<Record<string, string>>,
): void {
  const w = spriteWidth(map);
  for (const run of runsOf(map)) {
    const colour = palette[swap?.[run.c] ?? run.c];
    if (!colour) continue;
    ctx.fillStyle = colour;
    const rx = flip ? w - run.x - run.w : run.x;
    ctx.fillRect(x + rx * scale, y + run.y * scale, run.w * scale, scale);
  }
}

/**
 * The slime sprites are drawn LOOKING LEFT (the eyes sit left of centre, the highlight on the right, the walk lean tips left):
 * moving right mirrors them. The run starts facing left, toward the page's content (the slime stands at the right end of the ask section).
 */
export const SPRITE_FACES: -1 | 1 = -1;
export const flipForFacing = (facing: -1 | 1): boolean => facing !== SPRITE_FACES;

/** Which slime frame the physics state shows (D31: idle 2-frame bob, jump stretched, land squashed, walk wobble). */
export function slimeFrame(s: { onGround: boolean; vx: number; tick: number; landedTick: number }): SlimeFrame {
  if (!s.onGround) return 'jump';
  if (s.tick - s.landedTick < 3) return 'land';
  if (Math.abs(s.vx) > 40) return (s.tick >> 1) & 1 ? 'walkB' : 'walkA';
  return Math.floor(s.tick / 12) % 2 === 1 ? 'idleBob' : 'idle';
}

/** Burst timeline (ms from the start of the fireworks): when it starts, where (from the castle's top centre), which colour character replaces the accent. */
export const BURSTS: readonly { at: number; dx: number; dy: number; c: string }[] = [
  { at: 0, dx: -80, dy: -50, c: 'a' },
  { at: 300, dx: 70, dy: -90, c: 'b' },
  { at: 700, dx: 0, dy: -130, c: 'k' },
  { at: 1100, dx: -110, dy: -110, c: 'b' },
  { at: 1500, dx: 110, dy: -50, c: 'a' },
  { at: 1900, dx: -40, dy: -80, c: 'k' },
  { at: 2300, dx: 50, dy: -140, c: 'a' },
];
/** Each firework frame is shown for this long (3 `--frame` ticks). */
export const BURST_FRAME_MS = 120;
const FIREWORK_SCALE = 4;
const SWAPS: Record<string, Record<string, string>> = { a: { a: 'a' }, b: { a: 'b' }, k: { a: 'k' } };

export type Scene = {
  palette: Palette;
  ratio: number;
  scrollX: number;
  scrollY: number;
  viewW: number;
  viewH: number;
  /** Viewport y of the sticky header's bottom edge: the page scrolls under it, so nothing is drawn above this line. */
  clipTop: number;
  /** Extra stones and the start ledge: heavy ledges. */
  ledges: readonly Rect[];
  /** The page's own text blocks the slime can stand on: a thin dashed line at the top of each (the visitor sees where it can land). */
  textLedges: readonly Rect[];
  /** The castle ground line (the footer's top), drawn across [floor.x, floor.x + floor.w]. */
  floor: Rect | null;
  collectibles: readonly { id: string; x: number; y: number }[];
  collected: readonly string[];
  castle: Rect | null;
  /** Slime top-left of the physics box; frame from slimeFrame(); hidden once it has walked into the castle. */
  body: { x: number; y: number };
  frame: SlimeFrame;
  flip: boolean;
  showSlime: boolean;
  /** `--frame` units elapsed (drives every animation). */
  tick: number;
  /** ms since the fireworks started; null = none. `fireworksStatic` shows the end state instead (reduced motion). */
  fireworksMs: number | null;
  fireworksStatic: boolean;
};

const TEXT_LINE_H = 2;
const TEXT_ON = 8;
const TEXT_OFF = 6;
const CAP_H = 3;
const BODY_H = 4;
const DASH_ON = 9;
const DASH_OFF = 3;
const MARGIN = 80;

/** A ledge or the ground line: an ink cap on top (the surface the slime stands on) and a dashed line-colour strip below. */
function drawLedge(ctx: Ctx2D, palette: Palette, x: number, y: number, w: number): void {
  if (palette['k']) {
    ctx.fillStyle = palette['k'];
    ctx.fillRect(x, y, w, CAP_H);
  }
  if (palette['s']) {
    ctx.fillStyle = palette['s'];
    for (let dx = 0; dx < w; dx += DASH_ON + DASH_OFF) ctx.fillRect(x + dx, y + CAP_H, Math.min(DASH_ON, w - dx), BODY_H);
  }
}

/** A text block's top edge: a thin dashed line in the page's line colour, so every surface the slime can stand on is visible. */
function drawTextLedge(ctx: Ctx2D, palette: Palette, x: number, y: number, w: number): void {
  if (!palette['s']) return;
  ctx.fillStyle = palette['s'];
  for (let dx = 0; dx < w; dx += TEXT_ON + TEXT_OFF) ctx.fillRect(x + dx, y, Math.min(TEXT_ON, w - dx), TEXT_LINE_H);
}

export function drawScene(ctx: Ctx2D, s: Scene): void {
  ctx.setTransform(s.ratio, 0, 0, s.ratio, 0, 0);
  ctx.clearRect(0, 0, s.viewW, s.viewH);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, s.clipTop, s.viewW, Math.max(0, s.viewH - s.clipTop));
  ctx.clip();
  const sx = Math.round(s.scrollX);
  const sy = Math.round(s.scrollY);
  const visibleY = (y: number, h: number) => y + h >= -MARGIN && y <= s.viewH + MARGIN;

  for (const r of s.textLedges) {
    const y = Math.round(r.y) - sy;
    if (visibleY(y, TEXT_LINE_H)) drawTextLedge(ctx, s.palette, Math.round(r.x) - sx, y, Math.round(r.w));
  }
  for (const r of s.ledges) {
    const y = Math.round(r.y) - sy;
    if (visibleY(y, r.h)) drawLedge(ctx, s.palette, Math.round(r.x) - sx, y, Math.round(r.w));
  }
  if (s.floor) {
    const y = Math.round(s.floor.y) - sy;
    if (visibleY(y, 10)) drawLedge(ctx, s.palette, Math.round(s.floor.x) - sx, y, Math.round(s.floor.w));
  }

  const bob = (s.tick >> 3) & 1 ? CAP_H : 0;
  const sparkle = (s.tick >> 4) & 1;
  for (const c of s.collectibles) {
    if (s.collected.includes(c.id)) continue;
    const y = Math.round(c.y) - sy - bob;
    if (visibleY(y, 24)) drawSprite(ctx, GEM_FRAMES[sparkle]!, s.palette, Math.round(c.x) - sx, y);
  }

  if (s.castle) {
    const y = Math.round(s.castle.y) - sy;
    if (visibleY(y, s.castle.h)) drawSprite(ctx, CASTLE_SPRITE, s.palette, Math.round(s.castle.x) - sx, y);
  }

  if (s.showSlime) {
    const map = SLIME_FRAMES[s.frame];
    const w = spriteWidth(map) * SPRITE_SCALE;
    const h = map.length * SPRITE_SCALE;
    const x = Math.round(s.body.x + (SLIME.w - w) / 2) - sx;
    const y = Math.round(s.body.y + SLIME.h - h) - sy;
    drawSprite(ctx, map, s.palette, x, y, SPRITE_SCALE, s.flip);
  }

  if (s.castle && (s.fireworksMs !== null || s.fireworksStatic)) {
    const cx = s.castle.x + s.castle.w / 2;
    for (const b of BURSTS) {
      const idx = s.fireworksStatic ? 2 : Math.floor(((s.fireworksMs ?? 0) - b.at) / BURST_FRAME_MS);
      if (idx < 0 || idx >= FIREWORK_FRAMES.length) continue;
      if (s.fireworksStatic && b.at > 1000) continue; // a few bursts, not the whole show
      const map = FIREWORK_FRAMES[idx]!;
      const size = spriteWidth(map) * FIREWORK_SCALE;
      const x = Math.round(cx + b.dx - size / 2) - sx;
      const y = Math.round(s.castle.y + b.dy - size / 2) - sy;
      if (visibleY(y, size)) drawSprite(ctx, map, s.palette, x, y, FIREWORK_SCALE, false, SWAPS[b.c]);
    }
  }
  ctx.restore();
}
