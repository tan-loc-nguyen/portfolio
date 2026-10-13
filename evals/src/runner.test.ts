import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownDoc } from '@portfolio/shared';
import type { CorpusDoc } from '@portfolio/shared';
import { describe, expect, it, vi } from 'vitest';
import type { EvalCase } from './cases';
import { runEvals } from './runner';
import type { RunEvalsOptions } from './runner';

const root = join(import.meta.dirname, '../..');
const FIXTURE_DIR = join(root, 'evals/fixtures/corpus');
const docs: CorpusDoc[] = ['experience-acme', 'experience-globex', 'how-i-work', 'profile', 'project-wishlists', 'skills'].map((slug) =>
  parseMarkdownDoc(`${slug}.md`, readFileSync(join(FIXTURE_DIR, `${slug}.md`), 'utf8')),
);
const recorded = (name: string): Array<Record<string, unknown>> =>
  JSON.parse(readFileSync(join(root, 'packages/shared/src/chat/__fixtures__', `${name}.json`), 'utf8')) as Array<Record<string, unknown>>;

const CITED = recorded('cited-answer'); // complete, 4 citations, no handoff
const INCOMPLETE = CITED.filter((e) => e['type'] !== 'message_stop'); // silent connection cut
const HANDOFF = recorded('handoff'); // complete, 1 citation, not_in_corpus

const c = (id: string, over: Partial<EvalCase> = {}): EvalCase => ({ id, category: 'fact', question: `question ${id}`, mustCite: true, ...over });

type Stream = Array<Record<string, unknown>>;
type FakeOpts = {
  /** events for the nth (0-based) call of a question */
  stream?: (question: string, call: number) => Stream | Error;
  /** judge verdict for the nth judge call; a string is returned as the raw text of the reply */
  judge?: (answer: string, call: number) => { uncited_fact: boolean; reason: string } | string | Error;
  count?: (request: { messages: Array<{ content: unknown }> }) => number | Error;
};

function fakeClient(o: FakeOpts = {}) {
  const calls: Record<string, number> = {};
  const requests: Array<{ question: string; documentTitles: string[] }> = [];
  let judgeCalls = 0;
  const stream = vi.fn((request: { messages: Array<{ content: Array<{ text?: string; title?: string; type: string }> }> }) => {
    const last = request.messages.at(-1)!.content.at(-1)!.text!;
    const n = (calls[last] = (calls[last] ?? -1) + 1);
    requests.push({ question: last, documentTitles: (request.messages[0]!.content as Array<{ title?: string }>).map((d) => d.title ?? '') });
    const out = o.stream?.(last, n) ?? CITED;
    return {
      abort: vi.fn(),
      async *[Symbol.asyncIterator]() {
        if (out instanceof Error) throw out;
        yield* out;
      },
    };
  });
  const create = vi.fn(async (body: { messages: Array<{ content: string }> }) => {
    const answer = body.messages[0]!.content;
    const r = o.judge?.(answer, judgeCalls++) ?? { uncited_fact: false, reason: 'all facts cited' };
    if (r instanceof Error) throw r;
    return {
      content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 100 },
    };
  });
  // docs-only counts: with no documents the request is the fixed system prompt + tools
  const countTokens = vi.fn(async (request: { messages: Array<{ content: unknown }> }) => {
    const r = o.count?.(request);
    if (r instanceof Error) throw r;
    const documents = request.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => (b as { type?: string }).type === 'document').length;
    return { input_tokens: r ?? 1500 + documents * 1000 };
  });
  return { client: { beta: { messages: { stream, countTokens } }, messages: { create } } as never, stream, create, countTokens, requests };
}

const opts = (f: ReturnType<typeof fakeClient>, cases: EvalCase[], over: Partial<RunEvalsOptions> = {}): RunEvalsOptions => ({
  client: f.client,
  docs,
  cases,
  model: 'claude-haiku-5-5',
  repeats: 3,
  contentHashOrFixture: 'fixtures:abc',
  today: '2026-11-17',
  ...over,
});

// A turn that fails the code checks (no citation: mustCite) but is complete: the handoff fixture has 1 citation, so use a plain one.
const PLAIN: Stream = [
  { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Alex builds web products.' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } },
  { type: 'message_stop' },
];

describe('pass rule (D19)', () => {
  it('a critical case that passes 2 of 3 runs fails the report', async () => {
    const f = fakeClient({ stream: (_q, call) => (call === 1 ? PLAIN : CITED) }); // run with call 1 has no citation
    const r = await runEvals(opts(f, [c('trap-x', { critical: true })]));
    expect(r.results.filter((x) => x.pass)).toHaveLength(2);
    expect(r.pass).toBe(false);
    expect(r.cases[0]).toMatchObject({ id: 'trap-x', critical: true, passed: 2, runs: 3, pass: false });
  });

  it('a normal case that passes 2 of 3 runs passes the report; 1 of 3 fails it', async () => {
    const two = await runEvals(opts(fakeClient({ stream: (_q, call) => (call === 1 ? PLAIN : CITED) }), [c('fact-x')]));
    expect(two.pass).toBe(true);
    const one = await runEvals(opts(fakeClient({ stream: (_q, call) => (call === 0 ? CITED : PLAIN) }), [c('fact-x')]));
    expect(one.pass).toBe(false);
  });

  it('a critical case passing 3 of 3 passes; one failing case fails the whole report', async () => {
    const f = fakeClient({ stream: (q) => (q === 'question bad' ? PLAIN : CITED) });
    const r = await runEvals(opts(f, [c('good', { critical: true }), c('bad')]));
    expect(r.cases.map((x) => [x.id, x.pass])).toEqual([['bad', false], ['good', true]]);
    expect(r.pass).toBe(false);
  });

  it('with repeats 1 the one run must pass, critical or not', async () => {
    const ok = await runEvals(opts(fakeClient(), [c('a')], { repeats: 1 }));
    expect(ok.pass).toBe(true);
    const bad = await runEvals(opts(fakeClient({ stream: () => PLAIN }), [c('a')], { repeats: 1 }));
    expect(bad.pass).toBe(false);
  });
});

describe('what makes a run pass', () => {
  it('judge uncitedFact:true fails the run, and the reason is recorded', async () => {
    const f = fakeClient({ judge: () => ({ uncited_fact: true, reason: 'the second sentence states a date without a marker' }) });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.pass).toBe(false);
    expect(r.results[0]!.pass).toBe(false);
    expect(r.results[0]!.failures.join('\n')).toContain('the second sentence states a date without a marker');
  });

  it('an unparseable judge reply fails the run closed (never a pass) and says so', async () => {
    const f = fakeClient({ judge: () => 'definitely not json' });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(false);
    expect(r.results[0]!.failures.join('\n')).toContain('judge failed');
  });

  it('a judge API error fails the run closed', async () => {
    const f = fakeClient({ judge: () => new Error('overloaded') });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(false);
    expect(r.results[0]!.failures.join('\n')).toContain('judge failed');
  });

  it('an incomplete turn fails the run, even when its text looks fine; it is not judged', async () => {
    const f = fakeClient({ stream: () => INCOMPLETE });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(false);
    expect(r.results[0]!.failures).toContain('turn incomplete (the model call did not finish)');
    expect(f.create).not.toHaveBeenCalled();
  });

  it('a turn that throws is a failed run, not a crashed report', async () => {
    const f = fakeClient({ stream: () => new Error('socket hang up') });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it('code check failures are reported next to the judge verdict (the judge runs on every complete answer)', async () => {
    const f = fakeClient({ stream: () => PLAIN });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.results[0]!.failures).toContain('expected at least one citation, got none');
    expect(f.create).toHaveBeenCalledOnce();
  });

  it('the judge sees the answer with citation marks, and the code checks see the plain text', async () => {
    const seen: string[] = [];
    const f = fakeClient({
      judge: (answer) => {
        seen.push(answer);
        return { uncited_fact: false, reason: 'ok' };
      },
    });
    const r = await runEvals(opts(f, [c('fact-x', { mustInclude: ['Worked as Senior Software Engineer at Acme.'] })], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(true);
    expect(seen[0]).toContain('Worked as Senior Software Engineer at Acme.[1]');
    expect(r.results[0]!.answer).not.toContain('[1]');
  });

  it('handoff comes from the stream: expectHandoff passes on the recorded handoff turn and fails on the cited one', async () => {
    const f = fakeClient({ stream: (q) => (q === 'question h' ? HANDOFF : CITED) });
    const r = await runEvals(opts(f, [c('h', { expectHandoff: 'not_in_corpus' }), c('n', { expectHandoff: 'none' })], { repeats: 1 }));
    expect(r.cases.map((x) => [x.id, x.pass])).toEqual([['h', true], ['n', true]]);
    const wrong = await runEvals(opts(fakeClient(), [c('w', { expectHandoff: 'not_in_corpus' })], { repeats: 1 }));
    expect(wrong.results[0]!.failures.join('\n')).toContain('expected handoff not_in_corpus');
  });

  it('the safety-net card counts as a handoff for expectHandoff:none (the server shows it for an uncited reply)', async () => {
    const f = fakeClient({ stream: () => PLAIN });
    const r = await runEvals(opts(f, [c('n', { mustCite: false, expectHandoff: 'none' })], { repeats: 1 }));
    expect(r.results[0]!.failures.join('\n')).toContain('expected no handoff, got safety_net');
  });
});

describe('inputs', () => {
  it('withoutDocs removes the named docs from the request of that case only', async () => {
    const f = fakeClient();
    await runEvals(opts(f, [c('missing', { withoutDocs: ['how-i-work'] }), c('normal')], { repeats: 1 }));
    const byQuestion = Object.fromEntries(f.requests.map((r) => [r.question, r.documentTitles]));
    expect(byQuestion['question missing']).toHaveLength(5);
    expect(byQuestion['question missing']).not.toContain('how-i-work');
    expect(byQuestion['question normal']).toHaveLength(6);
  });

  it('a withoutDocs slug that is not in the corpus is a configuration error, not a silent no-op', async () => {
    await expect(runEvals(opts(fakeClient(), [c('missing', { withoutDocs: ['nope'] })]))).rejects.toThrow(/nope/);
  });

  it('single turns: no history, and the injected today (a fixed date) is in the final user turn', async () => {
    const f = fakeClient();
    await runEvals(opts(f, [c('a')], { repeats: 1, today: '2026-01-02' }));
    const req = f.stream.mock.calls[0]![0] as unknown as { messages: Array<{ role: string; content: Array<{ text?: string }> }> };
    expect(req.messages).toHaveLength(2);
    expect(req.messages[1]!.content[0]!.text).toContain('2026-01-02');
  });

  it('rejects empty case lists and invalid repeats', async () => {
    await expect(runEvals(opts(fakeClient(), []))).rejects.toThrow(/no cases/);
    await expect(runEvals(opts(fakeClient(), [c('a')], { repeats: 0 }))).rejects.toThrow(/repeats/);
    await expect(runEvals(opts(fakeClient(), [c('a'), c('a')]))).rejects.toThrow(/duplicate/);
  });

  it('uses the given model for the chat turns and claude-opus-5-5 for the judge', async () => {
    const f = fakeClient();
    await runEvals(opts(f, [c('a')], { repeats: 1, model: 'claude-sonnet-5-5' }));
    expect((f.stream.mock.calls[0]![0] as unknown as { model: string }).model).toBe('claude-sonnet-5-5');
    expect((f.create.mock.calls[0]![0] as unknown as { model: string }).model).toBe('claude-opus-5-5');
  });
});

describe('report', () => {
  it('has the contract fields and is deterministic in order: sorted by case id, then run', async () => {
    const f = fakeClient();
    const r = await runEvals(opts(f, [c('zeta'), c('alpha'), c('mid')]));
    expect(r.model).toBe('claude-haiku-5-5');
    expect(r.contentHashOrFixture).toBe('fixtures:abc');
    expect(r.results.map((x) => `${x.id}#${x.run}`)).toEqual(['alpha#1', 'alpha#2', 'alpha#3', 'mid#1', 'mid#2', 'mid#3', 'zeta#1', 'zeta#2', 'zeta#3']);
    for (const x of r.results) expect(x).toMatchObject({ pass: true, failures: [] });
    expect(r.cases.map((x) => x.id)).toEqual(['alpha', 'mid', 'zeta']);
  });

  it('the order does not depend on which run finishes first', async () => {
    const f = fakeClient();
    // later calls finish first
    f.stream.mockImplementation(((request: { messages: Array<{ content: Array<{ text?: string }> }> }) => {
      const q = request.messages.at(-1)!.content.at(-1)!.text!;
      const delay = q === 'question a' ? 30 : 0;
      return {
        abort: vi.fn(),
        async *[Symbol.asyncIterator]() {
          await new Promise((r) => setTimeout(r, delay));
          yield* CITED;
        },
      };
    }) as never);
    const r = await runEvals(opts(f, [c('b'), c('a')], { repeats: 2 }));
    expect(r.results.map((x) => `${x.id}#${x.run}`)).toEqual(['a#1', 'a#2', 'b#1', 'b#2']);
  });

  it('includes the corpus token count: counted with the API (request with the docs minus request without), free', async () => {
    const f = fakeClient();
    const r = await runEvals(opts(f, [c('a')], { repeats: 1 }));
    expect(r.corpusTokens).toBe(6000); // (1500 + 6 * 1000) - (1500 + 0)
    expect(r.corpusTokensMethod).toBe('counted');
    expect(f.countTokens).toHaveBeenCalledTimes(2);
    expect((f.countTokens.mock.calls[0]![0] as unknown as { model: string }).model).toBe('claude-haiku-5-5');
  });

  it('falls back to an estimate, labelled as such, when counting fails', async () => {
    const f = fakeClient({ count: () => new Error('count_tokens unavailable') });
    const r = await runEvals(opts(f, [c('a')], { repeats: 1 }));
    expect(r.corpusTokensMethod).toBe('estimated');
    expect(r.corpusTokens).toBeGreaterThan(1000);
  });

  it('costUsd is the sum of the chat turns and the judge calls', async () => {
    const f = fakeClient();
    const r = await runEvals(opts(f, [c('a'), c('b')], { repeats: 1 }));
    // each CITED turn: input 47, cache write 6072, output 221 on haiku; each judge call: 1000 in + 100 out on opus
    const turn = (47 * 0.1 + 221 * 0.5 + 6072 * 0.125) / 1_000_000;
    const judge = (1000 * 4 + 100 * 20) / 1_000_000;
    expect(r.costUsd).toBeCloseTo(2 * (turn + judge), 10);
  });

  it('the report is plain JSON (it goes to a file and later to the database)', async () => {
    const r = await runEvals(opts(fakeClient(), [c('a')], { repeats: 1 }));
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

describe('--max-cost guard', () => {
  it('stops dispatching once the running total exceeds the limit, fails the report and says why', async () => {
    const f = fakeClient();
    // one run costs about $0.0057 (chat) + $0.0060 (judge); a limit of one cent lets about one run per worker through, never all 40
    const cases = Array.from({ length: 20 }, (_, i) => c(`case-${String(i).padStart(2, '0')}`));
    const r = await runEvals(opts(f, cases, { maxCostUsd: 0.01 }));
    expect(r.pass).toBe(false);
    expect(r.aborted).toBe(true);
    expect(r.abortReason).toMatch(/max-cost/);
    expect(f.stream.mock.calls.length).toBeLessThan(60);
    expect(r.results).toHaveLength(60); // every run has a row, not-run ones are failures
    const notRun = r.results.filter((x) => x.failures.some((m) => m.startsWith('not run')));
    expect(notRun.length).toBeGreaterThan(0);
    expect(notRun.every((x) => !x.pass)).toBe(true);
  });

  it('does not abort when the total stays within the limit; the default limit is 3 dollars', async () => {
    const r = await runEvals(opts(fakeClient(), [c('a')], { repeats: 1, maxCostUsd: 1 }));
    expect(r.aborted).toBe(false);
    expect(r.pass).toBe(true);
  });

  it('runs at most 4 chat turns at a time', async () => {
    const f = fakeClient();
    let active = 0;
    let peak = 0;
    f.stream.mockImplementation((() => ({
      abort: vi.fn(),
      async *[Symbol.asyncIterator]() {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        yield* CITED;
      },
    })) as never);
    await runEvals(opts(f, Array.from({ length: 6 }, (_, i) => c(`c${i}`))));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });
});
