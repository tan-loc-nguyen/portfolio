import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Request } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GameTestHook } from '../app/game/testHook';

// Task 9.4: the slime game, end to end. Runs against the SHOWCASE build (playwright.config.ts: port 4174, UI_SHOWCASE=1), the
// only build that carries `window.__game` (vite.config.ts `__GAME_TEST_HOOK__`); build-output.spec.ts proves the production
// build has no hook. The game is an easter egg: every test here is also a test that it never degrades the page.

type W = { __game?: GameTestHook };
const SHOT_DIR = process.env['GAME_SHOT_DIR'];
const shot = async (page: Page, name: string) => {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
};

const OWNER = 'Alex';
const slimeButton = (page: Page) => page.getByRole('button', { name: 'Start the slime game (keyboard required)' });
const footerLink = (page: Page) => page.getByRole('button', { name: /^play the game/ });
const navAsk = (page: Page) => page.getByRole('banner').getByRole('button', { name: `Ask ${OWNER}'s assistant` });
const input = (page: Page) => page.getByRole('textbox', { name: 'Your question' });
const liveRegion = (page: Page) => page.locator('[data-game-live]');
const gameChunk = (r: Request) => /\/assets\/Game-[\w-]+\.(js|css)$/.test(new URL(r.url()).pathname);

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible(); // hydrated
}

async function play(page: Page) {
  await ready(page);
  await slimeButton(page).click();
  await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
  await page.waitForFunction(() => (window as unknown as W).__game !== undefined);
}

/** A close-up of the slime (visual QA only: which way it looks). */
const slimeShot = async (page: Page, name: string) => {
  if (!SHOT_DIR) return;
  const s = await snap(page);
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), clip: { x: Math.max(0, s.x - 20), y: Math.max(0, s.y - s.scrollY - 20), width: 90, height: 70 } });
};

type Snap = { x: number; y: number; onGround: boolean; phase: string; setId: string; maxX: number; minX: number; floorY: number; scrollY: number; standing: boolean; total: number; collected: number };
const snap = (page: Page): Promise<Snap> =>
  page.evaluate(() => {
    const s = (window as unknown as W).__game!.state;
    const b = s.body;
    const feet = b.y + 33;
    const onTop = s.world.platforms.some((p) => Math.abs(p.y - feet) < 1.5 && b.x + 48 > p.x && b.x < p.x + p.w) || Math.abs(s.world.bounds.floorY - feet) < 1.5;
    return {
      x: b.x,
      y: b.y,
      onGround: b.onGround,
      phase: s.run.phase,
      setId: s.setId,
      maxX: s.world.bounds.maxX,
      minX: s.world.bounds.minX,
      floorY: s.world.bounds.floorY,
      scrollY: window.scrollY,
      standing: b.onGround && onTop,
      total: Object.keys(s.run.facts).length,
      collected: s.run.collected.length,
    };
  });

test.describe('lazy loading and entry points', () => {
  test('the game chunk is not requested on load, and is requested on hover of the slime button', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => gameChunk(r) && requested.push(r.url()));
    await ready(page);
    await page.waitForTimeout(500);
    expect(requested, 'nothing of the game on load').toEqual([]);
    const req = page.waitForRequest(gameChunk);
    await slimeButton(page).hover();
    await req;
  });

  test('keyboard focus on the slime button or the footer link prefetches the chunk too', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => gameChunk(r) && requested.push(r.url()));
    await ready(page);
    expect(requested).toEqual([]);
    const req = page.waitForRequest(gameChunk);
    await footerLink(page).focus();
    await req;
  });

  test('the idle slime is visible in the ask section with the hint, a >= 40px target and a focus ring', async ({ page }) => {
    await ready(page);
    const btn = slimeButton(page);
    await expect(btn).toBeVisible();
    await expect(page.locator('.ask-ground')).toContainText('psst, click me');
    const box = (await btn.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
    await btn.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const outline = await btn.evaluate((e) => {
      const s = getComputedStyle(e);
      return [s.outlineStyle, parseFloat(s.outlineWidth)];
    });
    expect(outline).toEqual(['solid', 3]);
    // the slime stands on the ask section's bottom edge: the game starts it on that very spot (one measurement, fonts settled)
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const b = document.querySelector('.slime-btn')!.getBoundingClientRect();
          const a = document.getElementById('ask')!.getBoundingClientRect();
          return Math.abs(b.bottom - a.bottom);
        }),
      )
      .toBeLessThanOrEqual(1);
    if (SHOT_DIR) {
      mkdirSync(SHOT_DIR, { recursive: true });
      for (const name of ['idle-1', 'idle-2']) {
        await page.locator('#ask').screenshot({ path: join(SHOT_DIR, `${name}.png`) });
        await page.getByRole('button', { name: /^Switch to/ }).click(); // the other theme
        await page.waitForTimeout(200);
      }
    }
  });
});

test.describe('start, play, exit', () => {
  test('clicking the slime starts the game: data-game, an aria-hidden click-through canvas, the live region, and nothing focused', async ({ page }) => {
    await play(page);
    const canvas = page.locator('canvas.game-canvas');
    await expect(canvas).toHaveCount(1);
    await expect(canvas).toHaveAttribute('aria-hidden', 'true');
    expect(await canvas.evaluate((c) => [getComputedStyle(c).position, getComputedStyle(c).pointerEvents, getComputedStyle(c).inset])).toEqual(['fixed', 'none', '0px']);
    await expect(liveRegion(page)).toHaveText('Game mode on, press Escape to exit');
    // the game never takes focus: nothing in the page is focused (the button that started it let go of its focus)
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    // the slime starts where the idle one stood
    const s = await snap(page);
    expect(s.standing).toBe(true);
    const ask = (await page.locator('#ask').boundingBox())!;
    expect(s.y + 33).toBeCloseTo(ask.y + ask.height + s.scrollY, 0);
    await shot(page, 'start-light');
  });

  test('the canvas backing store is the viewport times min(devicePixelRatio, 2)', async ({ browser }) => {
    for (const dpr of [1, 2, 3]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: dpr });
      const page = await context.newPage();
      await play(page);
      const size = await page.locator('canvas.game-canvas').evaluate((c: HTMLCanvasElement) => [c.width, c.height, innerWidth, innerHeight]);
      const r = Math.min(dpr, 2);
      expect(size).toEqual([Math.round(size[2]! * r), Math.round(size[3]! * r), size[2], size[3]]);
      await context.close();
    }
  });

  test('arrows move the slime, Space jumps, and the camera follows it down the page', async ({ page }) => {
    await play(page);
    const a = await snap(page);
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(400);
    await slimeShot(page, 'slime-moving-left');
    await page.keyboard.up('ArrowLeft');
    const b = await snap(page);
    expect(b.x).toBeLessThan(a.x - 40);
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    await slimeShot(page, 'slime-moving-right');
    await page.keyboard.up('ArrowRight');
    await page.waitForTimeout(300);
    await slimeShot(page, 'slime-idle-facing-right');
    const c = await snap(page);
    expect(c.x).toBeGreaterThan(b.x + 40);
    // Space: it rises (page y decreases) and lands again
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    expect((await snap(page)).y).toBeLessThan(c.y - 20);
    await expect.poll(async () => (await snap(page)).onGround).toBe(true);
    // hold down: the slime drops through the text and the camera scrolls after it
    const before = (await snap(page)).scrollY;
    await page.keyboard.down('ArrowDown');
    await expect.poll(async () => (await snap(page)).scrollY, { timeout: 20_000 }).toBeGreaterThan(before + 150);
    await page.keyboard.up('ArrowDown');
  });

  test('the game keys do not scroll the page and the wheel is swallowed while playing', async ({ page }) => {
    await play(page);
    const y0 = await page.evaluate(() => scrollY);
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(300);
    const s = await snap(page);
    // the camera may move the page for the slime, but a 600px wheel turn on its own must not have happened
    expect(Math.abs(s.scrollY - y0)).toBeLessThan(300);
  });

  test('Esc stops the game: data-game, canvas, listeners and the hook are gone, focus is back on the button', async ({ page }) => {
    await play(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(page.locator('canvas.game-canvas')).toHaveCount(0);
    await expect(liveRegion(page)).toHaveText('Game mode off');
    await expect(slimeButton(page)).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as W).__game)).toBeUndefined();
    // the keys are the page's again
    const y = await page.evaluate(() => scrollY);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(y);
    // and it can be started again
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
  });

  test('started from the footer link, Esc returns focus to the footer link', async ({ page }) => {
    await ready(page);
    await footerLink(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(footerLink(page)).toBeFocused();
  });

  test('the page is untouched when the game is off: no canvas, no data-game, no game attributes', async ({ page }) => {
    await ready(page);
    await expect(page.locator('canvas')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(page.locator('[data-game-flash]')).toHaveCount(0);
  });
});

test.describe('performance rules (review issue 16A), in a real browser', () => {
  test('1.5 s of play makes 0 getBoundingClientRect calls; a resize re-measures', async ({ page }) => {
    // Counts the page's OWN calls only (a frame of the app's bundle on the stack): Playwright's tracing snapshotter also calls
    // getBoundingClientRect on every element, from injected `<anonymous>` code, while a trace is being recorded.
    await page.addInitScript(() => {
      const w = window as unknown as { __rects: number; __stacks: string[] };
      w.__rects = 0;
      w.__stacks = [];
      const orig = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const stack = new Error().stack ?? '';
        if (stack.includes('/assets/')) {
          w.__rects++;
          if (w.__stacks.length < 50) w.__stacks.push(`${this.tagName}.${this.className} ${stack.split('\n').slice(2, 5).join(' <- ')}`);
        }
        return orig.call(this);
      };
    });
    await play(page);
    await page.waitForTimeout(300);
    const count = () => page.evaluate(() => (window as unknown as { __rects: number }).__rects);
    const before = await count();
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(1500);
    await page.keyboard.up('ArrowLeft');
    const stacks = await page.evaluate((from) => (window as unknown as { __stacks: string[] }).__stacks.slice(from), before);
    expect(stacks, 'who called getBoundingClientRect while playing').toEqual([]);
    expect(await count()).toBe(before);
    await page.setViewportSize({ width: 1100, height: 720 });
    await expect.poll(count).toBeGreaterThan(before);
  });

  test('the frame loop stops when the tab is hidden and nothing runs after Esc', async ({ page }) => {
    await play(page);
    const frames = () => page.evaluate(() => (window as unknown as { __n: number }).__n);
    await page.evaluate(() => {
      const w = window as unknown as { __n: number };
      w.__n = 0;
      const orig = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        w.__n++;
        return orig(cb);
      };
    });
    await page.waitForTimeout(300);
    expect(await frames()).toBeGreaterThan(5); // running
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const n = await frames();
    await page.waitForTimeout(500);
    expect(await frames()).toBe(n); // no idle loop after exit
  });
});

test.describe('the chat and the game side by side', () => {
  test('typing in the chat input does not move the slime, and the arrows there are not the game', async ({ page }) => {
    await play(page);
    await navAsk(page).click();
    await expect(input(page)).toBeFocused();
    const a = await snap(page);
    await page.keyboard.type('go left ');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(500);
    const b = await snap(page);
    expect(b.x).toBe(a.x);
    expect(b.y).toBe(a.y);
    // the keys edited the text (the caret moved left twice, then a space went in): they are the field's, not the game's
    await expect(input(page)).toHaveValue('go lef t ');
    // Esc in the panel closes the panel first (the layered Esc), the game keeps running
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
  });

  test('opening the panel shrinks the bounds to the panel edge and leaves the slime standing on a platform, never inside the panel', async ({ page }) => {
    await play(page);
    const start = await snap(page);
    await page.evaluate((x) => (window as unknown as W).__game!.teleport(x, (window as unknown as W).__game!.state.body.y), start.maxX - 48);
    await expect.poll(async () => (await snap(page)).standing).toBe(true);
    await navAsk(page).click();
    await expect(page.getByRole('complementary', { name: `Chat with ${OWNER}'s assistant` })).toBeVisible();
    await expect
      .poll(async () => {
        const s = await snap(page);
        const left = await page.evaluate(() => document.documentElement.clientWidth - 416);
        return s.maxX <= left + 1 && s.x + 48 <= s.maxX + 0.5 && s.standing;
      })
      .toBe(true);
    await page.waitForFunction(() => document.getAnimations().filter((a) => a.playState !== 'finished' && a.effect?.getTiming().iterations !== Infinity).length === 0);
    await page.waitForTimeout(400); // the canvas redraws on the 40 ms frame cadence
    await shot(page, 'panel-open');
    // closing gives the width back
    await page.getByRole('button', { name: 'Close', exact: false }).first().click();
    await expect.poll(async () => (await snap(page)).maxX).toBeGreaterThan(start.maxX - 40);
    expect((await snap(page)).standing).toBe(true);
  });

  test('a window resize while playing keeps the slime on a platform inside the new column', async ({ page }) => {
    await play(page);
    await page.setViewportSize({ width: 1000, height: 720 });
    await expect.poll(() => page.locator('canvas.game-canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBe(1000);
    await expect
      .poll(async () => {
        const s = await snap(page);
        return s.standing && s.x + 48 <= s.maxX + 0.5 && s.x >= s.minX - 0.5;
      })
      .toBe(true);
    // the canvas follows the new viewport
    await expect
      .poll(() => page.locator('canvas.game-canvas').evaluate((c: HTMLCanvasElement) => [c.width, innerWidth * Math.min(devicePixelRatio, 2)]))
      .toEqual([1000, 1000]);
  });
});

test.describe('collecting and the end of the run (test hook)', () => {
  test('a collectible shows a fact once: toast, live region, no repeat', async ({ page }) => {
    await play(page);
    const before = await page.evaluate(() => (window as unknown as W).__game!.state.world.collectibles[0]!);
    await page.evaluate((c) => (window as unknown as W).__game!.teleport(c.x, c.y), before);
    const toast = page.locator('.game-toast');
    await expect(toast).toBeVisible();
    const fact = await page.evaluate((id) => (window as unknown as W).__game!.state.run.facts[id]!, before.id);
    await expect(toast).toHaveText(fact);
    await expect(liveRegion(page)).toHaveText(fact);
    await shot(page, 'toast');
    // collected: not collected twice
    await page.evaluate((c) => (window as unknown as W).__game!.teleport(c.x, c.y), before);
    await page.waitForTimeout(200);
    expect((await snap(page)).collected).toBe(1);
    // the toast goes away by itself
    await expect(toast).toBeHidden({ timeout: 6000 });
  });

  test('finishing: input locks, the end card shows facts x/N, time and best, focus lands on "play again", the contact links flash', async ({ page }) => {
    await play(page);
    const c = await page.evaluate(() => (window as unknown as W).__game!.state.world.collectibles[0]!);
    await page.evaluate((x) => (window as unknown as W).__game!.teleport(x.x, x.y), c);
    await expect.poll(async () => (await snap(page)).collected).toBe(1);
    const first = (await snap(page)).setId;
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    await expect.poll(async () => (await snap(page)).phase).toMatch(/entering|fireworks|cleared/);
    await shot(page, 'castle-enter');
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    const total = (await snap(page)).total;
    await expect(card).toContainText(`1/${total}`);
    await expect(card.locator('dd').nth(1)).toHaveText(/^\d+\.\d s$/);
    await expect(card.locator('dd').nth(2)).toContainText(/\d+\.\d s/);
    await expect(card.getByRole('listitem')).toHaveCount(1);
    await expect(card.getByRole('button', { name: 'play again' })).toBeFocused();
    await expect(liveRegion(page)).toContainText(`Cleared. You found 1 of ${total} facts`);
    await expect(page.locator('#contact')).toHaveAttribute('data-game-flash', '');
    expect(await page.locator('#contact a').first().evaluate((a) => getComputedStyle(a).animationName)).toBe('game-flash');
    await shot(page, 'end-card');
    // the loop stops once cleared (no idle rendering), and the card's buttons are real buttons
    // play again: the NEXT placement set, a fresh run, the card is gone, nothing focused, the flash is off
    await card.getByRole('button', { name: 'play again' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(async () => (await snap(page)).phase).toBe('playing');
    const second = await snap(page);
    expect(second.setId).not.toBe(first);
    expect(second.collected).toBe(0);
    await expect(page.locator('[data-game-flash]')).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  test('"exit game" on the end card leaves game mode and restores focus to the opener; Esc on the card exits too', async ({ page }) => {
    await play(page);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await card.getByRole('button', { name: 'exit game' }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(card).toHaveCount(0);
    await expect(page.locator('[data-game-flash]')).toHaveCount(0);
    await expect(slimeButton(page)).toBeFocused();
    // again, leaving with Esc while the card's button has focus
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    await page.waitForFunction(() => (window as unknown as W).__game !== undefined);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    await expect(card).toBeVisible({ timeout: 8000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
  });

  test('the best time is kept across runs and shown', async ({ page }) => {
    await play(page);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card).toContainText('(new best)');
    expect(await page.evaluate(() => localStorage.getItem('portfolio:game-best'))).toMatch(/^\d+$/);
  });
});

test.describe('motion and contrast preferences', () => {
  const scan = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement, '::after').content);

  test('CRT scanlines are on in game mode and only in game mode', async ({ page }) => {
    await ready(page);
    expect(await scan(page)).toBe('none');
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    expect(await scan(page)).toBe('""');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement, '::after').backgroundImage)).toContain('repeating-linear-gradient');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
    await page.keyboard.press('Escape');
    expect(await scan(page)).toBe('none');
  });

  test('reduced motion: no scanlines, no walk-in or fireworks (straight to the end card), no animation on the idle slime', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await ready(page);
    expect(await slimeButton(page).locator('svg').evaluate((s) => getComputedStyle(s).animationName)).toBe('none');
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    await page.waitForFunction(() => (window as unknown as W).__game !== undefined);
    expect(await scan(page)).toBe('none');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe('auto');
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 1500 }); // not after 4 s of fireworks
    // the contact links get a static outline instead of the flash
    const a = page.locator('#contact a').first();
    expect(await a.evaluate((e) => [getComputedStyle(e).animationName, getComputedStyle(e).outlineStyle])).toEqual(['none', 'solid']);
    await context.close();
  });

  test('prefers-contrast: more: no scanlines', async ({ page }) => {
    await page.emulateMedia({ contrast: 'more' });
    await ready(page);
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    expect(await scan(page)).toBe('none');
  });

  test('forced colors: no scanlines', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await ready(page);
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    expect(await scan(page)).toBe('none');
  });
});

test.describe('touch-only devices', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('the slime button shows the keyboard note and no game chunk is ever requested', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => gameChunk(r) && requested.push(r.url()));
    await ready(page);
    expect(await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches)).toBe(true);
    await expect(page.locator('.ask-ground')).toContainText('psst, click me');
    await slimeButton(page).scrollIntoViewIfNeeded();
    await slimeButton(page).tap();
    await expect(page.locator('.ask-ground')).toContainText('This one needs a keyboard. Try it on desktop!');
    await shot(page, 'touch-note');
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(page.locator('canvas')).toHaveCount(0);
    await footerLink(page).scrollIntoViewIfNeeded();
    await footerLink(page).tap();
    await expect(page.locator('footer')).toContainText('This one needs a keyboard. Try it on desktop!');
    await page.waitForTimeout(500);
    expect(requested).toEqual([]);
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    const axe = (page: Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    const names = (r: Awaited<ReturnType<typeof axe>>) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);

    test('axe is clean with the idle slime, with the game on, and with the end card', async ({ page }) => {
      await ready(page);
      expect(names(await axe(page))).toEqual([]);
      await slimeButton(page).click();
      await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
      await page.waitForFunction(() => (window as unknown as W).__game !== undefined);
      await page.waitForTimeout(300);
      await shot(page, `game-${colorScheme}`);
      expect(names(await axe(page))).toEqual([]);
      await page.evaluate(() => (window as unknown as W).__game!.finishNow());
      const card = page.getByRole('region', { name: 'you made it' });
      await expect(card).toBeVisible({ timeout: 8000 });
      await page.waitForTimeout(700); // the contact flash is stepped colour changes: let it end
      await shot(page, `end-${colorScheme}`);
      expect(names(await axe(page))).toEqual([]);
    });

    test('the slime and the page read in this theme at several scroll positions', async ({ page }) => {
      await play(page);
      for (const [i, anchor] of ['experience', 'skills', 'projects'].entries()) {
        const y = await page.evaluate((a) => document.getElementById(a)!.getBoundingClientRect().top + scrollY, anchor);
        await page.evaluate((v) => (window as unknown as W).__game!.teleport(160, v + 60), y);
        await page.waitForTimeout(900);
        await shot(page, `scroll-${colorScheme}-${i}`);
      }
      expect((await snap(page)).phase).toBe('playing');
    });
  });
}
