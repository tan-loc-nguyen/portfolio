import { describe, expect, it } from 'vitest';
import { compareLayouts, LAYOUT_TOLERANCE_PX } from './layoutCompare';
import { LAYOUTS } from './layoutFixtures';

const base = LAYOUTS[1]!.layout;
const clone = () => structuredClone(base);

describe('compareLayouts (the fixture staleness check behind `pnpm -F @portfolio/web game:measure:check`)', () => {
  it('identical layouts have no differences', () => {
    expect(compareLayouts(base, clone())).toEqual([]);
  });
  it('differences within the tolerance (2 px on every rect value) are ignored', () => {
    expect(LAYOUT_TOLERANCE_PX).toBe(2);
    const c = clone();
    c.elements[10]!.y += 2;
    c.elements[11]!.w -= 2;
    c.anchors['skills']!.y -= 2;
    c.content.x += 2;
    c.pageHeight += 2;
    expect(compareLayouts(base, c)).toEqual([]);
  });
  it('a 3 px shift is reported with a readable path', () => {
    const c = clone();
    c.elements[10]!.y += 3;
    c.anchors['projects']!.h += 5;
    const d = compareLayouts(base, c);
    expect(d.some((m) => m.includes('elements[10].y'))).toBe(true);
    expect(d.some((m) => m.includes('anchors.projects.h'))).toBe(true);
  });
  it('a different element count (markup change) is reported once, not per element', () => {
    const c = clone();
    c.elements.pop();
    const d = compareLayouts(base, c);
    expect(d).toHaveLength(1);
    expect(d[0]).toContain('elements');
  });
  it('an element whose label changed (different content), a missing anchor, or a panelLeft change is reported', () => {
    const a = clone();
    a.elements[0]!.label = 'something else';
    expect(compareLayouts(base, a).some((m) => m.includes('elements[0].label'))).toBe(true);
    const b = clone();
    delete b.anchors['skills'];
    expect(compareLayouts(base, b).some((m) => m.includes('anchors.skills'))).toBe(true);
    const p = clone();
    p.panelLeft = 600;
    expect(compareLayouts(base, p).some((m) => m.includes('panelLeft'))).toBe(true);
  });
  it('caps the number of messages so a big markup change stays readable', () => {
    const c = clone();
    for (const e of c.elements) e.y += 50;
    const d = compareLayouts(base, c, 2, 10);
    expect(d.length).toBeLessThanOrEqual(11);
    expect(d[d.length - 1]).toMatch(/more/);
  });
});
