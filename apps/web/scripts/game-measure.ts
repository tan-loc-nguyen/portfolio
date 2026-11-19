// `game:measure` regenerates app/game/__fixtures__/layout-*.json from the real prerendered page (example corpus,
// vite preview, headless Chromium at 768/1024/1440 px). Re-run after markup/CSS/corpus changes.
// `game:measure:check` (--check) writes nothing, exits 1 on stale fixtures (+-2 px). Run it locally: the fixtures are measured on macOS and Linux text widths differ, so it fails in CI.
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
