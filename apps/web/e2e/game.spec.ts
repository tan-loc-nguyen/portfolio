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

type Snap = { x: number; y: number; onGround: boolean; phase: string; maxX: number; minX: number; floorY: number; scrollY: number; standing: boolean; total: number; collected: number };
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

  test('keyboard focus on the slime button prefetches the chunk too', async ({ page }) => {
    const requested: string[] = [];
    page.on('request', (r) => gameChunk(r) && requested.push(r.url()));
    await ready(page);
    expect(requested).toEqual([]);
    const req = page.waitForRequest(gameChunk);
    await slimeButton(page).focus();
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
    // the idle button is hidden while the canvas draws the slime: no focus ring around nothing, not tabbable, not in the a11y tree
    await expect(page.locator('.slime-btn')).toBeHidden();
    await expect(slimeButton(page)).toHaveCount(0);
    const s = await snap(page);
    expect(s.standing).toBe(true);
    await shot(page, 'start-light');
  });

  test('the slime starts exactly where the idle sprite was: same x, painted bottom within 1 px of the sprite\'s bottom, no pop, and "play again" restarts there', async ({ page }) => {
    await ready(page);
    // the idle sprite, before the game hides it (page coordinates; the sprite is bottom-aligned in its button, so the bob never moves its bottom)
    const sprite = await slimeButton(page).evaluate((b) => {
      const r = b.querySelector('svg')!.getBoundingClientRect();
      return { left: r.left + scrollX, right: r.right + scrollX, bottom: r.bottom + scrollY };
    });
    await slimeButton(page).click();
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
    await page.waitForFunction(() => (window as unknown as W).__game !== undefined);
    await page.waitForTimeout(300); // the canvas draws on the 40 ms frame cadence
    const painted = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>('canvas.game-canvas')!;
        const r = c.width / innerWidth;
        const body = (window as unknown as W).__game!.state.body;
        // only the slime's neighbourhood (a gem may be on screen too): its box plus 12 px
        const ox = Math.max(0, Math.round((body.x - scrollX - 12) * r));
        const oy = Math.max(0, Math.round((body.y - scrollY - 12) * r));
        const w = Math.min(c.width - ox, Math.round((48 + 24) * r));
        const h = Math.min(c.height - oy, Math.round((33 + 24) * r));
        const d = c.getContext('2d')!.getImageData(ox, oy, w, h).data;
        let x0 = Infinity;
        let x1 = -1;
        let y1 = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (d[(y * w + x) * 4 + 3]! === 0) continue;
            if (x + ox < x0) x0 = x + ox;
            if (x + ox > x1) x1 = x + ox;
            if (y + oy > y1) y1 = y + oy;
          }
        }
        return { left: x0 / r + scrollX, right: (x1 + 1) / r + scrollX, bottom: (y1 + 1) / r + scrollY };
      });
    const a = await painted();
    expect(Math.abs(a.bottom - sprite.bottom), `painted bottom ${a.bottom} vs sprite bottom ${sprite.bottom}`).toBeLessThanOrEqual(1);
    expect(Math.abs((a.left + a.right) / 2 - (sprite.left + sprite.right) / 2), 'same x').toBeLessThanOrEqual(2);
    const s0 = await snap(page);
    expect(s0.standing).toBe(true);
    expect(s0.y + 33).toBeCloseTo(sprite.bottom, 0);
    await page.waitForTimeout(600);
    const s1 = await snap(page);
    expect(s1.y).toBe(s0.y); // nothing pops, nothing falls
    expect(s1.x).toBe(s0.x);
    // "play again" restarts at the same place
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await card.getByRole('button', { name: 'play again' }).click();
    await expect(card).toHaveCount(0);
    await page.waitForTimeout(300);
    const s2 = await snap(page);
    expect(s2.phase).toBe('playing');
    expect(s2.x).toBe(s0.x);
    expect(s2.y).toBe(s0.y);
    const b = await painted();
    expect(Math.abs(b.bottom - sprite.bottom)).toBeLessThanOrEqual(1);

  });

  test('the how-to-play box opens in the middle with the goal and the controls, is a real labelled region, and stays until the visitor acts', async ({ page }) => {
    await play(page);
    const box = page.locator('.game-howto');
    await expect(box).toBeVisible();
    await expect(box).toHaveAccessibleName('how to play');
    await expect(box).not.toHaveAttribute('aria-hidden', /.*/);
    await expect(box).toContainText('reach the castle at the bottom of the page.');
    await expect(box).toContainText(`get to know ${OWNER} along the way.`);
    await expect(box).toContainText('collect the gems to learn something new.');
    await expect(box).toContainText('drop through a platform');
    await expect(box).toContainText('press any key to start');
    // Centred in the area a fixed element is placed in (it excludes a classic scrollbar), read in one frame with the box.
    const m = await page.evaluate(() => {
      const r = document.querySelector('.game-howto')!.getBoundingClientRect();
      const probe = document.createElement('div');
      probe.style.cssText = 'position: fixed; inset: 0; visibility: hidden; pointer-events: none';
      document.body.append(probe);
      const v = probe.getBoundingClientRect();
      probe.remove();
      return { dx: r.x + r.width / 2 - (v.x + v.width / 2), dy: r.y + r.height / 2 - (v.y + v.height / 2), box: [r.x, r.y, r.width, r.height], area: [v.width, v.height] };
    });
    expect(Math.abs(m.dx), JSON.stringify(m)).toBeLessThan(2);
    expect(Math.abs(m.dy), JSON.stringify(m)).toBeLessThan(2);
    await expect(liveRegion(page)).not.toContainText('castle'); // the box is real text now: the live region does not say it twice
    await shot(page, 'how-to-play');
    await page.waitForTimeout(7000); // the old hint went after 6 s
    await expect(box).toBeVisible();
  });

  test('any key closes the box, the key still reaches the game, and the run clock starts at that moment', async ({ page }) => {
    await play(page);
    const startedAt = () => page.evaluate(() => (window as unknown as W).__game!.state.run.startedAt);
    const before = await startedAt();
    await page.waitForTimeout(500);
    expect(await startedAt(), 'the clock waits while the box is open').toBe(before);
    const x0 = (await snap(page)).x;
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(400);
    await page.keyboard.up('ArrowRight');
    await expect(page.locator('.game-howto')).toHaveCount(0);
    expect(await startedAt()).toBeGreaterThanOrEqual(before + 400);
    expect((await snap(page)).x).toBeGreaterThan(x0);
  });

  test('a key that is not a game key closes it too, and closing it never stops the game', async ({ page }) => {
    await play(page);
    await page.keyboard.press('q');
    await expect(page.locator('.game-howto')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on'); // closing the box never stops the game
  });

  test('a lone modifier key or a shortcut does not close the box', async ({ page }) => {
    await play(page);
    await page.keyboard.press('Shift');
    await page.keyboard.press('Control+l');
    await page.keyboard.press('Alt+x');
    await expect(page.locator('.game-howto')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.locator('.game-howto')).toHaveCount(0);
  });

  test('Esc is not a start key: with the box open it exits the game, as it always does', async ({ page }) => {
    await play(page);
    await expect(page.locator('.game-howto')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(page.locator('.game-howto')).toHaveCount(0);
    await expect(liveRegion(page)).toHaveText('Game mode off');
  });

  test('its x closes it and starts the clock; the game never takes focus', async ({ page }) => {
    await play(page);
    const startedAt = () => page.evaluate(() => (window as unknown as W).__game!.state.run.startedAt);
    const before = await startedAt();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Close how to play' }).click();
    await expect(page.locator('.game-howto')).toHaveCount(0);
    expect(await startedAt()).toBeGreaterThanOrEqual(before + 300);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
    await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
  });

  test('a "?" button under the navbar brings the box back, stays put while the page scrolls, and a reopened box never restarts the clock', async ({ page }) => {
    await play(page);
    await expect(page.getByRole('button', { name: 'How to play', exact: true }), 'no "?" while the box is open').toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    const help = page.getByRole('button', { name: 'How to play', exact: true });
    await expect(help).toBeVisible();
    const header = (await page.locator('header').first().boundingBox())!;
    const at = (await help.boundingBox())!;
    expect(at.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(at.y - (header.y + header.height)).toBeLessThan(24);
    await page.evaluate(() => window.scrollTo(0, 900));
    await page.waitForTimeout(200);
    const after = (await help.boundingBox())!;
    expect(after.x).toBe(at.x);
    expect(after.y).toBe(at.y);
    const clock = await page.evaluate(() => (window as unknown as W).__game!.state.run.startedAt);
    await help.click();
    await expect(page.locator('.game-howto')).toBeVisible();
    await expect(page.locator('.game-howto')).toContainText('press any key to continue'); // the run is already going
    await expect(help).toHaveCount(0);
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.game-howto')).toHaveCount(0);
    await expect(help).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as W).__game!.state.run.startedAt)).toBe(clock);
  });

  test('a start that cannot work (no footer to stand the castle on) degrades quietly and says so in the live region', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => document.querySelector('footer')!.remove());
    await slimeButton(page).click();
    await expect(liveRegion(page)).toHaveText('The game is not available on this page.');
    await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
    await expect(page.locator('canvas')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as W).__game)).toBeUndefined();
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
    // a font that finishes loading after `fonts.ready` moves the ink: it re-measures too
    await page.waitForTimeout(500); // the resize's own re-measures settle first
    const settled = await count();
    await page.evaluate(() => document.fonts.dispatchEvent(new Event('loadingdone')));
    await expect.poll(count).toBeGreaterThan(settled);
  });

  /** Counts requestAnimationFrame calls from now on. */
  const countFrames = async (page: Page) => {
    await page.evaluate(() => {
      const w = window as unknown as { __n: number };
      w.__n = 0;
      const orig = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        w.__n++;
        return orig(cb);
      };
    });
    return () => page.evaluate(() => (window as unknown as { __n: number }).__n);
  };

  test('the frame loop stops when the tab is hidden and runs again when it is shown', async ({ page }) => {
    await play(page);
    const frames = await countFrames(page);
    await page.waitForTimeout(300);
    expect(await frames()).toBeGreaterThan(5); // running
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(100);
    const n = await frames();
    await page.waitForTimeout(500);
    expect(await frames()).toBe(n); // no loop while hidden
    await page.evaluate(() => {
      delete (document as { hidden?: boolean }).hidden; // back to the real getter
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(frames).toBeGreaterThan(n);
  });

  test('nothing runs after Esc', async ({ page }) => {
    await play(page);
    const frames = await countFrames(page);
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

  test('with focus on the chat\'s Conversation region, ArrowDown and Space scroll the transcript and the slime does not move', async ({ page }) => {
    await play(page);
    await navAsk(page).click();
    const log = page.getByRole('region', { name: 'Conversation' });
    await expect(log).toBeVisible();
    // make the transcript scrollable (the empty chat has nothing to scroll)
    await log.evaluate((el) => el.insertAdjacentHTML('beforeend', '<div data-test-filler style="height:3000px"></div>'));
    await log.focus();
    await expect(log).toBeFocused();
    const a = await snap(page);
    const top0 = await log.evaluate((el) => el.scrollTop);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBeGreaterThan(top0);
    await page.waitForTimeout(400);
    const b = await snap(page);
    expect(b.x).toBe(a.x);
    expect(b.y).toBe(a.y);
    expect(b.standing).toBe(true);
    // the game is still on, and Esc is still its key from here (the layered Esc closes the panel first)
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
    await page.getByRole('complementary', { name: `Chat with ${OWNER}'s assistant` }).getByRole('button', { name: 'Close', exact: false }).first().click();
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

test.describe('every visible element is a platform (D33), on the real page', () => {
  type P = { x: number; y: number; w: number; h: number; label: string; kind: string; tag: string };
  const platforms = (page: Page): Promise<P[]> => page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as W).__game!.state.world.platforms)));
  const ink = (page: Page, label: string) =>
    page.evaluate((text) => {
      const own = (el: Element) =>
        [...el.childNodes]
          .filter((n) => n.nodeType === 3 && /\S/.test(n.nodeValue ?? ''))
          .map((n) => n.nodeValue ?? '')
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
      const el = [...document.querySelectorAll('main *')].find((e) => own(e) === text);
      if (!el) return null;
      const range = document.createRange();
      range.selectNodeContents(el);
      // only the element's own text nodes: the union of their boxes
      let left = Infinity;
      let right = -Infinity;
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !/\S/.test(n.nodeValue ?? '')) continue;
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
          left = Math.min(left, r.left);
          right = Math.max(right, r.right);
        }
      }
      const box = el.getBoundingClientRect();
      return { textWidth: right - left, boxWidth: box.width, boxTop: box.top + scrollY, boxHeight: box.height };
    }, label);

  test('the platform list has the expected elements, at their INK width (not their container\'s), with the divider lines', async ({ page }) => {
    await play(page);
    const list = await platforms(page);
    const by = (label: string) => list.find((p) => p.label === label);
    const texts = ['experience', 'Acme', 'Senior Software Engineer', 'Jan 2023 – present', 'Mar 2019 – Dec 2022', 'Globex', 'projects', 'skills', 'contact'];
    for (const label of texts) {
      const p = by(label);
      expect(p, `platform "${label}" is missing; have ${list.map((x) => x.label).join(' | ')}`).toBeDefined();
      const measured = (await ink(page, label))!;
      expect(measured, `no element with the text "${label}"`).not.toBeNull();
      expect(Math.abs(p!.w - measured.textWidth), `"${label}": platform ${p!.w}, text ${measured.textWidth}`).toBeLessThanOrEqual(4);
      // the top is the visual top of the letters: inside the element's own box, in its upper part
      expect(p!.y, label).toBeGreaterThanOrEqual(measured.boxTop - 1);
      expect(p!.y, label).toBeLessThanOrEqual(measured.boxTop + measured.boxHeight * 0.5); // the glyph-top correction never exceeds half a line
    }
    // "Acme" sits in a wide container: the platform is only as wide as the word
    const acme = (await ink(page, 'Acme'))!;
    expect(acme.boxWidth).toBeGreaterThan(by('Acme')!.w + 100);
    // the dividers: one per section (ask, projects, skills, contact; the ask panel's line is also experience's), each as wide as its section
    const dividers = list.filter((p) => p.label === 'divider');
    expect(dividers.length).toBeGreaterThanOrEqual(4);
    // links, buttons and chips are platforms too
    expect(list.some((p) => p.tag === 'a' && p.label === 'GitHub')).toBe(true);
    expect(list.some((p) => p.tag === 'button' && p.label.startsWith('What did'))).toBe(true);
    expect(list.some((p) => p.tag === 'li' && p.label === 'TypeScript' && p.kind === 'box')).toBe(true);
    // the Contact "Say hi?" button is a platform at its own box
    const hello = list.find((p) => p.tag === 'button' && p.label.includes('Say hi?'))!;
    expect(hello, 'the Contact "Say hi?" button').toBeDefined();
    const helloBox = await page.locator('#contact button', { hasText: 'Say hi?' }).evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height };
    });
    expect(Math.abs(hello.y - helloBox.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(hello.w - helloBox.w)).toBeLessThanOrEqual(2);
    expect(list.some((p) => p.tag === 'a' && p.label === 'Email')).toBe(true);
    // header, nav, the footer, the chat panel and the game's own UI are not
    expect(list.filter((p) => /^(Switch to|Ask .*assistant|©|Skip to content)/.test(p.label))).toEqual([]);
    const footerTop = await page.evaluate(() => document.querySelector('footer')!.getBoundingClientRect().top + scrollY);
    expect(list.every((p) => p.y < footerTop)).toBe(true);
  });

  test('the start (the ground line under the sprite) does not move with the idle sprite\'s bob: identical at both phases; the button itself is not a platform', async ({ page }) => {
    await play(page); // (motion is NOT reduced here: the bob runs)
    const phases = await page.evaluate(async () => {
      const g = (window as unknown as W).__game!;
      const svg = document.querySelector('.slime-btn svg')!;
      const bob = svg.getAnimations().find((a) => (a as CSSAnimation).animationName === 'slime-bob')!;
      const out: { t: number; scaleY: number; start: { x: number; y: number; w: number; h: number } | null; body: { x: number; y: number }; button: boolean }[] = [];
      bob.pause();
      for (const t of [100, 700]) {
        bob.currentTime = t; // steps(1): unsquashed for the first half of the second, squashed (scaleY 0.909) for the second
        g.remeasure();
        const m = new DOMMatrixReadOnly(getComputedStyle(svg).transform);
        const button = g.state.world.platforms.some((x) => x.label.startsWith('Start the slime game'));
        out.push({ t, scaleY: m.d, start: g.state.world.startPlatform, body: { x: g.state.world.start.x, y: g.state.world.start.y }, button });
      }
      return out;
    });
    expect(phases[0]!.scaleY).toBeCloseTo(1, 3);
    expect(phases[1]!.scaleY, 'the sprite really is squashed in the second phase').toBeLessThan(0.95);
    // identical up to layout-unit rounding of the squashed rect (about 1e-5 px), never the 3 px of the squash itself
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(phases[1]!.start![k], `start.${k}`).toBeCloseTo(phases[0]!.start![k], 2);
    for (const k of ['x', 'y'] as const) expect(phases[1]!.body[k], `start body ${k}`).toBeCloseTo(phases[0]!.body[k], 2);
    expect(phases.map((p) => p.button)).toEqual([false, false]); // the button is the slime, not a platform
    expect(phases[0]!.start!.y).toBeCloseTo(phases[0]!.body.y + 33, 1); // the slime's feet are on that ground line
  });

  test('NOTHING is drawn for platforms: the only painted pixels are the slime\'s and the gems\' (no ledge, no dashed line, no stone)', async ({ page }) => {
    await play(page);
    await page.waitForTimeout(400); // the canvas draws on the 40 ms frame cadence
    const stray = await page.evaluate(() => {
      const g = (window as unknown as W).__game!;
      const c = document.querySelector<HTMLCanvasElement>('canvas.game-canvas')!;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const r = c.width / innerWidth;
      const b = g.state.body;
      // allowed: the slime's box and the gems (a gem bobs by 3 px), plus 8 px
      const boxes = [{ x: b.x, y: b.y - scrollY, w: 48, h: 33 }, ...g.state.world.collectibles.map((k) => ({ x: k.x, y: k.y - scrollY - 3, w: k.w, h: k.h + 3 }))];
      let n = 0;
      let stray = 0;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          if (d[(y * c.width + x) * 4 + 3]! === 0) continue;
          n++;
          const px = x / r;
          const py = y / r;
          if (!boxes.some((k) => px >= k.x - 8 && px <= k.x + k.w + 8 && py >= k.y - 8 && py <= k.y + k.h + 8)) stray++;
        }
      }
      return { n, stray, stones: g.state.world.stones.length, stoneLabels: g.state.world.platforms.filter((p) => p.label === 'stone').length };
    });
    expect(stray.n).toBeGreaterThan(100); // the slime is there
    expect(stray.stray).toBe(0);
    expect(stray.stones).toBe(0); // the safety net (autoStones) is off by default
    expect(stray.stoneLabels).toBe(0);
    await shot(page, 'd33-start');
  });

  test('walking off the edge of the short heading "Acme" falls onto "Senior Software Engineer" below it', async ({ page }) => {
    await play(page);
    const list = await platforms(page);
    const acme = list.find((p) => p.label === 'Acme')!;
    const senior = list.find((p) => p.label === 'Senior Software Engineer')!;
    await page.evaluate((a) => (window as unknown as W).__game!.teleport(a.x, a.y - 33 - 2), acme);
    await expect.poll(async () => { const s = await snap(page); return s.onGround && Math.abs(s.y + 33 - acme.y) < 1.5; }).toBe(true);
    await page.waitForTimeout(500);
    await shot(page, 'd33-on-acme');
    // walk right until the slime is past the end of the word, then let go: it must fall onto the line below (not stay on the word, not pass it)
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction((edge) => (window as unknown as W).__game!.state.body.x > edge, acme.x + acme.w - 4, { polling: 'raf' });
    await page.keyboard.up('ArrowRight');
    await expect.poll(async () => { const s = await snap(page); return s.onGround && Math.abs(s.y + 33 - senior.y) < 1.5; }, { timeout: 8000 }).toBe(true);
    await page.waitForTimeout(500);
    await shot(page, 'd33-on-senior');
  });

  test('dropping from the left-column date "Jan 2023 – present" lands on the location under it, and from there on "Mar 2019 – Dec 2022"', async ({ page }) => {
    await play(page);
    const list = await platforms(page);
    const jan = list.find((p) => p.label === 'Jan 2023 – present')!;
    const mar = list.find((p) => p.label === 'Mar 2019 – Dec 2022')!;
    const where = list.filter((p) => p.label === 'Sydney, Australia').sort((a, b) => a.y - b.y)[0]!;
    await page.evaluate((a) => (window as unknown as W).__game!.teleport(a.x, a.y - 33 - 2), jan);
    await expect.poll(async () => { const s = await snap(page); return s.onGround && Math.abs(s.y + 33 - jan.y) < 1.5; }).toBe(true);
    for (const target of [where, mar]) {
      const from = (await snap(page)).y;
      await page.keyboard.down('ArrowDown');
      // hold until the slime has left its platform, then release
      await expect.poll(async () => { const s = await snap(page); return !s.onGround || s.y > from + 1; }, { timeout: 8000 }).toBe(true);
      await page.keyboard.up('ArrowDown');
      await expect.poll(async () => { const s = await snap(page); return s.onGround && Math.abs(s.y + 33 - target.y) < 1.5; }, { timeout: 8000 }).toBe(true);
    }
  });

  test('the rule is generic: removing the divider element removes its platform, adding content or a marked element adds one, opt-outs work', async ({ page }) => {
    await play(page);
    const count = async (label: string) => (await platforms(page)).filter((p) => p.label === label).length;
    const remeasure = () => page.evaluate(() => (window as unknown as W).__game!.remeasure());
    const dividers = await count('divider');
    // 1. no game code involved: just take the GroundLine out of the projects section
    await page.evaluate(() => document.querySelector('#projects > .ground-line')!.remove());
    await remeasure();
    expect(await count('divider')).toBe(dividers - 1);
    // 2. and put an equivalent element back
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.className = 'ground-line';
      d.setAttribute('aria-hidden', 'true');
      d.setAttribute('data-platform', 'divider');
      document.getElementById('projects')!.prepend(d);
    });
    await remeasure();
    expect(await count('divider')).toBe(dividers);
    // 3. new content is a platform with no marker at all
    await page.evaluate(() => {
      const p = document.createElement('p');
      p.id = 'brand-new';
      p.textContent = 'brand new paragraph';
      document.getElementById('experience')!.append(p);
    });
    await remeasure();
    expect(await count('brand new paragraph')).toBe(1);
    // 4. the opt-out marker removes it again; aria-hidden decoration is not a platform unless marked
    await page.evaluate(() => document.getElementById('brand-new')!.setAttribute('data-no-platform', ''));
    await remeasure();
    expect(await count('brand new paragraph')).toBe(0);
    await page.evaluate(() => {
      const mk = (id: string, text: string, platform: boolean) => {
        const p = document.createElement('p');
        p.id = id;
        p.textContent = text;
        p.setAttribute('aria-hidden', 'true');
        if (platform) p.setAttribute('data-platform', '');
        document.getElementById('experience')!.append(p);
      };
      mk('decor', 'decoration', false);
      mk('marked', 'marked decoration', true);
    });
    await remeasure();
    expect(await count('decoration')).toBe(0);
    expect(await count('marked decoration')).toBe(1);
  });

  test('with the chat panel open, nothing under the panel and nothing from the panel is a platform', async ({ page }) => {
    await play(page);
    await navAsk(page).click();
    await expect(page.getByRole('complementary', { name: `Chat with ${OWNER}'s assistant` })).toBeVisible();
    await page.waitForFunction(() => getComputedStyle(document.body).paddingRight === '416px');
    await page.waitForTimeout(500); // the push has settled and the world was measured again
    const list = await platforms(page);
    const maxX = (await snap(page)).maxX;
    expect(list.length).toBeGreaterThan(30);
    expect(list.every((p) => p.x + p.w <= maxX + 2), 'a platform reaches into the panel').toBe(true);
    expect(list.filter((p) => /Your question|^Close|^Send/.test(p.label))).toEqual([]);
  });
});

test.describe('collectibles (D33, round B): one per content section, placed at runtime', () => {
  type Gem = { id: string; x: number; y: number; w: number; h: number };
  const gems = (page: Page) => page.evaluate(() => (window as unknown as W).__game!.state.world.collectibles as Gem[]);
  const facts = (page: Page) => page.evaluate(() => (window as unknown as W).__game!.state.run.facts);
  /** Puts the slime on a gem (it falls from there; the first physics step overlaps it) and waits for it to count. */
  const grab = async (page: Page, id: string) => {
    const c = (await gems(page)).find((g) => g.id === id)!;
    await page.evaluate((k) => (window as unknown as W).__game!.teleport(k.x - 12, k.y - 5), c);
    await expect.poll(async () => (await snap(page)).collected, { timeout: 4000 }).toBeGreaterThan(0);
  };

  test('the fixture page has one collectible per section, anchored to it (`${id}:0`), above a platform inside the column; N = 4', async ({ page }) => {
    await play(page);
    const list = await gems(page);
    expect(list.map((g) => g.id)).toEqual(['experience:0', 'projects:0', 'skills:0', 'contact:0']);
    expect((await snap(page)).total).toBe(4);
    for (const g of list) {
      const section = await page.evaluate((id) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        return { top: r.top + scrollY, bottom: r.bottom + scrollY };
      }, g.id.split(':')[0]!);
      expect(g.y, `${g.id} is above its section's platform near the top`).toBeGreaterThan(section.top - 160);
      expect(g.y, `${g.id}`).toBeLessThan(section.top + 120);
      const platform = await page.evaluate((k) => {
        const w = (window as unknown as W).__game!.state.world;
        return w.platforms.find((p) => k.x >= p.x - 1e-6 && k.x + k.w <= p.x + p.w + 1e-6 && p.y - (k.y + k.h) > 100 && p.y - (k.y + k.h) <= 121) ?? null;
      }, g);
      expect(platform, `${g.id} floats about one jump above a platform, inside its ink extent`).not.toBeNull();
    }
  });

  test('a gem is drawn where the world says it is, and disappears once collected', async ({ page }) => {
    await play(page);
    const c = (await gems(page))[0]!;
    // stand next to it (not on it): the camera follows the slime and the gem is on screen
    await page.evaluate((k) => (window as unknown as W).__game!.teleport(k.x + 120, k.y + 100), c);
    // the camera follows the slime in steps: wait until the gem is really inside the viewport (under load that takes a while)
    const onScreen = () => page.evaluate((k) => k.y - scrollY > 60 && k.y + k.h - scrollY < innerHeight - 10, c);
    await expect.poll(onScreen, { timeout: 20_000 }).toBe(true);
    const painted = () =>
      page.evaluate((k) => {
        const cv = document.querySelector<HTMLCanvasElement>('canvas.game-canvas')!;
        const r = cv.width / innerWidth;
        const d = cv.getContext('2d')!.getImageData(Math.round(k.x * r), Math.round((k.y - scrollY - 4) * r), Math.round(k.w * r), Math.round((k.h + 8) * r)).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++;
        return n;
      }, c);
    await expect.poll(painted, { timeout: 15_000 }).toBeGreaterThan(20);
    await shot(page, 'gem-visible');
    await grab(page, c.id);
    // the slime that collected it still overlaps the gem's rect for a moment: move it away before counting painted pixels there
    await page.evaluate((k) => (window as unknown as W).__game!.teleport(k.x + 200, k.y + 100), c);
    // 0 counts only while the gem's spot is on screen: off-screen it would read 0 too
    await expect.poll(async () => ((await onScreen()) ? await painted() : -1), { timeout: 15_000 }).toBe(0);
  });

  test('collecting one shows its fun fact once (toast + live region); standing in it again changes nothing', async ({ page }) => {
    await play(page);
    const fact = (await facts(page))['skills:0']!;
    await grab(page, 'skills:0');
    const toast = page.locator('.game-toast');
    await expect(toast).toHaveText(fact);
    await expect(liveRegion(page)).toContainText(fact);
    await shot(page, 'toast-' + (await page.evaluate(() => document.documentElement.dataset['theme'] ?? 'light')));
    const c = (await gems(page)).find((g) => g.id === 'skills:0')!;
    await page.evaluate((k) => (window as unknown as W).__game!.teleport(k.x - 12, k.y - 5), c);
    await page.waitForTimeout(300);
    expect((await snap(page)).collected).toBe(1);
    await expect(toast).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as W).__game!.state.run.collected)).toEqual(['skills:0']);
  });

  test('the end card shows x/N matching the placed collectibles, lists the found facts; play again restarts with N collectibles again and no stone', async ({ page }) => {
    await play(page);
    const dealt = await facts(page);
    await grab(page, 'experience:0');
    await grab(page, 'contact:0');
    await expect.poll(async () => (await snap(page)).collected).toBe(2);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card).toContainText('facts found');
    await expect(card.locator('dd').nth(0)).toHaveText('2/4');
    await expect(card.getByRole('listitem')).toHaveText([dealt['experience:0']!, dealt['contact:0']!]);
    await expect(liveRegion(page)).toContainText('You found 2 of 4 facts in');
    await shot(page, 'end-card-facts-' + (await page.evaluate(() => document.documentElement.dataset['theme'] ?? 'light')));
    await card.getByRole('button', { name: 'play again' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(async () => (await snap(page)).phase).toBe('playing');
    expect((await snap(page)).collected).toBe(0);
    expect((await gems(page)).map((g) => g.id)).toEqual(['experience:0', 'projects:0', 'skills:0', 'contact:0']);
    expect((await snap(page)).total).toBe(4);
    expect(await page.evaluate(() => (window as unknown as W).__game!.state.world.stones.length)).toBe(0);
  });

  test('a page without content sections has N = 0: no gems, the end card has no facts line and says only the time', async ({ page }) => {
    await play(page);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card).toContainText('facts found'); // N = 4 on this page, nothing found: 0/4
    await page.evaluate(() => {
      for (const id of ['experience', 'projects', 'skills', 'contact']) document.getElementById(id)!.id = `gone-${id}`;
    });
    await card.getByRole('button', { name: 'play again' }).click(); // a restart measures the page again
    await expect.poll(async () => (await snap(page)).phase).toBe('playing');
    expect(await gems(page)).toEqual([]);
    expect((await snap(page)).total).toBe(0);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card).not.toContainText('facts found');
    await expect(card.getByRole('listitem')).toHaveCount(0);
    await expect(liveRegion(page)).toContainText('Cleared. Your time was');
  });
});

test.describe('the end of the run (test hook)', () => {
  test('finishing: input locks, the end card shows facts (0/4), time and best, focus lands on "play again", the contact links flash', async ({ page }) => {
    await play(page);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    await expect.poll(async () => (await snap(page)).phase).toMatch(/entering|fireworks|cleared/);
    await shot(page, 'castle-enter');
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await expect(card.locator('dd').nth(0)).toHaveText('0/4');
    await expect(card.locator('dd').nth(1)).toHaveText(/^\d+\.\d s$/);
    await expect(card.locator('dd').nth(2)).toContainText(/\d+\.\d s/);
    await expect(card.getByRole('listitem')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'play again' })).toBeFocused();
    await expect(liveRegion(page)).toContainText('Cleared. You found 0 of 4 facts in');
    await expect(page.locator('#contact')).toHaveAttribute('data-game-flash', '');
    expect(await page.locator('#contact a').first().evaluate((a) => getComputedStyle(a).animationName)).toBe('game-flash');
    await shot(page, 'end-card');
    // play again: a fresh run, the card is gone, nothing focused, the flash is off
    await card.getByRole('button', { name: 'play again' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(async () => (await snap(page)).phase).toBe('playing');
    expect((await snap(page)).collected).toBe(0);
    await expect(page.locator('[data-game-flash]')).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  test('after the end, a re-measure (the chat panel opens, a resize) does not pull the scrolled page back to the castle', async ({ page }) => {
    await play(page);
    await page.evaluate(() => (window as unknown as W).__game!.finishNow());
    const card = page.getByRole('region', { name: 'you made it' });
    await expect(card).toBeVisible({ timeout: 8000 });
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.evaluate(() => (window as unknown as W).__game!.remeasure());
    await navAsk(page).click();
    await expect(page.getByRole('complementary', { name: `Chat with ${OWNER}'s assistant` })).toBeVisible();
    await page.waitForTimeout(800); // the panel's page push settles and re-measures again
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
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
      // the contact flash is three stepped colour changes (3 x 480 ms): let it end, so axe never samples a half-way colour
      await page.waitForFunction(() => document.getAnimations().every((an) => an.playState === 'finished' || an.effect?.getTiming().iterations === Infinity));
      await shot(page, `end-${colorScheme}`);
      expect(names(await axe(page))).toEqual([]);
    });

    test('a gem, its toast and the end card with found facts read in this theme and pass axe', async ({ page }) => {
      await play(page);
      const gem = await page.evaluate(() => (window as unknown as W).__game!.state.world.collectibles.find((g) => g.id === 'experience:0')!);
      await page.evaluate((k) => (window as unknown as W).__game!.teleport(k.x + 90, k.y + 60), gem);
      await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      await page.waitForTimeout(300);
      await shot(page, `gem-${colorScheme}`);
      await page.evaluate((k) => (window as unknown as W).__game!.teleport(k.x - 12, k.y - 5), gem);
      await expect(page.locator('.game-toast')).toBeVisible();
      await page.waitForTimeout(250);
      await shot(page, `toast-${colorScheme}`);
      await page.evaluate(() => (window as unknown as W).__game!.finishNow());
      const card = page.getByRole('region', { name: 'you made it' });
      await expect(card).toBeVisible({ timeout: 8000 });
      await expect(card.locator('dd').nth(0)).toHaveText('1/4');
      await page.waitForFunction(() => document.getAnimations().every((an) => an.playState === 'finished' || an.effect?.getTiming().iterations === Infinity));
      await shot(page, `end-facts-${colorScheme}`);
      expect(names(await axe(page))).toEqual([]);
    });

    test('the slime and the page read in this theme at several scroll positions', async ({ page }) => {
      await play(page);
      for (const [i, anchor] of ['experience', 'projects', 'skills'].entries()) {
        const y = await page.evaluate((a) => document.getElementById(a)!.getBoundingClientRect().top + scrollY, anchor);
        await page.evaluate((v) => (window as unknown as W).__game!.teleport(160, v + 60), y);
        await page.waitForTimeout(900);
        await shot(page, `scroll-${colorScheme}-${i}`);
      }
      expect((await snap(page)).phase).toBe('playing');
    });
  });
}
