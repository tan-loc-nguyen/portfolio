// `pnpm -F @portfolio/web game:report [--strict] [--url <served page>]` (round B, D33): the dev gap report. Builds the fixture-corpus
// site and serves it (or, with --url, uses a page that is already served: no build), loads it at 768/1024/1440 px and with the chat
// panel open at 1024/1440, builds the game's world from each measurement EXACTLY as the game does and prints, per layout:
//  (a) the platform count,
//  (b) every empty space where climbing back is impossible (a platform with nothing within 0.8 jump heights above it): section,
//      nearest element text and page y. This is the to-do list for designing stones once the content is final,
//  (c) the collectibles and whether each is reachable (real jump physics from the start of the run).
// Exit code 0 (informational); with --strict, 1 when any collectible is unreachable. The logic is app/game/gapReport.ts (pure,
// unit tested); this file only loads the page. The page's platforms come from the game's own module (see game-page.ts).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { buildAndServe, eachVariant, WEB } from './game-page.ts';
import type * as GapReport from '../app/game/gapReport.ts';

const STRICT = process.argv.includes('--strict');
const urlArg = process.argv.indexOf('--url');
const PORT = 4177;

// gapReport.ts and the game modules it imports use bundler-style (extensionless) imports: load them with Vite, not Node.
const vite = await createServer({ configFile: false, root: WEB, cacheDir: join(tmpdir(), 'portfolio-game-report-vite'), logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
const served = urlArg >= 0 ? null : buildAndServe(PORT);
try {
  const { analyseLayout, formatReport, hasUnreachable } = (await vite.ssrLoadModule('/app/game/gapReport.ts')) as typeof GapReport;
  const url = urlArg >= 0 ? process.argv[urlArg + 1]! : served!.url;
  const reports: GapReport.LayoutReport[] = [];
  await eachVariant(url, ({ width, panel, measurement }) => {
    const report = analyseLayout(`${width} px${panel ? ', chat panel open' : ''}`, measurement);
    reports.push(report);
    console.log(`${formatReport(report)}\n`);
  });
  const total = reports.reduce((n, r) => n + r.collectibles.length, 0);
  const bad = reports.reduce((n, r) => n + r.collectibles.filter((c) => !c.reachable).length, 0);
  console.log(`Summary: ${reports.length} layouts, ${total} collectibles, ${bad} unreachable${STRICT ? ' (--strict)' : ''}.`);
  if (STRICT && hasUnreachable(reports)) process.exitCode = 1;
} finally {
  served?.stop();
  await vite.close();
}
