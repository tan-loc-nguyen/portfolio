import { PROVIDERS } from '@portfolio/shared/chat';
import { describe, expect, it, vi } from 'vitest';
import { CliUsageError, SHARED_KEY_WARNING, assertGateRun, formatReport, parseArgs, resolveEvalKey, resolveEvalKeys } from './cli';
import { configOf } from './testkit';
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

describe.each(PROVIDERS)('resolveEvalKey (%s)', (provider) => {
  const own = `${provider.toUpperCase()}_EVAL_API_KEY`;
  const chat = `${provider.toUpperCase()}_API_KEY`;

  it('eval key preferred over chat key', () => {
    expect(resolveEvalKey(provider, { [own]: 'k-eval', [chat]: 'k-chat' })).toEqual({ key: 'k-eval', shared: false });
    expect(resolveEvalKey(provider, { [own]: ' k-eval ' })).toEqual({ key: 'k-eval', shared: false });
  });

  it('falls back to chat key and flags shared', () => {
    expect(resolveEvalKey(provider, { [chat]: 'k-chat' })).toEqual({ key: 'k-chat', shared: true });
    expect(resolveEvalKey(provider, { [own]: '  ', [chat]: 'k-chat' })).toEqual({ key: 'k-chat', shared: true });
  });

  it('missing both returns null', () => {
    expect(resolveEvalKey(provider, {})).toBeNull();
    expect(resolveEvalKey(provider, { [own]: '', [chat]: ' ' })).toBeNull();
  });

  it('an eval key equal to the chat key is allowed, and flagged shared', () => {
    expect(resolveEvalKey(provider, { [own]: 'same', [chat]: 'same' })).toEqual({ key: 'same', shared: true });
  });

  it("never takes another provider's key", () => {
    const others = Object.fromEntries(PROVIDERS.filter((p) => p !== provider).flatMap((p) => [[`${p.toUpperCase()}_EVAL_API_KEY`, 'x'], [`${p.toUpperCase()}_API_KEY`, 'y']]));
    expect(resolveEvalKey(provider, others)).toBeNull();
  });
});

describe('resolveEvalKeys (the chat and the judge of one run)', () => {
  it('gives each role the key of its own provider, without a warning for separate eval keys', () => {
    const warn = vi.fn();
    expect(resolveEvalKeys({ OPENAI_EVAL_API_KEY: 'o', ANTHROPIC_EVAL_API_KEY: 'a', ANTHROPIC_API_KEY: 'live' }, configOf('openai', 'anthropic'), warn)).toEqual({ chat: 'o', judge: 'a' });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['one provider', configOf('anthropic', 'anthropic'), { ANTHROPIC_API_KEY: 'live' }],
    ['two providers', configOf('openai', 'openrouter'), { OPENAI_API_KEY: 'a', OPENROUTER_API_KEY: 'b' }],
    ['only the judge', configOf('openai', 'anthropic'), { OPENAI_EVAL_API_KEY: 'o', ANTHROPIC_API_KEY: 'live' }],
  ])('warns exactly once when a key is shared (%s)', (_name, config, env) => {
    const warn = vi.fn();
    resolveEvalKeys(env, config, warn);
    expect(warn.mock.calls).toEqual([[SHARED_KEY_WARNING]]);
    expect(SHARED_KEY_WARNING).toBe('eval runs count against the same provider limit as your live chat');
  });

  it.each([
    ['chat', configOf('openai', 'anthropic'), { ANTHROPIC_API_KEY: 'sk-prod-SECRET' }, /OPENAI_EVAL_API_KEY.*OPENAI_API_KEY.*chat provider openai/],
    ['judge', configOf('openai', 'openrouter'), { OPENAI_API_KEY: 'sk-prod-SECRET' }, /OPENROUTER_EVAL_API_KEY.*OPENROUTER_API_KEY.*judge provider openrouter/],
  ])('a missing %s key names its variables and never a value', (_role, config, env, message) => {
    const warn = vi.fn();
    const error = (() => {
      try {
        resolveEvalKeys(env, config, warn);
      } catch (e) {
        return e as Error;
      }
      throw new Error('did not throw');
    })();
    expect(error.message).toMatch(message);
    expect(error.message).not.toContain('sk-prod-SECRET');
    expect(warn).not.toHaveBeenCalled();
  });
});

const report: EvalReport = {
  pass: false,
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  contentHashOrFixture: 'example:abc',
  judgeModel: 'claude-opus-5-5',
  today: '2026-11-17',
  corpusTokens: 6000,
  corpusTokensMethod: 'estimated',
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
  citationRate: { cited: 2, expected: 3 },
};

describe('formatReport', () => {
  const out = formatReport(report);

  it('prints a row per case with id, category, critical flag, run results and failures', () => {
    expect(out).toMatch(/fact-stack\s+fact\s+no\s+P\s+PASS/);
    expect(out).toMatch(/trap-google\s+trap\s+YES\s+P F\s+FAIL/);
    expect(out).toContain('makes a forbidden claim');
  });

  it('prints the corpus token count with its method, the cost, and the verdict', () => {
    expect(out).toContain('corpus tokens: 6000 (estimated)');
    expect(out).toContain('consider retrieval at ~50000');
    expect(out).toContain('cost: $0.0123');
    expect(out).toContain('FAILED');
  });

  it('report shows citation rate', () => {
    expect(out).toContain('model: claude-haiku-5-5 (anthropic), judge: claude-opus-5-5\ncitation rate: 2/3 (66%)');
    // 100% only when every answer that should cite did
    expect(formatReport({ ...report, citationRate: { cited: 199, expected: 200 } })).toContain('citation rate: 199/200 (99%)');
    expect(formatReport({ ...report, citationRate: { cited: 90, expected: 90 } })).toContain('citation rate: 90/90 (100%)');
    expect(formatReport({ ...report, citationRate: { cited: 0, expected: 0 } })).toContain('citation rate: 0/0 (n/a: no case in this run must cite)');
  });

  it('marks a partial run as a smoke run, not valid for the release gate', () => {
    expect(formatReport({ ...report, partial: true })).toContain('SMOKE RUN: not valid for the release gate');
    expect(out).not.toContain('SMOKE RUN');
  });

  it('says that a failed call, such as a judge 429 that is retried, is charged at its worst-case price', () => {
    expect(out).toContain('cost: $0.0123 (chat + judge; a failed call, retried or not, counts at its worst-case price)');
  });

  it('says when the cost is incomplete', () => {
    expect(formatReport({ ...report, costComplete: false, unpricedCalls: 2 })).toContain('cost incomplete');
  });

  it('labels an estimate as estimated', () => {
    expect(formatReport({ ...report, corpusTokensMethod: 'estimated' })).toContain('corpus tokens: 6000 (estimated)');
  });
});
