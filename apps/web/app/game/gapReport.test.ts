import { describe, expect, it } from 'vitest';
import { analyseLayout, formatReport, hasUnreachable, type ReportLayout } from './gapReport';
import { JUMP_HEIGHT_PX } from './physics';
import { LAYOUTS } from './layoutFixtures';
import type { PlatformSample } from './visibleThings';

// The pure logic of `pnpm -F @portfolio/web game:report` (the script only loads the built page and prints this): platform count,
// the empty spaces where climbing back up is impossible, and whether each collectible can be reached.

const J = JUMP_HEIGHT_PX;
const el = (x: number, y: number, w: number, label: string, tag = 'p'): PlatformSample => ({ x, y, w, h: 16, kind: 'text', tag, label });

/** A synthetic page: ask at the top, experience (heading + two lines), a big empty hole, contact, footer. */
function page(over: { holeAfterExperience?: number; skipHeading?: boolean } = {}): ReportLayout {
  const hole = over.holeAfterExperience ?? 0;
  const ex = 800;
  const co = 1000 + hole;
  const elements: PlatformSample[] = [
    el(100, 673, 200, 'divider', 'div'),
    ...(over.skipHeading ? [] : [el(100, ex + 60, 120, 'experience', 'h2')]),
    el(100, ex + 120, 300, 'Acme line', 'p'),
    el(100, ex + 180, 300, 'Globex line', 'p'),
    el(100, co + 60, 120, 'contact', 'h2'),
    el(100, co + 120, 200, 'Say hello', 'a'),
  ];
  return {
    elements,
    anchors: {
      top: { x: 100, y: 0, w: 700, h: 600 },
      ask: { x: 100, y: 600, w: 700, h: 190 },
      start: { x: 100, y: 640, w: 40, h: 33 },
      experience: { x: 100, y: ex, w: 700, h: 300 },
      contact: { x: 100, y: co, w: 700, h: 200 },
      footer: { x: 100, y: co + 260 + 0, w: 700, h: 100 },
    },
    content: { x: 100, w: 700 },
    panelLeft: null,
  };
}

describe('analyseLayout: platform count and gaps', () => {
  it('counts the platforms of the world', () => {
    const r = analyseLayout('test', page());
    expect(r.platforms).toBe(6);
  });

  it('a dense page has no gap; a hole bigger than 0.8 of the jump height makes the platform under it a gap, with section, label and y', () => {
    expect(analyseLayout('dense', page()).gaps.filter((g) => g.section === 'contact')).toEqual([]);
    const r = analyseLayout('hole', page({ holeAfterExperience: Math.ceil(J) }));
    const gap = r.gaps.find((g) => g.label === 'contact');
    expect(gap).toBeDefined();
    expect(gap).toMatchObject({ section: 'contact', y: 1000 + Math.ceil(J) + 60, x: 100 });
    expect(gap!.rise).toBeGreaterThan(0.8 * J);
    expect(gap!.above).toBe('Globex line');
  });

  it('gaps come top to bottom and every gap has a label and a section', () => {
    const r = analyseLayout('hole', page({ holeAfterExperience: 300 }));
    for (const g of r.gaps) {
      expect(g.label).not.toBe('');
      expect(g.section).not.toBeNull();
    }
    expect(r.gaps.map((g) => g.y)).toEqual([...r.gaps.map((g) => g.y)].sort((a, b) => a - b));
  });

  it('the castle ground is reported as a gap when the footer is a jump and a half under the last platform', () => {
    const l = page();
    const r = analyseLayout('ground', { ...l, anchors: { ...l.anchors, footer: { ...l.anchors['footer']!, y: 1260 + Math.ceil(J) } } });
    expect(r.gaps.some((g) => g.label === 'castle ground')).toBe(true);
  });
});

describe('analyseLayout: collectibles', () => {
  it('lists every placed collectible with its section id and a reachable flag', () => {
    const r = analyseLayout('ok', page());
    expect(r.collectibles.map((c) => c.id)).toEqual(['experience:0', 'contact:0']);
    for (const c of r.collectibles) {
      expect(c.reachable, c.id).toBe(true);
      expect(typeof c.x).toBe('number');
      expect(typeof c.y).toBe('number');
    }
    expect(hasUnreachable([r])).toBe(false);
  });

  it('a collectible whose platform lies ABOVE every platform the player can reach (no way up) is unreachable, and --strict logic sees it', () => {
    // the heading sits 700 px above the start platform with nothing in between within the jump
    const l = page();
    const high: ReportLayout = {
      ...l,
      elements: [el(100, 200, 120, 'experience', 'h2'), el(100, 673, 200, 'divider', 'div'), el(100, 1160, 120, 'contact', 'h2')],
      anchors: { ...l.anchors, experience: { x: 100, y: 180, w: 700, h: 300 }, contact: { x: 100, y: 1100, w: 700, h: 200 } },
    };
    const r = analyseLayout('high', high);
    expect(r.collectibles.find((c) => c.id === 'experience:0')!.reachable).toBe(false);
    expect(r.collectibles.find((c) => c.id === 'contact:0')!.reachable).toBe(true);
    expect(hasUnreachable([r])).toBe(true);
  });

  it('no sections: no collectibles, nothing unreachable', () => {
    const l = page();
    const bare: ReportLayout = { ...l, elements: [], anchors: { ask: l.anchors['ask']!, start: l.anchors['start']!, footer: l.anchors['footer']! } };
    const r = analyseLayout('bare', bare);
    expect(r.collectibles).toEqual([]);
    expect(hasUnreachable([r])).toBe(false);
  });
});

describe('formatReport', () => {
  const r = analyseLayout('1024 px', page({ holeAfterExperience: 300 }));
  const text = formatReport(r);
  it('names the layout, the platform count, a gaps section and a collectibles section', () => {
    expect(text).toContain('1024 px');
    expect(text).toContain(`${r.platforms} platforms`);
    expect(text).toMatch(/Gaps/);
    expect(text).toMatch(/Collectibles/);
  });
  it('prints every gap with its section, page y and label, and every collectible with its verdict', () => {
    for (const g of r.gaps) {
      expect(text).toContain(`y ${Math.round(g.y)}`);
      expect(text).toContain(g.label);
    }
    for (const c of r.collectibles) expect(text).toContain(`${c.id}`);
    expect(text).toMatch(/reachable/);
  });
  it('says so when there are no gaps, and when there are no collectibles', () => {
    const l = page();
    const dense = analyseLayout('dense', { ...l, elements: [el(100, 673, 200, 'divider', 'div')], anchors: { ask: l.anchors['ask']!, start: l.anchors['start']!, footer: { x: 100, y: 700, w: 700, h: 50 } } });
    expect(dense.gaps).toEqual([]);
    expect(formatReport(dense)).toMatch(/none/);
  });
});

describe('on the committed fixture layouts (the real page)', () => {
  it.each(LAYOUTS)('$name: every collectible is reachable, gaps are described, nothing is unreachable', ({ name, layout }) => {
    const r = analyseLayout(name, layout);
    expect(r.platforms).toBeGreaterThan(50);
    expect(r.collectibles).toHaveLength(4);
    expect(hasUnreachable([r]), formatReport(r)).toBe(false);
    for (const g of r.gaps) expect(g.section, JSON.stringify(g)).not.toBeNull();
  });
});
