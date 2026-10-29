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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compareLayouts } from '../app/game/layoutCompare.ts';
import { buildAndServe, eachVariant, HEIGHT } from './game-page.ts';

const OUT = fileURLToPath(new URL('../app/game/__fixtures__/', import.meta.url));
const PORT = 4176;
const CHECK = process.argv.includes('--check');

const served = buildAndServe(PORT);
try {
  if (!CHECK) mkdirSync(OUT, { recursive: true });
  const stale: string[] = [];
  await eachVariant(served.url, ({ width, panel, measurement: m }) => {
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
  });
  if (stale.length > 0) {
    console.error(`\nThe committed layout fixtures are stale (tolerance +-2 px):\n${stale.map((d) => `  ${d}`).join('\n')}\nRegenerate with \`pnpm -F @portfolio/web game:measure\` and commit apps/web/app/game/__fixtures__/.`);
    process.exitCode = 1;
  }
} finally {
  served.stop();
}
