// `pnpm -F @portfolio/web game:measure` (Task 9.2): regenerates app/game/__fixtures__/layout-*.json from the REAL
// prerendered page. Builds with the fictional fixture corpus (CORPUS_SOURCE=fixtures, same env as playwright.config.ts),
// serves the build with `vite preview`, loads it in headless Chromium at 768/1024/1440 px wide (900 high, light theme,
// reduced motion so the panel slide is instant) and records PAGE coordinates of everything the game needs:
//  - the anchors (stable section ids, the footer, the idle slime button = the start), the content column,
//  - every PLATFORM of the page (D33: every visible element at its ink bounds), by running the game's own module
//    app/game/visibleThings.ts inside the page (it is injected as plain JS, so the game and this script can never disagree
//    about what a platform is),
//  - the same again with the chat panel OPEN (>= 1024 px only: below that the panel is a sheet and the game is off).
// The files hold only geometry of the fictional corpus. Re-run after changing page markup, CSS or the corpus.
//
// `pnpm -F @portfolio/web game:measure:check` (this script with --check) does the same build + measurement but WRITES NOTHING:
// it compares each fresh measurement with the committed layout-*.json (app/game/layoutCompare.ts, +-2 px on rect values, element
// count and labels exact) and exits 1 listing the differences when a fixture is stale. It needs a build, a browser and
// about a minute, so it is not part of `pnpm test`: CI (Task 10.1) runs it after the build, and run `game:measure` yourself after
// any markup / CSS / corpus change and commit the JSON.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import { compareLayouts } from '../app/game/layoutCompare.ts';
import { ANCHOR_IDS, START_SELECTOR } from '../app/game/visibleThings.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const OUT = fileURLToPath(new URL('../app/game/__fixtures__/', import.meta.url));
const PORT = 4176;
const HEIGHT = 900;
const CHECK = process.argv.includes('--check');
// The game's module, as plain JS (it has no imports): injected into the page, where `collectPlatformSamples` runs exactly as in the game.
const VISIBLE_THINGS = stripTypeScriptTypes(readFileSync(new URL('../app/game/visibleThings.ts', import.meta.url), 'utf8'));
type Collect = () => { x: number; y: number; w: number; h: number; kind: string; label: string; tag: string }[];
const env = {
  ...process.env,
  CORPUS_SOURCE: 'fixtures',
  CORPUS_REQUIRE_ACTIVE: '',
  SITE_URL: '',
  VERCEL: '',
  VERCEL_URL: '',
  VERCEL_PROJECT_PRODUCTION_URL: '',
  VITE_CHAT_ENDPOINT: `http://127.0.0.1:${PORT}/__fake-chat?forceFunctionRegion=fake`,
};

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

execFileSync('pnpm', ['build'], { cwd: WEB, env, stdio: 'inherit' });
const server = spawn('pnpm', ['preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: WEB, env, stdio: 'inherit' });
try {
  execFileSync('node', ['scripts/wait-for.ts', `http://127.0.0.1:${PORT}`], { cwd: WEB, stdio: 'inherit' });
  if (!CHECK) mkdirSync(OUT, { recursive: true });
  const stale: string[] = [];
  const browser = await chromium.launch();
  try {
    for (const [width, panel] of [[768, false], [1024, false], [1440, false], [1024, true], [1440, true]] as const) {
      const context = await browser.newContext({ viewport: { width, height: HEIGHT }, colorScheme: 'light', reducedMotion: 'reduce' });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.getByRole('button', { name: /^Switch to/ }).waitFor(); // hydrated
      await inject(page);
      if (panel) {
        await page.locator('[data-chat-opener="ask"]').click();
        await page.locator('aside[aria-label^="Chat with"]').waitFor();
        await page.waitForFunction(() => getComputedStyle(document.body).paddingRight === '416px');
      }
      await settle(page);
      const m = await measure(page, panel);
      const file = `layout-${width}${panel ? '-panel' : ''}.json`;
      const fresh = { viewport: { w: width, h: HEIGHT }, panelOpen: panel, ...m };
      if (CHECK) {
        const committed = JSON.parse(readFileSync(OUT + file, 'utf8'));
        const diffs = compareLayouts(committed, fresh);
        console.log(`${file}: ${diffs.length === 0 ? 'fresh' : 'STALE'}`);
        for (const d of diffs) stale.push(`${file} ${d}`);
      } else {
        writeFileSync(OUT + file, JSON.stringify(fresh, null, 1) + '\n');
        console.log(`${file}: ${m.elements.length} elements, page height ${m.pageHeight}, content x=${m.content.x} w=${m.content.w}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  if (stale.length > 0) {
    console.error(`\nThe committed layout fixtures are stale (tolerance +-2 px):\n${stale.map((d) => `  ${d}`).join('\n')}\nRegenerate with \`pnpm -F @portfolio/web game:measure\` and commit apps/web/app/game/__fixtures__/.`);
    process.exitCode = 1;
  }
} finally {
  server.kill();
}
