// An unhandled error in an eval run must never print what it holds: a provider stream bug can put the request (corpus, question) on it.
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { loadEvalsEntry } from './cli';
import { guardEvalProcess } from './evalGuard';

const SECRET = 'CORPUS-AND-QUESTION-8842';
const GUARD = new URL('./evalGuard.ts', import.meta.url).href;

const child = (failure: string) =>
  spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', `import { guardEvalProcess } from ${JSON.stringify(GUARD)};\nguardEvalProcess();\n${failure};`],
    { encoding: 'utf8', timeout: 60_000 },
  );

describe('guardEvalProcess', () => {
  it.each([
    ['an unhandled rejection', `class StreamError extends Error {}; void Promise.reject(Object.assign(new StreamError('${SECRET}'), { requestBodyValues: '${SECRET}', name: '${SECRET}' }))`, 'StreamError'],
    ['an uncaught exception', `setImmediate(() => { throw Object.assign(new TypeError('${SECRET}'), { cause: '${SECRET}' }); })`, 'TypeError'],
    ['a rejected string', `void Promise.reject('${SECRET}')`, 'string'],
    ['a rejection with nothing', `void Promise.reject(undefined)`, 'undefined'],
  ])('on %s logs only the class name and exits non-zero', (_name, failure, label) => {
    const result = child(failure);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`eval stopped by an unhandled error: ${label}`);
    expect(result.stdout + result.stderr).not.toContain(SECRET);
  }, 70_000);

  it('handles both kinds of unhandled error on the process it is given, once', () => {
    const on = vi.fn();
    const proc = { on, exit: vi.fn() } as unknown as NodeJS.Process;
    guardEvalProcess(proc);
    guardEvalProcess(proc);
    expect(on.mock.calls.map(([event]) => event)).toEqual(['unhandledRejection', 'uncaughtException']);
  });
});

describe('pnpm corpus', () => {
  it('guards the process before it loads the evals', async () => {
    const guard = vi.fn();
    const entry = await loadEvalsEntry(guard);
    expect(guard).toHaveBeenCalledOnce();
    expect(typeof entry.createGate).toBe('function');
  });
});
