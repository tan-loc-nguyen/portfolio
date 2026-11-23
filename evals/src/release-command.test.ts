import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import { worstCaseUsd } from '@portfolio/shared';
import { GATE_REPEATS as CORPUS_GATE_REPEATS } from '@portfolio/corpus-tools/release';
import { CHAT_CONFIG, MODEL_CONFIG } from '@portfolio/shared/chat';
import type { ModelConfig } from '@portfolio/shared/chat';
import { GATE_REPEATS, casesForCategories, configuredPrices } from './runner';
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

// no key of the real environment, and no network, may be reached from here
const ANY_EVAL_KEY = /[A-Z]+_EVAL_API_KEY \(or [A-Z]+_API_KEY\)/;
const OTHER_KEYS = { ANTHROPIC_AUTH_TOKEN: 'sk-prod-secret', SUPABASE_SERVICE_ROLE_KEY: 'sk-prod-secret' };

describe('releaseCommand', () => {
  it('refuses without a key before any database call or hook', async () => {
    const hook = vi.fn(async () => {});
    await expect(releaseCommand({ args, target: 'local', db: untouchedDb(), hook, env: {} })).rejects.toThrow(ANY_EVAL_KEY);
    expect(hook).not.toHaveBeenCalled();
  });

  it('does not echo any value in the refusal', async () => {
    const error = await releaseCommand({ args, target: 'local', db: untouchedDb(), hook: async () => {}, env: OTHER_KEYS }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(ANY_EVAL_KEY);
    expect((error as Error).message).not.toContain('sk-prod-secret');
  });
});

describe('recheckCommand (pnpm corpus recheck)', () => {
  it('refuses without a key before any database call', async () => {
    await expect(recheckCommand({ maxCostUsd: undefined, target: 'local', db: untouchedDb(), env: {} })).rejects.toThrow(ANY_EVAL_KEY);
  });

  it('does not echo any value in the refusal', async () => {
    const error = await recheckCommand({ maxCostUsd: undefined, target: 'local', db: untouchedDb(), env: OTHER_KEYS }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(ANY_EVAL_KEY);
    expect((error as Error).message).not.toContain('sk-prod-secret');
  });
});

describe('the keys come only from the env argument (`pnpm corpus` never puts .env.local keys in process.env)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('createGate, release and recheck refuse an empty env, whatever process.env holds', async () => {
    for (const provider of ['ANTHROPIC', 'OPENAI', 'OPENROUTER']) for (const name of [`${provider}_EVAL_API_KEY`, `${provider}_API_KEY`]) vi.stubEnv(name, 'from-process-env');
    await expect(createGate({ env: {}, choice: { mode: 'all' }, model: CHAT_CONFIG.model, maxCostUsd: undefined })).rejects.toThrow(ANY_EVAL_KEY);
    await expect(releaseCommand({ args, target: 'local', db: untouchedDb(), hook: async () => {}, env: {} })).rejects.toThrow(ANY_EVAL_KEY);
    await expect(recheckCommand({ maxCostUsd: undefined, target: 'local', db: untouchedDb(), env: {} })).rejects.toThrow(ANY_EVAL_KEY);
  });
});

/** An eval key for every provider, whichever model.yaml names. */
const ALL_EVAL_KEYS = { ANTHROPIC_EVAL_API_KEY: 'k-eval', OPENAI_EVAL_API_KEY: 'k-eval', OPENROUTER_EVAL_API_KEY: 'k-eval' };

const SONNET = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

describe('projectGateCost', () => {
  it('is an upper bound: every turn at the worst-case chat price plus a worst-case judge call', () => {
    const p = projectGateCost({ prices: SONNET, judgePrices: OPUS, corpusTokens: 20_000, cases: 30, maxCostUsd: 3 });
    expect(p.turns).toBe(90);
    const turn = worstCaseUsd(SONNET, 23_000, 4096);
    expect(p.upperBoundUsd).toBe(90 * (turn + worstCaseUsd(OPUS, 6096, 2000)));
    expect(p.mayExceedMaxCost).toBe(p.upperBoundUsd > 3);
  });

  it('prices the judge from model.yaml unless told otherwise', () => {
    const o = { prices: SONNET, corpusTokens: 20_000, cases: 30, maxCostUsd: 3 };
    expect(projectGateCost(o)).toEqual(projectGateCost({ ...o, judgePrices: MODEL_CONFIG.judge.prices }));
  });

  it('scales with the corpus size and the prices, and flags a limit that is too low', () => {
    const small = projectGateCost({ prices: OPUS, judgePrices: OPUS, corpusTokens: 5_000, cases: 30, maxCostUsd: 100 });
    const big = projectGateCost({ prices: OPUS, judgePrices: OPUS, corpusTokens: 40_000, cases: 30, maxCostUsd: 0.01 });
    expect(big.upperBoundUsd).toBeGreaterThan(small.upperBoundUsd);
    expect(small.mayExceedMaxCost).toBe(false);
    expect(big.mayExceedMaxCost).toBe(true);
  });
});

describe('configuredPrices (--model)', () => {
  const config: ModelConfig = {
    chat: { provider: 'anthropic', model: 'chat-model', prices: SONNET },
    judge: { provider: 'anthropic', model: 'judge-model', prices: OPUS },
  };

  it('gives the prices model.yaml has for the chat and the judge model', () => {
    expect(configuredPrices('chat-model', config)).toBe(SONNET);
    expect(configuredPrices('judge-model', config)).toBe(OPUS);
  });

  it('refuses a model without a price, naming the file', () => {
    expect(() => configuredPrices('other-model', config)).toThrow(/no price for model other-model.*content\/assistant\/model\.yaml prices chat-model, judge-model/);
  });

  it('does not take the price of a judge on another provider: the run calls the chat provider', () => {
    expect(() => configuredPrices('judge-model', { ...config, judge: { ...config.judge, provider: 'openai' } })).toThrow(/no price/);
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
  it('refuses without a key before it loads any case', async () => {
    await expect(createGate({ env: {}, choice: { mode: 'all' }, model: CHAT_CONFIG.model, maxCostUsd: undefined })).rejects.toThrow(ANY_EVAL_KEY);
  });

  it('refuses a model without a price, so a release with it ends before any database call or hook', async () => {
    const env = ALL_EVAL_KEYS;
    await expect(createGate({ env, choice: { mode: 'all' }, model: 'unpriced-model', maxCostUsd: undefined })).rejects.toThrow(/no price for model unpriced-model/);
    const hook = vi.fn(async () => {});
    await expect(releaseCommand({ args: { ...args, model: 'unpriced-model' }, target: 'local', db: untouchedDb(), hook, env })).rejects.toThrow(/no price/);
    expect(hook).not.toHaveBeenCalled();
  });
});

