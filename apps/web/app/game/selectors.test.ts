import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GAME_UI_SELECTOR, PLATFORM_SELECTOR } from './selectors';
import * as platforms from './platforms';

describe('selectors: one source of truth for the app and the measure script', () => {
  it('platforms.ts re-exports the same constants', () => {
    expect(platforms.PLATFORM_SELECTOR).toBe(PLATFORM_SELECTOR);
    expect(platforms.GAME_UI_SELECTOR).toBe(GAME_UI_SELECTOR);
    expect(PLATFORM_SELECTOR).toBe('h1,h2,h3,[data-platform],p,li');
    expect(GAME_UI_SELECTOR).toBe('header, nav, aside, footer, [data-game-ui]');
  });
  it('game-measure.ts imports them instead of keeping literals (so the exclusion list cannot drift)', () => {
    const script = readFileSync(new URL('../../scripts/game-measure.ts', import.meta.url), 'utf8');
    expect(script).toMatch(/from '\.\.\/app\/game\/selectors\.ts'/);
    expect(script).toContain('GAME_UI_SELECTOR');
    expect(script).toContain('PLATFORM_SELECTOR');
    expect(script).not.toMatch(/'h1,h2,h3/);
    expect(script).not.toMatch(/'header, nav/);
  });
  it('selectors.ts is import-free (it runs under plain Node in the script and under Vite in the app)', () => {
    const src = readFileSync(new URL('./selectors.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
  });
});
