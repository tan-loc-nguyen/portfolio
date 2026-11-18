// Shared by `game:measure` and `game:report`: build the example-corpus site (data/example), serve it, and measure the real page at the five layouts
// the game is designed for (768/1024/1440, and 1024/1440 with the chat panel open) by injecting the game's OWN module
// app/game/visibleThings.ts into the page, so the game and these scripts can never disagree about what a platform is.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import { ANCHOR_IDS, START_SELECTOR, type PlatformSample } from '../app/game/visibleThings.ts';

export const WEB = fileURLToPath(new URL('..', import.meta.url));
export const HEIGHT = 900;
/** [width, chat panel open]. Below 1024 px the panel is a sheet and the game is off, so there is no panel variant there. */
const VARIANTS = [[768, false], [1024, false], [1440, false], [1024, true], [1440, true]] as const;

// The game's module, as plain JS (it has no imports): injected into the page, where `collectPlatformSamples` runs exactly as in the game.
const VISIBLE_THINGS = stripTypeScriptTypes(readFileSync(new URL('../app/game/visibleThings.ts', import.meta.url), 'utf8'));
type Collect = () => PlatformSample[];

function buildEnv(port: number) {
  return {
    ...process.env,
    CORPUS_SOURCE: 'example',
    CORPUS_REQUIRE_ACTIVE: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SITE_URL: '',
    CI: '',
    VERCEL: '',
    VERCEL_URL: '',
    VERCEL_PROJECT_PRODUCTION_URL: '',
    SUPABASE_URL: `http://127.0.0.1:${port}/__fake-supabase`,
  };
}

/** Builds the site with the example corpus and serves it with `vite preview` on `port`; `stop()` kills the server. */
export function buildAndServe(port: number): { url: string; stop(): void } {
  const env = buildEnv(port);
  execFileSync('pnpm', ['build'], { cwd: WEB, env, stdio: 'inherit' });
  const server: ChildProcess = spawn('pnpm', ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: WEB, env, stdio: 'inherit' });
  execFileSync('node', ['scripts/wait-for.ts', `http://127.0.0.1:${port}`], { cwd: WEB, stdio: 'inherit' });
  return { url: `http://127.0.0.1:${port}/`, stop: () => void server.kill() };
}

async function inject(page: Page) {
  await page.addScriptTag({ type: 'module', content: `${VISIBLE_THINGS}\nwindow.__visibleThings = { collectPlatformSamples, visibleBox };` });
  await page.waitForFunction(() => '__visibleThings' in window);
}

async function measure(page: Page, panelOpen: boolean) {
  return page.evaluate(
    ({ anchorIds, startSelector, panelOpen: open }) => {
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: Math.round(b.left + scrollX), y: Math.round(b.top + scrollY), w: Math.round(b.width), h: Math.round(b.height) };
      };
      const anchors: Record<string, ReturnType<typeof r>> = {};
      for (const id of anchorIds) {
        const el = document.getElementById(id);
        if (el) anchors[id] = r(el);
      }
      const start = document.querySelector(startSelector);
      const vt = (window as unknown as { __visibleThings: { collectPlatformSamples: Collect; visibleBox: (el: Element) => { x: number; y: number; w: number; h: number } } }).__visibleThings;
      if (start) {
        const v = vt.visibleBox(start);
        anchors['start'] = { x: Math.round(v.x), y: Math.round(v.y), w: Math.round(v.w), h: Math.round(v.h) };
      }
      const footer = document.querySelector('footer');
      if (footer) anchors['footer'] = r(footer);
      const main = document.querySelector('main')!;
      const mr = r(main);
      const cs = getComputedStyle(main);
      const padL = parseFloat(cs.paddingLeft);
      const padR = parseFloat(cs.paddingRight);
      const content = { x: Math.round(mr.x + padL), w: Math.round(mr.w - padL - padR) };
      const aside = document.querySelector('aside');
      const panelLeft = open && aside ? Math.round(aside.getBoundingClientRect().left + scrollX) : null;
      const elements = vt.collectPlatformSamples().map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.w), h: Math.round(p.h), kind: p.kind, tag: p.tag, label: p.label }));
      return { panelLeft, pageHeight: document.documentElement.scrollHeight, content, anchors, elements };
    },
    { anchorIds: [...ANCHOR_IDS], startSelector: START_SELECTOR, panelOpen },
  );
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  let last = '';
  for (let i = 0; i < 40; i++) {
    const now = await page.evaluate(() => JSON.stringify([document.documentElement.scrollHeight, document.querySelector('main')!.getBoundingClientRect().left]));
    if (now === last) return;
    last = now;
    await page.waitForTimeout(100);
  }
  throw new Error('layout did not settle');
}

type Measurement = Awaited<ReturnType<typeof measure>>;

/** Loads `url` in headless Chromium (light theme, reduced motion so the panel slide is instant) at every variant and hands over the measurement. */
export async function eachVariant(url: string, fn: (v: { width: number; panel: boolean; measurement: Measurement }) => void | Promise<void>): Promise<void> {
  const browser = await chromium.launch();
  try {
    for (const [width, panel] of VARIANTS) {
      const context = await browser.newContext({ viewport: { width, height: HEIGHT }, colorScheme: 'light', reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(url);
      await page.addStyleTag({ content: 'html { scrollbar-width: none; }' }); // Linux draws 15 px classic scrollbars, macOS none: measure the same page on both
      await page.getByRole('button', { name: /^Switch to/ }).waitFor(); // hydrated
      await inject(page);
      if (panel) {
        await page.locator('[data-chat-opener="ask"]').click();
        await page.locator('aside[aria-label^="Chat with"]').waitFor();
        await page.waitForFunction(() => getComputedStyle(document.body).paddingRight === '416px');
      }
      await settle(page);
      await fn({ width, panel, measurement: await measure(page, panel) });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
