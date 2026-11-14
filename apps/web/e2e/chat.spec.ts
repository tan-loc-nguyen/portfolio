import AxeBuilder from '@axe-core/playwright';
import { ChatEventSchema, LIMITS, type ChatEvent } from '@portfolio/shared';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLASSIC_SCROLLBARS } from './ci-gap';

// Task 8.2: the ask section, the panel (desktop aside / mobile sheet), the hand-off card. The endpoint is a fake one
// (playwright.config.ts builds with SUPABASE_URL=http://127.0.0.1:4173/__fake-supabase, so the chat client calls .../__fake-supabase/functions/v1/chat) answered with `page.route`
// REPLAYING the recorded transcripts of Task 6.4 (fixtures/*.sse). Notices with no transcript are written by hand, and
// every hand-written event is validated against ChatEventSchema before it is served. `route.fulfill` delivers the whole
// body at once (no chunking): the timing of a stream is covered by the 8.1 unit tests.

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.sse`, import.meta.url), 'utf8');
const CITED = fixture('cited-answer');
const HANDOFF = fixture('handoff');
const SESSION_LIMIT = fixture('session-limit');

const frames = (events: ChatEvent[]) => events.map((e) => `data: ${JSON.stringify(ChatEventSchema.parse(e))}\n\n`).join('');
const done = (over: Partial<Extract<ChatEvent, { type: 'done' }>> = {}): ChatEvent => ({ type: 'done', complete: true, retryable: false, visitorMessages: 1, ...over });
const notice = (kind: Extract<ChatEvent, { type: 'notice' }>['kind'], over: Partial<Extract<ChatEvent, { type: 'done' }>> = {}) =>
  frames([{ type: 'notice', kind }, done({ complete: false, ...over })]);

const OWNER = 'Alex';
const ASIDE = `Chat with ${OWNER}'s assistant`;
const CHIP = 'What did Alex do on the Wishlists migration?';
const SHOT_DIR = process.env['CHAT_SHOT_DIR'];
const shot = async (page: Page, name: string) => {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
};

type Call = { sessionId: string; message: string };
type Reply = string | ((n: number) => string);

/** Answers the fake endpoint. Returns the requests it received (parsed bodies). */
async function mockChat(page: Page, reply: Reply, { delayMs = 0, status = 200 }: { delayMs?: number; status?: number } = {}) {
  const calls: Call[] = [];
  await page.route('**/__fake-supabase/functions/v1/chat**', async (route) => {
    calls.push(JSON.parse(route.request().postData() ?? '{}') as Call);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await route.fulfill({
      status,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
      body: typeof reply === 'function' ? reply(calls.length) : reply,
    });
  });
  return calls;
}

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible(); // hydrated
}

/** D8: after a close the focus is on a real element of the page (the opener, or the ask button / nav button), never on <body>. */
const expectFocusOnAnOpener = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => {
      const a = document.activeElement;
      return !!a && a !== document.body && a.isConnected && !!a.closest('main, header');
    }))
    .toBe(true);
const askButton = (page: Page) => page.getByRole('button', { name: new RegExp(`^ask anything about ${OWNER}'s work$`, 'i') });
const chip = (page: Page) => page.getByRole('button', { name: CHIP });
const panel = (page: Page) => page.getByRole('complementary', { name: ASIDE });
const sheet = (page: Page) => page.getByRole('dialog', { name: ASIDE });
const navAsk = (page: Page) => page.getByRole('banner').getByRole('button', { name: `Ask ${OWNER}'s assistant` });
const input = (page: Page) => page.getByRole('textbox', { name: 'Your question' });
const live = (page: Page) => page.locator('[aria-live="polite"]');

async function ask(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press('Enter');
}

/** Waits for the stepped open animations to finish (axe and screenshots must not see a half-painted header). */
const settled = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().filter((a) => a.playState !== 'finished' && a.effect?.getTiming().iterations !== Infinity).length === 0);

test.describe('static page: the ask section and the lazy chunk (ruling 1)', () => {
  test('the ask section sits right after the hero, with the spec strings', async ({ page }) => {
    await ready(page);
    const order = await page.evaluate(() => {
      const ids = ['top', 'ask', 'experience'].map((id) => document.getElementById(id));
      return ids.map((el, i) => (i === 0 ? true : !!(ids[i - 1]!.compareDocumentPosition(el!) & Node.DOCUMENT_POSITION_FOLLOWING)));
    });
    expect(order).toEqual([true, true, true]);
    await expect(askButton(page)).toBeVisible();
    await expect(page.locator('#ask')).toContainText("Answers come only from Alex's resume and project notes, with sources.");
    const chips = page.locator('#ask .px-chip');
    await expect(chips).toHaveText([CHIP, 'What kind of work does Alex do best?', 'Where is Alex less experienced?']);
    // the ask section is prerendered: it is in the HTML without JavaScript
    const html = await (await page.request.get('/')).text();
    expect(html).toContain('ask anything about Alex');
    expect(html).toContain('Answers come only from Alex');
  });

  test('the chat chunk is NOT requested on load, and IS requested on hover of the ask button', async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await ready(page);
    await page.waitForLoadState('networkidle');
    const chunk = (u: string) => /\/assets\/ChatRoot-[\w-]+\.js/.test(u);
    expect(urls.filter(chunk)).toEqual([]);
    expect(urls.filter((u) => u.includes('__fake-supabase'))).toEqual([]);
    await askButton(page).hover();
    await expect.poll(() => urls.filter(chunk).length).toBe(1);
  });

  test('a chip, the nav ask button and keyboard focus start the download too (and once)', async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await ready(page);
    await page.waitForLoadState('networkidle');
    const chunks = () => urls.filter((u) => /\/assets\/ChatRoot-[\w-]+\.js/.test(u));
    await chip(page).focus();
    await expect.poll(() => chunks().length).toBe(1);
    await navAsk(page).hover();
    await askButton(page).hover();
    await page.waitForTimeout(200);
    expect(chunks().length).toBe(1);
  });

  test('touchstart on an opener starts the download too (a tap has no hover)', async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await ready(page);
    await page.waitForLoadState('networkidle');
    await askButton(page).dispatchEvent('touchstart');
    await expect.poll(() => urls.filter((u) => /\/assets\/ChatRoot-[\w-]+\.js/.test(u)).length).toBe(1);
  });

  test('the nav has an ask button that opens the panel', async ({ page }) => {
    await mockChat(page, CITED);
    await ready(page);
    await navAsk(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
  });
});

test.describe('opening: chips, focus, focus return (D8, D9)', () => {
  test('a chip opens the panel at once with its question pending, then the streamed answer follows', async ({ page }) => {
    const calls = await mockChat(page, CITED, { delayMs: 500 });
    await ready(page);
    await chip(page).click();
    await expect(panel(page)).toBeVisible();
    // the user's question comes first, with the blinking cursor while the answer is on its way
    await expect(panel(page).locator('.chat-user').first()).toContainText(CHIP);
    await expect(page.getByTestId('chat-cursor')).toBeVisible();
    await shot(page, 'waiting');
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await expect(page.getByTestId('chat-cursor')).toHaveCount(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.message).toBe(CHIP);
    expect(calls[0]!.sessionId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a COLD open (chunk not yet loaded) shows the placeholder with the pending question, loses no click and sends once', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await page.route('**/assets/ChatRoot-*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 1800));
      await route.continue();
    });
    await ready(page);
    await chip(page).click();
    // before the chunk arrives: a placeholder in the same frame, the question shown, nothing sent yet
    const placeholder = page.locator('[data-chat-placeholder]');
    await expect(placeholder).toBeVisible();
    await expect(placeholder).toContainText(CHIP);
    expect(calls).toHaveLength(0);
    await settled(page);
    const before = await placeholder.boundingBox();
    // then the real panel: same place and size (no layout jump), the question sent exactly once
    await expect(placeholder).toHaveCount(0, { timeout: 8000 });
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    const after = await panel(page).boundingBox();
    expect(after!.x).toBeCloseTo(before!.x, 0);
    expect(after!.width).toBeCloseTo(before!.width, 0);
    expect(calls).toHaveLength(1);
  });

  test('closing the placeholder (Esc or the close button) while the chunk is still loading returns the focus to an opener, not <body>', async ({ page }) => {
    await mockChat(page, CITED);
    await page.route('**/assets/ChatRoot-*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue();
    });
    await ready(page);
    await askButton(page).click();
    const placeholder = page.locator('[data-chat-placeholder]');
    await expect(placeholder).toBeVisible();
    await expect(placeholder).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(placeholder).toHaveCount(0);
    await expectFocusOnAnOpener(page);
    await askButton(page).click();
    await expect(placeholder).toBeVisible();
    await page.getByRole('button', { name: 'Close chat' }).click();
    await expect(placeholder).toHaveCount(0);
    await expectFocusOnAnOpener(page);
  });

  test('after a cold open the slide plays again on the next open (the instant swap is for the first one only)', async ({ page }) => {
    await mockChat(page, CITED);
    await page.route('**/assets/ChatRoot-*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 1200));
      await route.continue();
    });
    await ready(page);
    await chip(page).click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme', { timeout: 8000 });
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await settled(page);
    await askButton(page).click();
    expect(await panel(page).evaluate((el) => el.getAnimations().some((a) => (a as CSSAnimation).animationName === 'chat-in'))).toBe(true);
  });

  test('if the chat chunk cannot be downloaded: an honest message, the contact card, and Try again works', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await page.route('**/assets/ChatRoot-*.js', (route) => route.abort());
    await ready(page);
    await chip(page).click();
    const failure = page.getByRole('alert');
    await expect(failure).toContainText('The chat could not be loaded');
    await expect(page.getByTestId('handoff-card')).toBeVisible();
    expect(calls).toHaveLength(0);
    // it can be closed (and reopened) even in this state
    await page.getByRole('button', { name: 'Close chat' }).click();
    await expect(failure).toHaveCount(0);
    await expectFocusOnAnOpener(page); // not <body>: the close button's view is gone, the focus went back (D8)
    await chip(page).click();
    await expect(failure).toBeVisible();
    await page.keyboard.press('Escape'); // Esc closes it too, and returns the focus the same way
    await expect(failure).toHaveCount(0);
    await expectFocusOnAnOpener(page);
    await chip(page).click();
    await expect(failure).toBeVisible();
    await page.unroute('**/assets/ChatRoot-*.js');
    await page.getByRole('button', { name: 'Try again' }).click();
    // the question of the chip that was clicked is still sent once the chat is there (no lost click)
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme', { timeout: 8000 });
    expect(calls.map((c) => c.message)).toEqual([CHIP]);
  });

  test('double-clicking a chip sends exactly one request (Review Focus 1)', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await ready(page);
    await chip(page).dblclick();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await page.waitForTimeout(300);
    expect(calls).toHaveLength(1);
  });

  test('Enter on a focused chip opens the panel and sends its question once (keyboard)', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await ready(page);
    await chip(page).focus();
    await page.keyboard.press('Enter');
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await expect(input(page)).toBeFocused();
    await page.waitForTimeout(300);
    expect(calls).toHaveLength(1);
  });

  test('double-clicking the ask prompt opens once and sends nothing', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await ready(page);
    await askButton(page).dblclick();
    await expect(panel(page)).toBeVisible();
    await page.waitForTimeout(200);
    expect(calls).toHaveLength(0);
  });

  test('the ask button opens the panel with focus in the input; Esc closes it and returns focus to the ask button', async ({ page }) => {
    await mockChat(page, CITED);
    await ready(page);
    await askButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(askButton(page)).toBeFocused();
  });

  test('Esc after a chip returns focus to the chip (the section was swapped while the panel was open)', async ({ page }) => {
    await mockChat(page, CITED);
    await ready(page);
    await chip(page).click();
    await expect(input(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(chip(page)).toBeFocused();
  });

  test('the nav ask button gets its focus back too; the close button also closes', async ({ page }) => {
    await ready(page);
    const nav = navAsk(page);
    await nav.click();
    await panel(page).getByRole('button', { name: 'Close chat' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(nav).toBeFocused();
  });

  test('when the opener is gone ("go to chat"), focus goes to the restored ask button, never <body>', async ({ page }) => {
    await ready(page);
    await askButton(page).click();
    await expect(page.getByRole('button', { name: 'go to chat' })).toBeVisible();
    await page.getByRole('button', { name: 'go to chat' }).click();
    await expect(input(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(askButton(page)).toBeFocused();
  });

  test('opening never happens on focus alone (WCAG 3.2.1)', async ({ page }) => {
    await ready(page);
    await askButton(page).focus();
    await page.waitForTimeout(250);
    await expect(page.locator('aside[aria-label]')).toHaveCount(0);
  });
});

test.describe('desktop: a NON-modal panel that pushes the page (D4, D8, ruling 3)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the page is pushed (no overlap), stays usable, nothing is trapped or locked, and the ask section turns dashed', async ({ page }) => {
    test.skip(!!CLASSIC_SCROLLBARS, CLASSIC_SCROLLBARS);
    await mockChat(page, CITED);
    await ready(page);
    const mainBefore = (await page.locator('main').boundingBox())!;
    await askButton(page).click();
    await expect(panel(page)).toBeVisible();
    await settled(page);
    const aside = (await panel(page).boundingBox())!;
    const mainAfter = (await page.locator('main').boundingBox())!;
    expect(mainAfter.width).toBeLessThan(mainBefore.width);
    expect(mainAfter.x + mainAfter.width).toBeLessThanOrEqual(aside.x + 1); // no overlap
    expect(aside.x + aside.width).toBeCloseTo(1280 - (await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth)), 0);
    expect(aside.height).toBeCloseTo(800, 0);

    // no modal: no aria-hidden page, no scroll lock, no dialog role, the page scrolls with the wheel
    expect(await page.locator('[aria-hidden="true"][data-aria-hidden]').count()).toBe(0);
    expect(await page.evaluate(() => document.body.hasAttribute('data-scroll-locked'))).toBe(false);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.mouse.move(300, 400);
    await page.mouse.wheel(0, 600);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    await page.evaluate(() => window.scrollTo(0, 0));

    // the page behind is clickable: a nav link scrolls to its section while the chat stays open
    await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: 'skills' }).click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    await expect(panel(page)).toBeVisible();

    // no focus trap: Tab from the last control of the panel leaves it
    await input(page).focus();
    await page.getByRole('button', { name: 'ask', exact: true }).last().focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('aside[aria-label]'))).toBe(false);

    // the ask section is in its dashed "open" state
    await page.evaluate(() => window.scrollTo(0, 0));
    const ask = page.locator('#ask');
    await expect(ask).toContainText('chat is open in the panel');
    await expect(ask.getByRole('button', { name: 'go to chat' })).toBeVisible();
    expect(await ask.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed');
    await expect.poll(() => ask.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toMatch(/, 0\)$/);
    expect(await ask.evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe('0px');
    await shot(page, 'desktop-open-empty');
  });

  test('closing restores the page width and the ask section', async ({ page }) => {
    await ready(page);
    const before = (await page.locator('main').boundingBox())!.width;
    await askButton(page).click();
    await settled(page);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await page.locator('main').boundingBox())!.width).toBeCloseTo(before, 0);
    await expect(page.locator('#ask .ask-go')).toBeHidden();
    await expect(askButton(page)).toBeVisible();
    await expect(chip(page)).toBeVisible();
    await expect(panel(page)).toBeHidden();
    expect(await page.locator('aside[aria-label]').evaluate((el) => (el as HTMLElement).inert)).toBe(true);
  });

  test('the header pings twice, the arrow nudges three times, the panel moves with --move (stepped)', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      const w = window as unknown as { __anims: [string, number, string, number][] };
      w.__anims = [];
      document.addEventListener(
        'animationstart',
        (e) => {
          const a = (e.target as Element).getAnimations().find((x) => (x as CSSAnimation).animationName === e.animationName);
          const t = a?.effect?.getComputedTiming();
          w.__anims.push([e.animationName, t?.iterations ?? 0, getComputedStyle(e.target as Element).animationTimingFunction, Number(t?.delay ?? 0)]);
        },
        true,
      );
    });
    await askButton(page).click();
    await expect(panel(page)).toBeVisible();
    await settled(page);
    const anims = await page.evaluate(() => (window as unknown as { __anims: [string, number, string, number][] }).__anims);
    const by = (name: string) => anims.find((a) => a[0] === name);
    expect(by('chat-in')?.[1]).toBe(1);
    expect(by('chat-in')?.[2]).toMatch(/steps\(6/);
    expect(by('chat-ping')?.[1]).toBe(2);
    expect(by('chat-ping')?.[3]).toBeGreaterThan(0); // the blinks wait for the slide to finish
    expect(by('ask-nudge')?.[1]).toBe(3);
    expect(by('ask-nudge')?.[2]).toMatch(/steps\(2/);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    for (const width of [1280, 1440]) {
      test(`the panel header's bottom rule sits on the site header's bottom border (${width}px, ${colorScheme})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.emulateMedia({ colorScheme });
        await mockChat(page, CITED);
        await ready(page);
        await askButton(page).click();
        await expect(input(page)).toBeEnabled(); // the real panel, not the placeholder
        await settled(page);
        const bottoms = await page.evaluate(() => ({
          site: document.querySelector('body header')!.getBoundingClientRect().bottom,
          panel: document.querySelector('aside > .chat-header')!.getBoundingClientRect().bottom,
        }));
        expect(bottoms.panel).toBe(bottoms.site);
      });
    }
  }

  test('the header ping never plays on the placeholder or the failed panel; a cold open pings once, on the real header', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __pings: string[] };
      w.__pings = [];
      document.addEventListener(
        'animationstart',
        (e) => {
          if (e.animationName !== 'chat-ping') return;
          const el = e.target as Element;
          w.__pings.push(el.closest('[data-chat-placeholder]') ? 'placeholder' : el.closest('[data-chat-failed]') ? 'failed' : 'panel');
        },
        true,
      );
    });
    const pings = () => page.evaluate(() => (window as unknown as { __pings: string[] }).__pings);
    await mockChat(page, CITED);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await page.route('**/assets/ChatRoot-*.js', async (route) => {
      await gate;
      await route.continue();
    });
    await ready(page);
    await chip(page).click();
    const placeholder = page.locator('[data-chat-placeholder]');
    await expect(placeholder).toBeVisible();
    await settled(page);
    expect(await pings()).toEqual([]); // the placeholder never blinks
    release();
    await expect(placeholder).toHaveCount(0);
    await expect(input(page)).toBeEnabled();
    await settled(page);
    expect(await pings()).toEqual(['panel']);
  });

  test('the failed panel never pings', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __pings: number };
      w.__pings = 0;
      document.addEventListener('animationstart', (e) => void (e.animationName === 'chat-ping' && w.__pings++), true);
    });
    await mockChat(page, CITED);
    await page.route('**/assets/ChatRoot-*.js', (route) => route.abort());
    await ready(page);
    await chip(page).click();
    await expect(page.locator('[data-chat-failed]')).toBeVisible();
    await settled(page);
    expect(await page.evaluate(() => (window as unknown as { __pings: number }).__pings)).toBe(0);
    expect(await page.locator('[data-chat-failed] > .chat-header').evaluate((el) => el.getAnimations().length)).toBe(0);
  });

  test('reduced motion: nothing animates on the panel, the arrow or the header', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ready(page);
    await askButton(page).click();
    await expect(panel(page)).toBeVisible();
    expect(await panel(page).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await page.locator('.ask-go-arrow').evaluate((el) => el.getAnimations().length)).toBe(0);
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).length)).toBe(0);
  });

  test('control: with motion allowed the panel does animate', async ({ page }) => {
    await ready(page);
    await askButton(page).click();
    expect(await panel(page).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBeGreaterThan(0);
  });

  for (const width of [1024, 1280]) {
    test(`no horizontal scroll with the panel open at ${width}px (light and dark)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockChat(page, CITED);
      await ready(page);
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
        await page.evaluate((t) => (document.documentElement.dataset['theme'] = t), theme);
        if (theme === 'light') {
          await chip(page).click();
          await expect(panel(page)).toContainText('Senior Software Engineer');
        }
        await settled(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), theme).toBe(true);
      }
    });
  }
});

test.describe('conversation: citations, announcements, persistence (D8, D15)', () => {
  test('citation buttons are named "Source n: slug", scroll to the section and flash it', async ({ page }) => {
    await mockChat(page, CITED);
    await ready(page);
    await chip(page).click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    const sources = panel(page).getByRole('list', { name: 'Sources' }).getByRole('button');
    await expect(sources).toHaveCount(1); // the recorded answer cites four passages of one section: one chip
    await expect(sources.first()).toHaveAccessibleName('Source 1: experience-acme');
    await shot(page, 'desktop-answer-citations');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await sources.first().click();
    const target = page.locator('#experience-acme');
    await expect(target).toHaveAttribute('data-chat-flash', '');
    await expect.poll(async () => page.evaluate(() => Math.round(document.getElementById('experience-acme')!.getBoundingClientRect().top))).toBeLessThan(200);
    expect(await page.evaluate(() => document.getElementById('experience-acme')!.getBoundingClientRect().top)).toBeGreaterThan(40); // below the sticky header
    await expect(panel(page)).toBeVisible(); // the panel stays open on desktop
    await shot(page, 'citation-flash');
    await expect(target).not.toHaveAttribute('data-chat-flash', '', { timeout: 4000 });
  });

  test('one chip per page section: three citations of one section and one of another show two chips, each scrolls to its own section', async ({ page }) => {
    const text = (t: string): ChatEvent => ({ type: 'text', text: t });
    const cite = (n: number, slug: string, anchor: string): ChatEvent => ({ type: 'citation', n, slug, anchor, citedText: `Passage ${n}.` });
    await mockChat(page, frames([text('Alex worked at Acme and built Wishlists.'), cite(1, 'experience-acme', 'experience-acme'), cite(2, 'project-wishlists', 'project-wishlists'), cite(3, 'experience-acme', 'experience-acme'), cite(4, 'experience-acme', 'experience-acme'), done()]));
    await ready(page);
    await chip(page).click();
    await expect(panel(page)).toContainText('Alex worked at Acme');
    const sources = panel(page).getByRole('list', { name: 'Sources' }).getByRole('button');
    await expect(sources).toHaveCount(2);
    await expect(sources.nth(0)).toHaveText('[1]');
    await expect(sources.nth(0)).toHaveAccessibleName('Source 1: experience-acme');
    await expect(sources.nth(1)).toHaveText('[2]');
    await expect(sources.nth(1)).toHaveAccessibleName('Source 2: project-wishlists');
    await sources.nth(0).click();
    await expect(page.locator('#experience-acme')).toHaveAttribute('data-chat-flash', '');
    await sources.nth(1).click();
    await expect(page.locator('#project-wishlists')).toHaveAttribute('data-chat-flash', '');
    await expect.poll(async () => page.evaluate(() => Math.round(document.getElementById('project-wishlists')!.getBoundingClientRect().top))).toBeLessThan(200);
  });

  test('reduced motion: the flash is a static outline, scrolling is instant', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockChat(page, CITED);
    await ready(page);
    await chip(page).click();
    await panel(page).getByRole('button', { name: 'Source 1: experience-acme' }).click();
    const target = page.locator('#experience-acme');
    await expect(target).toHaveAttribute('data-chat-flash', '');
    expect(await target.evaluate((el) => ({ n: el.getAnimations().length, outline: getComputedStyle(el).outlineStyle }))).toEqual({ n: 0, outline: 'solid' });
  });

  test('a source with no place on the page (anchor null) shows its cited text in an accessible disclosure; Esc closes it first', async ({ page }) => {
    const quote = 'Alex prefers small, reviewed changes and writes the design down first.';
    await mockChat(page, frames([{ type: 'text', text: 'Alex prefers small changes.' }, { type: 'citation', n: 1, slug: 'how-i-work', anchor: null, citedText: quote }, done()]));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'How does Alex work?');
    const cite = panel(page).getByRole('button', { name: 'Source 1: how-i-work' });
    await expect(cite).toHaveAttribute('aria-expanded', 'false');
    await cite.click();
    await expect(cite).toHaveAttribute('aria-expanded', 'true');
    const q = page.getByTestId('citation-quote');
    await expect(q).toContainText(quote);
    expect(await cite.getAttribute('aria-controls')).toBe(await q.getAttribute('id'));
    await shot(page, 'citation-tooltip');
    await page.keyboard.press('Escape'); // closes the quote first
    await expect(q).toHaveCount(0);
    await expect(cite).toBeFocused();
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Escape'); // then the panel
    await expect(panel(page)).toBeHidden();
  });

  test('a source whose anchor does not exist on this page is a disclosure from the start (aria-expanded), not only after the click', async ({ page }) => {
    await mockChat(page, frames([{ type: 'text', text: 'See notes.' }, { type: 'citation', n: 1, slug: 'project-gone', anchor: 'no-such-section', citedText: 'The gone project.' }, done()]));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Which projects?');
    const cite = panel(page).getByRole('button', { name: 'Source 1: project-gone' });
    await expect(cite).toHaveAttribute('aria-expanded', 'false');
    await cite.click();
    await expect(cite).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('citation-quote')).toContainText('The gone project.');
  });

  test('the answer is announced once, by a polite live region, when the turn is done', async ({ page }) => {
    await mockChat(page, CITED, { delayMs: 300 });
    await ready(page);
    await chip(page).click();
    await expect(live(page)).toHaveText('', { timeout: 200 }).catch(() => undefined);
    await expect(page.getByTestId('chat-cursor')).toBeVisible();
    expect(await live(page).first().innerText()).toBe(''); // nothing announced while it waits
    await expect(page.getByTestId('chat-cursor')).toHaveCount(0);
    const text = (await panel(page).locator('.chat-answer').innerText()).replace(/^Assistant:\s*/, '').trim();
    expect(text).toContain('Senior Software Engineer at Acme');
    await expect(live(page).first()).toHaveText(text);
    expect(await panel(page).locator('.chat-log').getAttribute('aria-live')).toBeNull(); // the log itself is not live
  });

  test('a busy turn after an answer announces the notice only, not the previous answer again', async ({ page }) => {
    await mockChat(page, (n) => (n === 1 ? CITED : notice('busy')));
    await ready(page);
    await chip(page).click();
    await expect(page.getByTestId('chat-cursor')).toHaveCount(0);
    await expect(live(page).first()).toContainText('Senior Software Engineer at Acme');
    await ask(page, 'Second question');
    await expect(live(page).first()).toHaveText('Still answering your last question…');
  });

  test('a server one deploy ahead (an extra field on done) still completes the answer', async ({ page }) => {
    const body = frames([{ type: 'text', text: 'All good.' }]) + 'data: {"type":"done","complete":true,"retryable":false,"visitorMessages":1,"newField":1}\n\n';
    await mockChat(page, body);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Hello?');
    await expect(panel(page)).toContainText('All good.');
    await expect(panel(page)).not.toContainText('cut off');
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(0);
  });

  test('Enter sends, Shift+Enter is a new line, the counter counts code points', async ({ page }) => {
    const calls = await mockChat(page, frames([{ type: 'text', text: 'ok' }, done()]));
    await ready(page);
    await askButton(page).click();
    await expect(input(page)).toBeEnabled(); // the real panel, not the placeholder
    await expect(input(page)).toHaveAttribute('enterkeyhint', 'send');
    await input(page).pressSequentially('line one');
    await input(page).press('Shift+Enter');
    await input(page).pressSequentially('😀 two');
    expect(calls).toHaveLength(0);
    await expect(panel(page)).toContainText(`/${LIMITS.maxMessageChars}`);
    await expect(panel(page).locator('.px-field-counter')).toHaveText(`${[...'line one\n😀 two'].length}/${LIMITS.maxMessageChars}`);
    await input(page).press('Enter');
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0]!.message).toBe('line one\n😀 two');
    await expect(input(page)).toHaveValue('');
    await expect(input(page)).toBeFocused();
  });

  test('the conversation persists across close and reopen (D8) and a close during streaming does not abort the answer (ruling 2)', async ({ page }) => {
    const calls = await mockChat(page, CITED, { delayMs: 800 });
    await ready(page);
    await chip(page).click();
    await expect(page.getByTestId('chat-cursor')).toBeVisible();
    await page.keyboard.press('Escape'); // close WHILE the answer is on its way
    await expect(panel(page)).toBeHidden();
    await page.waitForTimeout(1200);
    await askButton(page).click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await expect(panel(page).getByRole('list', { name: 'Sources' }).getByRole('button')).toHaveCount(1); // four citations of one section
    // a cancelled run would leave a cut-off or missing answer and an "unavailable" notice
    await expect(panel(page).locator('.chat-cut, .chat-notice')).toHaveCount(0);
    expect(calls).toHaveLength(1);
    // the next question appends to the same conversation
    await ask(page, 'And before that?');
    await expect.poll(() => calls.length).toBe(2);
    await expect(panel(page).locator('.chat-user')).toHaveCount(2);
  });

  test('a chip clicked while the panel is closed appends to the conversation', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await ready(page);
    await chip(page).click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'What kind of work does Alex do best?' }).click();
    await expect.poll(() => calls.length).toBe(2);
    await expect(panel(page).locator('.chat-user')).toHaveCount(2);
  });
});

test.describe('XSS (Review Focus 4): model and corpus text is only ever text', () => {
  test('markup, markdown and javascript: links in an answer render literally', async ({ page }) => {
    const dialogs: string[] = [];
    page.on('dialog', async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    const img = '<img src=x onerror=alert(1)>';
    const md = '[x](javascript:alert(1))';
    await mockChat(
      page,
      frames([
        { type: 'text', text: `${img} and ` },
        { type: 'text', text: md },
        { type: 'citation', n: 1, slug: '<b>bold</b>', anchor: 'x" onmouseover="alert(1)', citedText: '<script>alert(2)</script> <a href="javascript:alert(3)">z</a>' },
        { type: 'citation', n: 2, slug: 'profile', anchor: '<img src=x onerror=alert(4)>', citedText: '<svg onload=alert(5)>' },
        done(),
      ]),
    );
    await ready(page);
    await askButton(page).click();
    await ask(page, `${img} ${md}`);
    await expect(panel(page)).toContainText(img);
    await expect(panel(page)).toContainText(md);
    // the visitor's own text is a text node too
    await expect(panel(page).locator('.chat-user')).toContainText(img);
    // an invalid anchor never reaches the DOM as anything but a quote: no scroll target, text shown literally
    await panel(page).getByRole('button', { name: 'Source 1: <b>bold</b>' }).click();
    await expect(page.getByTestId('citation-quote')).toContainText('<script>alert(2)</script>');
    await page.keyboard.press('Escape');
    await panel(page).getByRole('button', { name: 'Source 2: profile' }).click();
    await expect(page.getByTestId('citation-quote')).toContainText('<svg onload=alert(5)>');
    await shot(page, 'xss-literal');

    expect(await page.locator('img').count()).toBe(0);
    expect(await page.locator('a[href^="javascript" i]').count()).toBe(0);
    expect(await page.locator('script:not([src]):has-text("alert")').count()).toBe(0);
    expect(await page.locator('svg[onload], [onerror], [onmouseover]').count()).toBe(0);
    expect(await page.evaluate(() => document.querySelector('aside')!.querySelectorAll('*').length)).toBeLessThan(200);
    await page.waitForTimeout(300);
    expect(dialogs).toEqual([]);
  });
});

test.describe('hand-off card, notices and limits (D16)', () => {
  test('a handoff event shows ONE card: the lead, "Say hi?", LinkedIn and Email (mailto with the subject and the encoded question), nothing else', async ({ page }) => {
    await mockChat(page, HANDOFF);
    await ready(page);
    await askButton(page).click();
    const question = 'Did Alex work at Google? 100% & more';
    await ask(page, question);
    const card = panel(page).getByTestId('handoff-card');
    await expect(card).toBeVisible();
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(1);
    await expect(card.getByText(`Reach ${OWNER} directly`)).toBeVisible();
    await expect(card.getByRole('button')).toHaveText(['Say hi?']);
    await expect(card.getByRole('button', { name: /copy email|Email Alex/ })).toHaveCount(0);
    await expect(card.getByRole('link')).toHaveText(['LinkedIn', 'Email']);
    const email = card.getByRole('link', { name: 'Email', exact: true });
    const href = (await email.getAttribute('href'))!;
    expect(href.startsWith('mailto:alex@example.com?')).toBe(true);
    expect(href).toContain('subject=Question%20from%20your%20portfolio');
    expect(href).toContain(`body=${encodeURIComponent(question)}`);
    expect(href).toContain('%26'); // the & of the question is encoded, so it cannot start another header
    const linkedin = card.getByRole('link', { name: 'LinkedIn' });
    await expect(linkedin).toHaveAttribute('href', 'https://example.com/alex-example/linkedin');
    await expect(linkedin).toHaveAttribute('rel', /noopener/);
    await expect(linkedin).toHaveAttribute('rel', /noreferrer/);
    await expect(linkedin).toHaveAttribute('target', '_blank');
    await expect(email).not.toHaveAttribute('target', /.*/);
    await shot(page, 'handoff-card');
  });

  test('Say hi? in the card: copies with the clipboard API and says so, the bubble is not clipped by the panel; without the API the address is selected and the note says what to do', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:4173' });
    await mockChat(page, HANDOFF);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Google?');
    const card = panel(page).getByTestId('handoff-card');
    await card.getByRole('button', { name: 'Say hi?' }).click();
    await expect(card.getByRole('status')).toHaveText('Email address copied.');
    await expect(card.getByRole('button', { name: 'alex@example.com' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('alex@example.com');
    // with room on the right the body extends right of the tail, inside the scrolling log (not cut off), the tip on the button's top border
    const bubble = card.locator('.say-bubble');
    await expect(bubble).toHaveAttribute('data-side', 'right');
    const box = (await bubble.boundingBox())!;
    const tail = (await bubble.locator('.say-tail').boundingBox())!;
    const button = (await card.getByRole('button', { name: 'alex@example.com' }).boundingBox())!;
    const log = (await panel(page).locator('.chat-log').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(button.x + button.width - 16);
    expect(box.x + box.width).toBeLessThanOrEqual(log.x + log.width);
    expect(box.y).toBeGreaterThanOrEqual(log.y);
    expect(Math.abs(tail.y + tail.height - button.y)).toBeLessThanOrEqual(1);
    expect(tail.x).toBeGreaterThanOrEqual(button.x + button.width - 8);
    expect(tail.x + 4).toBeLessThanOrEqual(button.x + button.width + 1);
    const rule = (await card.boundingBox())!; // the dashed rule is the card's top border (2px)
    expect(box.y).toBeGreaterThan(rule.y + 2 + 2);
    expect(box.y + box.height).toBeLessThan(button.y + 1);
    await shot(page, 'handoff-card-open');

    // no clipboard API (insecure context / denied): never silent
    await expect(card.locator('.say-bubble')).toHaveCount(0, { timeout: 12_000 }); // the return, after the hold
    await expect.poll(() => card.getByRole('button').evaluate((e) => e.style.minWidth)).toBe(''); // idle again
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
    await card.getByRole('button', { name: 'Say hi?' }).click();
    await expect(card.getByRole('status')).toContainText('The address is selected');
    await expect(card.locator('.say-bubble')).toHaveCount(0);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('alex@example.com');
  });

  test('the card order is the button, the lead under it, then the links; the gap under the rule equals the gap above the links; the open bubble overlaps nothing and moves nothing', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:4173' });
    await mockChat(page, HANDOFF);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Google?');
    const card = panel(page).getByTestId('handoff-card');
    const button = card.getByRole('button', { name: 'Say hi?' });
    const lead = card.locator('.chat-card-lead');
    const actions = card.locator('.chat-card-actions');
    const order = await card.evaluate((root) => {
      const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      const [btn, lead, links] = [root.querySelector('.say-btn')!, root.querySelector('.chat-card-lead')!, root.querySelector('.chat-card-actions')!];
      return [before(btn, lead), before(lead, links)];
    });
    expect(order).toEqual([true, true]);
    const rule = (await card.boundingBox())!; // the dashed rule is the card's top border (2px)
    const geometry = async (b: typeof button) => ({ btn: (await b.boundingBox())!, lead: (await lead.boundingBox())!, actions: (await actions.boundingBox())! });
    const before = await geometry(button);
    expect(Math.abs(before.btn.y - (rule.y + 2) - (before.actions.y - (before.lead.y + before.lead.height)))).toBeLessThanOrEqual(1);
    expect(before.lead.y - (before.btn.y + before.btn.height)).toBeGreaterThanOrEqual(12);
    await button.click();
    const open = card.locator('.say-bubble');
    await expect(open).toHaveText('copied');
    const after = await geometry(card.getByRole('button', { name: 'alex@example.com' }));
    expect({ y: after.btn.y, lead: after.lead, actions: after.actions }).toEqual({ y: before.btn.y, lead: before.lead, actions: before.actions });
    const bubbleBox = (await open.boundingBox())!;
    expect(bubbleBox.y).toBeGreaterThan(rule.y + 2 + 2); // clear of the dashed rule
    expect(bubbleBox.y + bubbleBox.height).toBeLessThan(before.btn.y + 1);
  });

  test('the card belongs to the turn that triggered it: Q1 handoff, then Q2 answered normally -> the card stays under Q1 with Q1 in the mailto, Q2 has no card', async ({ page }) => {
    const calls = await mockChat(page, (n) => (n === 1 ? HANDOFF : CITED));
    await ready(page);
    await askButton(page).click();
    const q1 = 'Did Alex work at Google?';
    const q2 = 'What did Alex do on the Wishlists migration?';
    await ask(page, q1);
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await ask(page, q2);
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    expect(calls.map((c) => c.message)).toEqual([q1, q2]);
    // exactly one card, and it sits between the first answer and the second question
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(1);
    const order = await panel(page).locator('.chat-log').evaluate((log) =>
      [...log.querySelectorAll('.chat-msg, [data-testid="handoff-card"]')].map((el) => (el.matches('.chat-user') ? 'user' : el.matches('.chat-msg') ? 'answer' : 'card')),
    );
    expect(order).toEqual(['user', 'answer', 'card', 'user', 'answer']);
    // and it still pre-fills Q1 (the unanswered one), not Q2
    const href = (await panel(page).getByRole('link', { name: 'Email', exact: true }).getAttribute('href'))!;
    expect(href).toContain(`body=${encodeURIComponent(q1)}`);
    expect(href).not.toContain(encodeURIComponent('Wishlists'));
    // a later handoff gets its own card
    await page.unroute('**/__fake-supabase/functions/v1/chat**');
    await mockChat(page, HANDOFF);
    await ask(page, 'And Rust?');
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(2);
  });

  test('a handoff event AND an unavailable notice in one turn still show one card', async ({ page }) => {
    await mockChat(page, frames([{ type: 'handoff', reason: 'judgement' }, { type: 'notice', kind: 'unavailable' }, done({ complete: false, retryable: false })]));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Is Alex senior?');
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(1);
  });

  test('session_limit (recorded): input disabled, the limit message, the card', async ({ page }) => {
    await mockChat(page, SESSION_LIMIT);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'one more?');
    await expect(input(page)).toBeDisabled();
    await expect(panel(page).getByRole('button', { name: 'ask', exact: true })).toBeDisabled();
    await expect(panel(page)).toContainText('This chat has reached its limit. Please reach Alex directly.');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await shot(page, 'notice-session-limit');
  });

  test('session_limit survives a reload: still closed, the limit message and the card', async ({ page }) => {
    await mockChat(page, SESSION_LIMIT);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'one more?');
    await expect(input(page)).toBeDisabled();
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    await askButton(page).click();
    await expect(input(page)).toBeDisabled();
    await expect(panel(page)).toContainText('This chat has reached its limit. Please reach Alex directly.');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
  });

  test('a handoff card survives a reload: the transcript and the card come back under the same answer, and Say hi? works', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:4173' });
    await mockChat(page, HANDOFF);
    await ready(page);
    await askButton(page).click();
    const question = 'Did Alex work at Google?';
    await ask(page, question);
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    await askButton(page).click();
    await expect(panel(page).locator('.chat-user')).toContainText(question);
    await expect(input(page)).toBeEnabled();
    const card = panel(page).getByTestId('handoff-card');
    await expect(card).toHaveCount(1);
    const order = await panel(page).locator('.chat-log').evaluate((log) =>
      [...log.querySelectorAll('.chat-msg, [data-testid="handoff-card"]')].map((el) => (el.matches('.chat-user') ? 'user' : el.matches('.chat-msg') ? 'answer' : 'card')),
    );
    expect(order).toEqual(['user', 'answer', 'card']);
    const href = (await card.getByRole('link', { name: 'Email', exact: true }).getAttribute('href'))!;
    expect(href).toContain(`body=${encodeURIComponent(question)}`);
    await card.getByRole('button', { name: 'Say hi?' }).click();
    await expect(card.getByRole('status')).toHaveText('Email address copied.');
  });

  test('a card at the top of an empty conversation (rate limited first turn) survives a reload', async ({ page }) => {
    await mockChat(page, notice('rate_limited'));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'What does Alex do?');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    await askButton(page).click();
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(1);
    await expect(panel(page).locator('.chat-user')).toHaveCount(0);
    await expect(input(page)).toBeEnabled();
  });

  test('a tampered cards key does not break the panel: the transcript stays, no card', async ({ page }) => {
    await mockChat(page, HANDOFF);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Did Alex work at Google?');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    for (const bad of ['{not json', '{"a":1}', JSON.stringify([{ kind: 'x', turnId: 1 }, null, 'y'])]) {
      await page.evaluate((v) => sessionStorage.setItem('portfolio.chat.cards', v), bad);
      await page.reload();
      await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
      await askButton(page).click();
      await expect(panel(page).locator('.chat-user')).toContainText('Did Alex work at Google?');
      await expect(input(page)).toBeEnabled();
      await expect(panel(page).getByTestId('handoff-card')).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
  });

  test('after the limit the focus stays in the panel (the disabled input hands it to the conversation), also when reopened', async ({ page }) => {
    await mockChat(page, SESSION_LIMIT);
    await ready(page);
    await askButton(page).click();
    await ask(page, 'one more?');
    await expect(input(page)).toBeDisabled();
    await expect(panel(page).getByRole('region', { name: 'Conversation' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(askButton(page)).toBeFocused();
    await askButton(page).click();
    await expect(panel(page).getByRole('region', { name: 'Conversation' })).toBeFocused();
  });

  test('spend_cap: paused message, closed input, card', async ({ page }) => {
    await mockChat(page, notice('spend_cap'));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'hello?');
    await expect(panel(page)).toContainText('The chat has paused for now. Please reach Alex directly.');
    await expect(input(page)).toBeDisabled();
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
  });

  test('rate_limited is NOT closed: notice, the contact line, the input enabled, the question put back', async ({ page }) => {
    await mockChat(page, notice('rate_limited'));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'What does Alex do?');
    await expect(panel(page)).toContainText('too many questions from your network');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await expect(input(page)).toBeEnabled();
    await expect(input(page)).toHaveValue('What does Alex do?');
    await expect(panel(page).locator('.chat-user')).toHaveCount(0); // the rejected bubble is gone
    await shot(page, 'notice-rate-limited');
  });

  test('busy: "Still answering your last question…", the draft is kept in the input, no card', async ({ page }) => {
    await mockChat(page, notice('busy'));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'Second question');
    await expect(panel(page)).toContainText('Still answering your last question…');
    await expect(input(page)).toHaveValue('Second question');
    await expect(panel(page).getByTestId('handoff-card')).toHaveCount(0);
  });

  test('unavailable and retryable: a Retry button whose copy says it uses a message; the retry is user-initiated only', async ({ page }) => {
    const calls = await mockChat(page, (n) => (n === 1 ? notice('unavailable', { retryable: true }) : CITED));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'What did Alex do on the Wishlists migration?');
    const retry = panel(page).getByRole('button', { name: /Retry/ });
    await expect(retry).toBeVisible();
    await expect(retry).toContainText('uses one message');
    await expect(panel(page)).toContainText('counts as one of your messages');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(calls).toHaveLength(1); // nothing retried on its own
    await shot(page, 'notice-unavailable');
    await retry.click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.message).toBe(calls[0]!.message);
  });

  test('an HTTP failure is "unavailable" too (a 503 offers Retry), a 403 does not', async ({ page }) => {
    await mockChat(page, '', { status: 503 });
    await ready(page);
    await askButton(page).click();
    await ask(page, 'hello there');
    await expect(panel(page).getByRole('button', { name: /Retry/ })).toBeVisible();
    await page.unrouteAll();
    await mockChat(page, '', { status: 403 });
    await page.reload();
    await expect(page.getByRole('button', { name: /^Switch to/ })).toBeVisible();
    await askButton(page).click();
    await ask(page, 'hello there');
    await expect(panel(page)).toContainText('The assistant could not answer that just now. Please reach Alex directly.');
    await expect(panel(page).getByRole('button', { name: /Retry/ })).toHaveCount(0);
  });

  test('the nudge message adds a gentle contact line and the card, and answers continue', async ({ page }) => {
    await mockChat(page, frames([{ type: 'text', text: 'Nudge answer.' }, { type: 'notice', kind: 'nudge' }, done({ visitorMessages: 3 })]));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'third');
    await expect(panel(page)).toContainText('Nudge answer.');
    await expect(panel(page)).toContainText('For anything deeper, Alex is happy to chat directly.');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await expect(input(page)).toBeEnabled();
  });

  test('not_ready: honest message and the card', async ({ page }) => {
    await mockChat(page, notice('not_ready'));
    await ready(page);
    await askButton(page).click();
    await ask(page, 'hi there');
    await expect(panel(page)).toContainText('The assistant is not ready yet.');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
  });

  test('the input stops at the message limit in code points, so emoji text is not cut short at half', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await ready(page);
    await askButton(page).click();
    await expect(input(page)).toBeEnabled(); // the real panel, not the placeholder
    await input(page).evaluate((el: HTMLTextAreaElement, count: number) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '😀'.repeat(count));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, LIMITS.maxMessageChars + 100);
    await expect(input(page)).toHaveValue('😀'.repeat(LIMITS.maxMessageChars));
    await expect(panel(page).locator('.px-field-counter')).toHaveText(`${LIMITS.maxMessageChars}/${LIMITS.maxMessageChars}`);
    await input(page).press('Enter');
    await expect.poll(() => calls.length).toBe(1);
    expect([...calls[0]!.message]).toHaveLength(LIMITS.maxMessageChars);
  });
});

for (const address of ['alexander.long@example.com', 'alexander.longname@example.com']) {
  for (const [width, desktop] of [[320, false], [360, false], [375, false], [1024, true]] as const) {
    test(`hand-off card, a ${address.length} character address at ${width}px: shown in full, the bubble stays inside the ${desktop ? 'panel' : 'sheet'}`, async ({ page, context }) => {
      test.skip(!!CLASSIC_SCROLLBARS && address.length === 30 && width === 375, CLASSIC_SCROLLBARS);
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:4173' });
      await page.route(/\/(_\.data)?(\?.*)?$/, async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, body: (await res.text()).replaceAll('alex@example.com', address) });
      });
      await page.setViewportSize({ width, height: 900 });
      await mockChat(page, HANDOFF);
      await ready(page);
      await askButton(page).click();
      await ask(page, 'Google?');
      const container = desktop ? panel(page) : sheet(page);
      const card = container.getByTestId('handoff-card');
      const idleHeight = (await card.getByRole('button', { name: 'Say hi?' }).boundingBox())!.height;
      await card.getByRole('button', { name: 'Say hi?' }).click();
      const open = card.getByRole('button', { name: address });
      await expect(open).toBeVisible();
      const bubble = card.locator('.say-bubble');
      await expect(bubble).toHaveText('copied');
      await expect.poll(() => open.locator('.say-label').evaluate((e) => e.getAnimations().length)).toBe(0);
      const label = await open.locator('.say-label').evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth, font: parseFloat(getComputedStyle(e).fontSize) }));
      expect(label.scroll).toBeLessThanOrEqual(label.client);
      expect(label.font).toBeGreaterThanOrEqual(12);
      expect(Math.abs((await open.boundingBox())!.height - idleHeight)).toBeLessThanOrEqual(0.5); // the box does not grow
      const b = (await bubble.boundingBox())!;
      const tail = (await bubble.locator('.say-tail').boundingBox())!;
      const box = (await open.boundingBox())!;
      const log = (await container.locator('.chat-log').boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(log.x);
      expect(b.x + b.width).toBeLessThanOrEqual(log.x + log.width);
      expect(Math.abs(tail.y + tail.height - box.y)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
}

test.describe('mobile: the modal full-screen sheet with a history entry (D8, ruling 3)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('opens full screen as a modal dialog with the input focused; the page behind is aria-hidden', async ({ page }) => {
    test.skip(!!CLASSIC_SCROLLBARS, CLASSIC_SCROLLBARS);
    await mockChat(page, HANDOFF);
    await ready(page);
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
    await settled(page);
    const box = (await sheet(page).boundingBox())!;
    expect(Math.round(box.width)).toBe(390);
    expect(Math.round(box.height)).toBe(844);
    await expect(input(page)).toBeFocused();
    await expect(sheet(page)).toHaveAttribute('aria-modal', 'true');
    expect(await page.evaluate(() => document.getElementById('main')?.closest('[aria-hidden="true"]') !== null)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await shot(page, 'mobile-sheet-empty');
    await ask(page, 'Did Alex work at Google?');
    await expect(sheet(page).getByTestId('handoff-card')).toBeVisible();
    await settled(page);
    await shot(page, 'mobile-sheet-handoff');
  });

  test('the Back gesture closes it without leaving the page', async ({ page }) => {
    await ready(page);
    const start = page.url();
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe('#chat');
    await page.goBack();
    await expect(sheet(page)).toBeHidden();
    expect(page.url()).toBe(start);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(askButton(page)).toBeFocused();
    // and it can be opened again
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
  });

  test('Back closes, Forward lands on the old #chat entry (chat stays closed), opening again still makes Back close it', async ({ page }) => {
    await ready(page);
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe('#chat'); // the entry is pushed just after the sheet shows
    await page.goBack();
    await expect(sheet(page)).toBeHidden();
    await page.goForward();
    await expect.poll(() => new URL(page.url()).hash).toBe('#chat');
    await expect(sheet(page)).toBeHidden(); // forward does not reopen it
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
    await page.waitForTimeout(300); // nothing pushed a second entry: this open uses the marked one (no new #chat)
    await page.goBack();
    await expect(sheet(page)).toBeHidden();
    expect(new URL(page.url()).hash).toBe('');
  });

  test('crossing 1024px does not grab the focus, replay the slide or the header ping', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ready(page);
    await askButton(page).click();
    await expect(input(page)).toBeFocused();
    await settled(page);
    await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: 'skills' }).focus();
    await page.evaluate(() => {
      const w = window as unknown as { __started: string[] };
      w.__started = [];
      document.addEventListener('animationstart', (e) => w.__started.push(e.animationName), true);
    });
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(sheet(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __started: string[] }).__started.filter((n) => /^(chat-in|chat-ping|px-sheet-in)/.test(n)))).toEqual([]);
    await expect(input(page)).not.toBeFocused();
  });

  test('the sheet is as tall as the visual viewport when --vvh is set (keyboard up); 100dvh otherwise', async ({ page }) => {
    await ready(page);
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
    await settled(page);
    expect(Math.round((await sheet(page).boundingBox())!.height)).toBe(844);
    await page.evaluate(() => document.documentElement.style.setProperty('--vvh', '500px'));
    expect(Math.round((await sheet(page).boundingBox())!.height)).toBe(500);
    // the viewport meta asks Chrome Android to resize the layout for the keyboard too
    expect(await page.locator('meta[name=viewport]').getAttribute('content')).toContain('interactive-widget=resizes-content');
  });

  test('if the chunk cannot load on a phone, the failure view is truly modal: page inert, focus on Try again, Esc closes, the question is shown', async ({ page }) => {
    await mockChat(page, CITED);
    await page.route('**/assets/ChatRoot-*.js', (route) => route.abort());
    await ready(page);
    await chip(page).tap();
    const failed = page.getByRole('dialog', { name: ASIDE });
    await expect(failed).toContainText('The chat could not be loaded');
    await expect(failed).toContainText(CHIP);
    await expect(failed).toHaveAttribute('aria-modal', 'true');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    expect(await page.evaluate(() => ['header', 'main'].map((t) => document.querySelector(t)!.hasAttribute('inert')))).toEqual([true, true]);
    await page.keyboard.press('Escape');
    await expect(failed).toHaveCount(0);
    expect(await page.evaluate(() => ['header', 'main'].map((t) => document.querySelector(t)!.hasAttribute('inert')))).toEqual([false, false]);
    await expect(chip(page)).toBeVisible();
  });

  test('the close button closes and pops its entry: going back afterwards leaves the page, not a ghost #chat', async ({ page }) => {
    await page.goto('about:blank');
    await ready(page);
    await askButton(page).tap();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Close chat' }).tap();
    await expect(sheet(page)).toBeHidden();
    expect(new URL(page.url()).hash).toBe('');
    await expect(askButton(page)).toBeFocused();
    await page.goBack();
    expect(page.url()).toBe('about:blank');
  });

  test('Esc closes the sheet and returns focus to the chip', async ({ page }) => {
    await mockChat(page, CITED);
    await ready(page);
    await chip(page).tap();
    await expect(sheet(page)).toContainText('Senior Software Engineer at Acme');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toBeHidden();
    await expect(chip(page)).toBeFocused();
    expect(new URL(page.url()).hash).toBe('');
  });

  test('a citation on mobile closes the sheet first, then scrolls to the section and flashes it', async ({ page }) => {
    await mockChat(page, CITED);
    await ready(page);
    await chip(page).tap();
    await expect(sheet(page)).toContainText('Senior Software Engineer at Acme');
    await sheet(page).getByRole('button', { name: 'Source 1: experience-acme' }).tap();
    await expect(sheet(page)).toBeHidden();
    await expect(page.locator('#experience-acme')).toHaveAttribute('data-chat-flash', '');
    await expect.poll(() => page.evaluate(() => Math.round(document.getElementById('experience-acme')!.getBoundingClientRect().top))).toBeLessThan(260);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  });

  test('crossing 1024px while open switches mode and keeps the messages and the draft', async ({ page }) => {
    const calls = await mockChat(page, CITED);
    await ready(page);
    await chip(page).tap();
    await expect(sheet(page)).toContainText('Senior Software Engineer at Acme');
    await input(page).fill('a half-typed question');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(panel(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await expect(input(page)).toHaveValue('a half-typed question');
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page)).toContainText('Senior Software Engineer at Acme');
    await expect(input(page)).toHaveValue('a half-typed question');
    expect(calls).toHaveLength(1);
    // closing in the sheet mode after the crossing still works and leaves no ghost entry
    await sheet(page).getByRole('button', { name: 'Close chat' }).tap();
    await expect(sheet(page)).toBeHidden();
    expect(new URL(page.url()).hash).toBe('');
  });
});

test.describe('ask section hand-off: the prompt moves to the panel, a dashed socket stays (D9)', () => {
  const bar = (page: Page) => page.locator('#ask [data-chat-opener="ask"]');
  const go = (page: Page) => page.locator('#ask [data-chat-opener="go"]');
  const focusable = (page: Page, sel: string) => page.evaluate((q) => { const el = document.querySelector<HTMLElement>(q)!; el.focus(); return document.activeElement === el; }, sel);

  test.describe('desktop', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('open: "go to chat" is visible and focusable after the transition, the idle bar and the chips are not; the bar left to the right', async ({ page }) => {
      await mockChat(page, CITED);
      await ready(page);
      await expect(go(page)).toBeHidden();
      await bar(page).click();
      await expect(go(page)).toBeVisible();
      await expect(go(page)).toContainText('go to chat');
      await expect(bar(page)).toBeHidden();
      await expect(page.locator('#ask .px-chip').first()).toBeHidden();
      expect(await focusable(page, '#ask [data-chat-opener="go"]')).toBe(true);
      expect(await focusable(page, '#ask [data-chat-opener="ask"]')).toBe(false);
      expect(await focusable(page, '#ask .px-chip')).toBe(false);
      const t = await bar(page).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform));
      expect(t.m41).toBeGreaterThan(0);
      expect(t.m42).toBe(0);
    });

    test('closing with Esc returns focus to the idle bar at once (the bar and chips are never hidden by a delayed transition)', async ({ page }) => {
      await mockChat(page, CITED);
      await ready(page);
      await bar(page).click();
      await expect(go(page)).toBeVisible();
      await settled(page);
      await page.evaluate(() => {
        const w = window as unknown as { __landed: { visibility: string; animating: boolean } | null };
        w.__landed = null;
        document.addEventListener('focusin', (e) => {
          const el = e.target as HTMLElement;
          if (el.dataset['chatOpener'] === 'ask' && !w.__landed) w.__landed = { visibility: getComputedStyle(el).visibility, animating: document.getElementById('ask')!.getAnimations({ subtree: true }).length > 0 };
        }, true);
      });
      await page.keyboard.press('Escape');
      await expect(bar(page)).toBeFocused();
      // the focus landed while the close transition was still running: the bar was visible at once, not after it
      expect(await page.evaluate(() => (window as unknown as { __landed: unknown }).__landed)).toEqual({ visibility: 'visible', animating: true });
    });

    test('Tab never lands on the hidden chips or bar while the chat is open', async ({ page }) => {
      await mockChat(page, CITED);
      await ready(page);
      await bar(page).click();
      await expect(go(page)).toBeVisible();
      await settled(page);
      await go(page).focus();
      const seen: string[] = [];
      for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
        await page.keyboard.press(key);
        seen.push(await page.evaluate(() => { const a = document.activeElement; return a?.closest('#ask .ask-prompt, #ask .px-chip') ? 'hidden-control' : (a?.tagName ?? ''); }));
      }
      expect(seen).not.toContain('hidden-control');
    });

    test('the section keeps its height after the transition (no jump at the end) and the slime stays', async ({ page }) => {
      await ready(page);
      await bar(page).click();
      await expect(go(page)).toBeVisible();
      await settled(page);
      const h = async () => Math.round((await page.locator('#ask').boundingBox())!.height);
      const first = await h();
      await expect.poll(h).toBe(first);
      await expect(page.locator('#ask .slime-btn')).toBeVisible();
      await expect(page.locator('#ask .ground-line')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(chip(page)).toBeVisible();
      await settled(page);
      expect(await h()).toBeGreaterThan(first);
    });
  });

  test.describe('below 1024px', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('the bar leaves DOWN, and the open row fits at 360px with the tag on one line', async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 800 });
      await mockChat(page, CITED);
      await ready(page);
      await bar(page).tap();
      await expect.poll(() => bar(page).evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden');
      const t = await bar(page).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform));
      expect(t.m42).toBeGreaterThan(0);
      expect(t.m41).toBe(0);
      const tag = await go(page).evaluate((el) => ({ h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight) }));
      expect(tag.h).toBeLessThan(tag.lh * 2);
    });
  });

  test('reduced motion: a plain swap, no transition or animation on the section', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await ready(page);
    await bar(page).click();
    await expect(go(page)).toBeVisible();
    expect(await page.locator('#ask').evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    await expect(bar(page)).toBeHidden();
  });
});

test.describe('forced colors (Windows High Contrast)', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the ask prompt, the sources and the field keep a real border (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      await mockChat(page, CITED);
      await ready(page);
      const border = (sel: string) => page.locator(sel).first().evaluate((el) => ({ w: parseFloat(getComputedStyle(el).borderTopWidth), style: getComputedStyle(el).borderTopStyle, pseudo: getComputedStyle(el, '::before').display }));
      expect(await border('.ask-prompt')).toMatchObject({ style: 'solid', pseudo: 'none' });
      expect((await border('.ask-prompt')).w).toBeGreaterThanOrEqual(2);
      expect((await border('#ask')).w).toBeGreaterThanOrEqual(2);
      await chip(page).click();
      await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
      expect((await border('.chat-cite')).w).toBeGreaterThanOrEqual(2);
      expect((await border('.chat-composer .px-field')).w).toBeGreaterThanOrEqual(2);
      expect(await panel(page).evaluate((el) => parseFloat(getComputedStyle(el).borderLeftWidth))).toBe(3);
    });
  }
});

test.describe('the ask button is in the header at EVERY width (D4)', () => {
  for (const width of [320, 360, 390, 480, 640, 767, 768, 1024, 1280]) {
    test(`${width}px: a 40px target, no horizontal scroll, nothing cut off, and it opens the chat`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockChat(page, CITED);
      await ready(page);
      const btn = navAsk(page);
      await expect(btn).toBeVisible();
      const box = (await btn.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(40);
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      const toggle = (await page.getByRole('button', { name: /^Switch to/ }).boundingBox())!;
      expect(toggle.x + toggle.width).toBeLessThanOrEqual(width);
      expect(box.x).toBeGreaterThanOrEqual(0);
      // the header is no taller than the token the scroll offsets use
      const { h, token } = await page.evaluate(() => ({
        h: document.querySelector('header')!.getBoundingClientRect().height,
        token: parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop),
      }));
      expect(h).toBeLessThan(token);
      // keyboard focus is visible (3px ring) and it opens
      await btn.focus();
      expect(await btn.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
      await page.keyboard.press('Enter');
      await expect(input(page)).toBeFocused();
    });
  }

  test('the compact button is a `>_` glyph named for the owner; the links keep working (anchors, no JS)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await ready(page);
    await expect(navAsk(page)).toHaveText('>_', { useInnerText: true });
    await expect(navAsk(page)).toHaveAttribute('title', `Ask ${OWNER}'s assistant`);
    expect(await page.locator('header nav a').evaluateAll((els) => els.map((e) => e.getAttribute('href')))).toEqual(['#experience', '#projects', '#skills', '#contact']);
    await shot(page, 'header-390');
  });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`axe with the panel open (${colorScheme})`, () => {
    test.use({ colorScheme });
    const audit = async (page: Page) => {
      await settled(page);
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    };

    test('the page with the ask section', async ({ page }) => {
      await ready(page);
      expect(await audit(page)).toEqual([]);
    });

    test('desktop: empty panel, then answer + sources + card + notice', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await mockChat(page, (n) => (n === 1 ? HANDOFF : notice('rate_limited')));
      await ready(page);
      await askButton(page).click();
      await expect(panel(page)).toBeVisible();
      expect(await audit(page)).toEqual([]);
      await shot(page, `desktop-open-${colorScheme}`);
      await ask(page, 'Did Alex work at Google?');
      await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
      await panel(page).getByRole('button', { name: /^Source 1/ }).click();
      expect(await audit(page)).toEqual([]);
      await shot(page, `desktop-answer-card-${colorScheme}`);
      await ask(page, 'one more');
      await expect(panel(page)).toContainText('too many questions');
      expect(await audit(page)).toEqual([]);
    });

    test('desktop: closed (aside slid out and inert) with an answer in the conversation', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await mockChat(page, CITED);
      await ready(page);
      await chip(page).click();
      await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
      await page.keyboard.press('Escape');
      await expect(panel(page)).toBeHidden();
      expect(await audit(page)).toEqual([]);
      await shot(page, `desktop-closed-${colorScheme}`);
    });

    test('mobile: the sheet with answer + card', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await mockChat(page, HANDOFF);
      await ready(page);
      await askButton(page).click();
      await ask(page, 'Did Alex work at Google?');
      await expect(sheet(page).getByTestId('handoff-card')).toBeVisible();
      expect(await audit(page)).toEqual([]);
      await shot(page, `mobile-sheet-${colorScheme}`);
    });
  });
}

test.describe('console', () => {
  test('a full chat flow logs no errors or warnings', async ({ page }) => {
    const messages: string[] = [];
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && !/favicon/i.test(m.location().url + m.text())) messages.push(`${m.type()}: ${m.text()}`);
    });
    page.on('pageerror', (e) => messages.push(`pageerror: ${e.message}`));
    await mockChat(page, (n) => (n === 1 ? CITED : HANDOFF));
    await ready(page);
    await chip(page).click();
    await expect(panel(page)).toContainText('Senior Software Engineer at Acme');
    await panel(page).getByRole('button', { name: 'Source 1: experience-acme' }).click();
    await page.keyboard.press('Escape');
    await askButton(page).click();
    await ask(page, 'Google?');
    await expect(panel(page).getByTestId('handoff-card')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sheet(page)).toBeVisible();
    await page.goBack();
    expect(messages).toEqual([]);
  });
});
