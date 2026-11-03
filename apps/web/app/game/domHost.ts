// The real DOM behind GameHost (Task 9.4): the measuring query layer, the canvas, listeners, observers. Tested end to end by
// e2e/game.spec.ts (the controller itself is unit tested with a fake host).
import { openStore } from '../chat/openStore';
import { DESKTOP_QUERY } from '../chat/mode';
import { parseLength, type GameHost, type PageMeasure } from './controller';
import { createPaletteCache, type canvasSize } from './render';
import { pageRect } from './platforms';
import { ANCHOR_IDS, collectPlatformSamples, START_SELECTOR, visibleBox } from './visibleThings';

/** Where the desktop chat panel's left edge is, in page coordinates, or null (closed, or the mobile sheet). The panel slides in with a transform: its layout width is what counts. */
function panelLeft(scrollX: number): number | null {
  if (!openStore.getSnapshot().open || !window.matchMedia(DESKTOP_QUERY).matches) return null;
  const root = document.documentElement;
  const aside = document.querySelector<HTMLElement>('aside[data-mode="aside"]');
  const width = aside?.offsetWidth || parseLength(getComputedStyle(root).getPropertyValue('--chat-w'), parseFloat(getComputedStyle(root).fontSize) || 16);
  return width ? root.clientWidth - width + scrollX : null;
}

/** One measurement of the page, in PAGE coordinates (viewport box + scroll). The ONLY place the game reads layout; never called from the frame loop. */
export function measureDom(): PageMeasure {
  const scroll = { x: window.scrollX, y: window.scrollY };
  const elements = collectPlatformSamples(document);
  const anchors: PageMeasure['measured']['anchors'] = {};
  for (const id of ANCHOR_IDS) {
    const el = document.getElementById(id);
    if (el) anchors[id] = pageRect(el.getBoundingClientRect(), scroll);
  }
  // The idle slime button (not a platform: it is the slime): the run starts where its sprite is.
  const start = document.querySelector(START_SELECTOR);
  if (start) {
    const v = visibleBox(start); // the sprite, not the 48 x 40 button around it
    anchors['start'] = { x: v.x, y: v.y, w: v.w, h: v.h };
  }
  const footer = document.querySelector('footer');
  if (footer) anchors['footer'] = pageRect(footer.getBoundingClientRect(), scroll);
  const main = document.querySelector('main');
  const box = main ? pageRect(main.getBoundingClientRect(), scroll) : { x: 0, y: 0, w: window.innerWidth, h: 0 };
  const cs = main ? getComputedStyle(main) : null;
  const padL = cs ? parseFloat(cs.paddingLeft) || 0 : 0;
  const padR = cs ? parseFloat(cs.paddingRight) || 0 : 0;
  return {
    measured: { elements, anchors, content: { x: box.x + padL, w: box.w - padL - padR }, panelLeft: panelLeft(scroll.x) },
    viewport: { w: window.innerWidth, h: window.innerHeight },
    maxScrollY: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
    topInset: Math.max(0, document.querySelector('header')?.getBoundingClientRect().bottom ?? 0),
  };
}

const PUSH_SETTLE_MS = 320;

/** Layout may have changed: <main> resized, web fonts arrived, the chat panel opened/closed (and its stepped push has settled, which a centred column does not report to a ResizeObserver). */
function observeLayout(onChange: () => void): () => void {
  let live = true;
  const timers = new Set<number>();
  const later = () => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      if (live) onChange();
    }, PUSH_SETTLE_MS);
    timers.add(id);
  };
  const main = document.querySelector('main');
  const ro = typeof ResizeObserver === 'function' && main ? new ResizeObserver(() => onChange()) : null;
  if (main) ro?.observe(main);
  void document.fonts?.ready.then(() => {
    if (live) onChange();
  });
  const onFontsLoaded = () => onChange(); // a font that arrives after `ready` (a weight used by text rendered later) moves the ink without resizing <main>
  document.fonts?.addEventListener('loadingdone', onFontsLoaded);
  let wasOpen = openStore.getSnapshot().open;
  const unsub = openStore.subscribe(() => {
    const open = openStore.getSnapshot().open;
    if (open === wasOpen) return;
    wasOpen = open;
    onChange(); // the panel limit applies at once (the slime must never stand in the panel) ...
    later(); // ... and again when the page push has settled
  });
  const onEnd = (e: TransitionEvent) => {
    if (e.propertyName === 'padding-right' && live) onChange();
  };
  document.body.addEventListener('transitionend', onEnd);
  return () => {
    live = false;
    ro?.disconnect();
    document.fonts?.removeEventListener('loadingdone', onFontsLoaded);
    unsub();
    document.body.removeEventListener('transitionend', onEnd);
    for (const id of timers) clearTimeout(id);
  };
}

function frameMs(): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--frame').trim();
  const n = parseFloat(v);
  return Number.isFinite(n) ? (v.endsWith('ms') ? n : n * 1000) : 40;
}

export function createDomHost(canvas: HTMLCanvasElement): GameHost {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const palette = createPaletteCache((name) => cs.getPropertyValue(name), () => root.dataset['theme'] ?? 'light');
  const frame = frameMs();
  return {
    now: () => performance.now(),
    raf: (cb) => requestAnimationFrame(cb),
    caf: (id) => cancelAnimationFrame(id),
    measure: measureDom,
    scrollX: () => window.scrollX,
    scrollY: () => window.scrollY,
    scrollTo: (y) => window.scrollTo({ top: y, behavior: 'instant' }),
    hidden: () => document.hidden,
    reducedMotion: () => reduce.matches,
    frameMs: () => (reduce.matches ? 0 : frame),
    dpr: () => window.devicePixelRatio,
    ctx,
    palette: () => palette.get(),
    setCanvasSize(size: ReturnType<typeof canvasSize>) {
      if (canvas.width !== size.pxW) canvas.width = size.pxW;
      if (canvas.height !== size.pxH) canvas.height = size.pxH;
    },
    storage() {
      try {
        return window.localStorage;
      } catch {
        return null;
      }
    },
    random: Math.random,
    listen(target, type, fn, passive) {
      const t: Window | Document = target === 'window' ? window : document;
      const handler = fn as unknown as EventListener;
      const opts = passive === undefined ? undefined : { passive };
      t.addEventListener(type, handler, opts);
      return () => t.removeEventListener(type, handler);
    },
    observeLayout,
  };
}

