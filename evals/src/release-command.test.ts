import { describe, expect, it, vi } from 'vitest';
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import { releaseCommand } from './release-command';

/** A database that fails the test on ANY call. */
function untouchedDb(): CorpusDb {
  return new Proxy({} as CorpusDb, {
    get: (_t, name) => () => {
      throw new Error(`unexpected database call: ${String(name)}`);
    },
  });
}

const args = { command: 'release', draftId: 'abc', model: 'claude-opus-5-5', maxCostUsd: undefined } as const;

describe('releaseCommand', () => {
  it('refuses without ANTHROPIC_EVAL_API_KEY before any database call or hook', async () => {
    const hook = vi.fn(async () => {});
    await expect(releaseCommand({ args, db: untouchedDb(), hook, env: {} })).rejects.toThrow(/ANTHROPIC_EVAL_API_KEY/);
    expect(hook).not.toHaveBeenCalled();
  });

  it('never accepts the production key instead', async () => {
    await expect(
      releaseCommand({ args, db: untouchedDb(), hook: async () => {}, env: { ANTHROPIC_API_KEY: 'sk-prod-secret' } }),
    ).rejects.toThrow(/ANTHROPIC_EVAL_API_KEY/);
  });

  it('does not echo key values in the refusal', async () => {
    const error = await releaseCommand({ args, db: untouchedDb(), hook: async () => {}, env: { ANTHROPIC_API_KEY: 'sk-prod-secret' } }).catch((e: Error) => e);
    expect((error as Error).message).not.toContain('sk-prod-secret');
  });
});
