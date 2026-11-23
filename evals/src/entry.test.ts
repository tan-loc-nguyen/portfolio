// `pnpm eval` guards its process: spawned with no arguments, so it stops at the usage error and makes no call.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SECRET = 'CORPUS-AND-QUESTION-8842';
// rejects, unhandled, as soon as someone installs a handler: without the CLI's guard nothing happens and the exit code is the usage one
const PRELOAD = `process.on('newListener', (event) => { if (event === 'unhandledRejection' && !globalThis.fired) { globalThis.fired = true; setImmediate(() => void Promise.reject(new RangeError('${SECRET}'))); } });`;

it('pnpm eval installs the unhandled-error guard', () => {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--import', `data:text/javascript,${encodeURIComponent(PRELOAD)}`, cli], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { PATH: process.env['PATH'] ?? '' },
  });
  expect(result.stderr).toContain('eval stopped by an unhandled error: RangeError');
  expect(result.stderr).not.toContain(SECRET);
  expect(result.status).toBe(1);
}, 70_000);
