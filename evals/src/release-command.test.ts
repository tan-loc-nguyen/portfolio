import { describe, expect, it, vi } from 'vitest';
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import { worstCaseUsd } from '@portfolio/shared';
import { GATE_REPEATS as CORPUS_GATE_REPEATS } from '@portfolio/corpus-tools/release';
import { GATE_REPEATS, casesForCategories } from './runner';
import { createGate, projectGateCost, recheckCommand, releaseCommand } from './release-command';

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
    await expect(releaseCommand({ args, target: 'local', db: untouchedDb(), hook, env: {} })).rejects.toThrow(/ANTHROPIC_EVAL_API_KEY/);
    expect(hook).not.toHaveBeenCalled();
  });

  it('never accepts the production key instead', async () => {
    await expect(
      releaseCommand({ args, target: 'local', db: untouchedDb(), hook: async () => {}, env: { ANTHROPIC_API_KEY: 'sk-prod-secret' } }),
    ).rejects.toThrow(/ANTHROPIC_EVAL_API_KEY/);
  });

  it('does not echo key values in the refusal', async () => {
    const error = await releaseCommand({ args, target: 'local', db: untouchedDb(), hook: async () => {}, env: { ANTHROPIC_API_KEY: 'sk-prod-secret' } }).catch((e: Error) => e);
    expect((error as Error).message).not.toContain('sk-prod-secret');
  });
});

describe('recheckCommand (pnpm corpus recheck)', () => {
  it('refuses without ANTHROPIC_EVAL_API_KEY before any database call', async () => {
    await expect(recheckCommand({ maxCostUsd: undefined, target: 'local', db: untouchedDb(), env: {} })).rejects.toThrow(/ANTHROPIC_EVAL_API_KEY/);
  });

  it('never accepts the production key instead, and does not echo it', async () => {
    const error = await recheckCommand({ maxCostUsd: undefined, target: 'local', db: untouchedDb(), env: { ANTHROPIC_API_KEY: 'sk-prod-secret' } }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/ANTHROPIC_EVAL_API_KEY/);
    expect((error as Error).message).not.toContain('sk-prod-secret');
  });
});

describe('projectGateCost', () => {
  it('is an upper bound: every turn at the worst-case chat price plus a worst-case judge call', () => {
    const p = projectGateCost({ model: 'claude-sonnet-5-5', corpusTokens: 20_000, cases: 30, maxCostUsd: 3 })!;
    expect(p.turns).toBe(90);
    const turn = worstCaseUsd('claude-sonnet-5-5', 23_000, 4096);
    expect(p.upperBoundUsd).toBeGreaterThan(90 * turn);
    expect(p.upperBoundUsd).toBeLessThan(90 * turn + 90 * 0.2);
    expect(p.mayExceedMaxCost).toBe(p.upperBoundUsd > 3);
  });

  it('scales with the corpus size and the model, and flags a limit that is too low', () => {
    const small = projectGateCost({ model: 'claude-opus-5-5', corpusTokens: 5_000, cases: 30, maxCostUsd: 100 })!;
    const big = projectGateCost({ model: 'claude-opus-5-5', corpusTokens: 40_000, cases: 30, maxCostUsd: 0.01 })!;
    expect(big.upperBoundUsd).toBeGreaterThan(small.upperBoundUsd);
    expect(small.mayExceedMaxCost).toBe(false);
    expect(big.mayExceedMaxCost).toBe(true);
  });

  it('returns null for a prompt the price table cannot cover (Haiku over 100k tokens)', () => {
    expect(projectGateCost({ model: 'claude-haiku-5-5', corpusTokens: 150_000, cases: 30, maxCostUsd: 3 })).toBeNull();
  });
});

describe('GATE_REPEATS', () => {
  it('is one value: the evals runner uses the corpus-tools constant', () => {
    expect(GATE_REPEATS).toBe(CORPUS_GATE_REPEATS);
    expect(GATE_REPEATS).toBe(3);
  });
});

describe('casesForCategories (--evals pick)', () => {
  const cases = [{ id: 'a', category: 'fact' }, { id: 'b', category: 'attack' }, { id: 'c', category: 'fact' }] as never[];

  it('keeps only the picked categories', () => {
    expect(casesForCategories(cases, ['fact']).map((c) => (c as { id: string }).id)).toEqual(['a', 'c']);
  });

  it('fails, naming a picked category without a case', () => {
    expect(() => casesForCategories(cases, ['fact', 'weakness'])).toThrow(/no eval case for: weakness/);
  });
});

describe('createGate', () => {
  it('refuses without the eval key before it loads any case', async () => {
    await expect(createGate({ env: {}, choice: { mode: 'all' }, model: 'claude-sonnet-5-5', maxCostUsd: undefined })).rejects.toThrow(/ANTHROPIC_EVAL_API_KEY/);
  });
});

