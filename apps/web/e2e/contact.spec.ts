import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { CLASSIC_SCROLLBARS } from './ci-gap';

// The contact section's "Say hi?" morph button (fictional "Alex Example" corpus). Production build.
const EMAIL = 'alex@example.com';
const RETURN = { timeout: 12_000 }; // the 3.5 s hold plus the stepped return, on a slow machine
const section = (page: Page) => page.locator('#contact');
const sayHello = (page: Page) => section(page).getByRole('button', { name: 'Say hi?' });
const openButton = (page: Page) => section(page).getByRole('button', { name: EMAIL });
const bubble = (page: Page) => section(page).locator('.say-bubble');
const heading = (page: Page) => section(page).locator('h2');
const sentence = (page: Page) => section(page).getByText('Email is the quickest way');
const liveRegion = (page: Page) => section(page).getByRole('status');
const widthOf = async (button: ReturnType<typeof sayHello>) => (await button.boundingBox())!.width;

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible(); // hydrated
  await sayHello(page).scrollIntoViewIfNeeded();
}

test.describe('contact: Say hi?', () => {
  test.beforeEach(({ context }) => context.grantPermissions(['clipboard-read', 'clipboard-write']));

  test('idle: one primary button with the mail icon, no address on screen, then the links', async ({ page }) => {
    await ready(page);
    await expect(sayHello(page)).toBeVisible();
    await expect(sayHello(page)).toHaveClass(/px-btn-primary/);
    await expect(sayHello(page).locator('svg use')).toHaveAttribute('href', '/icons.svg#mail');
    await expect(section(page).locator('.cursor')).toHaveCount(0);
    await expect(section(page).getByText(EMAIL)).toHaveCount(0);
    await expect(bubble(page)).toHaveCount(0);
    await expect(section(page).getByRole('link')).toHaveText(['GitHub', 'LinkedIn', 'Email']);
    await expect(section(page).getByRole('link', { name: 'Email' })).toHaveAttribute('href', `mailto:${EMAIL}`);
  });

  test('click: copies, the same button shows the address, the bubble says copied and stays; after the hold everything steps back, focus never leaves the button', async ({ page }) => {
    await ready(page);
    const idleWidth = await widthOf(sayHello(page));
    await sayHello(page).click();
    await expect(openButton(page)).toBeVisible();
    await expect(openButton(page)).toHaveClass(/px-btn-default/);
    await expect(openButton(page).locator('svg use')).toHaveAttribute('href', '/icons.svg#mail'); // the icon stays
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
    await expect(openButton(page)).toBeFocused();
    await expect(bubble(page)).toHaveText('copied');
    await expect(bubble(page)).toHaveAttribute('aria-hidden', 'true');
    await expect(liveRegion(page)).toHaveText('Email address copied.');
    // the box never shrinks below the idle width while it types
    expect(await widthOf(openButton(page))).toBeGreaterThanOrEqual(idleWidth - 0.5);

    await expect(bubble(page)).toHaveCount(0, RETURN);
    await expect(sayHello(page)).toBeVisible(RETURN);
    await expect(sayHello(page)).toHaveClass(/px-btn-primary/);
    await expect(sayHello(page)).toBeFocused();
    await expect(liveRegion(page)).toHaveText('');
    await expect.poll(() => sayHello(page).evaluate((e) => e.style.minWidth)).toBe(''); // the held width is released once the label has typed back
    expect(Math.abs((await widthOf(sayHello(page))) - idleWidth)).toBeLessThanOrEqual(0.5);
  });

  test('a second click while open copies again, shows the bubble again and restarts the 3.5 s hold', async ({ page }) => {
    await page.clock.install();
    await ready(page);
    await sayHello(page).click();
    await expect(bubble(page)).toHaveText('copied');
    await page.clock.fastForward(3000);
    await page.evaluate(() => navigator.clipboard.writeText('something else'));
    await openButton(page).click();
    await expect(bubble(page)).toHaveText('copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
    await page.clock.fastForward(3000); // 6 s after the first click, 3 s after the second: still open
    await expect(openButton(page)).toBeVisible();
    await expect(bubble(page)).toHaveText('copied');
    await page.clock.fastForward(600);
    await expect(sayHello(page)).toBeVisible(RETURN);
    await expect(bubble(page)).toHaveCount(0);
  });

  test('a click during the return is ignored and leaves a clean state', async ({ page }) => {
    await page.clock.install();
    await ready(page);
    await sayHello(page).click();
    await expect(bubble(page)).toHaveText('copied');
    await page.clock.fastForward(3600);
    await expect(bubble(page)).toHaveAttribute('data-state', 'out');
    await openButton(page).click({ force: true });
    await expect(sayHello(page)).toBeVisible(RETURN);
    await expect(bubble(page)).toHaveCount(0);
    await expect(sayHello(page)).toHaveClass(/px-btn-primary/);
  });

  for (const key of ['Enter', 'Space']) {
    test(`keyboard: ${key} on the focused button copies and opens it`, async ({ page }) => {
      await ready(page);
      await sayHello(page).focus();
      await page.keyboard.press(key);
      await expect(openButton(page)).toBeFocused();
      await expect(bubble(page)).toHaveText('copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EMAIL);
    });
  }

  test('a reload starts idle again', async ({ page }) => {
    await ready(page);
    await sayHello(page).click();
    await expect(openButton(page)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    await expect(sayHello(page)).toBeVisible();
  });

  for (const how of ['rejects', 'is missing'] as const) {
    test(`the clipboard ${how}: the address is shown and selected, the failure is said, no bubble, it stays open`, async ({ page }) => {
      await page.addInitScript((mode) => {
        const w = window as unknown as { __clipOk?: boolean };
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: mode === 'rejects' ? { writeText: () => (w.__clipOk ? Promise.resolve() : Promise.reject(new Error('denied'))) } : undefined,
        });
      }, how);
      await page.clock.install();
      await ready(page);
      await sayHello(page).click();
      await expect(openButton(page)).toBeVisible();
      await expect(section(page).getByText('The address is selected')).toHaveCount(2); // the note and the live region
      await expect(openButton(page)).toBeFocused();
      await expect(bubble(page)).toHaveCount(0);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(EMAIL);
      await page.clock.fastForward(10_000);
      await expect(openButton(page)).toBeVisible(); // never returns on its own
      await expect(section(page).getByText('The address is selected')).toHaveCount(2);
      if (how === 'rejects') {
        await page.evaluate(() => ((window as unknown as { __clipOk?: boolean }).__clipOk = true));
        await openButton(page).click();
        await expect(bubble(page)).toHaveText('copied'); // the next click retries
        await expect(section(page).getByText('The address is selected')).toHaveCount(0);
      }
    });
  }

  test('the address types in as a stepped animation; reduced motion has none and still returns', async ({ page }) => {
    await ready(page);
    await sayHello(page).click();
    const label = openButton(page).locator('.say-label');
    const anim = () =>
      label.evaluate((e) => {
        const cs = getComputedStyle(e);
        return { name: cs.animationName, duration: parseFloat(cs.animationDuration), timing: cs.animationTimingFunction };
      });
    const running = await anim();
    expect(running.name).toBe('say-type');
    expect(running.duration).toBeGreaterThan(0);
    expect(running.timing).toBe(`steps(${EMAIL.length})`);
    expect(await label.evaluate((e) => getComputedStyle(e).userSelect)).not.toBe('none');
    await expect(sayHello(page)).toBeVisible(RETURN);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await sayHello(page).click();
    await expect(openButton(page)).toBeVisible();
    expect((await anim()).duration).toBe(0);
    await expect(sayHello(page)).toBeVisible(RETURN);
  });

  for (const [width, height] of [[1280, 800], [375, 800]] as const) {
    test(`${width}px: the bubble body extends right of the tail, the tail tip touches the button's top-right corner, nothing moves`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await ready(page);
      const links = section(page).getByRole('list');
      const before = { h: (await heading(page).boundingBox())!, p: (await sentence(page).boundingBox())!, l: (await links.boundingBox())!, b: (await sayHello(page).boundingBox())! };
      await sayHello(page).click();
      await expect(bubble(page)).toHaveText('copied');
      await expect(bubble(page)).toHaveAttribute('data-side', 'right');
      await expect.poll(() => openButton(page).locator('.say-label').evaluate((e) => e.getAnimations().length)).toBe(0); // typed out
      const b = (await bubble(page).boundingBox())!;
      const tail = (await bubble(page).locator('.say-tail').boundingBox())!;
      const box = (await openButton(page).boundingBox())!;
      const after = { h: (await heading(page).boundingBox())!, p: (await sentence(page).boundingBox())!, l: (await links.boundingBox())! };
      expect(after).toEqual({ h: before.h, p: before.p, l: before.l });
      expect(box.y).toBe(before.b.y);
      expect(b.x).toBeGreaterThanOrEqual(box.x + box.width - 16); // the body starts at the corner and goes right
      expect(b.x + b.width).toBeGreaterThan(box.x + box.width);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      expect(Math.abs(tail.y + tail.height - box.y)).toBeLessThanOrEqual(1); // the tip rests on the top border
      expect(tail.x).toBeGreaterThanOrEqual(box.x + box.width - 8); // one pixel step in from the corner notch
      expect(tail.x + 4).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(b.y).toBeGreaterThan(before.h.y + before.h.height + 2); // clear of the heading above, the sentence is under the button
      expect(await bubble(page).evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');
    });
  }

  for (const [width, height] of [[1280, 800], [375, 800]] as const) {
    test(`${width}px: the button, the sentence under it, then the links; the gap above the button equals the gap above the links`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await ready(page);
      const order = await section(page).evaluate((root) => {
        const pos = (sel: string) => root.querySelector(sel)!;
        const [btn, sentence, list] = [pos('.say-btn'), [...root.querySelectorAll('p')].find((p) => p.textContent?.startsWith('Email is'))!, pos('ul')];
        const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return [before(btn, sentence), before(sentence, list)];
      });
      expect(order).toEqual([true, true]);
      const h = (await heading(page).boundingBox())!;
      const btn = (await sayHello(page).boundingBox())!;
      const text = (await sentence(page).boundingBox())!;
      const list = (await section(page).getByRole('list').boundingBox())!;
      expect(Math.abs(btn.y - (h.y + h.height) - (list.y - (text.y + text.height)))).toBeLessThanOrEqual(1);
      expect(text.y - (btn.y + btn.height)).toBeGreaterThanOrEqual(12); // a tight gap under the button, clear of its 3px shadow
      expect(text.y - (btn.y + btn.height)).toBeLessThanOrEqual(20);
    });
  }

  for (const address of ['alexander.long@example.com', 'alexander.longname@example.com']) {
    for (const width of [320, 360, 375, 1280]) {
      test(`a ${address.length} character address at ${width}px: shown in full, the bubble stays on screen with its tip on the corner, nothing scrolls sideways`, async ({ page }) => {
        test.skip(!!CLASSIC_SCROLLBARS && address.length === 26 && width === 375, CLASSIC_SCROLLBARS);
        await page.route(/\/(_\.data)?(\?.*)?$/, async (route) => {
          const res = await route.fetch();
          await route.fulfill({ response: res, body: (await res.text()).replaceAll(EMAIL, address) });
        });
        await page.setViewportSize({ width, height: 800 });
        await ready(page);
        const idleHeight = (await sayHello(page).boundingBox())!.height;
        await sayHello(page).click();
        const open = section(page).getByRole('button', { name: address });
        await expect(open).toBeVisible();
        await expect(bubble(page)).toHaveText('copied');
        await expect.poll(() => open.locator('.say-label').evaluate((e) => e.getAnimations().length)).toBe(0); // typed out
        const label = await open.locator('.say-label').evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth, font: parseFloat(getComputedStyle(e).fontSize) }));
        expect(label.scroll).toBeLessThanOrEqual(label.client); // not one character clipped
        expect(label.font).toBeGreaterThanOrEqual(12); // smaller text, never below the floor, before it wraps
        expect(Math.abs((await open.boundingBox())!.height - idleHeight)).toBeLessThanOrEqual(0.5); // the box does not grow (30 characters at 320px wrap to two 12px lines inside its 2.5rem)
        const b = (await bubble(page).boundingBox())!;
        const tail = (await bubble(page).locator('.say-tail').boundingBox())!;
        const box = (await open.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(width);
        expect(Math.abs(tail.y + tail.height - box.y)).toBeLessThanOrEqual(1);
        expect(tail.x + tail.width).toBeGreaterThanOrEqual(box.x + box.width - 8);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      });
    }
  }

  test('a long address flips the bubble to the left side at 375px', async ({ page }) => {
    await page.route(/\/(_\.data)?(\?.*)?$/, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replaceAll(EMAIL, 'alexander.longname@example.com') });
    });
    await page.setViewportSize({ width: 375, height: 800 });
    await ready(page);
    await sayHello(page).click();
    await expect(bubble(page)).toHaveAttribute('data-side', 'left');
  });

  test('375px: no horizontal scroll, idle or with the bubble open; the bubble stays on screen', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await ready(page);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await sayHello(page).click();
    await expect(bubble(page)).toHaveText('copied');
    expect(await overflow()).toBeLessThanOrEqual(0);
    const b = (await bubble(page).boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width).toBeLessThanOrEqual(375);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`axe: the section is clean, idle, open with the bubble and returning (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await ready(page);
      const scan = async () => {
        const r = await new AxeBuilder({ page }).include('#contact').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
        return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
      };
      expect(await scan()).toEqual([]);
      await sayHello(page).click();
      await expect(bubble(page)).toHaveText('copied');
      await expect.poll(() => openButton(page).locator('.say-label').evaluate((e) => e.getAnimations().length)).toBe(0); // typed out
      expect(await scan()).toEqual([]);
      await expect(sayHello(page)).toBeVisible(RETURN);
      expect(await scan()).toEqual([]);
    });
  }
});
