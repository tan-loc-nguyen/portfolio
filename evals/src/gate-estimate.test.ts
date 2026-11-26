// The numbers the eval picker shows before a choice, and what is printed before paid calls. No model call: the runner is mocked.
import { checksDir, LAYOUT } from '@portfolio/content-tools';
import { parseCorpusDir } from '@portfolio/shared/node';
import { CHAT_CONFIG } from '@portfolio/shared/chat';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCases } from './cases';
import { createGate, estimateGate, projectGateCost } from './release-command';
import { estimateCorpusTokens } from './runner';

const mocked = vi.hoisted(() => ({ printed: [] as string[], runs: [] as number[] }));
vi.mock('./runner', async (original) => ({
  ...(await original<object>()),
  runEvals: async (options: { cases: unknown[] }) => {
    mocked.runs.push(mocked.printed.length);
    return { pass: true, cases: options.cases };
  },
}));
vi.mock('./clients', () => ({ evalClients: () => ({}) }));
// createGate picks its own case directories: the committed ones here too, never data/personal
vi.mock('./sources', async () => {
  const { checksDir, LAYOUT } = await import('@portfolio/content-tools');
  return { caseDirsFor: () => [LAYOUT.genericChecks, checksDir(LAYOUT.example)] };
});

afterEach(() => vi.restoreAllMocks());

// the committed example, so the owner's data/personal is never read
const dirs = [LAYOUT.genericChecks, checksDir(LAYOUT.example)];
const example = () => parseCorpusDir(`${LAYOUT.example}/corpus`);

describe('estimateGate', () => {
  it('counts every case, and prices them with the model.yaml prices', async () => {
    const docs = await example();
    const all = loadCases(dirs);
    const estimate = estimateGate({ docs, dirs });
    const expected = projectGateCost({ prices: CHAT_CONFIG.prices, corpusTokens: estimateCorpusTokens(docs), cases: all.length, maxCostUsd: estimate.maxCostUsd });
    expect(estimate.of()).toEqual({ cases: all.length, upperBoundUsd: expected.upperBoundUsd });
    expect(estimate.maxCostUsd).toBeGreaterThan(0);
  });

  it('prices a picked set by its own cases, and an empty set as nothing', async () => {
    const docs = await example();
    const picked = loadCases(dirs).filter((c) => c.category === 'attack' || c.category === 'trap');
    const estimate = estimateGate({ docs, dirs });
    expect(estimate.of(['attack', 'trap']).cases).toBe(picked.length);
    expect(estimate.of(['attack', 'trap']).upperBoundUsd).toBeLessThan(estimate.of().upperBoundUsd);
    expect(estimate.of([])).toEqual({ cases: 0, upperBoundUsd: 0 });
  });
});

describe('before any paid call', () => {
  it('the gate prints the number of cases, the highest cost and where the run stops', async () => {
    vi.spyOn(console, 'log').mockImplementation((line: string) => void mocked.printed.push(line));
    const env = { ANTHROPIC_EVAL_API_KEY: 'k', OPENAI_EVAL_API_KEY: 'k', OPENROUTER_EVAL_API_KEY: 'k' };
    const gate = await createGate({ env, choice: { mode: 'pick', categories: ['attack'] }, model: CHAT_CONFIG.model, maxCostUsd: 7 });
    await gate.run(await example(), 'hash');
    // printed already when the runner was called
    expect(mocked.runs).toEqual([1]);
    expect(mocked.printed[0]).toMatch(new RegExp(`^${gate.cases} case\\(s\\) x 3 run\\(s\\);.*at most \\$\\d+\\.\\d\\d.*stops above \\$7\\.00`));
  });
});
