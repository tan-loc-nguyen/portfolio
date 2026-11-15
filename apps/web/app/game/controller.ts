// The game controller (Task 9.4): the loop that ties the pure modules (physics, world, run, camera, render) together. It knows
// nothing about React or the real DOM: everything it touches comes through `GameHost`, so the unit tests drive it with a fake clock,
// a fake raf and counters (no jsdom/happy-dom). domHost.ts is the real implementation.
//
// LOOP PERFORMANCE (review issue 16A). Layout is measured ONLY by `host.measure()`, and that is called from `start`, `restart` and
// `remeasure` (ResizeObserver on <main>, window resize, document.fonts.ready, chat panel open/close), never from `frame`. A frame
// does: fixed-step physics against the platforms within one viewport height of the slime, collectible/castle checks, and, on each
// `--frame` tick, the camera step, one `scrollTo` and one canvas draw. `requestAnimationFrame` is scheduled only while the game
// runs, the tab is visible and the run is not cleared: there is no idle loop.
import { cameraStep } from './camera';
import { advance, SLIME, STEP_MS, type Body, type Input, type Rect } from './physics';
import { reachesCastle, resnap } from './platforms';
import { canvasSize, drawScene, flipForFacing, slimeFrame, type Ctx2D, type Palette, type Scene } from './render';
import { bestTime, collect, ENTER_MS, foundFacts, reachCastle, runMs, startRun, tickEnding, type RunState } from './run';
import { buildWorld, withStones, type Measured, type World } from './world';

/** What a measurement returns: the page geometry in page coordinates plus the viewport. */
export type PageMeasure = { measured: Measured; viewport: { w: number; h: number }; maxScrollY: number; /** Viewport y of the sticky header's bottom edge. */ topInset: number };

export type EventLike = { key: string; repeat?: boolean; isComposing?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; cancelable?: boolean; target: unknown; preventDefault(): void };
type TargetLike = { tagName?: string; isContentEditable?: boolean; closest?(selector: string): unknown } | null;

export interface GameHost {
  now(): number;
  raf(cb: (t: number) => void): number;
  caf(id: number): void;
  /** The DOM query layer. NEVER called from the frame loop. */
  measure(): PageMeasure;
  scrollX(): number;
  scrollY(): number;
  scrollTo(y: number): void;
  hidden(): boolean;
  reducedMotion(): boolean;
  /** `--frame` in ms (40); 0 under reduced motion = draw every animation frame. */
  frameMs(): number;
  dpr(): number;
  ctx: Ctx2D;
  /** The colours of the current theme (cached per theme). */
  palette(): Palette;
  setCanvasSize(size: ReturnType<typeof canvasSize>): void;
  storage(): Pick<Storage, 'getItem' | 'setItem'> | null;
  random(): number;
  /** add/removeEventListener on window or document; returns the remover. `passive: false` for the wheel handler. */
  listen(target: 'window' | 'document', type: string, fn: (e: EventLike) => void, passive?: boolean): () => void;
  /** Calls `onChange` when the layout may have changed: ResizeObserver on <main>, document.fonts.ready, the chat panel opening/closing and its push settling. */
  observeLayout(onChange: () => void): () => void;
}

export type Summary = { found: number; total: number; ms: number; best: number; isBest: boolean; facts: string[] };

export type GameHooks = {
  onCollect?(fact: string): void;
  /** Every phase change (playing -> entering -> fireworks -> cleared) and every new run; `summary` is set once, on cleared. */
  onRun?(run: RunState, summary: Summary | null): void;
  /** Slime top-centre in viewport CSS px, once per drawn frame (the toast follows it). */
  onSlime?(x: number, y: number): void;
  /** Esc: the owner of the game tears it down (and calls `stop`). */
  onExit?(): void;
  /** Something threw in the loop (draw, a hook): the game has already stopped itself; the owner restores the page and announces it. */
  onError?(error: unknown): void;
};

export type GameOptions = {
  /** The first run's clock waits for `beginClock()` (the how-to-play box is open); "play again" always starts its clock at once. */
  deferClock?: boolean;
  /** Fill the page's climb-back gaps with stepping stones (safetyNet.ts). OFF by default (D33): the page is the level and nothing extra is added or drawn. */
  autoStones?: boolean;
};

export type GameState = {
  running: boolean;
  body: Body;
  world: World;
  run: RunState;
  /** The slime has walked into the castle (hidden). */
  inside: boolean;
  summary: Summary | null;
  view: { w: number; h: number };
  maxScrollY: number;
  topInset: number;
};

export const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
/**
 * Where the game never takes a key (and never swallows the wheel): the chat panel and its focusable scroll regions, the game's own
 * cards, dialogs. Arrows and Space there belong to the widget (scrolling the transcript). Escape stays the game's everywhere.
 */
export const KEY_EXEMPT_SELECTOR = 'aside, [data-game-ui], [role="dialog"], [role="region"][tabindex]';
const INTERACTIVE_SELECTOR = 'button, a[href], summary, [role="button"], [role="link"]';

/** True when typing goes into a field: the game must not take the key (the chat input). */
export function isEditableTarget(t: unknown): boolean {
  const el = t as TargetLike;
  if (!el || typeof el !== 'object') return false;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  return typeof el.closest === 'function' && el.closest(EDITABLE_SELECTOR) != null;
}

const inExemptRegion = (t: unknown): boolean => {
  const el = t as TargetLike;
  return !!el && typeof el === 'object' && typeof el.closest === 'function' && el.closest(KEY_EXEMPT_SELECTOR) != null;
};

const isInteractiveTarget = (t: unknown): boolean => {
  const el = t as TargetLike;
  return !!el && typeof el === 'object' && typeof el.closest === 'function' && el.closest(INTERACTIVE_SELECTOR) != null;
};

export type KeyAction = 'left' | 'right' | 'jump' | 'down';
/** Arrows, Space (jump) and the down arrow (drop). Space on a button or link is left alone (it presses it); the arrows are always the game's. */
export function keyAction(key: string, onInteractive = false): KeyAction | null {
  switch (key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowDown':
      return 'down';
    case 'ArrowUp':
      return 'jump';
    case ' ':
    case 'Spacebar':
      return onInteractive ? null : 'jump';
    default:
      return null;
  }
}

/** `getComputedStyle(...).getPropertyValue('--chat-w')` ("26rem", "416px") -> px. */
export function parseLength(value: string, rootFontPx: number): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(px|rem)\s*$/.exec(value);
  if (!m) return null;
  return Number(m[1]) * (m[2] === 'rem' ? rootFontPx : 1);
}

const WALK_SLOP_PX = 5;
const SUPPORTED_FRAME_MS = 40;

export function createGame(host: GameHost, facts: string[], hooks: GameHooks = {}, options: GameOptions = {}) {
  const empty: Rect = { x: 0, y: 0, w: 0, h: 0 };
  const state: GameState = {
    running: false,
    body: { x: 0, y: 0, vx: 0, vy: 0, onGround: true, dropping: 0 },
    world: { platforms: [], collectibles: [], stones: [], bounds: { minX: 0, maxX: 0, floorY: 0 }, castle: empty, start: { x: 0, y: 0, vx: 0, vy: 0, onGround: true, dropping: 0 }, startPlatform: null },
    run: { phase: 'playing', collected: [], facts: {}, startedAt: 0 },
    inside: false,
    summary: null,
    view: { w: 0, h: 0 },
    maxScrollY: 0,
    topInset: 0,
  };

  let rafId = 0;
  let last = 0;
  let acc = 0;
  let lastCameraT = 0;
  let lastRenderTick = -1;
  let landedTick = -1000;
  let wasOnGround = true;
  let facing: 1 | -1 = -1;
  let hiddenAt: number | null = null;
  let ratio = 1;
  let spaceHandled = false;
  let clockWaiting = false;
  let clearedDrawn = false;
  const keys = { left: false, right: false, down: false, jump: false };
  let latch = false;
  let unsubs: (() => void)[] = [];
  const input: Input = { left: false, right: false, jump: false, down: false };
  const near: Rect[] = [];
  const scene: Scene = {
    palette: {},
    ratio: 1,
    scrollX: 0,
    scrollY: 0,
    viewW: 0,
    viewH: 0,
    clipTop: 0,
    collectibles: [],
    stones: [],
    collected: [],
    castle: null,
    body: { x: 0, y: 0 },
    frame: 'idle',
    flip: false,
    showSlime: true,
    tick: 0,
    fireworksMs: null,
    fireworksStatic: false,
  };

  const clearKeys = () => {
    keys.left = keys.right = keys.down = keys.jump = false;
    latch = false;
  };

  /** Rebuild the world from a measurement. Throws when the page has no footer or start spot. */
  function rebuild(m: PageMeasure): void {
    const world = buildWorld(m.measured);
    state.world = options.autoStones === true ? withStones(world) : world;
    state.view = m.viewport;
    state.maxScrollY = m.maxScrollY;
    state.topInset = m.topInset;
    const size = canvasSize(m.viewport.w, m.viewport.h, host.dpr());
    ratio = size.ratio;
    host.setCanvasSize(size);
  }

  /** Re-measure (resize, fonts, panel): rebuild the world and put a standing slime back on a platform (physics cannot repair a moved layout). */
  function remeasure(): void {
    if (!state.running) return;
    // The ask section collapses when the chat opens, which moves the idle slime button (the start platform) UP. A slime standing on it
    // stays on it (it would otherwise be "below" the new platform and fall to the next element, far below).
    const was = state.world.startPlatform;
    const b0 = state.body;
    const onStart = !!was && b0.onGround && Math.abs(b0.y + SLIME.h - was.y) < 1.5;
    try {
      rebuild(host.measure());
    } catch {
      return; // anchors missing for a moment (page re-rendering): keep the old world
    }
    const b = state.body;
    const now = state.world.startPlatform;
    if (onStart && now) {
      const { bounds } = state.world;
      const x = Math.min(Math.max(b.x, bounds.minX), Math.max(bounds.minX, bounds.maxX - SLIME.w));
      state.body = { x, y: now.y - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0, ...(b.jumpHeld === undefined ? {} : { jumpHeld: b.jumpHeld }) };
    } else if (b.onGround || b.y + SLIME.h > state.world.bounds.floorY) state.body = resnap(b, state.world.platforms, state.world.bounds);
    // the end card is up and the visitor may have scrolled away: redraw, but never move the page
    if (state.run.phase === 'cleared') guard(() => drawNow(host.now(), 0, false));
  }

  function newRun(now: number): boolean {
    try {
      rebuild(host.measure());
    } catch {
      return false;
    }
    state.body = { ...state.world.start };
    state.run = startRun(facts, host.random, now, state.world.collectibles.map((c) => c.id));
    state.inside = false;
    state.summary = null;
    clearedDrawn = false;
    wasOnGround = true;
    landedTick = -1000;
    facing = -1;
    acc = 0;
    clearKeys();
    return true;
  }

  function summarise(): Summary {
    const ms = runMs(state.run);
    const best = bestTime(host.storage(), ms);
    return {
      found: state.run.collected.length,
      total: Object.keys(state.run.facts).length,
      ms,
      best,
      isBest: best === Math.max(1, Math.round(ms)),
      facts: foundFacts(state.run),
    };
  }

  const overlaps = (b: Body, c: Rect) => b.x < c.x + c.w && b.x + SLIME.w > c.x && b.y < c.y + c.h && b.y + SLIME.h > c.y;

  function physics(t: number, dt: number, curTick: number): void {
    const phase = state.run.phase;
    if (phase === 'playing') {
      input.left = keys.left;
      input.right = keys.right;
      input.down = keys.down;
      input.jump = keys.jump || latch;
    } else {
      input.down = false;
      input.jump = false;
      input.left = input.right = false;
      if (phase === 'entering' && !state.inside && !host.reducedMotion()) {
        const door = state.world.castle.x + state.world.castle.w / 2;
        const cx = state.body.x + SLIME.w / 2;
        input.right = cx < door - WALK_SLOP_PX;
        input.left = cx > door + WALK_SLOP_PX;
        if (!input.left && !input.right && state.body.onGround) state.inside = true;
      }
    }
    if (input.left !== input.right) facing = input.right ? 1 : -1;

    // Only the platforms within one viewport height of the slime take part (one array, reused).
    near.length = 0;
    const vh = state.view.h;
    const by = state.body.y;
    for (const p of state.world.platforms) if (Math.abs(p.y - by) <= vh) near.push(p);

    const r = advance(state.body, input, near, state.world.bounds, dt, acc);
    state.body = r.body;
    acc = r.acc;
    if (r.steps > 0) latch = false; // a tap has been seen by at least one physics step
    if (!wasOnGround && state.body.onGround) landedTick = curTick;
    wasOnGround = state.body.onGround;

    if (phase === 'playing') {
      for (const c of state.world.collectibles) {
        if (state.run.collected.includes(c.id) || !overlaps(state.body, c)) continue;
        const got = collect(state.run, c.id);
        if (got.fact === '') continue;
        state.run = got.state;
        hooks.onCollect?.(got.fact);
      }
      if (reachesCastle(state.body, state.world.castle)) {
        state.run = reachCastle(state.run, t);
        clearKeys();
        hooks.onRun?.(state.run, null);
      }
    }

    const before = state.run;
    const next = tickEnding(before, t, host.reducedMotion());
    if (next !== before) {
      state.run = next;
      if (next.phase === 'fireworks') state.inside = true;
      let summary: Summary | null = null;
      if (next.phase === 'cleared') {
        if (!host.reducedMotion()) state.inside = true;
        summary = summarise();
        state.summary = summary;
      }
      hooks.onRun?.(next, summary);
    }
  }

  function drawNow(t: number, dtSteps = 0, camera = true): void {
    const reduced = host.reducedMotion();
    const phase = state.run.phase;
    let sy = host.scrollY();
    const target = camera ? cameraStep(sy, state.view.h, state.body.y + SLIME.h / 2, state.maxScrollY, reduced, dtSteps) : sy;
    if (target !== sy) {
      host.scrollTo(target);
      sy = host.scrollY();
    }
    const sx = host.scrollX();
    const unit = host.frameMs() > 0 ? host.frameMs() : SUPPORTED_FRAME_MS;
    const tick = reduced ? 0 : Math.floor(t / unit);
    scene.palette = host.palette();
    scene.ratio = ratio;
    scene.scrollX = sx;
    scene.scrollY = sy;
    scene.viewW = state.view.w;
    scene.viewH = state.view.h;
    scene.clipTop = state.topInset;
    scene.collectibles = state.world.collectibles;
    scene.stones = state.world.stones;
    scene.collected = state.run.collected;
    scene.castle = state.world.castle;
    scene.body.x = state.body.x;
    scene.body.y = state.body.y;
    scene.frame = slimeFrame({ onGround: state.body.onGround, vx: state.body.vx, tick, landedTick: reduced ? -1000 : landedTick });
    scene.flip = flipForFacing(facing);
    scene.showSlime = !state.inside;
    scene.tick = tick;
    scene.fireworksMs = phase === 'fireworks' && !reduced ? t - ((state.run.endedAt ?? t) + ENTER_MS) : null;
    scene.fireworksStatic = phase === 'cleared' || (reduced && phase !== 'playing');
    drawScene(host.ctx, scene);
    hooks.onSlime?.(state.body.x + SLIME.w / 2 - sx, state.body.y - sy);
  }

  /** Runs `fn`; if it throws, the game stops itself (no loop, no listeners) and the owner is told, so a draw error never leaves the page half-locked. */
  function guard(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      stop();
      if (hooks.onError) hooks.onError(error);
      else hooks.onExit?.();
    }
  }

  function frame(t: number): void {
    guard(() => frameBody(t));
  }

  function frameBody(t: number): void {
    rafId = 0;
    if (!state.running || host.hidden()) return;
    const dt = Math.max(0, t - last);
    last = t;
    const unit = host.frameMs();
    const curTick = Math.floor(t / (unit > 0 ? unit : SUPPORTED_FRAME_MS));
    physics(t, dt, curTick);
    if (state.run.phase === 'cleared') {
      // the final static frame (castle, bursts); the loop stops here. The camera only on the first one: a later frame (the tab shown again) must not yank a scrolled page back
      drawNow(t, (t - lastCameraT) / STEP_MS, !clearedDrawn);
      clearedDrawn = true;
      lastCameraT = t;
      return;
    }
    // Draw on the --frame cadence (25 fps stepped motion, D10); on every animation frame under reduced motion (frame = 0).
    if (unit === 0 || curTick !== lastRenderTick) {
      lastRenderTick = curTick;
      drawNow(t, (t - lastCameraT) / STEP_MS);
      lastCameraT = t;
    }
    schedule();
  }

  function schedule(): void {
    if (rafId === 0 && state.running && !host.hidden()) rafId = host.raf(frame);
  }

  function cancel(): void {
    if (rafId !== 0) host.caf(rafId);
    rafId = 0;
  }

  // ---- input ---------------------------------------------------------------------------------------------------
  const onKeyDown = (e: EventLike): void => {
    if (!state.running) return;
    if (e.isComposing) return; // an IME composition owns every key, Escape (cancel the composition) included
    if (e.key === 'Escape') {
      if (hooks.onExit) hooks.onExit();
      else stop();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target) || inExemptRegion(e.target)) return;
    if (state.run.phase !== 'playing') return;
    const action = keyAction(e.key, isInteractiveTarget(e.target));
    if (!action) return;
    e.preventDefault();
    if (action === 'jump') {
      if (!e.repeat) latch = true;
      keys.jump = true;
      if (e.key === ' ' || e.key === 'Spacebar') spaceHandled = true;
    } else keys[action] = true;
  };

  const onKeyUp = (e: EventLike): void => {
    if (!state.running) return;
    const action = keyAction(e.key, false);
    if (action === 'jump') {
      // arrow-up and space both release the jump; the latch still covers a tap shorter than one step
      keys.jump = false;
    } else if (action) keys[action] = false;
    if ((e.key === ' ' || e.key === 'Spacebar') && spaceHandled) {
      spaceHandled = false;
      e.preventDefault(); // a handled Space must not "click" the focused control on key-up
    }
  };

  const swallowScroll = (e: EventLike): void => {
    if (!state.running || e.cancelable === false) return;
    if (state.run.phase === 'cleared') return; // the end card is up and the loop has stopped: the page scrolls again
    // the chat panel (aside), the game's own cards and other widgets scroll normally
    if (inExemptRegion(e.target)) return;
    e.preventDefault();
  };

  const onVisibility = (): void => {
    if (host.hidden()) {
      cancel();
      hiddenAt = host.now();
      clearKeys();
      return;
    }
    const now = host.now();
    if (hiddenAt !== null && state.run.phase === 'playing') {
      // the hidden time does not count against the visitor's run time
      state.run = { ...state.run, startedAt: state.run.startedAt + (now - hiddenAt) };
    }
    hiddenAt = null;
    acc = 0; // resume without a physics jump: the hidden time is never simulated
    last = now;
    lastCameraT = now;
    schedule();
  };

  function attach(): void {
    unsubs = [
      host.listen('window', 'keydown', onKeyDown),
      host.listen('window', 'keyup', onKeyUp),
      host.listen('window', 'blur', clearKeys),
      host.listen('window', 'resize', remeasure),
      host.listen('window', 'wheel', swallowScroll, false),
      host.listen('document', 'visibilitychange', onVisibility),
      host.observeLayout(remeasure),
    ];
  }

  function start(): boolean {
    if (state.running) return true;
    state.running = true;
    const now = host.now();
    if (!newRun(now)) {
      state.running = false;
      return false;
    }
    attach();
    clockWaiting = options.deferClock === true;
    last = now;
    lastCameraT = now;
    lastRenderTick = -1;
    hooks.onRun?.(state.run, null);
    schedule();
    return true;
  }

  /** Starts the run clock of a `deferClock` game, once; any other call does nothing. */
  function beginClock(): void {
    if (!clockWaiting) return;
    clockWaiting = false;
    if (state.run.phase === 'playing') state.run = { ...state.run, startedAt: host.now() };
  }

  function stop(): void {
    cancel();
    for (const u of unsubs) u();
    unsubs = [];
    state.running = false;
    clockWaiting = false;
    clearKeys();
  }

  /** "play again": a fresh measurement and a new run (new random fact deal). */
  function restart(): void {
    if (!state.running) return;
    cancel();
    const now = host.now();
    if (!newRun(now)) return;
    clockWaiting = false;
    last = now;
    lastCameraT = now;
    lastRenderTick = -1;
    hooks.onRun?.(state.run, null);
    schedule();
  }

  return { state, start, stop, restart, remeasure, beginClock };
}

export type GameController = ReturnType<typeof createGame>;
