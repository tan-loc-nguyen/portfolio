// A citation's `anchor` comes from the corpus (D21). The page only ever uses it as an element id, after checking it has
// the shape of one: never as HTML, never as an href, never inside a selector.
export const ANCHOR_RE = /^[a-z0-9][a-z0-9-]*$/;

export function isValidAnchor(anchor: string | null): anchor is string {
  return anchor !== null && ANCHOR_RE.test(anchor);
}

const byId = (id: string): HTMLElement | null => document.getElementById(id);

export function findAnchorElement(anchor: string | null, getById: (id: string) => HTMLElement | null = byId): HTMLElement | null {
  return isValidAnchor(anchor) ? getById(anchor) : null;
}
