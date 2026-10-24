// The loading placeholder and the load-failure view cover the whole screen on a phone and say `aria-modal`: that is
// only true if the page behind cannot be reached. The real sheet gets this from Radix; these two are static code
// (no dialog library in the initial chunk), so they make their siblings `inert` themselves.
type Node_ = { tagName: string; setAttribute(n: string, v: string): void; removeAttribute(n: string): void; hasAttribute(n: string): boolean };

const SKIP = new Set(['SCRIPT', 'LINK', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

/** Makes every other child of `parent` inert; returns the undo. */
export function inertSiblings(parent: { children: ArrayLike<Node_> }, except: unknown): () => void {
  const changed: Node_[] = [];
  for (const el of Array.from(parent.children)) {
    if (el === except || SKIP.has(el.tagName) || el.hasAttribute('inert')) continue;
    el.setAttribute('inert', '');
    changed.push(el);
  }
  return () => changed.forEach((el) => el.removeAttribute('inert'));
}
