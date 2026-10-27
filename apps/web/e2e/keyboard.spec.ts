import { expect, test, type Page } from '@playwright/test';

// Task 9.4, review issue 12: the keyboard path through the whole page, now with the idle slime button and the footer link in
// it. Desktop viewport (1280 wide: one-row header, the chat panel is a desktop aside), both themes, production build.
//
// The plan's list is the intent: nav, hero links, ask prompt, 3 chips, idle slime, project links, contact links, footer
// "play the game". The real DOM differs in these ways (documented, not hidden):
//  - the skip link is the first stop, and the nav also has "contact";
//  - the header has the compact ask button (Task 8.2) and the theme toggle AFTER the nav links (the plan lists the toggle
//    before "ask"; the header is a nav, then the actions);
//  - the fictional project has two links (live project, source code); the contact section has the email button, GitHub,
//    LinkedIn and the resume (the plan only says "contact links").
const ORDER = [
  'Skip to content',
  'experience',
  'skills',
  'projects',
  'contact',
  "Ask Alex's assistant",
  /^Switch to (light|dark) theme$/,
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
  /^alex@/,
  'GitHub',
  'LinkedIn',
  'Resume (PDF)',
  /^play the game/,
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
      // the idle slime is a button and the footer link is a button: both operable from the keyboard
      expect(stops[15]!.tag).toBe('button'); // the idle slime (stop 16)
      expect(stops.at(-1)!.tag).toBe('button');

      // past the footer: no canvas, and the closed chat panel (inert) is never entered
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
      await page.getByRole('button', { name: /^play the game/ }).focus();
      const back: string[] = [];
      for (let i = 0; i < 7; i++) {
        await page.keyboard.press('Shift+Tab');
        back.push((await stopInfo(page)).name);
      }
      expect(back.slice(0, 3)).toEqual(['Resume (PDF)', 'LinkedIn', 'GitHub']);
      expect(back[3]).toMatch(/^alex@/);
      expect(back[4]).toMatch(/^Source code/);
      expect(back[5]).toMatch(/^Live project/);
      expect(back[6]).toBe('Start the slime game (keyboard required)');
    });

    test('Enter on the slime button and on the footer link starts the game (they are real buttons); Esc gives the focus back', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('button', { name: /^Switch to (light|dark) theme$/ })).toBeVisible();
      for (const name of ['Start the slime game (keyboard required)', /^play the game/] as const) {
        const button = page.getByRole('button', { name });
        await button.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('html')).toHaveAttribute('data-game', 'on');
        await page.keyboard.press('Escape');
        await expect(page.locator('html')).not.toHaveAttribute('data-game', /.*/);
        await expect(button).toBeFocused();
      }
    });
  });
}
