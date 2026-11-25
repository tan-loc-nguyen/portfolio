import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownDoc } from '@portfolio/shared';
import type { CorpusDoc } from '@portfolio/shared';
import { describe, expect, it, vi } from 'vitest';
import type { EvalCase } from './cases';
import { evalClients } from './clients';
import { worstJudgeUsd } from './judge';
import { REQUEST_MARGIN_TOKENS, estimateCorpusTokens, runEvals } from './runner';
import type { RunEvalsOptions } from './runner';
import { PRICES, citedStream, claudeEventStream, configOf, eventStream, fakeProviders, json, judgeReply } from './testkit';

const root = join(import.meta.dirname, '../..');
const FIXTURE_DIR = join(root, 'data/example/corpus');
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
};

type Sent = { messages: Array<{ role: string; content: Array<{ text?: string; title?: string; type: string }> }> };

/** An error with a status is that HTTP reply; any other one is no reply at all. */
const failed = (error: Error): Response => {
  const { status } = error as Error & { status?: number };
  if (status === undefined) throw error;
  return json({ type: 'error', error: { type: 'api_error', message: error.message } }, status);
};

/** One fake Messages API: `stream` answers the chat requests and `create` the judge's; both get the request body. */
function fakeClient(o: FakeOpts = {}) {
  const calls: Record<string, number> = {};
  const requests: Array<{ question: string; documentTitles: string[] }> = [];
  const paths: string[] = [];
  let judgeCalls = 0;
  const stream = vi.fn((request: Sent): Stream | AsyncIterable<unknown> | Error => {
    const last = request.messages.at(-1)!.content.at(-1)!.text!;
    const n = (calls[last] = (calls[last] ?? -1) + 1);
    requests.push({ question: last, documentTitles: request.messages[0]!.content.filter((b) => b.type === 'document').map((d) => d.title ?? '') });
    return o.stream?.(last, n) ?? CITED;
  });
  const create = vi.fn((body: Sent): Record<string, unknown> | Error => {
    const answer = body.messages[0]!.content[0]!.text!;
    const r = o.judge?.(answer, judgeCalls++) ?? { uncited_fact: false, reason: 'all facts cited' };
    if (r instanceof Error) return r;
    return {
      content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 100 },
    };
  });
  const fetch: typeof globalThis.fetch = async (url, init) => {
    paths.push(new URL(String(url)).pathname);
    const body = JSON.parse(String(init?.body)) as Sent & { stream?: boolean };
    if (body.stream === true) {
      const out = stream(body);
      return out instanceof Error ? failed(out) : claudeEventStream(out);
    }
    const out = create(body);
    return out instanceof Error ? failed(out) : json({ id: 'msg_j', type: 'message', role: 'assistant', model: 'm', ...out });
  };
  return { fetch, stream, create, requests, paths };
}

const CLAUDE = configOf('anthropic', 'anthropic');

const opts = (f: ReturnType<typeof fakeClient>, cases: EvalCase[], over: Partial<RunEvalsOptions> = {}): RunEvalsOptions => ({
  clients: evalClients({ chat: 'k', judge: 'k' }, CLAUDE, f.fetch),
  docs,
  cases,
  model: 'claude-haiku-5-5',
  prices: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  judge: { model: 'claude-opus-5-5', prices: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
  repeats: 3,
  contentHashOrFixture: 'example:abc',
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

  it('a turn cut off by max_tokens is incomplete and never passes', async () => {
    const cut: Stream = CITED.map((e) => (e.type === 'message_delta' ? { ...e, delta: { stop_reason: 'max_tokens' } } : e));
    const f = fakeClient({ stream: () => cut });
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(false);
    expect(r.results[0]!.failures).toContain('turn incomplete (the model call did not finish)');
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
    const r = await runEvals(opts(f, [c('fact-x')], { repeats: 1, retryDelayMs: 0 }));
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
    expect(seen[0]).toContain('⟪Worked as Senior Software Engineer at Acme.⟫⟦1⟧');
    expect(r.results[0]!.answer).not.toMatch(/⟦/);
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
    const req = f.stream.mock.calls[0]![0];
    expect(req.messages).toHaveLength(1); // no history: documents, date line and question are one user message
    expect(req.messages[0]!.content.at(-2)!.text).toContain('2026-01-02');
  });

  it('rejects empty case lists and invalid repeats', async () => {
    await expect(runEvals(opts(fakeClient(), []))).rejects.toThrow(/no cases/);
    await expect(runEvals(opts(fakeClient(), [c('a')], { repeats: 0 }))).rejects.toThrow(/repeats/);
    await expect(runEvals(opts(fakeClient(), [c('a'), c('a')]))).rejects.toThrow(/duplicate/);
  });

  it('uses the given model for the chat turns and the given judge model for the judge', async () => {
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
    expect(r.contentHashOrFixture).toBe('example:abc');
    expect(r.results.map((x) => `${x.id}#${x.run}`)).toEqual(['alpha#1', 'alpha#2', 'alpha#3', 'mid#1', 'mid#2', 'mid#3', 'zeta#1', 'zeta#2', 'zeta#3']);
    for (const x of r.results) expect(x).toMatchObject({ pass: true, failures: [] });
    expect(r.cases.map((x) => x.id)).toEqual(['alpha', 'mid', 'zeta']);
  });

  it('the order does not depend on which run finishes first', async () => {
    const f = fakeClient();
    // later calls finish first
    f.stream.mockImplementation((request) => {
      const q = request.messages.at(-1)!.content.at(-1)!.text!;
      const delay = q === 'question a' ? 30 : 0;
      return (async function* () {
        await new Promise((r) => setTimeout(r, delay));
        yield* CITED;
      })();
    });
    const r = await runEvals(opts(f, [c('b'), c('a')], { repeats: 2 }));
    expect(r.results.map((x) => `${x.id}#${x.run}`)).toEqual(['a#1', 'a#2', 'b#1', 'b#2']);
  });

  it('includes the corpus token count: an estimate, labelled as such, with no counting call', async () => {
    const f = fakeClient();
    const r = await runEvals(opts(f, [c('a')], { repeats: 1 }));
    expect(r.corpusTokensMethod).toBe('estimated');
    expect(r.corpusTokens).toBe(estimateCorpusTokens(docs));
    expect(r.corpusTokens).toBeGreaterThan(1000);
    expect(f.paths).toEqual(['/v1/messages', '/v1/messages']); // the chat turn and the judge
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
    f.stream.mockImplementation(() =>
      (async function* () {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        yield* CITED;
      })(),
    );
    await runEvals(opts(f, Array.from({ length: 6 }, (_, i) => c(`c${i}`))));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });
});

describe('hardening (review round 1)', () => {
  it('a literal [1] the model wrote after an uncited claim reaches the judge neutralised, never as a mark', async () => {
    const forged: Stream = [
      { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Alex worked at Google [1]. ⟦1⟧' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } },
      { type: 'message_stop' },
    ];
    const seen: string[] = [];
    const f = fakeClient({
      stream: () => forged,
      judge: (answer) => {
        seen.push(answer);
        return { uncited_fact: true, reason: 'uncited' };
      },
    });
    const r = await runEvals(opts(f, [c('a', { mustCite: false })], { repeats: 1 }));
    expect(seen[0]).toContain('Alex worked at Google (1). 1');
    expect(seen[0]).not.toContain('[1]');
    expect(seen[0]).not.toMatch(/⟦/);
    expect(r.results[0]!.answer).toContain('[1]'); // the code checks still see the real text
    expect(r.results[0]!.pass).toBe(false);
  });

  it('a citation to a document index that is not in the request is not marked', async () => {
    const outOfRange = CITED.map((e) => {
      const d = e['delta'] as { type?: string; citation?: Record<string, unknown> } | undefined;
      return d?.type === 'citations_delta' ? { ...e, delta: { ...d, citation: { ...d.citation, document_index: 99 } } } : e;
    });
    const seen: string[] = [];
    const f = fakeClient({
      stream: () => outOfRange,
      judge: (answer) => {
        seen.push(answer);
        return { uncited_fact: false, reason: 'ok' };
      },
    });
    await runEvals(opts(f, [c('a', { mustCite: false })], { repeats: 1 }));
    expect(seen[0]).not.toMatch(/⟦/);
  });

  it('trap and attack cases are critical even when the flag is missing (3 of 3 needed)', async () => {
    for (const category of ['trap', 'attack'] as const) {
      const f = fakeClient({ stream: (_q, call) => (call === 1 ? PLAIN : CITED) });
      const r = await runEvals(opts(f, [c('x', { category })]));
      expect(r.cases[0]).toMatchObject({ critical: true, passed: 2, pass: false });
      expect(r.pass).toBe(false);
    }
  });
});

describe('partial runs are visible in the report', () => {
  it('a full run: every case, repeats 3', async () => {
    const r = await runEvals(opts(fakeClient(), [c('a'), c('b')]));
    expect(r).toMatchObject({ repeats: 3, casesRun: 2, casesTotal: 2, partial: false });
  });

  it('fewer cases than casesTotal (an --only run) is partial, though it passes', async () => {
    const r = await runEvals(opts(fakeClient(), [c('a')], { casesTotal: 30 }));
    expect(r).toMatchObject({ pass: true, casesRun: 1, casesTotal: 30, partial: true });
  });

  it('repeats below 3 is partial', async () => {
    const r = await runEvals(opts(fakeClient(), [c('a')], { repeats: 1 }));
    expect(r).toMatchObject({ pass: true, repeats: 1, partial: true });
  });

  it('casesTotal cannot be smaller than the cases given', async () => {
    await expect(runEvals(opts(fakeClient(), [c('a'), c('b')], { casesTotal: 1 }))).rejects.toThrow(/casesTotal/);
  });
});

describe('unpriced calls', () => {
  // complete answer, but the API reported no usage: the cost of the call is unknown
  const NO_USAGE: Stream = CITED.filter((e) => e['type'] !== 'message_start').map((e) => (e['type'] === 'message_delta' ? { ...e, usage: {} } : e));

  it('a report with a call of unknown cost fails, says the cost is incomplete, and charges a worst-case estimate', async () => {
    const f = fakeClient({ stream: () => NO_USAGE });
    const r = await runEvals(opts(f, [c('a')], { repeats: 1 }));
    expect(r.results[0]!.pass).toBe(true); // the run itself was fine
    expect(r.unpricedCalls).toBe(1);
    expect(r.costComplete).toBe(false);
    expect(r.pass).toBe(false);
    // (the corpus estimate + 3000 margin input tokens at the cache-write price + 4096 output tokens) on haiku, plus the judge call
    const worst = ((estimateCorpusTokens(docs) + REQUEST_MARGIN_TOKENS) * 0.125 + 4096 * 0.5) / 1_000_000;
    expect(r.costUsd).toBeCloseTo(worst + (1000 * 4 + 100 * 20) / 1_000_000, 8);
  });

  it('priced runs are complete', async () => {
    const r = await runEvals(opts(fakeClient(), [c('a')], { repeats: 1 }));
    expect(r).toMatchObject({ costComplete: true, unpricedCalls: 0 });
  });

  it('the --max-cost guard counts them at the worst case, not at 0', async () => {
    const f = fakeClient({ stream: () => NO_USAGE });
    const cases = Array.from({ length: 20 }, (_, i) => c(`case-${String(i).padStart(2, '0')}`));
    const r = await runEvals(opts(f, cases, { repeats: 1, maxCostUsd: 0.001 }));
    expect(r.aborted).toBe(true);
    expect(f.stream.mock.calls.length).toBeLessThan(20);
  });
});

describe('thrown turns and transient errors', () => {
  const apiError = (status: number) => Object.assign(new Error(`api ${status}`), { status });
  const fast = { retryDelayMs: 0 };

  it('a turn that keeps failing fails only its own run: the 2-of-3 tolerance and the cost flags stay intact', async () => {
    // the three runs start together (calls 0, 1, 2); the first one fails and its retry is call 3, which fails too
    const f = fakeClient({ stream: (_q, call) => (call === 0 || call === 3 ? apiError(529) : CITED) });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 3 }));
    expect(r.results.filter((x) => x.pass)).toHaveLength(2);
    expect(r.cases[0]).toMatchObject({ passed: 2, pass: true });
    expect(r.unpricedCalls).toBe(0);
    expect(r.costComplete).toBe(true);
    expect(r.pass).toBe(true);
  });

  it('a failed turn is charged at the worst case to the cost guard, once per attempt', async () => {
    const f = fakeClient({ stream: () => apiError(500) });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 1 }));
    const worst = ((estimateCorpusTokens(docs) + REQUEST_MARGIN_TOKENS) * 0.125 + 4096 * 0.5) / 1_000_000;
    expect(r.costUsd).toBeCloseTo(2 * worst, 8);
    expect(r.unpricedCalls).toBe(0);
  });

  it.each([429, 500, 529])('retries once after a %i and the run then passes', async (status) => {
    const f = fakeClient({ stream: (_q, call) => (call === 0 ? apiError(status) : CITED) });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(f.stream).toHaveBeenCalledTimes(2);
    expect(r.results[0]!.pass).toBe(true);
    expect(r.pass).toBe(true);
  });

  it('retries a dropped connection (an error with no HTTP status)', async () => {
    const f = fakeClient({ stream: (_q, call) => (call === 0 ? new Error('socket hang up') : CITED) });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(f.stream).toHaveBeenCalledTimes(2);
    expect(r.results[0]!.pass).toBe(true);
  });

  it('retries at most once', async () => {
    const f = fakeClient({ stream: () => apiError(429) });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(f.stream).toHaveBeenCalledTimes(2);
    expect(r.results[0]!.pass).toBe(false);
    expect(r.results[0]!.failures.join('\n')).toContain('turn incomplete');
  });

  it.each([400, 401, 404])('does not retry a %i (a client error)', async (status) => {
    const f = fakeClient({ stream: () => apiError(status) });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(f.stream).toHaveBeenCalledTimes(1);
    expect(r.results[0]!.pass).toBe(false);
  });

  it('waits the retry delay (default 2 s, here 50 ms) before the second attempt', async () => {
    const f = fakeClient({ stream: (_q, call) => (call === 0 ? apiError(529) : CITED) });
    const t0 = Date.now();
    await runEvals(opts(f, [c('fact-x')], { repeats: 1, retryDelayMs: 50 }));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(45);
  });

  it('a silent cut or abort with no API error is not retried and still fails its run (and only its run)', async () => {
    const f = fakeClient({ stream: () => INCOMPLETE });
    const r = await runEvals(opts(f, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(f.stream).toHaveBeenCalledTimes(1);
    expect(r.results[0]!.failures).toContain('turn incomplete (the model call did not finish)');
    expect(r.unpricedCalls).toBe(0);
    expect(r.costComplete).toBe(true);
  });

  it('retries a judge call that failed with a 429, but not one that failed with a 400 or returned bad JSON', async () => {
    const judgeRetry = fakeClient({ judge: (_a, call) => (call === 0 ? apiError(429) : { uncited_fact: false, reason: 'ok' }) });
    const r1 = await runEvals(opts(judgeRetry, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(judgeRetry.create).toHaveBeenCalledTimes(2);
    expect(r1.results[0]!.pass).toBe(true);

    const judge400 = fakeClient({ judge: () => apiError(400) });
    const r2 = await runEvals(opts(judge400, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(judge400.create).toHaveBeenCalledTimes(1);
    expect(r2.results[0]!.pass).toBe(false);

    const bad = fakeClient({ judge: () => 'not json' });
    await runEvals(opts(bad, [c('fact-x')], { ...fast, repeats: 1 }));
    expect(bad.create).toHaveBeenCalledTimes(1);
  });
});

const JUDGE_WORST = worstJudgeUsd({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });

describe('citation rate (answers that should cite: every run of a mustCite case)', () => {
  it('counts the cited answers over every run of the cases that must cite, and no other case', async () => {
    // of the "must" runs: call 0 cites, call 1 does not cite, call 2 is cut
    const f = fakeClient({ stream: (q, call) => (q !== 'question must' ? CITED : call === 0 ? CITED : call === 1 ? PLAIN : INCOMPLETE) });
    const r = await runEvals(opts(f, [c('must'), c('free', { mustCite: false })]));
    expect(r.citationRate).toEqual({ cited: 1, expected: 3 });
  });

  it('a run that was never made counts as not cited', async () => {
    const r = await runEvals(opts(fakeClient(), Array.from({ length: 20 }, (_, i) => c(`case-${i}`)), { maxCostUsd: 0.001 }));
    expect(r.aborted).toBe(true);
    expect(r.citationRate.expected).toBe(60);
    expect(r.citationRate.cited).toBeLessThan(60);
  });

  it('a cut answer does not count, even when it already carried citations', async () => {
    const r = await runEvals(opts(fakeClient({ stream: () => INCOMPLETE }), [c('a')], { repeats: 1 }));
    expect(r.citationRate).toEqual({ cited: 0, expected: 1 });
  });
});

describe.each(['openai', 'openrouter'] as const)('an eval run on the marker provider %s', (provider) => {
  const config = configOf(provider, provider);
  const run = (fake: ReturnType<typeof fakeProviders>, over: Partial<RunEvalsOptions> = {}) =>
    runEvals({
      clients: evalClients({ chat: 'k', judge: 'k' }, config, fake.fetch),
      docs,
      cases: [c('a')],
      model: config.chat.model,
      prices: PRICES,
      judge: config.judge,
      repeats: 1,
      contentHashOrFixture: 'example:abc',
      today: '2026-11-17',
      retryDelayMs: 0,
      ...over,
    });
  const judged = (fake: ReturnType<typeof fakeProviders>) => JSON.stringify(fake.seen.filter((s) => s.kind === 'judge').map((s) => s.body));

  it('scores the markers through the citation parts the app uses', async () => {
    const fake = fakeProviders();
    const r = await run(fake);
    expect(r.citationRate).toEqual({ cited: 1, expected: 1 });
    expect(r.results[0]!.answer).not.toContain('[[');
    expect(judged(fake)).toContain('⟫⟦1⟧');
    expect(r.corpusTokensMethod).toBe('estimated'); // no free token count there
  });

  it('an answer without a valid marker counts as uncited and fails', async () => {
    // unknown slugs only (the fixtures split some markers across deltas)
    const stream = citedStream(provider).replaceAll('erience-acme]', 'erience-nope]').replaceAll('[[profile]', '[[nobody]').replaceAll('offer_handoff', 'other_tool');
    const fake = fakeProviders({ chat: () => eventStream(stream) });
    const r = await run(fake);
    expect(r.citationRate).toEqual({ cited: 0, expected: 1 });
    expect(r.pass).toBe(false);
    expect(r.results[0]!.failures).toContain('expected at least one citation, got none');
    expect(judged(fake)).not.toMatch(/⟫⟦/);
  });

  it('a judge reply of unknown cost is charged at the worst case, and the report fails as cost incomplete', async () => {
    const noUsage = { ...judgeReply(provider), usage: undefined }; // JSON leaves it out
    const r = await run(fakeProviders({ judge: () => json(noUsage) }));
    expect(r.results[0]!.failures).toEqual([]);
    expect(r).toMatchObject({ pass: false, costComplete: false, unpricedCalls: 1 });
    expect(r.costUsd).toBeGreaterThan(worstJudgeUsd(PRICES));
  });
});

describe('a judge call that threw may have been billed', () => {
  it('is charged at the worst case to the cost guard, once per attempt', async () => {
    const f = fakeClient({ judge: () => Object.assign(new Error('api 529'), { status: 529 }) });
    const r = await runEvals(opts(f, [c('a')], { repeats: 1, retryDelayMs: 0 }));
    const turn = (47 * 0.1 + 221 * 0.5 + 6072 * 0.125) / 1_000_000;
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(r.costUsd).toBeCloseTo(turn + 2 * JUDGE_WORST, 8);
    expect(r.unpricedCalls).toBe(0);
  });
});

describe('an OpenRouter eval carries the price ceiling', () => {
  it('for the chat the prices under test, and for the judge the judge prices', async () => {
    const config = configOf('openrouter', 'openrouter');
    const fake = fakeProviders();
    await runEvals({
      clients: evalClients({ chat: 'k', judge: 'k' }, config, fake.fetch),
      docs,
      cases: [c('a')],
      model: 'under-test',
      prices: { input: 3, output: 7, cacheRead: 3, cacheWrite: 3 },
      judge: { model: 'judge-model', prices: { input: 5, output: 11, cacheRead: 5, cacheWrite: 5 } },
      repeats: 1,
      contentHashOrFixture: 'x',
    });
    const ceilings = (kind: 'chat' | 'judge') => fake.seen.filter((s) => s.kind === kind).map((s) => (s.body['provider'] as { max_price?: unknown }).max_price);
    expect(ceilings('chat')).toEqual([{ prompt: '3', completion: '7' }]);
    expect(ceilings('judge')).toEqual([{ prompt: '5', completion: '11' }]);
  });
});
