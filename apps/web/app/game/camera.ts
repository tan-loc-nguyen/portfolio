// Camera (Task 9.3, D31 + D10): a dead zone in the middle of the viewport, scrolling only when the slime leaves it, eased in
// stepped frames, snapping under reduced motion. Pure numbers in, a number out; no DOM, no timers (9.4 owns the scroll call).
//
// Convention: `scrollY` is the page y of the viewport's top edge, `bodyY` ONE page y of the slime (9.4 passes the body's centre,
// body.y + SLIME.h / 2), `viewportH` the viewport height in px.

/** The dead zone is the middle 40 % of the viewport: bodyY - scrollY in [0.3 H, 0.7 H]. */
export const DEAD_ZONE_TOP = 0.3;
export const DEAD_ZONE_BOTTOM = 0.7;
/** Easing: the fraction of the remaining gap closed per physics step (1/60 s). 9.4 steps this on the `--frame` cadence. */
export const CAMERA_EASE = 0.3;
/**
 * Keep-up guarantee: after a camera step the body is never more than this fraction of the viewport past the dead-zone edge
 * (so at most 0.85 H from the top / 0.15 H above the bottom), however fast it moves. A fall at terminal speed is ~25 px per
 * step; without this a short viewport could lose the slime while the easing catches up.
 */
export const CAMERA_MAX_LAG = 0.15;
/** Within this many px of the target the camera lands on it exactly (no endless sub-pixel creep). */
export const CAMERA_SNAP_PX = 1;

const finite = (n: number) => Number.isFinite(n);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * The scroll the camera wants: `scrollY` itself while the body is inside the dead zone, otherwise the scroll that puts the body
 * exactly on the nearest zone edge (just enough), clamped to [0, maxScrollY] (default: no upper limit). Non-finite input or a
 * zero-height viewport leaves the scroll alone.
 */
export function cameraTarget(scrollY: number, viewportH: number, bodyY: number, maxScrollY: number = Infinity): number {
  if (!finite(scrollY) || !finite(bodyY) || !finite(viewportH) || viewportH <= 0) return scrollY;
  const rel = bodyY - scrollY;
  const top = DEAD_ZONE_TOP * viewportH;
  const bottom = DEAD_ZONE_BOTTOM * viewportH;
  if (rel >= top && rel <= bottom) return scrollY;
  const wanted = rel < top ? bodyY - top : bodyY - bottom;
  return clamp(wanted, 0, Math.max(0, maxScrollY));
}

/** True when the body is outside [scrollY, scrollY + viewportH], e.g. after a resize or a teleport: the camera must jump, not ease. */
export function isOffscreen(scrollY: number, viewportH: number, bodyY: number): boolean {
  return bodyY < scrollY || bodyY > scrollY + viewportH;
}

/**
 * One camera frame. `dtSteps` = physics steps this frame covers (advance()'s `steps`, or elapsed/STEP_MS): the easing is
 * 1 - (1 - CAMERA_EASE)^dtSteps of the gap, so the speed does not depend on the display rate. Reduced motion and an offscreen
 * body jump to the target at once. The result is always inside [0, maxScrollY].
 */
export function cameraStep(scrollY: number, viewportH: number, bodyY: number, maxScrollY: number, reducedMotion: boolean, dtSteps: number): number {
  const max = Math.max(0, finite(maxScrollY) ? maxScrollY : 0);
  const target = cameraTarget(scrollY, viewportH, bodyY, max);
  if (!finite(scrollY) || !finite(target)) return clamp(finite(scrollY) ? scrollY : 0, 0, max);
  const gap = target - scrollY;
  if (reducedMotion || isOffscreen(scrollY, viewportH, bodyY)) return target;
  if (gap === 0) return clamp(scrollY, 0, max); // inside the zone (the page may have shrunk under the camera)
  const steps = finite(dtSteps) && dtSteps > 0 ? dtSteps : 0;
  let move = gap * (1 - Math.pow(1 - CAMERA_EASE, steps));
  const lag = CAMERA_MAX_LAG * viewportH;
  if (Math.abs(gap) > lag) move = Math.sign(gap) * Math.max(Math.abs(move), Math.abs(gap) - lag);
  const next = scrollY + move;
  return Math.abs(target - next) <= CAMERA_SNAP_PX && steps > 0 ? target : clamp(next, 0, max);
}
