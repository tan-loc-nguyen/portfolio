// "What is a platform?" (D33): the SINGLE source of truth for the slime game and for the fixture generator (scripts/game-measure.ts).
//
// THE RULE. Every human-visible element that exists before the game starts is a platform: elements that own visible text (headings,
// dates, role lines, paragraphs, list items, chips), links, buttons, inputs, images, and anything marked `data-platform` (the dashed
// section dividers are real `<GroundLine />` elements for exactly this reason). Measured at INK bounds: the union of the element's own
// text boxes (a paragraph is one block: top = its first line, width = its widest line), lowered to the visual top of the glyphs, so the
// slime stands directly on the letters. Controls, images and anything that paints its own box (a chip's border, a button) use their
// border box. New content needs no game changes. Nothing is drawn for platforms.
//
// OPT-OUTS live here, in ONE place: GAME_UI_SELECTOR (header, nav, the chat aside, the footer, the game's own UI) and the explicit
// `data-no-platform` marker. aria-hidden decoration is not a platform unless it is marked `data-platform`.
//
// TWO LAYERS. The pure layer (`platformFromCandidate`, `unionBox`, ...) decides everything from plain numbers and is unit tested. The
// DOM layer (`collectPlatformSamples`) only extracts those facts from the real page and is covered by e2e. This file has NO imports:
// the app bundles it, and scripts/game-measure.ts runs it unchanged inside headless Chromium, so the two can never drift.

/** Marks an element as a platform even though it is aria-hidden decoration or has no text (value = label). */
export const PLATFORM_ATTR = 'data-platform';
/** Opts an element (and everything inside it) out of being a platform. */
export const NO_PLATFORM_ATTR = 'data-no-platform';
/** Nothing inside these is ever a platform: the page chrome, the chat panel, the game's own UI, the footer (the castle sits on its ground line). */
export const GAME_UI_SELECTOR = `header, nav, aside, footer, [data-game-ui], [${NO_PLATFORM_ATTR}]`;

/** The idle slime button in the ask section. It IS the slime, so it is not a platform (`data-no-platform`); the run starts where its sprite is. */
export const START_SELECTOR = '[data-game-entry="ask"]';
/** Section ids the game and the fixtures use as anchors (collectibles anchor to them). */
export const ANCHOR_IDS = ['top', 'ask', 'experience', 'skills', 'projects', 'contact'] as const;

/** Slivers narrower than this cannot be stood on. */
export const MIN_INK_W = 4;
/** Zero-height boxes are not visible. (A 3 px divider is.) */
export const MIN_INK_H = 1;
/** An element whose own box is smaller than this in BOTH directions is clipped away (the `sr-only` pattern is 1 x 1 px). */
const CLIPPED_PX = 2;
/** The glyph-top correction never eats more than this share of a text line. */
const MAX_GAP_SHARE = 0.5;
const LABEL_MAX = 60;

/** A rectangle in PAGE coordinates (the viewport box plus the scroll offsets), y down. */
export type Box = { x: number; y: number; w: number; h: number };

/** What the DOM layer reports about one element; the pure layer turns it into a platform (or nothing). */
export type PlatformCandidate = {
  tag: string;
  /** Own text (collapsed, at most 60 chars), or the aria-label / data-platform value / alt of a control. For tests and reports. */
  label: string;
  /** `text`: extent = union of `textBoxes`; `box`: extent = the border box (controls, images, painted boxes, dividers). */
  kind: 'text' | 'box';
  textBoxes: Box[];
  box: Box;
  /** Pixels between the top of the first text box and the top of the tallest glyph (0 when unknown). */
  glyphGap: number;
  visible: boolean;
  /** Inside GAME_UI_SELECTOR (header, nav, aside, footer, [data-game-ui]) or opted out with data-no-platform. */
  excluded: boolean;
  /** aria-hidden decoration that is not marked data-platform. */
  decorative: boolean;
};

export type PlatformSample = Box & { kind: PlatformCandidate['kind']; label: string; tag: string };

/** The smallest box covering all of them; null for none. */
export function unionBox(boxes: readonly Box[]): Box | null {
  const first = boxes[0];
  if (!first) return null;
  let x0 = first.x;
  let y0 = first.y;
  let x1 = first.x + first.w;
  let y1 = first.y + first.h;
  for (const b of boxes) {
    if (b.x < x0) x0 = b.x;
    if (b.y < y0) y0 = b.y;
    if (b.x + b.w > x1) x1 = b.x + b.w;
    if (b.y + b.h > y1) y1 = b.y + b.h;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The ink extent of text: the union of its line boxes, with the top lowered to the glyph tops. */
function textInk(c: PlatformCandidate): Box | null {
  const u = unionBox(c.textBoxes.filter((b) => b.w > 0 && b.h > 0));
  if (!u) return null;
  const gap = Math.min(Math.max(0, c.glyphGap), u.h * MAX_GAP_SHARE);
  return { x: u.x, y: u.y + gap, w: u.w, h: u.h - gap };
}

/** The decision for one element: a platform at its ink bounds, or null (excluded, decorative, invisible, clipped, a sliver). */
export function platformFromCandidate(c: PlatformCandidate): PlatformSample | null {
  if (c.excluded || c.decorative || !c.visible) return null;
  if (c.box.w < CLIPPED_PX && c.box.h < CLIPPED_PX) return null;
  const ink = c.kind === 'text' ? textInk(c) : c.box;
  if (!ink || ink.w < MIN_INK_W || ink.h < MIN_INK_H) return null;
  return { x: ink.x, y: ink.y, w: ink.w, h: ink.h, kind: c.kind, label: c.label, tag: c.tag };
}

/** DOM order is kept. */
export function platformsFromCandidates(candidates: readonly PlatformCandidate[]): PlatformSample[] {
  const out: PlatformSample[] = [];
  for (const c of candidates) {
    const s = platformFromCandidate(c);
    if (s) out.push(s);
  }
  return out;
}

/** A 2D transform as `DOMMatrix` reports it (`matrix(a, b, c, d, e, f)`). */
export type Matrix2D = { a: number; b: number; c: number; d: number; e: number; f: number };

/**
 * The box an element would have WITHOUT its own scale/translate transform, from the box the browser reports WITH it
 * (`getBoundingClientRect` includes transforms) and the transform's origin (px, from the element's untransformed top-left).
 * A decorative animation (the idle slime's `slime-bob` squash) must never move a platform: platforms are layout, not paint.
 * Rotations and skews cannot be undone from the bounding box: the reported box is returned as is.
 */
export function untransformedBox(box: Box, m: Matrix2D, origin: { x: number; y: number }): Box {
  if (m.b !== 0 || m.c !== 0 || m.a === 0 || m.d === 0) return box;
  const w = box.w / Math.abs(m.a);
  const h = box.h / Math.abs(m.d);
  // where the untransformed left/right (top/bottom) edges land, relative to the untransformed top-left corner
  const mapX = (x: number) => origin.x + m.a * (x - origin.x) + m.e;
  const mapY = (y: number) => origin.y + m.d * (y - origin.y) + m.f;
  return { x: box.x - Math.min(mapX(0), mapX(w)), y: box.y - Math.min(mapY(0), mapY(h)), w, h };
}

/** A computed colour that paints nothing (`transparent`, or any colour function with alpha 0). */
export function isTransparent(c: string): boolean {
  return c === '' || c === 'transparent' || /^rgba\((?:[^,)]+,){3}\s*0(?:\.0+)?\s*\)$|\/\s*0(?:\.0+)?\s*\)$/.test(c);
}

/** What an element (and its ::before / ::after) paints, as computed values. The pure input of `paintsOwnBox`. */
export type PaintFacts = {
  backgroundColor: string;
  backgroundImage: string;
  borders: { width: string; style: string; color: string }[];
  pseudos: { content: string; position: string; backgroundColor: string; backgroundImage: string }[];
};

/**
 * True when the element draws a box of its own: a background, a visible border, or an absolutely positioned ::before/::after that
 * paints a fill (the pixel buttons and fields of D7 draw their fill and border that way, on a transparent, borderless element). Such
 * an element is a platform at its border box; plain text is a platform at its ink.
 */
export function paintsOwnBox(f: PaintFacts): boolean {
  const paints = (color: string, image: string) => !isTransparent(color) || (image !== 'none' && image !== '');
  if (paints(f.backgroundColor, f.backgroundImage)) return true;
  if (f.borders.some((b) => parseFloat(b.width) > 0 && b.style !== 'none' && b.style !== 'hidden' && !isTransparent(b.color))) return true;
  return f.pseudos.some((p) => p.content !== 'none' && p.content !== 'normal' && (p.position === 'absolute' || p.position === 'fixed') && paints(p.backgroundColor, p.backgroundImage));
}

// ---------------------------------------------------------------------------------------------------------------------
// The DOM layer. Thin on purpose: it reads facts, the pure layer decides. Never call it from the frame loop (it reads layout).

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'br', 'html', 'body', 'option', 'optgroup']);
/** Elements whose border box is their visible extent. */
const BOX_TAGS = new Set(['button', 'input', 'select', 'textarea', 'img', 'video', 'canvas', 'iframe']);
/** A control owns everything inside it: its descendants are not separate platforms (the button is one visible thing). */
const CONTROL_SELECTOR = 'a[href], button, select, textarea, [role="button"], [role="link"]';

/** Computed paint facts of an element, for `paintsOwnBox`. */
function paintFactsOf(el: Element): PaintFacts {
  const cs = getComputedStyle(el);
  const pseudo = (which: '::before' | '::after') => {
    const p = getComputedStyle(el, which);
    return { content: p.content, position: p.position, backgroundColor: p.backgroundColor, backgroundImage: p.backgroundImage };
  };
  return {
    backgroundColor: cs.backgroundColor,
    backgroundImage: cs.backgroundImage,
    borders: (['Top', 'Right', 'Bottom', 'Left'] as const).map((side) => ({ width: cs[`border${side}Width`], style: cs[`border${side}Style`], color: cs[`border${side}Color`] })),
    pseudos: [pseudo('::before'), pseudo('::after')],
  };
}

/**
 * The visible extent of a control, in page coordinates. Its border box, EXCEPT for a transparent, borderless control with no text of
 * its own whose content is a picture (the idle slime button: a 48 x 40 button around a 48 x 33 sprite): then the picture's box, so
 * the slime stands on what the visitor sees, not on empty padding. (The picture may be hidden: its box still counts.)
 */
export function visibleBox(el: Element): Box {
  if (!/\S/.test(el.textContent ?? '') && !paintsOwnBox(paintFactsOf(el))) {
    const pictures = [...el.querySelectorAll('svg, img')].map(layoutBox).filter((b) => b.w > 0 && b.h > 0);
    const u = unionBox(pictures);
    if (u) return u;
  }
  return layoutBox(el);
}

/** The element's border box in page coordinates, as laid out: its own scale/translate transform (an animation) is undone. */
export function layoutBox(el: Element): Box {
  const r = el.getBoundingClientRect();
  const box = { x: r.left, y: r.top, w: r.width, h: r.height };
  const cs = getComputedStyle(el);
  let out = box;
  if (cs.transform !== 'none' && cs.transform !== '') {
    const [ox = '0', oy = '0'] = cs.transformOrigin.split(' ');
    out = untransformedBox(box, new DOMMatrixReadOnly(cs.transform), { x: parseFloat(ox) || 0, y: parseFloat(oy) || 0 });
  }
  return { x: out.x + window.scrollX, y: out.y + window.scrollY, w: out.w, h: out.h };
}

/** Facts about every element that could be a platform, in DOM order. Page coordinates. */
export function collectCandidates(root: ParentNode = document): PlatformCandidate[] {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const toBox = (r: { left: number; top: number; width: number; height: number }): Box => ({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height });
  const range = document.createRange();
  const ctx = document.createElement('canvas').getContext('2d');
  const out: PlatformCandidate[] = [];

  const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
  const isClipped = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width < CLIPPED_PX && r.height < CLIPPED_PX;
  };
  const textNodesOf = (el: Element, deep: boolean): Text[] => {
    const nodes: Text[] = [];
    if (!deep) {
      for (const n of el.childNodes) if (n.nodeType === 3 && /\S/.test(n.nodeValue ?? '')) nodes.push(n as Text);
      return nodes;
    }
    const walker = document.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = n.parentElement;
      if (/\S/.test(n.nodeValue ?? '') && parent && !isClipped(parent)) nodes.push(n as Text);
    }
    return nodes;
  };
  const boxesOf = (nodes: Text[]): Box[] => {
    const boxes: Box[] = [];
    for (const n of nodes) {
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) boxes.push(toBox(r));
    }
    return boxes;
  };
  /** Distance from the top of a text line box to the top of its tallest glyph: (font ascent) - (ascent of the actual letters). */
  const glyphGap = (el: Element, node: Text): number => {
    if (!ctx) return 0;
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    let text = (node.nodeValue ?? '').trim();
    if (cs.textTransform === 'uppercase') text = text.toUpperCase();
    else if (cs.textTransform === 'lowercase') text = text.toLowerCase();
    const m = ctx.measureText(text);
    return Number.isFinite(m.fontBoundingBoxAscent) && Number.isFinite(m.actualBoundingBoxAscent) ? Math.max(0, m.fontBoundingBoxAscent - m.actualBoundingBoxAscent) : 0;
  };
  const isVisible = (el: Element): boolean => {
    const check = (el as Element & { checkVisibility?: (o: Record<string, boolean>) => boolean }).checkVisibility;
    return typeof check === 'function' ? check.call(el, { checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true }) : true;
  };

  for (const el of root.querySelectorAll('*')) {
    const tag = el.localName;
    if (SKIP_TAGS.has(tag)) continue;
    if (tag !== 'svg' && el.closest('svg')) continue;
    const marked = el.hasAttribute(PLATFORM_ATTR);
    if (!marked && el.parentElement?.closest(CONTROL_SELECTOR)) continue;

    const link = tag === 'a' && el.hasAttribute('href');
    const controlLike = BOX_TAGS.has(tag) || (tag === 'svg' && el.hasAttribute('role')) || el.getAttribute('role') === 'button';
    const textNodes = textNodesOf(el, link);
    const hasText = textNodes.length > 0;
    if (!controlLike && !marked && !hasText && !link) continue;

    const box = controlLike || (marked && !hasText) || (link && !hasText) || (hasText && paintsOwnBox(paintFactsOf(el)));
    const kind: PlatformCandidate['kind'] = box ? 'box' : 'text';
    const ariaHidden = el.closest('[aria-hidden="true"]');
    const label = kind === 'text' ? textNodes.map((n, i) => (i > 0 && n.previousSibling?.nodeName === 'BR' ? ' ' : '') + (n.nodeValue ?? '')).join('') : (el.getAttribute('aria-label') || el.getAttribute(PLATFORM_ATTR) || el.getAttribute('alt') || el.textContent || tag);

    out.push({
      tag,
      label: clean(label),
      kind,
      textBoxes: kind === 'text' ? boxesOf(textNodes) : [],
      box: kind === 'box' ? visibleBox(el) : layoutBox(el),
      glyphGap: kind === 'text' && textNodes[0] ? glyphGap(el, textNodes[0]) : 0,
      visible: isVisible(el),
      excluded: el.closest(GAME_UI_SELECTOR) !== null,
      decorative: ariaHidden !== null && !marked && !ariaHidden.hasAttribute(PLATFORM_ATTR),
    });
  }
  return out;
}

/** The platforms of the page as it looks right now, at ink bounds, in page coordinates and DOM order. */
export function collectPlatformSamples(root: ParentNode = document): PlatformSample[] {
  return platformsFromCandidates(collectCandidates(root));
}
