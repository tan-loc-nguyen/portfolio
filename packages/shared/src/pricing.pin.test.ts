// The numbers the spend ledger and the eval cost guard produced before the prices moved to model.yaml, to the last digit.
import { describe, expect, it } from 'vitest';
import { costUsd, worstCaseUsd } from './pricing';

const MIXED = { input_tokens: 1234, output_tokens: 567, cache_read_input_tokens: 8901, cache_creation_input_tokens: 2345 };
const RECORDED = { input_tokens: 47, output_tokens: 221, cache_creation_input_tokens: 6072, cache_read_input_tokens: 0 };
const JUDGE = { input_tokens: 500, output_tokens: 100 };

// the old table's rows, written out: model.yaml is the owner's to change, these sums are not
describe.each([
  ['Sonnet 5.5', { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, [0.0148906, 0.017484, 0.002], [0.09846, 0.03524, 0.3496025]],
  ['Opus 5.5', { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, [0.0297812, 0.034968, 0.004], [0.19692, 0.07048, 0.699205]],
])('%s', (_name, prices, costs, worsts) => {
  it('costs exactly what it did', () => {
    expect([MIXED, RECORDED, JUDGE].map((u) => costUsd(prices, u))).toEqual(costs);
  });
  it('reserves exactly what it did', () => {
    expect([worstCaseUsd(prices, 23_000, 4096), worstCaseUsd(prices, 6096, 2000), worstCaseUsd(prices, 123_457, 4096)]).toEqual(worsts);
  });
});
