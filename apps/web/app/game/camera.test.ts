import { describe, expect, it } from 'vitest';
import { advance, IDLE_INPUT, MAX_FALL_SPEED, SLIME, STEP_MS, type Body, type Rect } from './physics';
import {
  CAMERA_EASE,
  CAMERA_MAX_LAG,
  CAMERA_SNAP_PX,
  DEAD_ZONE_BOTTOM,
  DEAD_ZONE_TOP,
  cameraStep,
  cameraTarget,
  isOffscreen,
} from './camera';
import { LAYOUTS } from './layoutFixtures';

// Convention: scrollY = page y at the viewport top; bodyY = ONE page y of the slime (9.4 passes the body's centre,
// body.y + SLIME.h / 2). The dead zone is the middle 40 % of the viewport: bodyY - scrollY in [0.3 H, 0.7 H].

describe('cameraTarget (dead zone = middle 40 %)', () => {
  const H = 800;
  it('the zone is exactly [0.3 H, 0.7 H]', () => {
    expect(DEAD_ZONE_TOP).toBe(0.3);
    expect(DEAD_ZONE_BOTTOM).toBe(0.7);
  });
  it.each([0.3 * H, 0.4 * H, 0.5 * H, 0.7 * H])('is unchanged while the body is inside the zone (relative y %d)', (rel) => {
    expect(cameraTarget(1000, H, 1000 + rel)).toBe(1000);
  });
  it('moves just enough when the body is below the zone: the body lands exactly on the lower edge', () => {
    const next = cameraTarget(1000, H, 1000 + 0.7 * H + 123);
    expect(next).toBe(1000 + 123);
    expect(1000 + 0.7 * H + 123 - next).toBe(0.7 * H);
  });
  it('moves just enough when the body is above the zone: the body lands exactly on the upper edge', () => {
    const next = cameraTarget(1000, H, 1000 + 0.3 * H - 77);
    expect(next).toBe(1000 - 77);
    expect(1000 + 0.3 * H - 77 - next).toBe(0.3 * H);
  });
  it('one px outside the zone moves one px', () => {
    expect(cameraTarget(500, H, 500 + 0.7 * H + 1)).toBe(501);
    expect(cameraTarget(500, H, 500 + 0.3 * H - 1)).toBe(499);
  });
  it('clamps to [0, maxScrollY]', () => {
    expect(cameraTarget(100, H, 100 + 0.3 * H - 500)).toBe(0); // wants -400
    expect(cameraTarget(1000, H, 5000, 1200)).toBe(1200);
    expect(cameraTarget(1000, H, 5000)).toBe(5000 - 0.7 * H); // no max given: unbounded above
    expect(cameraTarget(1000, H, 5000, -50)).toBe(0); // a page shorter than the viewport
  });
  it.each([100, 320, 568, 800, 2000])('works for any viewport height (%d): the body ends on the zone edge', (h) => {
    const below = cameraTarget(0, h, 0.7 * h + 40);
    expect(0.7 * h + 40 - below).toBeCloseTo(0.7 * h, 9);
    const above = cameraTarget(900, h, 900 + 0.3 * h - 40);
    expect(0.3 * h - 40 + 900 - above).toBeCloseTo(0.3 * h, 9);
  });
  it('handles a body far outside the viewport', () => {
    expect(cameraTarget(0, H, 1e6)).toBe(1e6 - 0.7 * H);
    expect(cameraTarget(1e6, H, 10, 5000)).toBe(0);
    expect(cameraTarget(0, H, -1e6)).toBe(0);
  });
  it('is idempotent: the result is stable', () => {
    const t = cameraTarget(100, H, 3000);
    expect(cameraTarget(t, H, 3000)).toBe(t);
  });
  it('ignores non-finite or zero-height input (returns the scroll unchanged)', () => {
    expect(cameraTarget(100, 0, 500)).toBe(100);
    expect(cameraTarget(100, NaN, 500)).toBe(100);
    expect(cameraTarget(100, 800, NaN)).toBe(100);
  });
});

describe('isOffscreen', () => {
  it('is true only outside [scrollY, scrollY + H]', () => {
    expect(isOffscreen(100, 800, 100)).toBe(false);
    expect(isOffscreen(100, 800, 900)).toBe(false);
    expect(isOffscreen(100, 800, 99.9)).toBe(true);
    expect(isOffscreen(100, 800, 900.1)).toBe(true);
  });
});

describe('cameraStep (eased, stepped; 9.4 calls it once per frame)', () => {
  const H = 800;
  it('does not move inside the zone', () => {
    expect(cameraStep(300, H, 300 + 0.5 * H, 5000, false, 1)).toBe(300);
  });
  it('reduced motion snaps to the target at once', () => {
    expect(cameraStep(0, H, 3000, 5000, true, 1)).toBe(cameraTarget(0, H, 3000, 5000));
    expect(cameraStep(4000, H, 100, 5000, true, 1)).toBe(0);
  });
  it('moves a fraction of the gap per step, toward the target, never past it', () => {
    const target = cameraTarget(0, H, 0.7 * H + 100, 5000); // gap 100: well inside the max lag
    const next = cameraStep(0, H, 0.7 * H + 100, 5000, false, 1);
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(target);
    expect(next).toBeCloseTo(100 * CAMERA_EASE, 9);
  });
  it('converges and snaps exactly when within CAMERA_SNAP_PX; then stays put', () => {
    let s = 0;
    const bodyY = 0.7 * H + 200;
    const target = cameraTarget(0, H, bodyY, 5000);
    let steps = 0;
    while (s !== target && steps < 200) {
      const n = cameraStep(s, H, bodyY, 5000, false, 1);
      expect(Math.abs(n - target)).toBeLessThanOrEqual(Math.abs(s - target));
      s = n;
      steps++;
    }
    expect(s).toBe(target);
    expect(steps).toBeLessThan(40);
    expect(cameraStep(s, H, bodyY, 5000, false, 1)).toBe(s);
    expect(CAMERA_SNAP_PX).toBe(1);
  });
  it('moves up as well as down', () => {
    const next = cameraStep(2000, H, 2000 + 0.3 * H - 100, 5000, false, 1);
    expect(next).toBeLessThan(2000);
    expect(next).toBeGreaterThan(1900);
  });
  it('dtSteps scales the easing (two steps at once = two single steps, within float noise)', () => {
    const one = cameraStep(cameraStep(0, H, 0.7 * H + 300, 9999, false, 1), H, 0.7 * H + 300, 9999, false, 1);
    const two = cameraStep(0, H, 0.7 * H + 300, 9999, false, 2);
    expect(two).toBeCloseTo(one, 6);
    expect(cameraStep(0, H, 0.7 * H + 100, 9999, false, 0)).toBe(0); // no time passed (the keep-up rule only bites beyond CAMERA_MAX_LAG)
  });
  it('clamps to [0, maxScrollY] (also when the page shrank under the camera)', () => {
    expect(cameraStep(9000, H, 9000 + 0.5 * H, 4000, false, 1)).toBe(4000);
    expect(cameraStep(-20, H, 300, 4000, false, 1)).toBeGreaterThanOrEqual(0);
  });
  it('an offscreen body (resize, teleport) jumps the camera immediately, even with motion on', () => {
    expect(cameraStep(0, H, 5000, 9000, false, 1)).toBe(cameraTarget(0, H, 5000, 9000));
    expect(cameraStep(5000, H, 100, 9000, false, 1)).toBe(0);
  });
  it('never lets the body get further than CAMERA_MAX_LAG of the viewport past the zone edge (a fast fall, still on screen)', () => {
    const bodyY = 0.98 * H; // gap 0.28 H: the easing alone would leave 0.21 H of lag
    const next = cameraStep(0, H, bodyY, 1e6, false, 1);
    expect(bodyY - next).toBeLessThanOrEqual((DEAD_ZONE_BOTTOM + CAMERA_MAX_LAG) * H + 1e-9);
    const up = cameraStep(2000, H, 2000 + 0.02 * H, 1e6, false, 1);
    expect(2000 + 0.02 * H - up).toBeGreaterThanOrEqual((DEAD_ZONE_TOP - CAMERA_MAX_LAG) * H - 1e-9);
  });

  const fall = (h: number, startRel: number, maxScroll: number) => {
    // A body falling at terminal speed from a start inside the viewport; camera stepped after each physics step.
    let body: Body = { x: 100, y: 1000, vx: 0, vy: MAX_FALL_SPEED, onGround: false, dropping: 0 };
    let scroll = body.y + SLIME.h / 2 - startRel * h;
    const bounds = { minX: 0, maxX: 800, floorY: 1e9 };
    let acc = 0;
    let worst = 0;
    for (let i = 0; i < 400; i++) {
      ({ body, acc } = advance(body, IDLE_INPUT, [] as Rect[], bounds, STEP_MS, acc));
      scroll = cameraStep(scroll, h, body.y + SLIME.h / 2, maxScroll, false, 1);
      const rel = body.y + SLIME.h / 2 - scroll;
      worst = Math.max(worst, rel / h);
      expect(rel, `H=${h} step ${i}`).toBeGreaterThanOrEqual(0);
      expect(rel, `H=${h} step ${i}`).toBeLessThanOrEqual(h);
    }
    return worst;
  };
  it.each([240, 360, 568, 800, 1080, 1600])('keeps a body falling at terminal speed inside the viewport (H = %d)', (h) => {
    for (const startRel of [0.1, 0.3, 0.5, 0.7, 0.95]) fall(h, startRel, 1e9);
  });
  it('the lag while falling stays well under the bottom of the viewport', () => {
    expect(fall(800, 0.5, 1e9)).toBeLessThanOrEqual(DEAD_ZONE_BOTTOM + CAMERA_MAX_LAG + 1e-9);
  });
  it.each([
    { name: '360x500 phone', H: 500 },
    { name: '1440x900 desktop', H: 900 },
  ])('$name: at 120 Hz (dtSteps 0.5), at 144 Hz, and with jittery fractional dtSteps a terminal-speed fall stays inside the viewport', ({ H }) => {
    const bounds = { minX: 0, maxX: 800, floorY: 1e9 };
    for (const mode of ['120', '144', 'jitter'] as const) {
      let seed = 7;
      const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
      let body: Body = { x: 100, y: 1000, vx: 0, vy: MAX_FALL_SPEED, onGround: false, dropping: 0 };
      let scroll = body.y + SLIME.h / 2 - 0.5 * H;
      let acc = 0;
      for (let frame = 0; frame < 900; frame++) {
        const ms = mode === '120' ? 1000 / 120 : mode === '144' ? 1000 / 144 : 4 + rnd() * 24;
        ({ body, acc } = advance(body, IDLE_INPUT, [] as Rect[], bounds, ms, acc));
        const dt = ms / STEP_MS; // fractional: 9.4 passes elapsed / STEP_MS
        scroll = cameraStep(scroll, H, body.y + SLIME.h / 2, 1e9, false, dt);
        const rel = body.y + SLIME.h / 2 - scroll;
        expect(rel, `${mode} frame ${frame}`).toBeGreaterThanOrEqual(0);
        expect(rel, `${mode} frame ${frame}`).toBeLessThanOrEqual(H);
        expect(rel, `${mode} frame ${frame}`).toBeLessThanOrEqual((DEAD_ZONE_BOTTOM + CAMERA_MAX_LAG) * H + 1e-6);
      }
    }
  });
  it('a body rising at jump speed stays inside the viewport too', () => {
    const h = 400;
    let scroll = 5000;
    let y = 5000 + 0.5 * h;
    for (let i = 0; i < 300; i++) {
      y -= 14; // ~850 px/s at 60 Hz
      scroll = cameraStep(scroll, h, y, 1e9, false, 1);
      const rel = y - scroll;
      expect(rel).toBeGreaterThanOrEqual(0);
      expect(rel).toBeLessThanOrEqual(h);
    }
  });
  it('a real page: falling from the top to the castle ground on every fixture layout keeps the body visible and ends settled', () => {
    for (const { layout, name } of LAYOUTS) {
      const H = layout.viewport.h;
      const maxScroll = Math.max(0, layout.pageHeight - H);
      let scroll = 0;
      const floor = layout.anchors['footer']!.y;
      for (let y = 100; y <= floor - SLIME.h; y += 25) {
        scroll = cameraStep(scroll, H, y + SLIME.h / 2, maxScroll, false, 1);
        const rel = y + SLIME.h / 2 - scroll;
        expect(rel, `${name} y=${y}`).toBeGreaterThanOrEqual(0);
        expect(rel, `${name} y=${y}`).toBeLessThanOrEqual(H);
      }
      for (let i = 0; i < 60; i++) scroll = cameraStep(scroll, H, floor - SLIME.h / 2, maxScroll, false, 1);
      expect(scroll, name).toBe(cameraTarget(scroll, H, floor - SLIME.h / 2, maxScroll));
      expect(scroll).toBeLessThanOrEqual(maxScroll);
    }
  });
});
