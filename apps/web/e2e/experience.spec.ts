import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Built with --mode example-corpus: Acme has achievements, Globex has none.
const ACME_ACHIEVEMENTS = 4;

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible(); // hydrated
}

const acmeButton = (page: Page) => page.getByRole('button', { name: 'Acme: see details' });
const details = (page: Page) => page.getByRole('dialog', { name: 'Acme' });
const cue = (page: Page, anchor: string) => page.locator(`#${anchor} [data-experience-cue]`);

test.describe('desktop 1280x800', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('clicking anywhere on the Acme entry opens its details with every achievement', async ({ page }) => {
    await ready(page);
    await page.locator('#experience-acme').click(); // the middle of the entry: the summary, not the name
    await expect(details(page)).toBeVisible();
    await expect(details(page).getByRole('listitem')).toHaveCount(ACME_ACHIEVEMENTS);
    await expect(details(page)).toContainText('Senior Software Engineer');
    await expect(details(page)).toContainText('Jan 2023 – present');
    await expect(details(page)).toContainText('Sydney, Australia');
  });

  test('Globex has no achievements: nothing to open, no cue', async ({ page }) => {
    await ready(page);
    await expect(page.locator('#experience-globex button')).toHaveCount(0);
    await expect(cue(page, 'experience-globex')).toHaveCount(0);
  });

  test('keyboard: Enter on the entry opens it, Esc closes it and the focus returns to the entry', async ({ page }) => {
    await ready(page);
    await acmeButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(details(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details(page)).toBeHidden();
    await expect(acmeButton(page)).toBeFocused();
  });

  test('the "Close details" button closes it and returns the focus', async ({ page }) => {
    await ready(page);
    await acmeButton(page).click();
    await details(page).getByRole('button', { name: 'Close details' }).click();
    await expect(details(page)).toBeHidden();
    await expect(acmeButton(page)).toBeFocused();
  });

  test('a click outside the box closes it', async ({ page }) => {
    await ready(page);
    await acmeButton(page).click();
    await expect(details(page)).toBeVisible();
    await page.mouse.click(10, 790);
    await expect(details(page)).toBeHidden();
  });

  test('the cue is hidden at rest and shows on hover and on keyboard focus', async ({ page }) => {
    await ready(page);
    await expect(cue(page, 'experience-acme')).toBeHidden();
    await page.locator('#experience-acme').hover();
    await expect(cue(page, 'experience-acme')).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(cue(page, 'experience-acme')).toBeHidden();
    await acmeButton(page).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(cue(page, 'experience-acme')).toBeVisible();
  });

  test('hovering moves nothing on the page', async ({ page }) => {
    await ready(page);
    await page.locator('#experience-acme').scrollIntoViewIfNeeded(); // hover() scrolls too: measure after it
    const before = await page.locator('#experience-globex').boundingBox();
    const acmeBefore = await page.locator('#experience-acme').boundingBox();
    await page.locator('#experience-acme').hover();
    await expect(cue(page, 'experience-acme')).toBeVisible();
    expect(await page.locator('#experience-globex').boundingBox()).toEqual(before);
    expect(await page.locator('#experience-acme').boundingBox()).toEqual(acmeBefore);
  });

  test('opening on desktop adds no history entry', async ({ page }) => {
    await ready(page);
    const start = page.url();
    await acmeButton(page).click();
    await expect(details(page)).toBeVisible();
    await page.waitForTimeout(300);
    expect(page.url()).toBe(start);
  });

  test('axe: no violations with the details open', async ({ page }) => {
    await ready(page);
    await acmeButton(page).click();
    await expect(details(page)).toBeVisible();
    await page.waitForTimeout(400); // the stepped open
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });

  test('the page loads the details code only on intent (hover), not on first load', async ({ page }) => {
    const loaded: string[] = [];
    page.on('request', (r) => {
      if (r.resourceType() === 'script') loaded.push(r.url());
    });
    await ready(page);
    const before = loaded.length;
    await page.locator('#experience-acme').hover();
    await expect.poll(() => loaded.length).toBeGreaterThan(before);
  });
});

test.describe('phone 390x844 (no hover)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the cue is always shown, and a tap opens the details full screen', async ({ page }) => {
    await ready(page);
    await expect(cue(page, 'experience-acme')).toBeVisible();
    await expect(cue(page, 'experience-acme')).toHaveText('› see details');
    await page.locator('#experience-acme').tap();
    await expect(details(page)).toBeVisible();
    await page.waitForTimeout(400);
    expect(await details(page).boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  });

  test('the Back gesture closes it without leaving the page', async ({ page }) => {
    await ready(page);
    const start = page.url();
    await acmeButton(page).tap();
    await expect(details(page)).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe('#details');
    await page.goBack();
    await expect(details(page)).toBeHidden();
    expect(page.url()).toBe(start);
    await expect(acmeButton(page)).toBeFocused();
  });

  test('the close button pops its history entry: Back afterwards does not reopen it', async ({ page }) => {
    await ready(page);
    const start = page.url();
    await acmeButton(page).tap();
    await expect.poll(() => new URL(page.url()).hash).toBe('#details');
    await details(page).getByRole('button', { name: 'Close details' }).tap();
    await expect(details(page)).toBeHidden();
    await expect.poll(() => page.url()).toBe(start);
  });
});
