import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Built with --mode example-corpus (playwright.config.ts): the fictional "Alex Example" corpus.
const SECTIONS = ['top', 'experience', 'projects', 'skills', 'contact'];
const ANCHORS = ['experience-acme', 'experience-globex', 'project-wishlists'];

test.describe('prerendered HTML, JavaScript off (D22)', () => {
  test.use({ javaScriptEnabled: false });

  test('carries the content, every section id, every item anchor and the og tags', async ({ page, request }) => {
    const html = await (await request.get('/')).text();
    expect(html).toContain('Alex Example');
    for (const id of [...SECTIONS, ...ANCHORS]) expect(html, id).toContain(`id="${id}"`);
    expect(html).toMatch(/<meta property="og:title" content="Alex Example[^"]*"/);
    expect(html).toMatch(/<meta property="og:description" content="[^"]+"/);
    expect(html).toMatch(/<meta property="og:type" content="website"/);
    expect(html).toMatch(/<meta name="twitter:card" content="summary"/);
    expect(html).toMatch(/<meta name="description" content="[^"]+"/);
    // the build has no SITE_URL: no domain is invented
    expect(html).not.toContain('og:url');
    expect(html).not.toContain('og:image');

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Alex Example');
    // experience is newest first (Acme 2023 before Globex 2019) and project order follows `order`
    const ids = await page.locator('article[id]').evaluateAll((els) => els.map((e) => e.id));
    expect(ids).toEqual(['experience-acme', 'experience-globex', 'project-wishlists']);
    await expect(page.getByText('Jan 2023 – present')).toBeVisible();
    await expect(page.getByText('Mar 2019 – Dec 2022')).toBeVisible();
    // the location is its own line directly under the date
    for (const id of ['experience-acme', 'experience-globex']) {
      const date = page.locator(`#${id} p`).first();
      const location = page.locator(`#${id} p`).nth(1);
      await expect(location).toHaveText('Sydney, Australia');
      const [d, l] = await Promise.all([date.boundingBox(), location.boundingBox()]);
      expect(l!.y).toBeGreaterThanOrEqual(d!.y + d!.height - 1);
      expect(Math.abs(l!.x - d!.x)).toBeLessThan(1);
    }
  });

  test('a long location wraps inside the date column: no overlap with the title, no horizontal overflow', async ({ page }) => {
    const long = 'Auckland, New Zealand (remote) and Wellington, New Zealand (hybrid, two days a week)';
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');
      await page.locator('#experience-acme p').nth(1).evaluate((el, text) => { el.textContent = text; }, long);
      const date = await page.locator('#experience-acme p').first().boundingBox();
      const location = await page.locator('#experience-acme p').nth(1).boundingBox();
      const title = await page.locator('#experience-acme h3').boundingBox();
      // beside the title (desktop) the location stays left of it; above it (mobile) the location ends above it
      if (width >= 768) expect(location!.x + location!.width).toBeLessThanOrEqual(title!.x);
      else expect(location!.y + location!.height).toBeLessThanOrEqual(title!.y + 1);
      expect(location!.y).toBeGreaterThanOrEqual(date!.y + date!.height - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
  });

  test('the nav anchors scroll natively and stop below the sticky header', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Page sections' });
    for (const section of ['experience', 'projects', 'skills', 'contact']) {
      await nav.getByRole('link', { name: section }).click();
      await expect(page).toHaveURL(new RegExp(`#${section}$`));
      const heading = page.locator(`#${section}-title`);
      // smooth scrolling may still be running: wait until the heading rests in view, below the 56px header
      // (the last section cannot scroll to the top of the page, so "in view" rather than a fixed position)
      const viewportHeight = page.viewportSize()!.height;
      await expect
        .poll(async () => {
          const box = await heading.boundingBox();
          const top = await page.locator(`#${section}`).boundingBox(); // the anchor target itself, not its padding
          return box !== null && top !== null && top.y >= 56 && box.y + box.height <= viewportHeight;
        }, { timeout: 5000 })
        .toBe(true);
    }
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  });

  test('the skip link jumps to the main region', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Skip to content' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
  });
});

test.describe('structure and semantics', () => {
  test('one h1, landmarks, labelled sections, a sane heading order, safe external links', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('h1')).toHaveCount(1);
    for (const sel of ['header', 'main', 'footer']) await expect(page.locator(sel)).toHaveCount(1);
    await expect(page.locator('nav[aria-label]')).toHaveCount(1);

    for (const section of await page.locator('main > section').all()) {
      const labelledby = await section.getAttribute('aria-labelledby');
      expect(labelledby).toBeTruthy();
      await expect(page.locator(`#${labelledby}`)).toHaveCount(1);
    }
    // no skipped levels: every heading is at most one level below the previous one
    const levels = await page.locator('h1, h2, h3, h4').evaluateAll((els) => els.map((e) => Number(e.tagName[1])));
    levels.forEach((level, i) => expect(level - (levels[i - 1] ?? 0)).toBeLessThanOrEqual(1));

    const external = await page.locator('a[href^="http"]').evaluateAll((els) => els.map((e) => [e.getAttribute('href'), e.getAttribute('rel'), e.getAttribute('target')]));
    expect(external.length).toBeGreaterThan(3);
    for (const [href, rel, target] of external) {
      expect(rel, String(href)).toMatch(/noopener[^"]*noreferrer|noreferrer[^"]*noopener/);
      expect(target, String(href)).toBe('_blank');
    }
    // hero, projects and contact each hold external links, and nothing else opens a new tab
    for (const section of ['top', 'projects', 'contact']) await expect(page.locator(`#${section} a[href^="http"][target="_blank"]`).first()).toBeVisible();
    const others = await page.locator('a:not([href^="http"])').evaluateAll((els) => els.map((e) => [e.getAttribute('href'), e.getAttribute('target')]));
    expect(others.length).toBeGreaterThan(3);
    for (const [href, target] of others) expect(target, String(href)).toBeNull();
    await expect(page.locator('a[href^="mailto:"]')).not.toHaveCount(0);
  });

  test('pixel corners on things you can press (D7) and on the skill/tech tags, which stay plain list items', async ({ page }) => {
    await page.goto('/');
    expect(await page.locator('.px-corners:not(a):not(button):not(li.px-tag)').count()).toBe(0);
    expect(await page.locator('.px-corners').count()).toBeGreaterThan(1); // the toggle and the email button
    const tags = page.locator('li.px-tag');
    expect(await tags.count()).toBeGreaterThan(0);
    // the tags have the stepped corner but nothing to press: no tab stop, default cursor
    const tagState = await tags.evaluateAll((els) => els.map((e) => [getComputedStyle(e, '::before').clipPath, getComputedStyle(e).cursor, e.getAttribute('tabindex')]));
    expect(tagState.every(([clip, cursor, tab]) => clip !== 'none' && cursor === 'auto' && tab === null)).toBe(true);
    // other list items (experience) are plain
    const clip = await page.locator('main li:not(.px-tag)').evaluateAll((els) => els.map((e) => getComputedStyle(e, '::before').clipPath));
    expect(clip.every((c) => c === 'none')).toBe(true);
  });

  test('keyboard order: skip link, the nav links, the theme toggle, then the ask button', async ({ page }) => {
    await page.goto('/');
    // wait for hydration: the toggle's name changes from "Switch theme" once the theme is known
    await expect(page.getByRole('button', { name: /^Switch to (light|dark) theme$/ })).toBeVisible();
    const order: string[] = [];
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('aria-label') ?? document.activeElement!.textContent!.trim()));
    }
    expect(order.slice(0, 5)).toEqual(['Skip to content', 'experience', 'projects', 'skills', 'contact']);
    expect(order[5]).toMatch(/^Switch to (light|dark) theme$/);
    expect(order[6]).toBe("Ask Alex's assistant"); // Task 8.2: the header ask button (D4), right-most at every width
  });

  test('the skip link is hidden until focused, then visible with a focus ring', async ({ page }) => {
    await page.goto('/');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    expect((await skip.boundingBox())!.width).toBeLessThanOrEqual(1);
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    const box = (await skip.boundingBox())!;
    expect(box.width).toBeGreaterThan(80);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(await skip.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('solid');
  });

  test('keyboard focus is visible on nav links', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement!);
      return [s.outlineStyle, s.outlineWidth];
    });
    expect(outline).toEqual(['solid', '3px']);
  });
});

test.describe('no horizontal scroll (D3, mobile first)', () => {
  for (const [width, height] of [[320, 568], [360, 740], [390, 844], [1280, 800]] as const) {
    test(`at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    });
  }

  test('body text lines stay under 80 characters', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    // widest rendered line of text in characters (a `0` of the same font), not the width of the box around it
    const widest = await page.locator('main p, footer p').evaluateAll((els) =>
      Math.max(...els.map((e) => {
        const s = getComputedStyle(e);
        const probe = document.createElement('span');
        probe.textContent = '0'.repeat(10);
        probe.style.cssText = `font:${s.font};position:absolute;visibility:hidden;white-space:pre`;
        document.body.append(probe);
        const ch = probe.getBoundingClientRect().width / 10;
        probe.remove();
        const range = document.createRange();
        const lines: number[] = [];
        const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) lines.push(r.width / ch);
        }
        return Math.max(0, ...lines);
      })),
    );
    expect(widest).toBeLessThan(80);
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const [label, viewport] of [['mobile', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }]] as const) {
    test.describe(`${colorScheme} theme, ${label}`, () => {
      test.use({ colorScheme, viewport });

      test('has no axe violations (wcag2a, wcag2aa, wcag21aa, wcag22aa)', async ({ page }) => {
        await page.goto('/');
        const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
        expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      });
    });
  }
}

test.describe('touch targets (WCAG 2.5.8) and the narrow header', () => {
  for (const width of [320, 360, 390, 1280]) {
    test(`at ${width}px the toggle is at least 40x40 and every nav link at least 24x24`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');
      const toggle = (await page.getByRole('button', { name: /^Switch/ }).boundingBox())!;
      expect(toggle.width).toBeGreaterThanOrEqual(40);
      expect(toggle.height).toBeGreaterThanOrEqual(40);
      for (const link of await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link').all()) {
        const box = (await link.boundingBox())!;
        expect(box.width, await link.innerText()).toBeGreaterThanOrEqual(24);
        expect(box.height).toBeGreaterThanOrEqual(24);
      }
      // nothing in the header is cut off on the right
      const header = (await page.locator('header > div').boundingBox())!;
      expect(toggle.x + toggle.width).toBeLessThanOrEqual(header.x + header.width);
    });
  }
});

test.describe('sticky header (WCAG 2.4.11)', () => {
  test('a link that sits half under the header is scrolled clear of it when it gets focus', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 500 }); // short, so the page can scroll far enough
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    const headerBottom = (await page.locator('header').boundingBox())!.height;
    for (const name of ['Live project', 'Source code']) {
      const link = page.getByRole('main').getByRole('link', { name }).first();
      // 20px of the link is visible: inside the viewport (so no scroll is needed) but under the 56px header
      await link.evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 20, behavior: 'instant' }));
      expect((await link.boundingBox())!.y, `${name} starts under the header`).toBeLessThan(headerBottom);
      await link.focus();
      // the focus scroll is smooth: wait until it has come to rest, then look
      let last = -1;
      await expect
        .poll(async () => {
          const now = await page.evaluate(() => window.scrollY);
          const rested = now === last;
          last = now;
          return rested;
        }, { message: name })
        .toBe(true);
      expect((await link.boundingBox())!.y, name).toBeGreaterThanOrEqual(headerBottom);
    }
  });

  test('stepping backwards through the links keeps the focused one below the header', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    const headerBottom = (await page.locator('header').boundingBox())!.height;
    await page.keyboard.press('End');
    await page.locator('#contact').getByRole('link', { name: 'Email' }).focus();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(400); // smooth scroll, if the focus scroll animates
      const y = await page.evaluate(() => document.activeElement!.getBoundingClientRect().y);
      expect(y, `after ${i + 1} Shift+Tab`).toBeGreaterThanOrEqual(headerBottom);
    }
  });
});

test.describe('console', () => {
  test('has no errors or warnings (a missing favicon is the only allowed 404)', async ({ page }) => {
    const messages: string[] = [];
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !/favicon/i.test(m.location().url + m.text())) messages.push(`${m.type()}: ${m.text()}`);
    });
    page.on('pageerror', (e) => messages.push(`pageerror: ${e.message}`));
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible(); // hydrated
    expect(messages).toEqual([]);
  });
});

const cursorOf = (page: Page) =>
  page.locator('h1 .cursor').evaluate((e) => ({ animation: getComputedStyle(e).animationName, glow: getComputedStyle(e).boxShadow }));
const scrollBehavior = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);

test.describe('motion (D5, D10)', () => {
  test('the cursor blinks and scrolling is smooth by default', async ({ page }) => {
    await page.goto('/');
    expect((await cursorOf(page)).animation).toBe('cursor-blink');
    expect(await scrollBehavior(page)).toBe('smooth');
  });

  test.describe('prefers-reduced-motion', () => {
    test.use({ reducedMotion: 'reduce' });
    test('the cursor is static and scrolling is instant', async ({ page }) => {
      await page.goto('/');
      expect((await cursorOf(page)).animation).toBe('none');
      expect(await scrollBehavior(page)).toBe('auto');
      await expect(page.locator('h1 .cursor')).toBeVisible();
    });
  });

  test.describe('glow', () => {
    test('the name glows in dark only', async ({ browser }) => {
      const read = async (colorScheme: 'light' | 'dark') => {
        const ctx = await browser.newContext({ colorScheme });
        const page = await ctx.newPage();
        await page.goto('/');
        const r = await page.locator('h1').evaluate((e) => ({ name: getComputedStyle(e).textShadow, cursor: getComputedStyle(e.querySelector('.cursor')!).boxShadow }));
        await ctx.close();
        return r;
      };
      const [light, dark] = [await read('light'), await read('dark')];
      // --glow is `transparent` in light (computed as a colour function with all channels 0)
      const transparent = /^\w+\(0, 0, 0, 0\)/;
      expect(light.name).toMatch(transparent);
      expect(dark.name).not.toMatch(transparent);
      expect(dark.name).not.toBe('none');
      expect(dark.cursor).not.toBe(light.cursor);
    });
  });
});
