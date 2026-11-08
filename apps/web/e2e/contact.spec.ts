import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// The contact section's "Say hello?" reveal (fictional "Alex Example" corpus). Production build.
const EMAIL = 'alex@example.com';
const section = (page: Page) => page.locator('#contact');
const sayHello = (page: Page) => section(page).getByRole('button', { name: 'Say hello?' });
const copyButton = (page: Page) => section(page).getByRole('button', { name: /^(copy|copied)$/ });
const liveRegion = (page: Page) => section(page).getByRole('status');

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible(); // hydrated
  await sayHello(page).scrollIntoViewIfNeeded();
}

test.describe('contact: Say hello?', () => {
  test.beforeEach(({ context }) => context.grantPermissions(['clipboard-read', 'clipboard-write']));

  test('idle: only the prompt and the links; the address is not on screen', async ({ page }) => {
    await ready(page);
    await expect(sayHello(page)).toBeVisible();
    await expect(section(page).getByText(EMAIL)).toHaveCount(0);
    await expect(section(page).getByRole('link')).toHaveText(['GitHub', 'LinkedIn', 'Email']);
    await expect(section(page).getByRole('link', { name: 'Email' })).toHaveAttribute('href', `mailto:${EMAIL}`);
  });

  test('click: the address is shown and copied, focus moves to the copy control, the live region says so, then it settles to "copy"', async ({ page }) => {
    await ready(page);
    await sayHello(page).click();
    await expect(section(page).getByText(EMAIL)).toBeVisible();
    await expect(sayHello(page)).toHaveCount(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
    await expect(copyButton(page)).toBeFocused();
    await expect(copyButton(page)).toHaveText('copied');
    await expect(liveRegion(page)).toHaveText('Email address copied.');
    await expect(copyButton(page)).toHaveText('copy'); // after about 2 s
    await expect(liveRegion(page)).toHaveText('');
  });

  test('"copy" copies again', async ({ page }) => {
    await ready(page);
    await sayHello(page).click();
    await expect(copyButton(page)).toHaveText('copy');
    await page.evaluate(() => navigator.clipboard.writeText('something else'));
    await copyButton(page).click();
    await expect(copyButton(page)).toHaveText('copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
  });

  for (const key of ['Enter', 'Space']) {
    test(`keyboard: ${key} on the focused prompt reveals and copies`, async ({ page }) => {
      await ready(page);
      await sayHello(page).focus();
      await page.keyboard.press(key);
      await expect(section(page).getByText(EMAIL)).toBeVisible();
      await expect(copyButton(page)).toBeFocused();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
    });
  }

  test('a reload starts idle again', async ({ page }) => {
    await ready(page);
    await sayHello(page).click();
    await expect(section(page).getByText(EMAIL)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    await expect(sayHello(page)).toBeVisible();
  });

  for (const how of ['rejects', 'is missing'] as const) {
    test(`the clipboard ${how}: the address is shown and selected, the failure is said, "copied" never appears`, async ({ page }) => {
      await page.addInitScript((mode) => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: mode === 'rejects' ? { writeText: () => Promise.reject(new Error('denied')) } : undefined });
      }, how);
      await ready(page);
      await sayHello(page).click();
      await expect(section(page).getByText(EMAIL)).toBeVisible();
      await expect(section(page).getByText('The address is selected')).toHaveCount(2); // the note and the live region
      await expect(copyButton(page)).toHaveText('copy');
      await expect(copyButton(page)).toBeFocused();
      await expect(section(page).getByText(/copied/)).toHaveCount(0);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(EMAIL);
    });
  }

  test('the typed line is stepped and the text stays selectable; reduced motion has no animation', async ({ page }) => {
    await ready(page);
    await sayHello(page).click();
    const line = section(page).locator('.say-line');
    // a real stepped animation: a duration, a steps() timing and a stepped (not discrete) clip-path from/to
    const anim = () =>
      line.evaluate((e) => {
        const cs = getComputedStyle(e);
        return { name: cs.animationName, duration: parseFloat(cs.animationDuration), timing: cs.animationTimingFunction, count: e.getAnimations().length };
      });
    const running = await anim();
    expect(running.name).toBe('say-type');
    expect(running.duration).toBeGreaterThan(0);
    expect(running.timing).toMatch(/^steps\(\d+/);
    expect(await line.evaluate((e) => getComputedStyle(e).userSelect)).not.toBe('none');
    // halfway through, part of the line is clipped (a discrete flip would be all-or-nothing and fail here)
    const halfway = await line.evaluate((e) => {
      const a = e.getAnimations()[0]!;
      a.pause();
      a.currentTime = parseFloat(getComputedStyle(e).animationDuration) * 500;
      return getComputedStyle(e).clipPath;
    });
    const hidden = Number(/inset\(\S+ ([\d.]+)%/.exec(halfway)?.[1]);
    expect(hidden, halfway).toBeGreaterThan(0);
    expect(hidden, halfway).toBeLessThan(100);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await anim();
    expect(reduced.name).toBe('none');
    expect(reduced.count).toBe(0);
  });

  test('375px: the "copied" tag stays on one line', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await ready(page);
    await sayHello(page).click();
    const tag = copyButton(page);
    await expect(tag).toHaveText('copied');
    const lineHeight = await tag.evaluate((e) => parseFloat(getComputedStyle(e).lineHeight) || parseFloat(getComputedStyle(e).fontSize) * 1.6);
    expect((await tag.boundingBox())!.height).toBeLessThan(lineHeight * 1.6);
  });

  test('the line does not change height when the address appears', async ({ page }) => {
    await ready(page);
    const before = (await sayHello(page).boundingBox())!;
    await sayHello(page).click();
    await expect(section(page).getByText(EMAIL)).toBeVisible();
    const after = (await section(page).locator('.say-row').boundingBox())!;
    expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(8);
  });

  test('375px: no horizontal scroll, idle or revealed', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await ready(page);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await sayHello(page).click();
    await expect(section(page).getByText(EMAIL)).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`axe: the section is clean, idle and revealed (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await ready(page);
      const scan = async () => {
        const r = await new AxeBuilder({ page }).include('#contact').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
        return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
      };
      expect(await scan()).toEqual([]);
      await sayHello(page).click();
      await expect(copyButton(page)).toHaveText('copy'); // past the typing and the copied tag
      expect(await scan()).toEqual([]);
      await copyButton(page).click();
      await expect(copyButton(page)).toHaveText('copied');
      expect(await scan()).toEqual([]);
    });
  }
});
