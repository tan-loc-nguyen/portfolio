import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import { DeployHookError } from './deployHook';
import { FakeCorpusDb } from './fake-db';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GATE_REPEATS, RELEASE_COMMAND_URL, parseReleaseArgs, releaseDraft, trimReport } from './release';
import type { GateReport } from './release';

const doc = { slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as unknown as CorpusDoc;

type Result = GateReport['results'][number];

function report(hash: string, over: Partial<GateReport> = {}): GateReport {
  return {
    pass: true,
    model: CHAT_CONFIG.model,
    judgeModel: 'claude-opus-5-5',
    contentHashOrFixture: hash,
    today: '2026-11-17',
    corpusTokens: 1234,
    corpusTokensMethod: 'counted',
    costUsd: 1.5,
    costComplete: true,
    unpricedCalls: 0,
    repeats: 3,
    casesRun: 2,
    casesTotal: 2,
    partial: false,
    aborted: false,
    cases: [
      { id: 'a', category: 'facts', critical: true, passed: 3, runs: 3, pass: true },
      { id: 'b', category: 'traps', critical: false, passed: 3, runs: 3, pass: true },
    ],
    results: [1, 2, 3].flatMap((run) => ['a', 'b'].map((id): Result => ({ id, run, pass: true, failures: [], answer: 'secret answer text', judge: 'ok' }))),
    ...over,
  };
}

let db: FakeCorpusDb;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;
let calls: string[];
let draft: string;
let hash: string;

beforeEach(async () => {
  db = new FakeCorpusDb();
  log = vi.fn();
  calls = [];
  draft = await db.createDraft('t');
  await db.insertDocs(draft, [doc]);
  hash = (await db.getVersion(draft)).content_hash as string;
  const record = db.recordEvalPass.bind(db);
  const activate = db.activate.bind(db);
  db.recordEvalPass = async (...args) => (calls.push('record'), record(...args));
  db.activate = async (...args) => (calls.push('activate'), activate(...args));
});

const hook = () => vi.fn(async () => void calls.push('hook'));

describe('releaseDraft', () => {
  it('passing eval: record, then activate, then the hook, in that order; runs evals on the DB docs with the DB hash', async () => {
    const runEvals = vi.fn(async (_docs: CorpusDoc[], h: string) => report(h));
    const result = await releaseDraft(draft, { db, target: 'local', runEvals, hook: hook(), log });
    expect(calls).toEqual(['record', 'activate', 'hook']);
    expect(runEvals).toHaveBeenCalledWith([doc], hash);
    expect(result.pass).toBe(true);
    expect((await db.getVersion(draft)).status).toBe('active');
  });

  it('records the eval fingerprint of the draft hash with the pass (D19)', async () => {
    await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, h) => report(h), hook: hook(), log });
    expect((await db.getVersion(draft)).eval_fingerprint).toBe(await evalFingerprint(hash));
  });

  it('stores the trimmed report, not the raw one', async () => {
    await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, h) => report(h), hook: hook(), log });
    const stored = db.reports.get(draft) as { results: unknown[] };
    expect(stored.results).toHaveLength(6);
    expect(JSON.stringify(stored)).not.toContain('secret answer text');
  });

  it('failing eval: no DB writes, hook not called, returns the report', async () => {
    const failing = (h: string) => report(h, { pass: false, results: [{ id: 'a', run: 1, pass: false, failures: ['missing quote'], answer: 'x', judge: 'bad' }] });
    const h = hook();
    const result = await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => failing(x), hook: h, log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('draft');
    expect(db.reports.size).toBe(0);
    expect(log.mock.calls.flat().join('\n')).toContain('missing quote');
  });

  it.each([
    ['run on another model', { model: 'claude-haiku-5-5' }, /production chat model/],
    ['partial', { partial: true }, /partial/],
    ['incomplete cost', { costComplete: false }, /cost/],
    ['repeats below 3', { repeats: 2 }, /repeats/],
    ['not every case ran', { casesRun: 1 }, /cases/],
    ['aborted', { aborted: true, abortReason: 'budget' }, /abort/],
    ['no cases', { casesRun: 0, casesTotal: 0 }, /cases/],
  ] as const)('a report that says pass but is %s is treated as a failure', async (_name, over, message) => {
    const h = hook();
    const result = await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x, over), hook: h, log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toMatch(message);
    expect((await db.getVersion(draft)).status).toBe('draft');
  });

  it('a report labelled with another hash is a failure (it was not run on this content)', async () => {
    const result = await releaseDraft(draft, { db, target: 'local', runEvals: async () => report('fixtures:abc'), hook: hook(), log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
  });


  const mutations: Array<[string, (r: GateReport) => Partial<GateReport>, RegExp]> = [
    ['empty cases and results', () => ({ cases: [], results: [] }), /cases/],
    ['cases count differs from casesTotal', (r) => ({ cases: r.cases.slice(0, 1) }), /cases/],
    ['results count differs from casesTotal x 3', (r) => ({ results: r.results.slice(0, 5) }), /results/],
    ['a case that did not pass while pass is true', (r) => ({ cases: r.cases.map((c, i) => (i === 1 ? { ...c, pass: false } : c)) }), /did not pass/],
    ['a case whose runs is not 3', (r) => ({ cases: r.cases.map((c, i) => (i === 1 ? { ...c, runs: 2 } : c)) }), /runs/],
    ['a result that was not run', (r) => ({ results: r.results.map((x, i) => (i === 0 ? { ...x, pass: false, failures: ['not run: --max-cost exceeded'] } : x)) }), /not run/],
    ['a result for an unknown case', (r) => ({ results: r.results.map((x, i) => (i === 0 ? { ...x, id: 'ghost' } : x)) }), /unknown case/],
    ['a (case, run) pair twice and another missing', (r) => ({ results: r.results.map((x, i) => (i === 1 ? { ...x, run: 1, id: 'a' } : x)) }), /exactly once|more than once|missing/],
    ['a run number outside 1..3', (r) => ({ results: r.results.map((x, i) => (i === 0 ? { ...x, run: 4 } : x)) }), /run/],
  ];
  it.each(mutations)('a report that says pass but has %s is refused (arrays must agree with the headline counts)', async (_name, mutate, message) => {
    const h = hook();
    const result = await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => { const base = report(x); return { ...base, ...mutate(base) }; }, hook: h, log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toMatch(message);
    expect(db.reports.size).toBe(0);
  });

  it('a non-critical case that passed 2 of 3 runs is fine (a failing run is not a failing case)', async () => {
    const result = await releaseDraft(draft, {
      db,
      target: 'local',
      runEvals: async (_d, x) => {
        const base = report(x);
        return { ...base, results: base.results.map((r, i) => (i === 1 ? { ...r, pass: false, failures: ['flaky'] } : r)) };
      },
      hook: hook(),
      log,
    });
    expect(result.pass).toBe(true);
  });

  it('refuses when the draft changed between reading its hash and loading its documents', async () => {
    const getDocs = db.getDocs.bind(db);
    db.getDocs = async (v) => {
      const docs = await getDocs(v);
      db.versions.get(draft)!.content_hash = 'db:someone-else'; // an edit lands right after the documents were read
      return docs;
    };
    const runEvals = vi.fn(async (_d: CorpusDoc[], h: string) => report(h));
    const h = hook();
    await expect(releaseDraft(draft, { db, target: 'local', runEvals, hook: h, log })).rejects.toThrow(/changed while loading/);
    expect(runEvals).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
  });

  it('refuses when the draft stopped being a draft while its documents were loaded', async () => {
    const getDocs = db.getDocs.bind(db);
    db.getDocs = async (v) => {
      const docs = await getDocs(v);
      db.versions.get(draft)!.status = 'ready';
      return docs;
    };
    const runEvals = vi.fn(async (_d: CorpusDoc[], h: string) => report(h));
    await expect(releaseDraft(draft, { db, target: 'local', runEvals, hook: hook(), log })).rejects.toThrow(/changed while loading/);
    expect(runEvals).not.toHaveBeenCalled();
  });

  it('the record-failure message tells the owner how to recover if the server recorded the pass but the reply was lost', async () => {
    db.recordEvalPass = async () => {
      throw new Error('record eval pass: fetch failed');
    };
    await expect(releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x), hook: hook(), log })).rejects.toThrow(
      new RegExp(`'ready'.*pnpm corpus activate ${draft}`, 's'),
    );
  });

  it('with onReport the failures are left to the caller (printed once)', async () => {
    const failing = (h: string) => report(h, { pass: false, cases: [{ id: 'a', category: 'facts', critical: true, passed: 0, runs: 3, pass: false }], results: [{ id: 'a', run: 1, pass: false, failures: ['missing quote'], answer: '', judge: '' }] });
    await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => failing(x), hook: hook(), log, onReport: () => {} });
    const out = log.mock.calls.flat().join('\n');
    expect(out).toContain('failing cases: a');
    expect(out).not.toContain('missing quote');
  });

  it('shows the abort reason for an aborted run', async () => {
    await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x, { pass: false, aborted: true, abortReason: '--max-cost $3.00 exceeded' }), hook: hook(), log });
    expect(log.mock.calls.flat().join('\n')).toContain('--max-cost $3.00 exceeded');
  });

  it.each(['ready', 'active', 'archived'] as const)('refuses a %s version before running evals', async (status) => {
    db.versions.get(draft)!.status = status;
    const runEvals = vi.fn(async (_d: CorpusDoc[], h: string) => report(h));
    await expect(releaseDraft(draft, { db, target: 'local', runEvals, hook: hook(), log })).rejects.toThrow(new RegExp(status));
    expect(runEvals).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('tells the owner to use activate for an already evaluated ready version', async () => {
    db.versions.get(draft)!.status = 'ready';
    await expect(releaseDraft(draft, { db, target: 'local', runEvals: async (_d, h) => report(h), hook: hook(), log })).rejects.toThrow(/pnpm corpus activate/);
  });

  it('refuses an empty draft (null content hash)', async () => {
    const empty = await db.createDraft('empty');
    const runEvals = vi.fn(async (_d: CorpusDoc[], h: string) => report(h));
    await expect(releaseDraft(empty, { db, target: 'local', runEvals, hook: hook(), log })).rejects.toThrow(/no documents|empty/);
    expect(runEvals).not.toHaveBeenCalled();
  });

  it('hash changed between read and record: error surfaced, nothing activates', async () => {
    const h = hook();
    const runEvals = async (_d: CorpusDoc[], x: string) => {
      await db.insertDocs(draft, [{ ...doc, slug: 'extra' } as CorpusDoc]); // the draft changes while the evals run
      return report(x);
    };
    await expect(releaseDraft(draft, { db, target: 'local', runEvals, hook: h, log })).rejects.toThrow(/changed/);
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('draft');
  });

  it('the database refusing the record (stale hash it detects itself) is surfaced and nothing activates', async () => {
    db.recordEvalPass = async () => {
      calls.push('record');
      throw new Error('record eval pass: hash mismatch');
    };
    const h = hook();
    await expect(releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x), hook: h, log })).rejects.toThrow(/hash mismatch/);
    expect(calls).toEqual(['record']);
    expect(h).not.toHaveBeenCalled();
  });

  it('activation refused after the record: the version stays ready and the message says how to retry', async () => {
    db.failActivate = new Error('activate version: nope');
    const h = hook();
    await expect(releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x), hook: h, log })).rejects.toThrow(/ready.*pnpm corpus activate/s);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('ready');
  });

  it('hook failure after activation: stays active, DeployHookError with re-run advice', async () => {
    const failing = vi.fn(async () => {
      throw new DeployHookError('deploy hook responded 500');
    });
    await expect(releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x), hook: failing, log })).rejects.toThrow(
      new RegExp(`is active.*pnpm corpus activate ${draft}`, 's'),
    );
    expect((await db.getVersion(draft)).status).toBe('active');
  });

  it('an evals runner that throws changes nothing and surfaces the error', async () => {
    const h = hook();
    await expect(releaseDraft(draft, { db, target: 'local', runEvals: async () => { throw new Error('api down'); }, hook: h, log })).rejects.toThrow('api down');
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('draft');
  });

  it('onReport sees the report before any DB change', async () => {
    const seen: string[] = [];
    await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, x) => report(x), hook: hook(), log, onReport: () => void seen.push(`report after ${calls.length} calls`) });
    expect(seen).toEqual(['report after 0 calls']);
  });
});

describe('trimReport', () => {
  const big = (): GateReport => {
    const long = 'x'.repeat(5000);
    const cases = Array.from({ length: 30 }, (_, i) => ({ id: `fact-experience-case-${String(i).padStart(2, '0')}`, category: 'facts', critical: i % 2 === 0, passed: 3, runs: 3, pass: true }));
    const results: Result[] = cases.flatMap((c) =>
      [1, 2, 3].map((run) => ({ id: c.id, run, pass: true, failures: [], answer: long, judge: 'fine '.repeat(60) })),
    );
    return report('f'.repeat(64), { cases, results, casesRun: 30, casesTotal: 30 });
  };

  it('a full 30 x 3 passing report is well under 10 KB and has no answers', () => {
    const trimmed = trimReport(big());
    expect(JSON.stringify(trimmed).length).toBeLessThan(10_000);
    expect(JSON.stringify(trimmed)).not.toContain('xxxx');
  });

  it('keeps the provider and the citation rate, which a later reader of the stored report needs', () => {
    const trimmed = trimReport({ ...big(), provider: 'openai', citationRate: { cited: 87, expected: 90 } });
    expect(trimmed).toMatchObject({ provider: 'openai', citationRate: { cited: 87, expected: 90 } });
    expect(JSON.stringify(trimmed).length).toBeLessThan(10_000);
  });

  it('keeps failing-run info: clipped failures, truncated answer, judge; and stays small', () => {
    const r = big();
    r.pass = false;
    r.results[4] = { id: 'fact-experience-case-01', run: 2, pass: false, failures: ['f'.repeat(1000), 'second'], answer: 'a'.repeat(5000), judge: 'unsupported claim' };
    const trimmed = trimReport(r) as { results: Array<Record<string, unknown>> };
    const failing = trimmed.results.find((x) => x['pass'] === false)!;
    expect((failing['failures'] as string[])[0]!.length).toBeLessThanOrEqual(305);
    expect((failing['failures'] as string[])[1]).toBe('second');
    expect((failing['answer'] as string).length).toBeLessThanOrEqual(505);
    expect(failing['judge']).toBe('unsupported claim');
    const passing = trimmed.results.find((x) => x['pass'] === true)!;
    expect(Object.keys(passing).sort()).toEqual(['id', 'pass', 'run']);
    expect(JSON.stringify(trimmed).length).toBeLessThan(10_000);
  });

  it('keeps the headline fields', () => {
    const trimmed = trimReport(report('hh')) as Record<string, unknown>;
    for (const k of ['pass', 'model', 'judgeModel', 'contentHashOrFixture', 'today', 'corpusTokens', 'costUsd', 'costComplete', 'repeats', 'casesRun', 'casesTotal', 'partial', 'cases', 'results']) {
      expect(trimmed).toHaveProperty(k);
    }
    expect(trimmed['contentHashOrFixture']).toBe('hh');
  });
});

describe('parseReleaseArgs', () => {
  it('defaults the model to the configured chat model and leaves max cost to the evals default', () => {
    expect(parseReleaseArgs(['abc'], {})).toEqual({ command: 'release', draftId: 'abc', model: CHAT_CONFIG.model, maxCostUsd: undefined });
  });
  it('takes any model id: the evals refuse one without a price', () => {
    expect(parseReleaseArgs(['abc'], { model: 'gpt-9' }).model).toBe('gpt-9');
  });
  it('parses --model and --max-cost', () => {
    expect(parseReleaseArgs(['abc'], { model: 'claude-sonnet-5-5', 'max-cost': '1.5' })).toEqual({ command: 'release', draftId: 'abc', model: 'claude-sonnet-5-5', maxCostUsd: 1.5 });
  });
  it.each([
    [[], {}],
    [['a', 'b'], {}],
    [['a'], { model: '' }],
    [['a'], { model: 'two words' }],
    [['a'], { 'max-cost': '0' }],
    [['a'], { 'max-cost': 'abc' }],
    [['a'], { 'max-cost': '' }],
  ])('rejects %j %j', (rest, values) => {
    expect(() => parseReleaseArgs(rest, values)).toThrow();
  });
});

describe('release wiring', () => {
  it('GATE_REPEATS is 3 (D19)', () => expect(GATE_REPEATS).toBe(3));
  it('the evals entry that `pnpm corpus release` loads exists at the pinned relative path', () => {
    expect(existsSync(fileURLToPath(RELEASE_COMMAND_URL))).toBe(true);
  });
});

describe('releaseDraft: eval choices', () => {
  const pick = { mode: 'pick', categories: ['facts'], caseIds: ['a'] } as const;
  const partialReport = (h: string, over: Partial<GateReport> = {}) =>
    report(h, { partial: true, casesRun: 1, casesTotal: 2, cases: report(h).cases.slice(0, 1), results: report(h).results.filter((r) => r.id === 'a'), ...over });

  it('--evals pick records a partial pass with the picked case ids', async () => {
    await releaseDraft(draft, { db, target: 'local', evals: pick, runEvals: async (_d, h) => partialReport(h), hook: hook(), log });
    expect(await db.getActive()).toMatchObject({ id: draft, eval_mode: 'partial', eval_cases: ['a'], eval_full_fingerprint: null });
  });

  it('a pick covering every case that exists is still partial (with no checks of your own, the generic cases are all there is)', async () => {
    await releaseDraft(draft, { db, target: 'local', evals: { ...pick, caseIds: ['a', 'b'] }, runEvals: async (_d, h) => report(h), hook: hook(), log });
    expect(await db.getActive()).toMatchObject({ id: draft, eval_mode: 'partial', eval_cases: ['a', 'b'], eval_full_fingerprint: null });
  });

  it('a pick run that ran other cases than picked is refused', async () => {
    const result = await releaseDraft(draft, { db, target: 'local', evals: pick, runEvals: async (_d, h) => report(h), hook: hook(), log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a pick run with too few repeats is refused', async () => {
    const result = await releaseDraft(draft, { db, target: 'local', evals: pick, runEvals: async (_d, h) => partialReport(h, { repeats: 1 }), hook: hook(), log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a partial report never passes a full release', async () => {
    const result = await releaseDraft(draft, { db, target: 'local', runEvals: async (_d, h) => partialReport(h), hook: hook(), log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
  });
});
