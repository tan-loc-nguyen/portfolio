import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Runs against `react-router dev` (playwright.config.ts, project "dev", port 4175): React StrictMode is ON, so effects
// mount, clean up and mount again. A production build never does that, which is how a chip question that was sent and
// instantly cancelled (useChat's unmount cancel) went unseen by the built-output suite. Two tests only: fast, isolated.
const CITED = readFileSync(new URL('./fixtures/cited-answer.sse', import.meta.url), 'utf8');
const CHIP = 'What did Alex do on the Wishlists migration?';

async function mockChat(page: Page) {
  const calls: { message: string }[] = [];
  await page.route('**/__fake-supabase/functions/v1/chat**', async (route) => {
    calls.push(JSON.parse(route.request().postData() ?? '{}') as { message: string });
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }, body: CITED });
  });
  return calls;
}

/**
 * The cold dev server transforms modules on demand and optimises dependencies it discovers LATE (the lazy chat chunk's), then
 * reloads the page. Both tests run in parallel against the same fresh server, so a reload can land at any time during the first
 * visit. A fixed sleep cannot know when that is over; this loop can: open the chat for real (that makes the server load every
 * dependency of the chat chunk) and wait until the chat is usable. A reload in the middle fails that wait, and the loop starts
 * over; once one pass completes without a reload the server has nothing left to discover.
 */
async function warmUp(page: Page) {
  await expect(async () => {
    await page.goto('/');
    await page.getByRole('button', { name: /^ask anything about Alex's work$/i }).click({ timeout: 20_000 });
    await expect(page.getByRole('textbox', { name: 'Your question' })).toBeEnabled({ timeout: 20_000 });
  }).toPass({ timeout: 90_000 });
}

const panel = (page: Page) => page.getByRole('complementary', { name: "Chat with Alex's assistant" });

test.describe('StrictMode (dev server)', () => {
  test.setTimeout(120_000);

  test('a chip click: the answer appears and EXACTLY ONE request is sent', async ({ page }) => {
    const calls = await mockChat(page);
    await warmUp(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: CHIP }).click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme', { timeout: 30_000 });
    await expect(panel(page).locator('.chat-cut, .chat-notice')).toHaveCount(0); // not cancelled, not "unavailable"
    await page.waitForTimeout(500);
    expect(calls.map((c) => c.message)).toEqual([CHIP]);
  });

  test('open by button, type and send: one request, a complete answer, no abort', async ({ page }) => {
    const calls = await mockChat(page);
    await warmUp(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /^ask anything about Alex's work$/i }).click();
    const input = page.getByRole('textbox', { name: 'Your question' });
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill('Where did Alex work?');
    await input.press('Enter');
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme', { timeout: 30_000 });
    await expect(panel(page).locator('.chat-cut, .chat-notice')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(calls.map((c) => c.message)).toEqual(['Where did Alex work?']);
  });
});
