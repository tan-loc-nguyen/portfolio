import { describe, expect, it } from 'vitest';
import { advance, IDLE_INPUT, SLIME, STEP_MS, type Body, type Input, type Rect } from './physics';
import { LAYOUTS } from './layoutFixtures';
import { buildWorld, type World } from './world';

// Platforms with realistic geometry: the layout fixtures are the REAL page (every visible element at its ink bounds), run through the REAL
// physics. These are the owner's two examples.

const noInput: Input = IDLE_INPUT;
const find = (w: World, label: string) => {
  const p = w.platforms.find((x) => x.label === label);
  if (!p) throw new Error(`no platform "${label}"; have ${w.platforms.map((x) => x.label).join(' | ')}`);
  return p;
};
const standingOn = (p: Rect, x: number): Body => ({ x, y: p.y - SLIME.h, vx: 0, vy: 0, onGround: true, dropping: 0, coyote: 0, buffer: 0 });

/** Runs until the body is standing again after having left the ground (or `maxSteps`). Returns the final body and whether it ever left. */
function settle(w: World, from: Body, input: Input, maxSteps = 600): { body: Body; left: boolean } {
  let body = from;
  let acc = 0;
  let left = false;
  for (let i = 0; i < maxSteps; i++) {
    ({ body, acc } = advance(body, input, w.platforms, w.bounds, STEP_MS, acc));
    if (!body.onGround) left = true;
    if (left && body.onGround) break;
  }
  return { body, left };
}

describe.each(LAYOUTS)('$name', ({ layout }) => {
  const w = buildWorld(layout);

  it('the heading "Acme" is only as wide as the word (its container is far wider)', () => {
    const acme = find(w, 'Acme');
    const senior = find(w, 'Senior Software Engineer');
    expect(acme.w).toBeGreaterThan(30);
    expect(acme.w).toBeLessThan(120);
    expect(senior.w).toBeGreaterThan(acme.w * 2);
    expect(acme.y).toBeLessThan(senior.y);
    expect(Math.abs(acme.x - senior.x)).toBeLessThan(2); // the same column
  });

  it('walking off the right edge of "Acme" falls onto "Senior Software Engineer" directly below it', () => {
    const acme = find(w, 'Acme');
    const senior = find(w, 'Senior Software Engineer');
    // standing on the word, then walking right past its end
    const start = standingOn(acme, acme.x);
    const idle = settle(w, start, noInput, 30);
    expect(idle.left, 'standing on the word stays put').toBe(false);
    expect(idle.body.y).toBe(start.y);
    const r = settle(w, start, { ...IDLE_INPUT, right: true });
    expect(r.left, 'the slime left the word').toBe(true);
    expect(r.body.onGround).toBe(true);
    expect(r.body.y + SLIME.h, 'landed on the next line').toBe(senior.y);
    expect(r.body.x).toBeGreaterThan(acme.x + acme.w - SLIME.w); // it really walked off the edge
  });

  it('dropping from the left-column date "Jan 2023 – present" lands on the location under it, then on "Mar 2019 – Dec 2022", not on the right column', () => {
    const jan = find(w, 'Jan 2023 – present');
    const where = w.platforms.filter((p) => p.label === 'Sydney, Australia').sort((a, b) => a.y - b.y)[0]!;
    const mar = find(w, 'Mar 2019 – Dec 2022');
    const first = settle(w, standingOn(jan, jan.x), { ...IDLE_INPUT, down: true });
    expect(first.left).toBe(true);
    expect(first.body.y + SLIME.h).toBe(where.y);
    const second = settle(w, standingOn(where, where.x), { ...IDLE_INPUT, down: true });
    expect(second.left).toBe(true);
    expect(second.body.y + SLIME.h).toBe(mar.y);
  });

  it('the idle slime button is NOT a platform; the run starts where its sprite is: its x, feet on its bottom edge, on the ask ground line', () => {
    expect(w.platforms.some((p) => p.label.startsWith('Start the slime game'))).toBe(false);
    const sprite = layout.anchors['start']!;
    expect(w.start.y + SLIME.h).toBe(sprite.y + sprite.h);
    expect(w.start.x).toBe(sprite.x + (sprite.w - SLIME.w) / 2);
    expect(w.startPlatform).toMatchObject({ label: 'divider', y: sprite.y + sprite.h });
    const r = settle(w, w.start, noInput, 60);
    expect(r.left).toBe(false); // it stays: no pop, no fall
  });

  it('the dividers are platforms spanning their section, and nothing but the dividers is wider than the column', () => {
    const dividers = w.platforms.filter((p) => p.label === 'divider');
    expect(dividers.length).toBeGreaterThanOrEqual(4); // ask (it also opens experience), projects, skills, contact
    for (const d of dividers) expect(d.w).toBeGreaterThan(w.bounds.maxX - w.bounds.minX - 2);
    for (const p of w.platforms) if (p.label !== 'divider') expect(p.w, p.label).toBeLessThanOrEqual(w.bounds.maxX - w.bounds.minX + 1);
  });
});
