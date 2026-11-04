// Camera (D31, D10): dead zone, eased stepping, snap under reduced motion; pure numbers, no DOM or timers.
// `bodyY` is one page y of the slime (its centre), `scrollY` the viewport top, both in page px.

/** Middle 40 % of the viewport: bodyY - scrollY in [0.3 H, 0.7 H]. */
export const DEAD_ZONE_TOP = 0.3;
export const DEAD_ZONE_BOTTOM = 0.7;
/** Fraction of the remaining gap closed per physics step (1/60 s). */
export const CAMERA_EASE = 0.3;
/** Max lag past the dead zone, as a viewport fraction (terminal fall ~25 px/step). */
export const CAMERA_MAX_LAG = 0.15;
/** Within this many px the camera lands exactly on target. */
export const CAMERA_SNAP_PX = 1;

const finite = (n: number) => Number.isFinite(n);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Scroll that puts the body on the nearest dead-zone edge, clamped to [0, maxScrollY]; bad input keeps scrollY. */
export function cameraTarget(scrollY: number, viewportH: number, bodyY: number, maxScrollY: number = Infinity): number {
  if (!finite(scrollY) || !finite(bodyY) || !finite(viewportH) || viewportH <= 0) return scrollY;
  const rel = bodyY - scrollY;
  const top = DEAD_ZONE_TOP * viewportH;
  const bottom = DEAD_ZONE_BOTTOM * viewportH;
  if (rel >= top && rel <= bottom) return scrollY;
  const wanted = rel < top ? bodyY - top : bodyY - bottom;
  return clamp(wanted, 0, Math.max(0, maxScrollY));
}

/** Outside the viewport (resize, teleport): the camera must jump, not ease. */
export function isOffscreen(scrollY: number, viewportH: number, bodyY: number): boolean {
  return bodyY < scrollY || bodyY > scrollY + viewportH;
}

/** One frame: eases by dtSteps (display-rate independent); reduced motion or offscreen jumps. */
export function cameraStep(scrollY: number, viewportH: number, bodyY: number, maxScrollY: number, reducedMotion: boolean, dtSteps: number): number {
  const max = Math.max(0, finite(maxScrollY) ? maxScrollY : 0);
  const target = cameraTarget(scrollY, viewportH, bodyY, max);
  if (!finite(scrollY) || !finite(target)) return clamp(finite(scrollY) ? scrollY : 0, 0, max);
  const gap = target - scrollY;
  if (reducedMotion || isOffscreen(scrollY, viewportH, bodyY)) return target;
  if (gap === 0) return clamp(scrollY, 0, max); // page may have shrunk under the camera
  const steps = finite(dtSteps) && dtSteps > 0 ? dtSteps : 0;
  let move = gap * (1 - Math.pow(1 - CAMERA_EASE, steps));
  const lag = CAMERA_MAX_LAG * viewportH;
  if (Math.abs(gap) > lag) move = Math.sign(gap) * Math.max(Math.abs(move), Math.abs(gap) - lag);
  const next = scrollY + move;
  return Math.abs(target - next) <= CAMERA_SNAP_PX && steps > 0 ? target : clamp(next, 0, max);
}
