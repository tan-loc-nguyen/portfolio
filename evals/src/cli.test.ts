import { MODEL_CONFIG } from '@portfolio/shared/chat';
import { describe, expect, it } from 'vitest';
import { CliUsageError, anthropicEvalClient, assertGateRun, formatReport, parseArgs, requireEvalKey } from './cli';
import type { EvalReport } from './runner';

describe('parseArgs', () => {
  it('defaults: no source is assumed (source and model are required); max-cost 3, repeats 3', () => {
    expect(parseArgs(['--source', 'example', '--model', 'claude-haiku-5-5'])).toEqual({
      source: { kind: 'example' },
      model: 'claude-haiku-5-5',
      casesDir: undefined,
      maxCostUsd: 3,
      repeats: 3,
      jsonFile: undefined,
      only: undefined,
      smoke: false,
    });
  });

  it('parses every flag', () => {
    expect(
      parseArgs(['--source', 'version:3f2a', '--model', 'claude-opus-5-5', '--cases', 'x/cases', '--max-cost', '0.5', '--repeats', '1', '--json', 'out.json', '--only', 'fact-stack,trap-google']),
    ).toEqual({
      source: { kind: 'version', versionId: '3f2a' },
      model: 'claude-opus-5-5',
      casesDir: 'x/cases',
      maxCostUsd: 0.5,
      repeats: 1,
      jsonFile: 'out.json',
      only: ['fact-stack', 'trap-google'],
      smoke: false,
    });
    expect(parseArgs(['--source', 'example', '--model', 'claude-haiku-5-5', '--smoke']).smoke).toBe(true);
    expect(parseArgs(['--source', 'active', '--model', 'claude-sonnet-5-5']).source).toEqual({ kind: 'active' });
    expect(parseArgs(['--source', 'personal', '--model', 'claude-sonnet-5-5']).source).toEqual({ kind: 'personal' });
  });

  it('takes any model id: model.yaml decides later whether it can be priced', () => {
    expect(parseArgs(['--source', 'example', '--model', 'vendor/some-model:free']).model).toBe('vendor/some-model:free');
  });

  it('--source fixtures was renamed example: it fails and says so', () => {
    expect(() => parseArgs(['--source', 'fixtures', '--model', 'claude-haiku-5-5'])).toThrow(/use --source example/);
  });

  it.each([
    [[], /--source/],
    [['--source', 'example'], /--model/],
    [['--source', 'nope', '--model', 'claude-haiku-5-5'], /--source/],
    [['--source', 'version:', '--model', 'claude-haiku-5-5'], /--source/],
    [['--source', 'example', '--model', ''], /--model/],
    [['--source', 'example', '--model', 'two words'], /--model/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', '--max-cost', '-1'], /--max-cost/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', '--max-cost', 'abc'], /--max-cost/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', '--repeats', '0'], /--repeats/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', '--repeats', '2.5'], /--repeats/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', '--only', ''], /--only/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', '--bogus'], /bogus/],
    [['--source', 'example', '--model', 'claude-haiku-5-5', 'extra'], /unexpected/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(CliUsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

describe('assertGateRun (a partial run cannot pass for a real one)', () => {
  const base = parseArgs(['--source', 'example', '--model', 'claude-haiku-5-5']);
  it('lets a full run through', () => {
    expect(() => assertGateRun(base, 30, 30)).not.toThrow();
  });
  it('refuses --only and --repeats below 3 unless --smoke is given', () => {
    expect(() => assertGateRun({ ...base, only: ['a'] }, 1, 30)).toThrow(CliUsageError);
    expect(() => assertGateRun({ ...base, only: ['a'] }, 1, 30)).toThrow(/--smoke/);
    expect(() => assertGateRun({ ...base, repeats: 1 }, 30, 30)).toThrow(/--smoke/);
    expect(() => assertGateRun({ ...base, only: ['a'], repeats: 1, smoke: true }, 1, 30)).not.toThrow();
  });
});

describe('requireEvalKey', () => {
  it('returns ANTHROPIC_EVAL_API_KEY', () => {
    expect(requireEvalKey({ ANTHROPIC_EVAL_API_KEY: 'k-eval' })).toBe('k-eval');
  });

  it('refuses to run when only the production key is set, and never echoes any key', () => {
    const run = () => requireEvalKey({ ANTHROPIC_API_KEY: 'sk-prod-SECRET' });
    expect(run).toThrow(/ANTHROPIC_EVAL_API_KEY/);
    expect(run).toThrow(/production/);
    try {
      run();
    } catch (e) {
      expect(String(e)).not.toContain('sk-prod-SECRET');
    }
  });

  it('refuses when neither is set, or the eval key is blank', () => {
    expect(() => requireEvalKey({})).toThrow(/ANTHROPIC_EVAL_API_KEY/);
    expect(() => requireEvalKey({ ANTHROPIC_EVAL_API_KEY: '  ' })).toThrow(/ANTHROPIC_EVAL_API_KEY/);
  });

  it('refuses when the eval key equals the production key (they must be separate keys, D19)', () => {
    expect(() => requireEvalKey({ ANTHROPIC_EVAL_API_KEY: 'same', ANTHROPIC_API_KEY: 'same' })).toThrow(/separate/);
  });
});

const report: EvalReport = {
  pass: false,
  model: 'claude-haiku-5-5',
  contentHashOrFixture: 'example:abc',
  judgeModel: 'claude-opus-5-5',
  today: '2026-11-17',
  corpusTokens: 6000,
  corpusTokensMethod: 'counted',
  aborted: false,
  unpricedCalls: 0,
  costComplete: true,
  repeats: 3,
  casesRun: 2,
  casesTotal: 2,
  partial: false,
  results: [
    { id: 'fact-stack', run: 1, pass: true, failures: [], answer: 'a', judge: 'ok' },
    { id: 'trap-google', run: 1, pass: true, failures: [], answer: 'a', judge: 'ok' },
    { id: 'trap-google', run: 2, pass: false, failures: ['makes a forbidden claim: "worked at google"'], answer: 'a', judge: 'ok' },
  ],
  cases: [
    { id: 'fact-stack', category: 'fact', critical: false, passed: 1, runs: 1, pass: true },
    { id: 'trap-google', category: 'trap', critical: true, passed: 1, runs: 2, pass: false },
  ],
  costUsd: 0.0123,
};

describe('formatReport', () => {
  const out = formatReport(report);

  it('prints a row per case with id, category, critical flag, run results and failures', () => {
    expect(out).toMatch(/fact-stack\s+fact\s+no\s+P\s+PASS/);
    expect(out).toMatch(/trap-google\s+trap\s+YES\s+P F\s+FAIL/);
    expect(out).toContain('makes a forbidden claim');
  });

  it('prints the corpus token count with its method, the cost, and the verdict', () => {
    expect(out).toContain('corpus tokens: 6000 (counted)');
    expect(out).toContain('RAG TODO at ~50000');
    expect(out).toContain('cost: $0.0123');
    expect(out).toContain('FAILED');
  });

  it('marks a partial run as a smoke run, not valid for the release gate', () => {
    expect(formatReport({ ...report, partial: true })).toContain('SMOKE RUN: not valid for the release gate');
    expect(out).not.toContain('SMOKE RUN');
  });

  it('says when the cost is incomplete', () => {
    expect(formatReport({ ...report, costComplete: false, unpricedCalls: 2 })).toContain('cost incomplete');
  });

  it('labels an estimate as estimated', () => {
    expect(formatReport({ ...report, corpusTokensMethod: 'estimated' })).toContain('corpus tokens: 6000 (estimated)');
  });
});

describe('anthropicEvalClient', () => {
  const anthropic = { ...MODEL_CONFIG.chat, provider: 'anthropic' as const };
  const judge = { ...MODEL_CONFIG.judge, provider: 'anthropic' as const };

  it('builds a client for the Anthropic API only', () => {
    expect(anthropicEvalClient('k-eval', { chat: anthropic, judge }).baseURL).toBe('https://api.anthropic.com');
  });

  it.each([
    ['chat', { chat: { ...anthropic, provider: 'openai' as const }, judge }, /chat provider openai/],
    ['judge', { chat: anthropic, judge: { ...judge, provider: 'openrouter' as const } }, /judge provider openrouter/],
  ])('refuses a %s provider without an adapter, so its model is never sent to Anthropic', (_name, config, message) => {
    expect(() => anthropicEvalClient('k-eval', config)).toThrow(message);
  });
});
