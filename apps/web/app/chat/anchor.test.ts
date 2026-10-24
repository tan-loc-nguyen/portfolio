import { describe, expect, it } from 'vitest';
import { findAnchorElement, isValidAnchor } from './anchor';

describe('isValidAnchor (a corpus anchor is only ever used as an element id lookup)', () => {
  it('accepts the corpus shapes', () => {
    for (const a of ['experience-acme', 'top', 'project-wishlists', 'a', '0-1']) expect(isValidAnchor(a), a).toBe(true);
  });
  it('rejects anything that could be markup, a URL, a selector or empty', () => {
    for (const a of [null, '', '-x', 'A', 'a b', 'a"b', '<img>', 'javascript:alert(1)', '#top', 'a/b', 'a.b', 'a\nb', 'a_b', 'a-b\n', "a'b", 'é'])
      expect(isValidAnchor(a), String(a)).toBe(false);
  });
});

describe('findAnchorElement', () => {
  const el = { id: 'experience-acme' } as unknown as HTMLElement;
  const byId = (id: string) => (id === 'experience-acme' ? el : null);
  it('looks a valid anchor up by id', () => {
    expect(findAnchorElement('experience-acme', byId)).toBe(el);
  });
  it('returns null for an unknown id, a null anchor, and never queries with an invalid one', () => {
    const seen: string[] = [];
    const spy = (id: string) => (seen.push(id), null);
    expect(findAnchorElement('missing', spy)).toBeNull();
    expect(findAnchorElement(null, spy)).toBeNull();
    expect(findAnchorElement('<img src=x onerror=alert(1)>', spy)).toBeNull();
    expect(seen).toEqual(['missing']);
  });
});
