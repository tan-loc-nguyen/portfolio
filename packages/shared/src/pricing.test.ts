import { describe, expect, it } from 'vitest';
import { costUsd, estimateTokens, worstCaseUsd, type Prices, type Usage } from './pricing';

// round numbers, deliberately not any real model's prices
const PRICES: Prices = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const NONE: Usage = { input_tokens: 0, output_tokens: 0 };

describe('costUsd', () => {
  it('costUsd uses the given prices', () => {
    const million: Usage = { ...NONE, input_tokens: 1_000_000 };
    expect(costUsd(PRICES, million)).toBe(3);
    expect(costUsd({ ...PRICES, input: 7 }, million)).toBe(7);
  });

  it('bills output tokens at the output price', () => {
    expect(costUsd(PRICES, { ...NONE, output_tokens: 1_000_000 })).toBe(15);
  });

  it('bills cache-read tokens at cacheRead, not input', () => {
    expect(costUsd(PRICES, { ...NONE, cache_read_input_tokens: 1_000_000 })).toBe(0.3);
  });

  it('bills cache-creation tokens at cacheWrite', () => {
    expect(costUsd(PRICES, { ...NONE, cache_creation_input_tokens: 1_000_000 })).toBe(3.75);
  });

  it('sums the four token kinds', () => {
    const usage: Usage = {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
    };
    expect(costUsd(PRICES, usage)).toBeCloseTo(3 + 15 + 0.3 + 3.75, 10);
  });

  it('treats missing cache fields as zero', () => {
    expect(costUsd(PRICES, NONE)).toBe(0);
  });
});

describe('worstCaseUsd', () => {
  it('prices input and max output tokens with no cache discount', () => {
    expect(worstCaseUsd(PRICES, 1_000_000, 0)).toBe(3.75);
    expect(worstCaseUsd(PRICES, 0, 1_000_000)).toBe(15);
  });

  it('is never below costUsd for any usage with the same totals, whatever price is the highest', () => {
    const est = 10_000;
    const max = 4096;
    const splits: Usage[] = [
      { input_tokens: est, output_tokens: max },
      { input_tokens: 0, output_tokens: max, cache_read_input_tokens: est },
      { input_tokens: 0, output_tokens: max, cache_creation_input_tokens: est },
      { input_tokens: 1_000, output_tokens: 0, cache_read_input_tokens: 4_000, cache_creation_input_tokens: 5_000 },
    ];
    const lists: Prices[] = [PRICES, { input: 5, output: 15, cacheRead: 0.3, cacheWrite: 1 }, { input: 1, output: 15, cacheRead: 9, cacheWrite: 2 }];
    for (const prices of lists) {
      for (const u of splits) {
        expect(worstCaseUsd(prices, est, max)).toBeGreaterThanOrEqual(costUsd(prices, u));
      }
    }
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
