import { describe, expect, it } from 'vitest';
import { PRICES, costUsd, estimateTokens, worstCaseUsd, type ModelId, type Usage } from './pricing';

const MODELS = Object.keys(PRICES) as ModelId[];

describe('costUsd', () => {
  it('bills 1M input tokens on Sonnet 5.5 at $2', () => {
    expect(costUsd('claude-sonnet-5-5', { input_tokens: 1_000_000, output_tokens: 0 })).toBe(2);
  });

  it('bills output tokens at the output price', () => {
    expect(costUsd('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 1_000_000 })).toBe(10);
  });

  it('bills cache-read tokens at cacheRead, not input', () => {
    const cost = costUsd('claude-sonnet-5-5', {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 1_000_000,
    });
    expect(cost).toBe(PRICES['claude-sonnet-5-5'].cacheRead);
    expect(cost).toBeLessThan(PRICES['claude-sonnet-5-5'].input);
  });

  it('bills cache-creation tokens at cacheWrite', () => {
    expect(
      costUsd('claude-opus-5-5', {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 1_000_000,
      }),
    ).toBe(PRICES['claude-opus-5-5'].cacheWrite);
  });

  it('sums the four token kinds', () => {
    const usage: Usage = {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
    };
    const p = PRICES['claude-haiku-5-5'];
    expect(costUsd('claude-haiku-5-5', usage)).toBeCloseTo(p.input + p.output + p.cacheRead + p.cacheWrite, 10);
  });

  it('treats missing cache fields as zero', () => {
    expect(costUsd('claude-haiku-5-5', { input_tokens: 0, output_tokens: 0 })).toBe(0);
  });
});

describe('PRICES', () => {
  it('has a positive, ordered price for every model', () => {
    for (const m of MODELS) {
      const p = PRICES[m];
      expect(p.cacheRead).toBeGreaterThan(0);
      expect(p.cacheRead).toBeLessThan(p.input);
      expect(p.cacheWrite).toBeGreaterThan(p.input);
      expect(p.output).toBeGreaterThan(p.input);
    }
  });
});

describe('worstCaseUsd', () => {
  it('prices input and max output tokens with no cache discount', () => {
    expect(worstCaseUsd('claude-sonnet-5-5', 1_000_000, 0)).toBeGreaterThanOrEqual(2);
    expect(worstCaseUsd('claude-sonnet-5-5', 0, 1_000_000)).toBe(10);
  });

  it('is never below costUsd for any usage with the same totals', () => {
    const est = 10_000;
    const max = 4096;
    const splits: Usage[] = [
      { input_tokens: est, output_tokens: max },
      { input_tokens: 0, output_tokens: max, cache_read_input_tokens: est },
      { input_tokens: 0, output_tokens: max, cache_creation_input_tokens: est },
      { input_tokens: 1_000, output_tokens: 0, cache_read_input_tokens: 4_000, cache_creation_input_tokens: 5_000 },
    ];
    for (const m of MODELS) {
      for (const u of splits) {
        expect(worstCaseUsd(m, est, max)).toBeGreaterThanOrEqual(costUsd(m, u));
      }
    }
  });
});

describe('worstCaseUsd Haiku long-prompt guard', () => {
  it('throws for Haiku prompts over 100,000 tokens (5x tier not modelled)', () => {
    expect(() => worstCaseUsd('claude-haiku-5-5', 100_001, 4096)).toThrow(/100/);
  });

  it('allows Haiku at exactly 100,000 tokens and other models above it', () => {
    expect(() => worstCaseUsd('claude-haiku-5-5', 100_000, 4096)).not.toThrow();
    expect(() => worstCaseUsd('claude-sonnet-5-5', 500_000, 4096)).not.toThrow();
  });
});

describe('estimateTokens', () => {
  it('is ceil(length / 3)', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a')).toBe(1);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(2);
  });
});
