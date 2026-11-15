import { describe, expect, it } from 'vitest';
import { createGame, isEditableTarget, type GameOptions, keyAction, parseLength, type EventLike, type GameHooks, type GameHost, type PageMeasure } from './controller';
import { LAYOUTS, type LayoutFixture } from './layoutFixtures';
import { buildWorld } from './world';
import { JUMP_SPEED, SLIME, STEP_MS } from './physics';
import { canvasSize } from './render';
import { ENTER_MS, FIREWORKS_MS } from './run';

const FACTS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];

type Listener = (e: EventLike) => void;

/** A fake browser: a manual clock and raf queue, counters for everything the performance rules are about. */
function fakeHost(opts: { layout?: number; reduced?: boolean; dpr?: number; custom?: LayoutFixture } = {}) {
  let layoutIndex = opts.layout ?? 2;
  let t = 1000;
  let nextId = 1;
  const queue = new Map<number, (t: number) => void>();
  const listeners = new Map<string, Set<Listener>>();
  const calls = { measure: 0, scrollTo: 0, clear: 0, fill: 0, setSize: 0, raf: 0, caf: 0, add: 0, remove: 0, observe: 0, unobserve: 0 };
  const sizes: ReturnType<typeof canvasSize>[] = [];
  let layoutCb: (() => void) | null = null;
  let scrollY = 0;
  let inFrame = false;
  const store = new Map<string, string>();
  let seed = 1;
  const host = {
    reduced: opts.reduced ?? false,
    now: () => t,
    raf(cb: (t: number) => void) {
      calls.raf++;
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    caf(id: number) {
      calls.caf++;
      queue.delete(id);
    },
    measure(): PageMeasure {
      calls.measure++;
      if (inFrame) throw new Error('measure() called inside the frame loop');
      const l = opts.custom ?? LAYOUTS[layoutIndex]!.layout;
      return { measured: { elements: l.elements, anchors: l.anchors, content: l.content, panelLeft: l.panelLeft }, viewport: l.viewport, maxScrollY: l.pageHeight - l.viewport.h, topInset: 57 };
    },
    scrollX: () => 0,
    scrollY: () => scrollY,
    scrollTo(y: number) {
      calls.scrollTo++;
      scrollY = y;
    },
    hiddenNow: false,
    reducedMotion() {
      return host.reduced;
    },
    frameMs: () => (host.reduced ? 0 : 40),
    dpr: () => opts.dpr ?? 1,
    ctx: {
      fillStyle: '' as string | CanvasGradient | CanvasPattern,
      fillRect: () => void calls.fill++,
      clearRect: () => void calls.clear++,
      setTransform: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      beginPath: () => undefined,
      rect: () => undefined,
      clip: () => undefined,
    },
    palette: () => ({ o: 'ink', b: 'body', l: 'shade', h: 'hi', e: 'eye', k: 'k', w: 'w', s: 's', a: 'a' }),
    setCanvasSize(size: ReturnType<typeof canvasSize>) {
      calls.setSize++;
      sizes.push(size);
    },
    storage: () => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }),
    random: () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    },
    listen(target: 'window' | 'document', type: string, fn: Listener) {
      const key = `${target}:${type}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key)!.add(fn);
      calls.add++;
      return () => {
        calls.remove++;
        listeners.get(key)!.delete(fn);
      };
    },
    observeLayout(cb: () => void) {
      calls.observe++;
      layoutCb = cb;
      return () => void calls.unobserve++;
    },
  };
  // `hidden` is a method on the interface, a flag here
  (host as unknown as { hidden: () => boolean }).hidden = () => host.hiddenNow;
  return {
    host: host as unknown as GameHost & typeof host,
    calls,
    sizes,
    store,
    setLayout: (i: number) => (layoutIndex = i),
    layout: () => opts.custom ?? LAYOUTS[layoutIndex]!.layout,
    setScrollY: (y: number) => (scrollY = y),
    getScrollY: () => scrollY,
    setHidden: (h: boolean) => (host.hiddenNow = h),
    pending: () => queue.size,
    /** Advance the clock by `ms` and run the callbacks that were queued before. */
    frame(ms = STEP_MS) {
      t += ms;
      const cbs = [...queue.values()];
      queue.clear();
      inFrame = true;
      try {
        for (const cb of cbs) cb(t);
      } finally {
        inFrame = false;
      }
    },
    frames(n: number, ms = STEP_MS) {
      for (let i = 0; i < n; i++) this.frame(ms);
    },
    advanceClock(ms: number) {
      t += ms;
    },
    fire(target: 'window' | 'document', type: string, e: Partial<EventLike> = {}) {
      const ev = { key: '', target: null, preventDefault: () => void (ev.prevented = true), prevented: false, ...e } as EventLike & { prevented: boolean };
      for (const fn of listeners.get(`${target}:${type}`) ?? []) fn(ev);
      return ev;
    },
    fireLayout: () => layoutCb?.(),
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  };
}

const key = (k: string, extra: Partial<EventLike> = {}) => ({ key: k, target: { tagName: 'BODY' }, ...extra });

function started(opts: Parameters<typeof fakeHost>[0] = {}, hooks: GameHooks = {}, options: GameOptions = {}) {
  const f = fakeHost(opts);
  const game = createGame(f.host, FACTS, hooks, options);
  expect(game.start()).toBe(true);
  return { f, game };
}

describe('start', () => {
  it('starts exactly where the idle sprite stands (its x, feet at its bottom, no jump), on the ground line under it; the button is not a platform; deals a fact per collectible; schedules exactly one frame', () => {
    const { f, game } = started();
    const { body, world, run } = game.state;
    const sprite = f.layout().anchors['start']!;
    expect(body.onGround).toBe(true);
    expect(body.y + SLIME.h).toBe(sprite.y + sprite.h);
    expect(body.x).toBe(sprite.x + (sprite.w - SLIME.w) / 2);
    expect(world.startPlatform).toMatchObject({ label: 'divider', y: sprite.y + sprite.h });
    expect(world.platforms.some((p) => p.label.startsWith('Start the slime game'))).toBe(false);
    f.frames(30);
    expect(game.state.body.y).toBe(body.y); // and it stays: nothing pops
    expect(Object.keys(run.facts)).toEqual(world.collectibles.map((c) => c.id));
    expect(f.pending()).toBe(1);
    expect(f.calls.measure).toBe(1);
    expect(f.calls.observe).toBe(1);
  });

  it('a page without the ask/footer anchors cannot be played (returns false, nothing left behind)', () => {
    const f = fakeHost();
    const game = createGame(f.host, FACTS);
    f.host.measure = () => {
      throw new Error('no ask');
    };
    expect(game.start()).toBe(false);
    expect(game.state.running).toBe(false);
    expect(f.pending()).toBe(0);
    expect(f.listenerCount()).toBe(0);
  });
});

describe('loop performance (review issue 16A)', () => {
  it('never measures inside the frame loop: 60 frames make 0 measure calls (measure() throws while a frame runs)', () => {
    const { f } = started();
    const before = f.calls.measure;
    f.frames(60);
    expect(f.calls.measure).toBe(before);
  });

  it('a layout change (ResizeObserver, fonts, panel) re-measures exactly once per notification', () => {
    const { f } = started();
    const before = f.calls.measure;
    f.fireLayout();
    expect(f.calls.measure).toBe(before + 1);
    f.fireLayout();
    expect(f.calls.measure).toBe(before + 2);
  });

  it('a window resize re-measures once', () => {
    const { f } = started();
    const before = f.calls.measure;
    f.fire('window', 'resize');
    expect(f.calls.measure).toBe(before + 1);
  });

  it('draws on the --frame cadence (25 per second), not every animation frame', () => {
    const { f } = started();
    f.calls.clear = 0;
    f.frames(60); // 1 second at 60 Hz
    expect(f.calls.clear).toBeGreaterThanOrEqual(24);
    expect(f.calls.clear).toBeLessThanOrEqual(26);
  });

  it('under reduced motion every animation frame is drawn (no stepping)', () => {
    const { f } = started({ reduced: true });
    f.calls.clear = 0;
    f.frames(30);
    expect(f.calls.clear).toBe(30);
  });

  it('sizes the canvas backing store with min(devicePixelRatio, 2): dpr 3 on a 1440-wide window is 2880 px wide', () => {
    const { f } = started({ dpr: 3 });
    const size = f.sizes.at(-1)!;
    expect(size.ratio).toBe(2);
    expect(size.pxW).toBe(1440 * 2);
    expect(canvasSize(1280, 720, 3)).toMatchObject({ pxW: 2560, pxH: 1440, ratio: 2 });
    expect(canvasSize(1280, 720, 1.5)).toMatchObject({ pxW: 1920, ratio: 1.5 });
    expect(canvasSize(1280, 720, 1)).toMatchObject({ pxW: 1280, ratio: 1 });
    expect(canvasSize(1280, 720, 0)).toMatchObject({ ratio: 1 });
  });
});

describe('visibility: no idle loop, no physics jump on resume', () => {
  it('hidden cancels the pending frame and nothing is scheduled while hidden', () => {
    const { f } = started();
    expect(f.pending()).toBe(1);
    f.setHidden(true);
    f.fire('document', 'visibilitychange');
    expect(f.pending()).toBe(0);
    f.frames(5); // nothing queued, nothing runs
    expect(f.pending()).toBe(0);
  });

  it('resuming does not advance physics by the hidden time', () => {
    const { f, game } = started();
    // in the air, rising fast
    game.state.body = { ...game.state.body, y: game.state.body.y - 60, vy: -JUMP_SPEED, onGround: false };
    f.frames(3);
    const y0 = game.state.body.y;
    f.setHidden(true);
    f.fire('document', 'visibilitychange');
    f.advanceClock(60_000);
    f.setHidden(false);
    f.fire('document', 'visibilitychange');
    expect(f.pending()).toBe(1);
    f.frame(STEP_MS);
    expect(Math.abs(game.state.body.y - y0)).toBeLessThan(40); // one or two steps, not a minute of falling
  });

  it('the hidden time does not count against the run time', () => {
    const { f, game } = started();
    f.frames(5);
    const started0 = game.state.run.startedAt;
    f.setHidden(true);
    f.fire('document', 'visibilitychange');
    f.advanceClock(30_000);
    f.setHidden(false);
    f.fire('document', 'visibilitychange');
    expect(game.state.run.startedAt - started0).toBeGreaterThanOrEqual(30_000 - 1);
  });
});

describe('input', () => {
  it('moves with the arrows, only while running, and preventDefault stops the page scroll', () => {
    const { f, game } = started();
    const x0 = game.state.body.x;
    const down = f.fire('window', 'keydown', key('ArrowLeft'));
    expect(down.prevented).toBe(true);
    f.frames(20);
    expect(game.state.body.x).toBeLessThan(x0);
    f.fire('window', 'keyup', key('ArrowLeft'));
    game.stop();
    expect(f.listenerCount()).toBe(0);
    const after = f.fire('window', 'keydown', key(' '));
    expect(after.prevented).toBe(false);
  });

  it('ignores the keys while focus is in an input, a textarea, a select or a contenteditable (typing in the chat)', () => {
    const { f, game } = started();
    const x0 = game.state.body.x;
    for (const target of [{ tagName: 'TEXTAREA' }, { tagName: 'INPUT' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
      for (const k of ['ArrowLeft', 'ArrowRight', ' ', 'ArrowDown']) {
        const ev = f.fire('window', 'keydown', { key: k, target });
        expect(ev.prevented, `${target.tagName} ${k}`).toBe(false);
      }
    }
    f.frames(20);
    expect(game.state.body.x).toBe(x0);
    expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', closest: () => ({}) })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', closest: () => null })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('Space on a focused button or link is left to the page (it presses it), the arrows are still the game', () => {
    const { f } = started();
    const onButton = { tagName: 'BUTTON', closest: (sel: string) => (sel.includes('button') ? {} : null) };
    expect(f.fire('window', 'keydown', { key: ' ', target: onButton }).prevented).toBe(false);
    expect(f.fire('window', 'keydown', { key: 'ArrowRight', target: onButton }).prevented).toBe(true);
    expect(keyAction(' ', true)).toBeNull();
    expect(keyAction(' ', false)).toBe('jump');
    expect(keyAction('ArrowUp')).toBe('jump');
    expect(keyAction('ArrowDown')).toBe('down');
    expect(keyAction('a')).toBeNull();
  });

  it('modifier chords (Cmd/Ctrl/Alt + arrow: history) are not the game', () => {
    const { f } = started();
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) expect(f.fire('window', 'keydown', key('ArrowLeft', { [mod]: true })).prevented).toBe(false);
  });

  it('a tap shorter than a physics step still jumps (the key-down is latched until a step has seen it), at 120 Hz', () => {
    const { f, game } = started();
    const y0 = game.state.body.y;
    f.fire('window', 'keydown', key(' '));
    f.fire('window', 'keyup', key(' '));
    f.frame(8); // 8 ms: no whole step yet
    expect(game.state.body.y).toBe(y0);
    f.frames(6, 8);
    expect(game.state.body.y).toBeLessThan(y0);
  });

  it('holding Space jumps once (no bunny hop)', () => {
    const { f, game } = started();
    const y0 = game.state.body.y;
    f.fire('window', 'keydown', key(' '));
    let top = y0;
    for (let i = 0; i < 120; i++) {
      f.frame(); // 2 s held: one jump, back down on the start
      top = Math.min(top, game.state.body.y);
    }
    expect(top).toBeLessThan(y0 - 100); // it did jump
    const y = game.state.body.y;
    expect(game.state.body.onGround).toBe(true);
    f.frames(120); // still held: no second jump
    f.fire('window', 'keyup', key(' '));
    expect(game.state.body.y).toBe(y);
    expect(game.state.body.onGround).toBe(true);
  });

  it('Esc asks the owner to exit (the owner calls stop); without a hook it stops itself', () => {
    let exits = 0;
    const a = started({}, { onExit: () => void exits++ });
    a.f.fire('window', 'keydown', key('Escape'));
    expect(exits).toBe(1);
    const b = started();
    b.f.fire('window', 'keydown', key('Escape'));
    expect(b.game.state.running).toBe(false);
    expect(b.f.listenerCount()).toBe(0);
  });

  it('the wheel is swallowed while running, except over the chat panel (aside) and the game cards; a touch drag is never swallowed', () => {
    const { f } = started();
    expect(f.fire('window', 'wheel', { target: { closest: () => null } }).prevented).toBe(true);
    expect(f.fire('window', 'touchmove', { target: { closest: () => null }, cancelable: true }).prevented).toBe(false);
    expect(f.fire('window', 'wheel', { target: { closest: () => ({}) } }).prevented).toBe(false);
    expect(f.fire('window', 'wheel', { target: { closest: () => null }, cancelable: false }).prevented).toBe(false);
  });
});

describe('cleanup (no leaks)', () => {
  it('stop() removes every listener it added, disconnects the observers and cancels the pending frame', () => {
    const { f, game } = started();
    expect(f.calls.add).toBeGreaterThanOrEqual(6);
    f.frames(3);
    game.stop();
    expect(f.calls.remove).toBe(f.calls.add);
    expect(f.listenerCount()).toBe(0);
    expect(f.calls.unobserve).toBe(f.calls.observe);
    expect(f.pending()).toBe(0);
    f.frames(5);
    expect(f.pending()).toBe(0);
  });

  it('start/stop cycles stay balanced', () => {
    const f = fakeHost();
    const game = createGame(f.host, FACTS);
    for (let i = 0; i < 4; i++) {
      game.start();
      f.frames(2);
      game.stop();
    }
    expect(f.calls.add).toBe(f.calls.remove);
    expect(f.listenerCount()).toBe(0);
  });
});

describe('keys and wheel belong to widgets (review 9.4)', () => {
  /** A target inside `region` (what `closest` finds): the chat aside, its focusable Conversation region. */
  const inside = (region: string) => ({ tagName: 'DIV', closest: (sel: string) => (sel.startsWith('input') ? null : sel.includes(region) ? {} : null) });

  it('arrows, Space and Up inside the chat panel (aside) or its focusable scroll region are NOT the game: no preventDefault, the slime stays', () => {
    const { f, game } = started();
    const x = game.state.body.x;
    for (const region of ['aside', '[role="region"][tabindex]', '[data-game-ui]', '[role="dialog"]']) {
      for (const k of ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', ' ']) {
        const ev = f.fire('window', 'keydown', { key: k, target: inside(region) });
        expect(ev.prevented, `${region} ${JSON.stringify(k)}`).toBe(false);
      }
    }
    f.frames(20);
    expect(game.state.body.x).toBe(x);
  });

  it('the same keys on the page body are the game (control: the exemption is by region, not blanket)', () => {
    const { f } = started();
    expect(f.fire('window', 'keydown', key('ArrowRight')).prevented).toBe(true);
  });

  it('Escape still exits from inside the chat panel', () => {
    let exited = 0;
    const { f } = started({}, { onExit: () => void exited++ });
    f.fire('window', 'keydown', { key: 'Escape', target: inside('aside') });
    expect(exited).toBe(1);
  });

  it('Escape during an IME composition is not the game\'s (it only cancels the composition)', () => {
    let exited = 0;
    const { f } = started({}, { onExit: () => void exited++ });
    f.fire('window', 'keydown', { key: 'Escape', isComposing: true, target: { tagName: 'BODY' } });
    expect(exited).toBe(0);
    f.fire('window', 'keydown', { key: 'Escape', target: { tagName: 'BODY' } });
    expect(exited).toBe(1);
  });

  it('the wheel is swallowed while playing, not inside the chat panel, and not once the run is cleared (the end card is up)', () => {
    const { f, game } = started();
    expect(f.fire('window', 'wheel', { target: { tagName: 'BODY' }, cancelable: true }).prevented).toBe(true);
    expect(f.fire('window', 'wheel', { target: inside('aside'), cancelable: true }).prevented).toBe(false);
    const { castle, bounds } = game.state.world;
    game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
    f.frames(Math.ceil((ENTER_MS + FIREWORKS_MS + 500) / STEP_MS));
    expect(game.state.run.phase).toBe('cleared');
    expect(f.fire('window', 'wheel', { target: { tagName: 'BODY' }, cancelable: true }).prevented).toBe(false);
  });
});

describe('layout changes', () => {
  it('opening the chat panel shrinks the bounds and puts the standing slime on a platform inside them (never inside the panel)', () => {
    const { f, game } = started({ layout: 2 });
    game.state.body = { ...game.state.body, x: game.state.world.bounds.maxX - SLIME.w };
    f.setLayout(4); // 1440 + panel
    f.fireLayout();
    const { bounds, platforms } = game.state.world;
    expect(bounds.maxX).toBeLessThanOrEqual(f.layout().panelLeft!);
    const b = game.state.body;
    expect(b.x + SLIME.w).toBeLessThanOrEqual(bounds.maxX + 1e-6);
    expect(b.onGround).toBe(true);
    const feet = b.y + SLIME.h;
    const stands = platforms.some((p) => Math.abs(p.y - feet) < 1.5 && b.x + SLIME.w > p.x && b.x < p.x + p.w) || Math.abs(bounds.floorY - feet) < 1.5;
    expect(stands).toBe(true);
  });

  it('a slime standing at the start stays on the ask ground line when the ask section collapses (the chat opens and the sprite moves up)', () => {
    const { f, game } = started({ layout: 2 });
    const start0 = f.layout().anchors['start']!;
    expect(game.state.body.y + SLIME.h).toBe(start0.y + start0.h);
    f.setLayout(4); // 1440 + panel: the ask section is 150 px shorter
    f.fireLayout();
    const start1 = f.layout().anchors['start']!;
    expect(start1.y).toBeLessThan(start0.y - 100);
    expect(game.state.body.y + SLIME.h).toBe(start1.y + start1.h);
    expect(game.state.body.onGround).toBe(true);
    expect(game.state.body.x + SLIME.w).toBeLessThanOrEqual(game.state.world.bounds.maxX);
    f.frames(10);
    expect(game.state.body.y + SLIME.h).toBe(start1.y + start1.h); // and does not fall
  });

  it('a resize while standing keeps the slime on a platform', () => {
    const { f, game } = started({ layout: 2 });
    f.frames(5);
    f.setLayout(1); // 1024
    f.fire('window', 'resize');
    const b = game.state.body;
    expect(b.onGround).toBe(true);
    expect(b.y + SLIME.h).toBeCloseTo(f.layout().anchors['start']!.y + f.layout().anchors['start']!.h, 0);
  });

  it('keeps the SAME collectible ids and facts across re-measures (stable ids)', () => {
    const { f, game } = started();
    const facts = { ...game.state.run.facts };
    f.setLayout(4);
    f.fireLayout();
    f.setLayout(1);
    f.fireLayout();
    for (const c of game.state.world.collectibles) expect(game.state.run.facts[c.id]).toBe(facts[c.id]);
  });

  it('re-sizes the canvas on resize', () => {
    const { f } = started();
    const n = f.sizes.length;
    f.setLayout(1);
    f.fire('window', 'resize');
    expect(f.sizes.length).toBe(n + 1);
    expect(f.sizes.at(-1)!.cssW).toBe(1024);
  });
});

describe('camera', () => {
  it('jumps to the slime under reduced motion when it is far outside the dead zone', () => {
    const { f, game } = started({ reduced: true });
    f.setScrollY(0);
    game.state.body = { ...game.state.body, y: f.layout().anchors['skills']!.y, onGround: false };
    f.frame();
    expect(f.calls.scrollTo).toBeGreaterThan(0);
    const cy = game.state.body.y + SLIME.h / 2;
    const rel = cy - f.getScrollY();
    expect(rel).toBeLessThanOrEqual(0.7 * 900 + 1);
    expect(rel).toBeGreaterThanOrEqual(0.3 * 900 - 1);
  });

  it('does not scroll while the slime stays inside the dead zone', () => {
    const { f, game } = started();
    const cy = game.state.body.y + SLIME.h / 2;
    f.setScrollY(cy - 450); // the slime is in the middle of the viewport
    f.calls.scrollTo = 0;
    f.frames(10);
    expect(f.calls.scrollTo).toBe(0);
  });
});

describe('collecting and the ending', () => {
  it('the world has one collectible per content section (N = 4 on the fixture page), and the run deals a fact per id', () => {
    const { game } = started();
    const ids = game.state.world.collectibles.map((c) => c.id);
    expect(ids).toEqual(['experience:0', 'projects:0', 'skills:0', 'contact:0']);
    expect(Object.keys(game.state.run.facts)).toEqual(ids);
    expect(new Set(Object.values(game.state.run.facts)).size).toBe(4);
  });

  it('a collectible is collected once: one hook call, one fact', () => {
    const facts: string[] = [];
    const { f, game } = started({}, { onCollect: (x) => facts.push(x) });
    const c = game.state.world.collectibles[0]!;
    game.state.body = { ...game.state.body, x: c.x, y: c.y, vx: 0, vy: 0, onGround: false };
    f.frame();
    f.frame();
    expect(facts).toHaveLength(1);
    expect(game.state.run.collected).toEqual([c.id]);
    expect(facts[0]).toBe(game.state.run.facts[c.id]);
  });

  function finish(game: ReturnType<typeof createGame>) {
    const { castle, bounds } = game.state.world;
    game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
  }
  const endFrames = Math.ceil((ENTER_MS + FIREWORKS_MS + 500) / STEP_MS);

  it('reaching the castle locks the input, walks in, runs the fireworks and ends cleared with a summary; the loop then stops', () => {
    const phases: string[] = [];
    let summary: unknown = null;
    const { f, game } = started({}, { onRun: (r, s) => (phases.push(r.phase), s && (summary = s)) });
    finish(game);
    f.frame();
    expect(game.state.run.phase).toBe('entering');
    const x = game.state.body.x;
    f.fire('window', 'keydown', key('ArrowLeft')); // input is locked: the arrow does nothing
    f.frames(10);
    expect(game.state.body.x).toBeGreaterThanOrEqual(x - 1);
    f.frames(endFrames);
    expect(phases).toEqual(['playing', 'entering', 'fireworks', 'cleared']);
    expect(summary).toMatchObject({ found: 0, total: Object.keys(game.state.run.facts).length });
    expect(f.pending()).toBe(0); // no idle loop once cleared
  });

  it('reduced motion: no walk-in and no fireworks, straight to cleared, the slime stays visible', () => {
    const phases: string[] = [];
    const { f, game } = started({ reduced: true }, { onRun: (r) => phases.push(r.phase) });
    finish(game);
    f.frames(4);
    expect(phases).toEqual(['playing', 'entering', 'cleared']);
    expect(game.state.inside).toBe(false);
  });

  it('the best time is recorded in storage and the summary says whether this run is the new best', () => {
    let first: { best: number; isBest: boolean; ms: number } | null = null;
    const { f, game } = started({}, { onRun: (_r, s) => s && (first = s) });
    f.frames(30);
    finish(game);
    f.frames(endFrames);
    expect(first).not.toBeNull();
    expect(first!.isBest).toBe(true);
    expect(f.store.get('portfolio:game-best')).toBe(String(Math.round(first!.ms)));
  });

  it('play again: a fresh measurement, a new run, the loop runs again', () => {
    const { f, game } = started();
    finish(game);
    f.frames(endFrames);
    expect(game.state.run.phase).toBe('cleared');
    const measures = f.calls.measure;
    game.restart();
    expect(f.calls.measure).toBe(measures + 1);
    expect(game.state.run.phase).toBe('playing');
    expect(game.state.run.collected).toEqual([]);
    expect(game.state.inside).toBe(false);
    expect(f.pending()).toBe(1);
  });
});

/** The fixture page without some sections (D29): their elements cut out, everything below moved up. */
function withoutSections(l: LayoutFixture, ids: string[]): LayoutFixture {
  let out = l;
  for (const id of ids) {
    const a = out.anchors[id]!;
    const up = <T extends { y: number }>(r: T): T => (r.y >= a.y + a.h ? { ...r, y: r.y - a.h } : r);
    out = {
      ...out,
      pageHeight: out.pageHeight - a.h,
      anchors: Object.fromEntries(Object.entries(out.anchors).filter(([k]) => k !== id).map(([k, v]) => [k, up(v)])),
      elements: out.elements.filter((e) => !(e.y >= a.y && e.y < a.y + a.h)).map(up),
    };
  }
  return out;
}

describe('the run flow with N collectibles (round B)', () => {
  const endFrames = Math.ceil((ENTER_MS + FIREWORKS_MS + 500) / STEP_MS);
  const touch = (f: ReturnType<typeof fakeHost>, game: ReturnType<typeof createGame>, c: { x: number; y: number }) => {
    game.state.body = { ...game.state.body, x: c.x - 12, y: c.y - 5, vx: 0, vy: 0, onGround: false };
    f.frame();
  };
  const finish = (game: ReturnType<typeof createGame>) => {
    const { castle, bounds } = game.state.world;
    game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
  };

  it('N = 4: collecting all four fires four toasts (one fact each, once), the end summary is 4 of 4 and lists the four facts', () => {
    const toasts: string[] = [];
    let summary: { found: number; total: number; facts: string[] } | null = null;
    const { f, game } = started({}, { onCollect: (x) => toasts.push(x), onRun: (_r, s) => s && (summary = s) });
    for (const c of game.state.world.collectibles) {
      touch(f, game, c);
      touch(f, game, c); // standing in it again collects nothing more
    }
    expect(toasts).toHaveLength(4);
    expect(new Set(toasts).size).toBe(4);
    expect(game.state.run.collected).toEqual(['experience:0', 'projects:0', 'skills:0', 'contact:0']);
    finish(game);
    f.frames(endFrames);
    expect(summary).toMatchObject({ found: 4, total: 4 });
    expect(summary!.facts).toEqual(toasts);
  });

  it('N = 4: reaching the castle with one of four gives 1 of 4 (collected < N still ends normally)', () => {
    let summary: { found: number; total: number } | null = null;
    const { f, game } = started({}, { onRun: (_r, s) => s && (summary = s) });
    touch(f, game, game.state.world.collectibles[2]!);
    finish(game);
    f.frames(endFrames);
    expect(summary).toMatchObject({ found: 1, total: 4 });
  });

  it('N = 0 (a page with no content sections): no facts dealt, the run plays and ends with total 0', () => {
    const custom = withoutSections(LAYOUTS[2]!.layout, ['experience', 'projects', 'skills', 'contact']);
    let summary: { found: number; total: number; facts: string[] } | null = null;
    const { f, game } = started({ custom }, { onRun: (_r, s) => s && (summary = s) });
    expect(game.state.world.collectibles).toEqual([]);
    expect(game.state.run.facts).toEqual({});
    f.frames(5);
    finish(game);
    f.frames(endFrames);
    expect(summary).toMatchObject({ found: 0, total: 0, facts: [] });
  });

  it('N follows the page: a layout change that removes a section mid-run keeps the other ids and facts', () => {
    const custom = LAYOUTS[2]!.layout;
    const { f, game } = started({ custom });
    const facts = { ...game.state.run.facts };
    const trimmed = withoutSections(custom, ['skills']);
    f.host.measure = () => ({ measured: { elements: trimmed.elements, anchors: trimmed.anchors, content: trimmed.content, panelLeft: trimmed.panelLeft }, viewport: trimmed.viewport, maxScrollY: trimmed.pageHeight - trimmed.viewport.h, topInset: 57 });
    f.fireLayout();
    expect(game.state.world.collectibles.map((c) => c.id)).toEqual(['experience:0', 'projects:0', 'contact:0']);
    expect(game.state.run.facts).toEqual(facts); // N stays what it was dealt; a collectible that vanished simply cannot be collected
  });

  it('play again restarts: same ids, nothing collected, a NEW random deal of the facts (no placement sets to cycle)', () => {
    const { f, game } = started();
    touch(f, game, game.state.world.collectibles[0]!);
    expect(game.state.run.collected).toHaveLength(1);
    const first = { ...game.state.run.facts };
    finish(game);
    f.frames(endFrames);
    game.restart();
    expect(game.state.run.phase).toBe('playing');
    expect(game.state.run.collected).toEqual([]);
    expect(Object.keys(game.state.run.facts)).toEqual(Object.keys(first));
    expect(game.state.run.facts).not.toEqual(first); // the host rng moved on
    expect(game.state.world.collectibles).toHaveLength(4);
  });
});

describe('autoStones (the safety net) is OFF by default', () => {
  it('by default the world is exactly the page: no stones, the same platforms as buildWorld', () => {
    const { f, game } = started();
    const plain = buildWorld({ ...f.layout() });
    expect(game.state.world.stones).toEqual([]);
    expect(game.state.world.platforms).toEqual(plain.platforms);
    expect(game.state.world.platforms.some((p) => p.label === 'stone')).toBe(false);
  });

  it('with autoStones: true the page gets stones that make it climbable, drawn and added as platforms; the collectibles stay', () => {
    const { f, game } = started({ layout: 0 }, {}, { autoStones: true });
    const plain = buildWorld({ ...f.layout() });
    const { stones, platforms, collectibles } = game.state.world;
    expect(stones.length).toBeGreaterThan(0);
    expect(platforms).toHaveLength(plain.platforms.length + stones.length);
    expect(platforms.filter((p) => p.label === 'stone')).toHaveLength(stones.length);
    expect(collectibles.map((c) => c.id)).toEqual(plain.collectibles.map((c) => c.id));
    const fills = f.calls.fill;
    f.frame();
    f.frame();
    expect(f.calls.fill).toBeGreaterThan(fills);
  });
});

describe('containment and the cleared state (final review)', () => {
  const endFrames = Math.ceil((ENTER_MS + FIREWORKS_MS + 500) / STEP_MS);

  it('a renderer that throws stops the game cleanly: no loop, no listeners, onError called once (never onExit)', () => {
    const errors: unknown[] = [];
    let exits = 0;
    const { f, game } = started({}, { onError: (e) => errors.push(e), onExit: () => void exits++ });
    f.host.ctx.fillRect = () => {
      throw new Error('lost context');
    };
    f.frames(3);
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('lost context');
    expect(exits).toBe(0);
    expect(game.state.running).toBe(false);
    expect(f.pending()).toBe(0);
    expect(f.listenerCount()).toBe(0);
    expect(f.calls.unobserve).toBe(f.calls.observe);
    // the page is free again: the wheel is not swallowed
    expect(f.fire('window', 'wheel', { target: { tagName: 'BODY' }, cancelable: true }).prevented).toBe(false);
  });

  it('without an onError hook a throw goes to onExit (the owner tears down)', () => {
    let exits = 0;
    const { f } = started({}, { onExit: () => void exits++ });
    f.host.ctx.fillRect = () => {
      throw new Error('boom');
    };
    f.frames(2);
    expect(exits).toBe(1);
  });

  it('a hook that throws (onCollect) is contained the same way', () => {
    const errors: unknown[] = [];
    const { f, game } = started({}, { onCollect: () => { throw new Error('setState failed'); }, onError: (e) => errors.push(e) });
    const c = game.state.world.collectibles[0]!;
    game.state.body = { ...game.state.body, x: c.x - 12, y: c.y - 5, vx: 0, vy: 0, onGround: false };
    f.frames(2);
    expect(errors).toHaveLength(1);
    expect(game.state.running).toBe(false);
  });

  it('after the run is cleared, a re-measure (resize, chat panel) redraws but never scrolls the page', () => {
    const { f, game } = started();
    const { castle, bounds } = game.state.world;
    game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
    f.frames(endFrames);
    expect(game.state.run.phase).toBe('cleared');
    f.setScrollY(0); // the visitor scrolled up to the ask section, far from the castle
    const scrolls = f.calls.scrollTo;
    const fills = f.calls.fill;
    f.setLayout(4); // the chat panel opened
    f.fireLayout();
    f.fire('window', 'resize');
    expect(f.calls.scrollTo).toBe(scrolls);
    expect(f.getScrollY()).toBe(0);
    expect(f.calls.fill).toBeGreaterThan(fills); // it did redraw
  });

  it('the tab shown again after the end does not pull the page back to the castle either', () => {
    const { f, game } = started();
    const { castle, bounds } = game.state.world;
    game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
    f.frames(endFrames);
    expect(game.state.run.phase).toBe('cleared');
    f.setScrollY(0);
    const scrolls = f.calls.scrollTo;
    f.setHidden(true);
    f.fire('document', 'visibilitychange');
    f.setHidden(false);
    f.fire('document', 'visibilitychange');
    f.frames(3);
    expect(f.calls.scrollTo).toBe(scrolls);
  });
});

describe('the run clock can wait for the first close of the how-to-play box', () => {
  const finishNow = (game: ReturnType<typeof createGame>) => {
    const { castle, bounds } = game.state.world;
    game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
  };
  const endFrames = Math.ceil((ENTER_MS + FIREWORKS_MS + 500) / STEP_MS);

  it('with deferClock, beginClock starts the clock at that moment, not at start', () => {
    const { f, game } = started({}, {}, { deferClock: true });
    const at = game.state.run.startedAt;
    f.advanceClock(20_000);
    game.beginClock();
    expect(game.state.run.startedAt).toBeGreaterThanOrEqual(at + 20_000);
  });

  it('beginClock is one-shot: a later call (the box reopened and closed again) does not restart the clock', () => {
    const { f, game } = started({}, {}, { deferClock: true });
    f.advanceClock(5_000);
    game.beginClock();
    const begun = game.state.run.startedAt;
    f.advanceClock(5_000);
    game.beginClock();
    expect(game.state.run.startedAt).toBe(begun);
  });

  it('without deferClock the clock already runs from the start and beginClock changes nothing', () => {
    const { f, game } = started();
    const at = game.state.run.startedAt;
    f.advanceClock(5_000);
    game.beginClock();
    expect(game.state.run.startedAt).toBe(at);
  });

  it('play again starts its clock at once even if the box was never closed', () => {
    const { f, game } = started({}, {}, { deferClock: true });
    f.advanceClock(10_000);
    game.restart();
    const at = game.state.run.startedAt;
    expect(at).toBeGreaterThanOrEqual(10_000);
    f.advanceClock(5_000);
    game.beginClock();
    expect(game.state.run.startedAt).toBe(at);
  });

  it('the time spent reading the box is not in the summary time', () => {
    let summary: { ms: number } | null = null;
    const { f, game } = started({}, { onRun: (_r, s) => s && (summary = s) }, { deferClock: true });
    f.advanceClock(60_000);
    game.beginClock();
    f.frames(10);
    finishNow(game);
    f.frames(endFrames);
    expect(summary).not.toBeNull();
    expect(summary!.ms).toBeLessThan(10_000);
  });
});

describe('helpers', () => {
  it('parseLength reads the --chat-w token in rem and px', () => {
    expect(parseLength('26rem', 16)).toBe(416);
    expect(parseLength(' 416px ', 16)).toBe(416);
    expect(parseLength('26rem', 20)).toBe(520);
    expect(parseLength('calc(1px)', 16)).toBeNull();
    expect(parseLength('', 16)).toBeNull();
  });
});
