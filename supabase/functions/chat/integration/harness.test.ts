// Unit tests for the harness's `supabase status` calls and row parsing (no Supabase needed; runs in plain `pnpm test`).
import { afterEach, describe, expect, it, vi } from 'vitest';

const runCommand = vi.hoisted(() => vi.fn());
vi.mock('./proc.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('./proc.ts')>()), runCommand }));

import { rowsArray, stackEnv, stackRunning } from './harness.ts';

afterEach(() => runCommand.mockReset());

describe('status calls', () => {
  it('ask for JSON explicitly', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: '{"owner":"reachable","lifecycle":"running"}', stderr: '' });
    await expect(stackRunning()).resolves.toBe(true);
    runCommand.mockResolvedValueOnce({ code: 0, stdout: '{"API_URL":"http://127.0.0.1:1","SERVICE_ROLE_KEY":"k"}', stderr: '' });
    await expect(stackEnv()).resolves.toEqual({ apiUrl: 'http://127.0.0.1:1', serviceKey: 'k' });
    const calls = runCommand.mock.calls as Array<[string, string[]]>;
    expect(calls[0]![1]).toEqual(expect.arrayContaining(['status', '--output-format', 'json']));
    expect(calls[1]![1]).toEqual(expect.arrayContaining(['status', '--env', '--output-format', 'json']));
  });

  it('treat a table as not running and KEY=value as an error', async () => {
    runCommand.mockResolvedValueOnce({ code: 0, stdout: '| Service | URL |', stderr: '' });
    await expect(stackRunning()).resolves.toBe(false);
    runCommand.mockResolvedValueOnce({ code: 0, stdout: 'API_URL="http://127.0.0.1:1"', stderr: '' });
    await expect(stackEnv()).rejects.toThrow('expected JSON');
  });
});

describe('rowsArray', () => {
  it('reads the bare array a terminal prints, past the header and the update notice', () => {
    expect(rowsArray('Target: local stack (127.0.0.1:1)\n[\n  {\n    "n": 1\n  }\n]\nA new version is available\n')).toEqual([{ n: 1 }]);
  });
  it('is empty without an array', () => {
    expect(rowsArray('Target: local stack (127.0.0.1:1)\n')).toEqual([]);
  });
});
