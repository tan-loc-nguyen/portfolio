import { expect, test, type Page } from '@playwright/test';

// Task 9.4, review issue 12: the keyboard path through the whole page, now with the idle slime button in it. Desktop viewport (1280 wide: one-row header, the chat panel is a desktop aside), both themes, production build.
//
// The plan's list is the intent: nav, hero links, ask prompt, 3 chips, idle slime, project links, contact links. The real DOM differs in these ways (documented, not hidden):
//  - the skip link is the first stop, and the nav also has "contact";
//  - the header has the theme toggle and then the compact ask button (Task 8.2) AFTER the nav links (the header is a nav,
//    then the actions, the ask button right-most);
//  - the fictional project has two links (live project, source code); the contact section has the "Say hello?" button, then
//    GitHub, LinkedIn and Email (the plan only says "contact links"; the resume is in the hero only).
const ORDER = [
  'Skip to content',
  'experience',
  'projects',
  'skills',
  'contact',
  /^Switch to (light|dark) theme$/,
  "Ask Alex's assistant",
  'Resume (PDF)',
  'GitHub',
  'LinkedIn',
  'Email',
  /ask anything about Alex's work/, // the prompt's text also holds the decorative > and [ask]
  'What did Alex do on the Wishlists migration?',
  'What kind of work does Alex do best?',
  'Where is Alex less experienced?',
  'Start the slime game (keyboard required)',
  /^Live project/,
  /^Source code/,
  /Say hello\?$/,
  'GitHub',
  'LinkedIn',
  'Email',
];

type Stop = { name: string; tag: string; outlineStyle: string; outlineWidth: number; clipped: string[]; visible: boolean; inert: boolean; hiddenAncestor: boolean };

const stopInfo = (page: Page): Promise<Stop> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const s = getComputedStyle(el);
    const clipped: string[] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const cp = getComputedStyle(n).clipPath;
      if (cp !== 'none') clipped.push(`${n.tagName.toLowerCase()}.${n.className}: ${cp}`);
    }
    const box = el.getBoundingClientRect();
    return {
      name: el.getAttribute('aria-label') ?? el.textContent!.trim().replace(/\s+/g, ' '),
      tag: el.tagName.toLowerCase(),
      outlineStyle: s.outlineStyle,
      outlineWidth: parseFloat(s.outlineWidth),
      clipped,
      visible: box.width > 0 && box.height > 0 && s.visibility === 'visible',
      inert: el.closest('[inert]') !== null,
      hiddenAncestor: el.closest('[aria-hidden="true"], [hidden]') !== null,
    };
  });

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme, keyboard from page load`, () => {
    test.use({ colorScheme, viewport: { width: 1280, height: 800 } });

    test('Tab visits everything in order, every stop has a solid >= 2px outline that no clip-path cuts, and nothing hidden is focusable', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('button', { name: /^Switch to (light|dark) theme$/ })).toBeVisible(); // hydrated
      const stops: Stop[] = [];
      for (let i = 0; i < ORDER.length; i++) {
        await page.keyboard.press('Tab');
        stops.push(await stopInfo(page));
      }
      ORDER.forEach((want, i) => {
        if (typeof want === 'string') expect(stops[i]!.name, `stop ${i + 1}`).toBe(want);
        else expect(stops[i]!.name, `stop ${i + 1}`).toMatch(want);
      });
      for (const s of stops) {
        expect(s.outlineStyle, `${s.name}: outline style`).toBe('solid');
        expect(s.outlineWidth, `${s.name}: outline width`).toBeGreaterThanOrEqual(2);
        expect(s.clipped, `${s.name}: clip-path on it or an ancestor`).toEqual([]);
        expect(s.visible, `${s.name}: visible`).toBe(true);
        expect(s.inert || s.hiddenAncestor, `${s.name}: inert or aria-hidden`).toBe(false);
      }
      // the idle slime is a real button, operable from the keyboard
      expect(stops[15]!.tag).toBe('button'); // the idle slime (stop 16)

      // past the last stop: no canvas, and the closed chat panel (inert) is never entered
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Tab');
        const inside = await page.evaluate(() => {
          const el = document.activeElement;
          return !!el && (el.tagName === 'CANVAS' || el.closest('aside') !== null);
        });
        expect(inside).toBe(false);
      }
      await expect(page.locator('canvas')).toHaveCount(0);
      await expect(page.locator('aside')).toHaveCount(0);
    });

    test('Shift+Tab walks the same stops back', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('button', { name: /^Switch to (light|dark) theme$/ })).toBeVisible();
      await page.locator('#contact').getByRole('link', { name: 'Email' }).focus();
      const back: string[] = [];
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Shift+Tab');
        back.push((await stopInfo(page)).name);
      }
      expect(back.slice(0, 2)).toEqual(['LinkedIn', 'GitHub']);
      expect(back[2]).toMatch(/Say hello\?$/);
      expect(back[3]).toMatch(/^Source code/);
      expect(back[4]).toMatch(/^Live project/);
      expect(back[5]).toBe('Start the slime game (keyboard required)');
    });

    test('Enter on the slime button starts the game (it is a real button); Esc gives the focus back', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('button', { name: /^Switch to (light|dark) theme$/ })).toBeVisible();
      const button = page.getByRole('button', { name: 'Start the slime game (keyboard required)' });
      await button.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
      await page.keyboard.press('Escape');
      await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
      await expect(button).toBeFocused();
    });
  });
}
