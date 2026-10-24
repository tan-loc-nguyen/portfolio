/** CSS values for the visual viewport (the part of the page not covered by the on-screen keyboard), or null. */
export function visualViewportVars(vv: { height: number; offsetTop: number } | null | undefined): { height: string; top: string } | null {
  if (!vv || !Number.isFinite(vv.height) || !Number.isFinite(vv.offsetTop) || vv.height <= 0) return null;
  return { height: `${Math.round(vv.height)}px`, top: `${Math.max(0, Math.round(vv.offsetTop))}px` };
}
