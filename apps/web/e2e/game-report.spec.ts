import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// `pnpm -F @portfolio/web game:report` (round B): the dev gap report. Run here against the page this suite already serves (the built
// fixtures page, `--url`: no second build); the pure logic is unit tested in app/game/gapReport.test.ts.
const run = promisify(execFile);

test('game:report loads the built page at every layout and prints platforms, gaps and collectibles; --strict is 0 when all are reachable', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const { stdout } = await run('node', ['scripts/game-report.ts', '--strict', '--url', `${baseURL}/`], { cwd: process.cwd(), timeout: 170_000 });
  for (const layout of ['768 px:', '1024 px:', '1440 px:', '1024 px, chat panel open:', '1440 px, chat panel open:']) expect(stdout).toContain(`== ${layout}`);
  expect(stdout).toMatch(/== 1024 px: \d+ platforms, \d+ gaps, 4 collectibles ==/);
  expect(stdout).toContain('Gaps (climb-back impossible');
  expect(stdout).toContain('Collectibles:');
  for (const id of ['experience:0', 'skills:0', 'projects:0', 'contact:0']) expect(stdout).toContain(id);
  expect(stdout).toMatch(/\[experience\]\s+"Globex"/); // a known gap of the fixture page: section id, element text and page y
  expect(stdout).not.toContain('UNREACHABLE');
  expect(stdout).toContain('Summary: 5 layouts, 20 collectibles, 0 unreachable (--strict).');
});
