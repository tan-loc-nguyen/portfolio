import { expect, test, type Page } from '@playwright/test';
import { readTokens, toComputedRgb } from '../test-support/tokens';

const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
const toggle = (page: Page, name: string) => page.getByRole('button', { name });

// Records data-theme at the earliest moments, before React hydrates: when the document element exists and at
// DOMContentLoaded. Stored in window so the test can read it back.
const RECORDER = `
  window.__seen = [];
  // The init script runs before <html> exists, so observe the document itself.
  new MutationObserver(() => window.__seen.push(document.documentElement.dataset.theme || '')).observe(
    document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] });
  document.addEventListener('DOMContentLoaded', () => (window.__dcl = document.documentElement.dataset.theme));
`;

test.describe('first paint', () => {
  test.use({ colorScheme: 'dark' });

  test('is dark for a dark system with empty storage, before React runs', async ({ page }) => {
    await page.addInitScript(RECORDER);
    // JS off for the app bundle would hide hydration: instead block the module scripts so only the inline script ran.
    await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
    await page.goto('/');
    expect(await page.evaluate(() => (window as unknown as { __dcl: string }).__dcl)).toBe('dark');
    expect(await themeOf(page)).toBe('dark');
    // set once, never flipped from light
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual(['dark']);
  });

  test('the served HTML already carries the inline theme script in <head>', async ({ request }) => {
    const html = await (await request.get('/')).text();
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain('matchMedia');
    expect(head).toContain('prefers-color-scheme: dark');
    expect(head).toMatch(/<script>[^<]*dataset\.theme/);
  });
});

test.describe('toggle', () => {
  test.use({ colorScheme: 'dark' });

  test('has the target theme as its accessible name and switches instantly', async ({ page }) => {
    await page.goto('/');
    await expect(toggle(page, 'Switch to light theme')).toBeVisible();
    await toggle(page, 'Switch to light theme').click();
    // no waiting: the very next read already shows the new theme
    expect(await themeOf(page)).toBe('light');
    await expect(toggle(page, 'Switch to dark theme')).toBeVisible();
    await expect(toggle(page, 'Switch to light theme')).toHaveCount(0);
  });

  test('applies the pinned colours', async ({ page }) => {
    const { light, dark } = readTokens();
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.goto('/');
    expect(await bg()).toBe(toComputedRgb(dark['--bg']!));
    await toggle(page, 'Switch to light theme').click();
    expect(await bg()).toBe(toComputedRgb(light['--bg']!));
  });

  test('persists across a reload, over the system theme', async ({ page }) => {
    await page.goto('/');
    await toggle(page, 'Switch to light theme').click();
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light');
    await page.reload();
    expect(await themeOf(page)).toBe('light');
    await expect(toggle(page, 'Switch to dark theme')).toBeVisible();
  });

  test('is keyboard operable with a visible focus ring', async ({ page }) => {
    await page.goto('/');
    const button = toggle(page, 'Switch to light theme');
    // the skip link and the section links come first in the tab order (Task 7.2): Tab until the toggle has focus
    for (let i = 0; i < 8 && !(await button.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    const outline = await button.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
    });
    expect(outline.style).toBe('solid');
    expect(outline.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press('Enter');
    expect(await themeOf(page)).toBe('light');
    await page.keyboard.press('Space');
    expect(await themeOf(page)).toBe('dark');
  });

  test('exposes the state by its name only (no aria-pressed)', async ({ page }) => {
    await page.goto('/');
    await expect(toggle(page, 'Switch to light theme')).not.toHaveAttribute('aria-pressed', /.*/);
  });
});

test.describe('storage failure', () => {
  test.use({ colorScheme: 'dark' });

  test('still renders with the system theme and still toggles', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('denied', 'SecurityError');
        },
      });
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    expect(await themeOf(page)).toBe('dark');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await toggle(page, 'Switch to light theme').click();
    expect(await themeOf(page)).toBe('light');
    expect(errors).toEqual([]);
  });
});

test.describe('system theme changes', () => {
  test('are followed until the visitor chooses, then ignored', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    expect(await themeOf(page)).toBe('light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => themeOf(page)).toBe('dark');
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBeNull();

    await toggle(page, 'Switch to light theme').click(); // explicit choice: light
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(100);
    expect(await themeOf(page)).toBe('light');
  });
});

test.describe('motion tokens', () => {
  const tokens = (page: Page) =>
    page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      // The production CSS minifier may respell durations (240ms -> .24s): compare in milliseconds.
      const ms = (v: string) =>
        v.replace(/(\d*\.?\d+)(ms|s)\b/g, (_, n: string, unit: string) => `${Math.round(parseFloat(n) * (unit === 's' ? 1000 : 1))}ms`);
      return Object.fromEntries(['--px', '--frame', '--move', '--ping', '--blink'].map((n) => [n, ms(s.getPropertyValue(n).trim())]));
    });

  test('are the D10 values', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    expect(await tokens(page)).toEqual({
      '--px': '3px',
      '--frame': '40ms',
      '--move': '240ms steps(6)',
      '--ping': '240ms steps(1) 2',
      '--blink': '1000ms steps(1)',
    });
  });

  test('become instant under prefers-reduced-motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    expect(await tokens(page)).toMatchObject({ '--frame': '0ms', '--move': '0ms steps(1)', '--blink': '0ms steps(1)' });
  });
});
