// `game:report [--strict] [--url <page>]` (D33): dev gap report per layout (platform count, unclimbable gaps,
// collectible reachability); exit 0 unless --strict and one is unreachable (gapReport.ts).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { buildAndServe, eachVariant, WEB } from './game-page.ts';
import type * as GapReport from '../app/game/gapReport.ts';

const STRICT = process.argv.includes('--strict');
const urlArg = process.argv.indexOf('--url');
const PORT = 4177;

// bundler-style extensionless imports: load with Vite, not Node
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
