import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

// The four links carry a pixel icon from /icons.svg; icon + text are ONE link (one tab stop, hover and focus ring).
const HERO = [
  ['Resume (PDF)', 'file-text'],
  ['GitHub', 'github'],
  ['LinkedIn', 'linkedin-2'],
  ['Email', 'mail'],
] as const;
const CONTACT = HERO.filter(([name]) => name !== 'Resume (PDF)');

const row = (page: Page, section: 'top' | 'contact') => page.locator(`#${section} ul`);
const plainLink = (page: Page) => page.getByRole('link', { name: 'Live project' }); // a text-only link (project)

const style = (loc: Locator, props: string[]) => loc.evaluate((el, p) => Object.fromEntries(p.map((k) => [k, getComputedStyle(el).getPropertyValue(k)])), props);

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`icon links, ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('each link holds its decorative icon and keeps its name', async ({ page }) => {
      await page.goto('/');
      for (const [section, links] of [['top', HERO], ['contact', CONTACT]] as const) {
        for (const [name, icon] of links) {
          const link = row(page, section).getByRole('link', { name, exact: true });
          await expect(link, `${section} ${name}`).toHaveCount(1);
          const svg = link.locator('svg');
          await expect(svg).toHaveCount(1);
          await expect(svg).toHaveAttribute('aria-hidden', 'true');
          await expect(svg).toHaveAttribute('focusable', 'false');
          await expect(svg.locator('use')).toHaveAttribute('href', `/icons.svg#${icon}`);
          // the sprite is loaded and drawn: the symbol has a real extent
          expect(await svg.locator('use').evaluate((u) => (u as SVGGraphicsElement).getBBox().width), `${name} drawn`).toBeGreaterThan(0);
          expect((await svg.boundingBox())!.width).toBe(24);
        }
      }
    });

    test('one tab stop per link, in order: the icon is not a stop of its own', async ({ page }) => {
      await page.goto('/');
      await row(page, 'top').getByRole('link').first().focus();
      const seen: string[] = [];
      for (let i = 0; i < 4; i++) {
        seen.push(await page.evaluate(() => (document.activeElement as HTMLElement).textContent!.trim()));
        await page.keyboard.press('Tab');
      }
      expect(seen).toEqual(['Resume (PDF)', 'GitHub', 'LinkedIn', 'Email']);
      expect(await page.evaluate(() => document.activeElement!.closest('#top ul'))).toBeNull(); // the next stop leaves the row
    });

    test('hover and focus-visible look the same as on a text-only link, on the whole unit', async ({ page }) => {
      await page.goto('/');
      const icon = row(page, 'top').getByRole('link', { name: 'GitHub' });
      const plain = plainLink(page);
      const HOVER = ['background-color', 'color'];
      await plain.scrollIntoViewIfNeeded();
      await plain.hover();
      const plainHover = await style(plain, HOVER);
      await icon.hover();
      expect(await style(icon, HOVER)).toEqual(plainHover);
      expect(plainHover['background-color']).not.toMatch(/^rgba.*, 0\)$/); // not transparent
      // the icon takes the inverted text colour with the text (currentColor), and the box covers icon and text
      expect(await icon.locator('svg').evaluate((el) => getComputedStyle(el).fill)).toBe(plainHover['color']);
      const [box, svgBox] = await Promise.all([icon.boundingBox(), icon.locator('svg').boundingBox()]);
      expect(svgBox!.x).toBeGreaterThanOrEqual(box!.x);
      expect(svgBox!.x + svgBox!.width).toBeLessThanOrEqual(box!.x + box!.width);

      const RING = ['outline-style', 'outline-width', 'outline-color', 'outline-offset'];
      await plain.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      const plainRing = await style(plain, RING);
      await page.mouse.move(0, 0);
      await icon.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(icon).toBeFocused();
      expect(await style(icon, RING)).toEqual(plainRing);
      expect(plainRing['outline-style']).toBe('solid');
      expect(plainRing['outline-width']).toBe('3px');
    });

    test('the icon is centred on the text line and sits 8px from it; the underline runs under both', async ({ page }) => {
      await page.goto('/');
      const link = row(page, 'top').getByRole('link', { name: 'GitHub' });
      const m = await link.evaluate((a) => {
        const svg = a.querySelector('svg')!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents([...a.childNodes].find((n) => n.nodeType === 3)!);
        const text = range.getBoundingClientRect();
        const box = a.getBoundingClientRect();
        const cs = getComputedStyle(a);
        return { svg, text, box, borderBottom: cs.borderBottomWidth, borderColor: cs.borderBottomColor, color: cs.color, deco: cs.textDecorationLine };
      });
      expect(Math.abs(m.svg.y + m.svg.height / 2 - (m.text.y + m.text.height / 2))).toBeLessThanOrEqual(1);
      expect(m.text.x - (m.svg.x + m.svg.width)).toBeCloseTo(8, 0);
      // one 2px underline (same as the text links' decoration-2) spanning icon and text
      expect(m.borderBottom).toBe('2px');
      expect(m.borderColor).toBe(m.color);
      expect(m.deco).toBe('none');
      expect(m.box.x).toBeCloseTo(m.svg.x, 0);
      expect(m.box.x + m.box.width).toBeCloseTo(m.text.x + m.text.width, 0);
    });

    test('the hit area is 40px high: a press 8px above or below the line still lands on the link', async ({ page }) => {
      await page.goto('/');
      for (const [name] of HERO) {
        const link = row(page, 'top').getByRole('link', { name, exact: true });
        const box = (await link.boundingBox())!;
        const hit = (y: number) => link.evaluate((el, [x, py]) => document.elementFromPoint(x!, py!) === el || el.contains(document.elementFromPoint(x!, py!)), [box.x + box.width / 2, y]);
        expect(await hit(box.y - 7), `${name} above`).toBe(true);
        expect(await hit(box.y + box.height + 7), `${name} below`).toBe(true);
        expect(await hit(box.y + box.height + 12), `${name} far below`).toBe(false);
      }
    });

    test('the icons do not animate (nothing to switch off under reduced motion)', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/');
      for (const svg of await row(page, 'top').locator('svg').all()) {
        expect(await style(svg, ['animation-name', 'transition-duration'])).toEqual({ 'animation-name': 'none', 'transition-duration': '0s' });
      }
    });

    test('axe: no violations', async ({ page }) => {
      await page.goto('/');
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });

    test('forced colors: the icon follows the link colour and the underline stays', async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      await page.goto('/');
      for (const section of ['top', 'contact'] as const) {
        for (const link of await row(page, section).getByRole('link').all()) {
          const m = await link.evaluate((a) => {
            const cs = getComputedStyle(a);
            return { color: cs.color, fill: getComputedStyle(a.querySelector('svg')!).fill, border: cs.borderBottomColor, borderWidth: cs.borderBottomWidth };
          });
          expect(m.fill, section).toBe(m.color);
          expect(m.color).not.toMatch(/^rgba.*, 0\)$/);
          expect(m.border).toBe(m.color);
          expect(m.borderWidth).toBe('2px');
        }
      }
    });
  });
}

test('at 375px the hero row wraps and the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/');
  for (const section of ['top', 'contact'] as const) {
    const boxes = await Promise.all((await row(page, section).getByRole('link').all()).map((l) => l.boundingBox()));
    for (const b of boxes) expect(b!.x + b!.width).toBeLessThanOrEqual(375);
    if (section === 'top') expect(new Set(boxes.map((b) => Math.round(b!.y))).size, 'the four links need two rows').toBeGreaterThan(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('the sprite is one static svg file and no icon is inlined in the JavaScript', async ({ request }) => {
  const res = await request.get('/icons.svg');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('image/svg+xml');
  const html = await (await request.get('/')).text();
  expect(html).toContain('/icons.svg#github');
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]!);
  for (const src of scripts) expect(await (await request.get(src)).text(), src).not.toContain('<symbol');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`skill tag icons, ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('an icon tag is one 32px box: 24px icon left of the text, 8px gap, 4px above and below; its group is as tall everywhere', async ({ page }) => {
      await page.goto('/');
      const groups = page.locator('#skills ul');
      const iconed = groups.filter({ has: page.locator('svg') });
      await expect(iconed).toHaveCount(2);
      for (const li of await iconed.locator('li').all()) expect((await li.boundingBox())!.height, await li.innerText()).toBe(32);
      // a group without icons keeps today's 26px tag
      for (const li of await groups.filter({ hasNot: page.locator('svg') }).locator('li').all()) expect((await li.boundingBox())!.height, await li.innerText()).toBe(26);
      const ts = iconed.locator('li').first();
      await expect(ts).toHaveText('TypeScript');
      const m = await ts.evaluate((li) => {
        const svg = li.querySelector('svg')!.getBoundingClientRect();
        const r = document.createRange();
        r.selectNodeContents([...li.childNodes].find((n) => n.nodeType === 3)!);
        const text = r.getBoundingClientRect();
        const box = li.getBoundingClientRect();
        return { svg, text, box, fontSize: getComputedStyle(li).fontSize };
      });
      expect([m.svg.width, m.svg.height]).toEqual([24, 24]);
      expect(m.text.x - (m.svg.x + m.svg.width)).toBeCloseTo(8, 0);
      expect(m.svg.y - m.box.y).toBe(4);
      expect(m.box.y + m.box.height - (m.svg.y + m.svg.height)).toBe(4);
      expect(Math.abs(m.svg.y + 12 - (m.text.y + m.text.height / 2))).toBeLessThanOrEqual(1);
      expect(m.fontSize).toBe('14px');
      expect(await ts.locator('use').evaluate((u) => (u as SVGGraphicsElement).getBBox().width)).toBeGreaterThan(0);
      // the text-only tags of the group centre their text on the same line
      const plain = page.locator('#skills li').filter({ hasText: 'React Router' });
      expect((await plain.boundingBox())!.height).toBe(26);
    });

    test('tags stay non-interactive; project tech tags have no icon', async ({ page }) => {
      await page.goto('/');
      expect(await page.locator('#skills li a, #skills li button, #skills li [tabindex]').count()).toBe(0);
      await expect(page.locator('#skills li svg')).toHaveCount(10);
      await expect(page.locator('#projects li svg')).toHaveCount(0);
      const tag = page.locator('#skills li').filter({ has: page.locator('svg') }).first();
      const before = await style(tag, ['color', 'background-color', 'cursor']);
      await tag.hover();
      expect(await style(tag, ['color', 'background-color', 'cursor'])).toEqual(before);
    });

    test('axe: no violations with the icon tags', async ({ page }) => {
      await page.goto('/');
      const results = await new AxeBuilder({ page }).include('#skills').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });

    test('forced colors: the tag icon follows the text colour and the box stays 32px', async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      await page.goto('/');
      for (const li of await page.locator('#skills li').filter({ has: page.locator('svg') }).all()) {
        const m = await li.evaluate((el) => ({ color: getComputedStyle(el).color, fill: getComputedStyle(el.querySelector('svg')!).fill, h: el.getBoundingClientRect().height }));
        expect(m.fill).toBe(m.color);
        expect(m.h).toBe(32);
      }
    });
  });
}

test('at 375px the skill tags wrap in even 32px rows inside the page', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/');
  const group = page.locator('#skills ul').first();
  const boxes = await Promise.all((await group.locator('li').all()).map((l) => l.boundingBox()));
  for (const b of boxes) {
    expect(b!.x + b!.width).toBeLessThanOrEqual(375);
    expect(b!.height).toBe(32);
  }
  const rows = [...new Set(boxes.map((b) => Math.round(b!.y)))];
  expect(rows.length, 'the languages wrap at 375px').toBeGreaterThan(1);
  for (let i = 1; i < rows.length; i++) expect(rows[i]! - rows[i - 1]!).toBe(40); // 32px tag + 8px gap: the rows line up
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
