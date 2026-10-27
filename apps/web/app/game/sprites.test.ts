import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SLIME_IDLE } from './entry/slimeIdle';
import { SLIME } from './physics';
import { COLLECTIBLE } from './placementSets';
import { CASTLE } from './platforms';
import { CASTLE_SPRITE, FIREWORK_FRAMES, GEM_FRAMES, PALETTE, SLIME_FRAMES, SPRITE_SCALE, spriteRuns, spriteWidth, type SpriteMap } from './sprites';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const ALL: [string, SpriteMap][] = [
  ...Object.entries(SLIME_FRAMES),
  ['castle', CASTLE_SPRITE],
  ...GEM_FRAMES.map((m, i) => [`gem${i}`, m] as [string, SpriteMap]),
  ...FIREWORK_FRAMES.map((m, i) => [`firework${i}`, m] as [string, SpriteMap]),
];

describe('sprite maps', () => {
  it('every map is rectangular (all rows the same length)', () => {
    for (const [name, map] of ALL) {
      expect(map.length, name).toBeGreaterThan(0);
      expect(new Set(map.map((r) => r.length)).size, `${name} row lengths`).toBe(1);
    }
  });

  it('every palette character is mapped to a token (and nothing else is used)', () => {
    for (const [name, map] of ALL) {
      for (const ch of new Set(map.join(''))) if (ch !== '.') expect(PALETTE[ch], `${name}: '${ch}'`).toMatch(/^--[a-z0-9-]+$/);
    }
  });

  it('the tokens exist in tokens.css, the slime ones for both themes', () => {
    const css = read('../theme/tokens.css');
    for (const token of Object.values(PALETTE)) {
      const defs = css.match(new RegExp(`${token}\\s*:`, 'g')) ?? [];
      expect(defs.length, token).toBeGreaterThanOrEqual(token.startsWith('--slime') ? 2 : 1);
    }
  });

  it('the slime frames are the mockup sizes: idle 16x11, jump 16x12, land 20x9 (x3 = the 48x33 physics box for idle)', () => {
    expect([spriteWidth(SLIME_FRAMES.idle), SLIME_FRAMES.idle.length]).toEqual([16, 11]);
    expect([spriteWidth(SLIME_FRAMES.jump), SLIME_FRAMES.jump.length]).toEqual([16, 12]);
    expect([spriteWidth(SLIME_FRAMES.land), SLIME_FRAMES.land.length]).toEqual([20, 9]);
    expect(spriteWidth(SLIME_FRAMES.idle) * SPRITE_SCALE).toBe(SLIME.w);
    expect(SLIME_FRAMES.idle.length * SPRITE_SCALE).toBe(SLIME.h);
    expect(SLIME_FRAMES.idle).toBe(SLIME_IDLE);
    expect(SLIME_FRAMES.idleBob.length).toBe(SLIME_FRAMES.idle.length - 1);
    expect(spriteWidth(SLIME_FRAMES.walkA)).toBe(16);
    expect(SLIME_FRAMES.walkA).not.toEqual(SLIME_FRAMES.walkB);
  });

  it('the slime uses only its five tokens (a round blue blob: outline, body, shade, highlight, eyes)', () => {
    for (const map of Object.values(SLIME_FRAMES)) for (const ch of new Set(map.join('').replaceAll('.', ''))) expect(PALETTE[ch]).toMatch(/^--slime-/);
  });

  it('castle and gem fit their boxes at the sprite scale', () => {
    expect([spriteWidth(CASTLE_SPRITE) * SPRITE_SCALE, CASTLE_SPRITE.length * SPRITE_SCALE]).toEqual([CASTLE.w, CASTLE.h]);
    for (const g of GEM_FRAMES) expect([spriteWidth(g) * SPRITE_SCALE, g.length * SPRITE_SCALE]).toEqual([COLLECTIBLE.w, COLLECTIBLE.h]);
    for (const f of FIREWORK_FRAMES) expect(spriteWidth(f)).toBe(f.length); // square bursts
  });

  it('spriteRuns merges horizontal runs and skips transparent pixels', () => {
    expect(spriteRuns(['..aab', 'a...'])).toEqual([
      { x: 2, y: 0, w: 2, c: 'a' },
      { x: 4, y: 0, w: 1, c: 'b' },
      { x: 0, y: 1, w: 1, c: 'a' },
    ]);
  });
});

describe('no colour literals in the game sources (D23: colours only through tokens)', () => {
  const PATTERNS = [/#[0-9a-fA-F]{3,8}\b/, /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/];
  for (const file of ['sprites.ts', 'render.ts', 'controller.ts', 'domHost.ts', 'Game.tsx', 'game.css', 'entry/SlimeButton.tsx', 'entry/slime.css', 'entry/slimeIdle.ts']) {
    it(file, () => {
      const hits = read(file)
        .split('\n')
        .filter((line) => PATTERNS.some((p) => p.test(line)));
      expect(hits).toEqual([]);
    });
  }
});
