import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDoc } from '@portfolio/shared';
import { DeployHookError } from './deployHook';
import { FakeCorpusDb } from './fake-db';
import { parseReleaseArgs, releaseDraft, trimReport } from './release';
import type { GateReport } from './release';

const doc = { slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as unknown as CorpusDoc;

type Result = GateReport['results'][number];

function report(hash: string, over: Partial<GateReport> = {}): GateReport {
  return {
    pass: true,
    model: 'claude-opus-5-5',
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
    const result = await releaseDraft(draft, { db, runEvals, hook: hook(), log });
    expect(calls).toEqual(['record', 'activate', 'hook']);
    expect(runEvals).toHaveBeenCalledWith([doc], hash);
    expect(result.pass).toBe(true);
    expect((await db.getVersion(draft)).status).toBe('active');
  });

  it('stores the trimmed report, not the raw one', async () => {
    await releaseDraft(draft, { db, runEvals: async (_d, h) => report(h), hook: hook(), log });
    const stored = db.reports.get(draft) as { results: unknown[] };
    expect(stored.results).toHaveLength(6);
    expect(JSON.stringify(stored)).not.toContain('secret answer text');
  });

  it('failing eval: no DB writes, hook not called, returns the report', async () => {
    const failing = (h: string) => report(h, { pass: false, results: [{ id: 'a', run: 1, pass: false, failures: ['missing quote'], answer: 'x', judge: 'bad' }] });
    const h = hook();
    const result = await releaseDraft(draft, { db, runEvals: async (_d, x) => failing(x), hook: h, log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('draft');
    expect(log.mock.calls.flat().join('\n')).toContain('missing quote');
  });

  it.each([
    ['partial', { partial: true }, /partial/],
    ['incomplete cost', { costComplete: false }, /cost/],
    ['repeats below 3', { repeats: 2 }, /repeats/],
    ['not every case ran', { casesRun: 1 }, /cases/],
    ['aborted', { aborted: true, abortReason: 'budget' }, /abort/],
    ['no cases', { casesRun: 0, casesTotal: 0 }, /cases/],
  ] as const)('a report that says pass but is %s is treated as a failure', async (_name, over, message) => {
    const h = hook();
    const result = await releaseDraft(draft, { db, runEvals: async (_d, x) => report(x, over), hook: h, log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toMatch(message);
    expect((await db.getVersion(draft)).status).toBe('draft');
  });

  it('a report labelled with another hash is a failure (it was not run on this content)', async () => {
    const result = await releaseDraft(draft, { db, runEvals: async () => report('fixtures:abc'), hook: hook(), log });
    expect(result.pass).toBe(false);
    expect(calls).toEqual([]);
  });

  it.each(['ready', 'active', 'archived'] as const)('refuses a %s version before running evals', async (status) => {
    db.versions.get(draft)!.status = status;
    const runEvals = vi.fn(async (_d: CorpusDoc[], h: string) => report(h));
    await expect(releaseDraft(draft, { db, runEvals, hook: hook(), log })).rejects.toThrow(new RegExp(status));
    expect(runEvals).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('tells the owner to use activate for an already evaluated ready version', async () => {
    db.versions.get(draft)!.status = 'ready';
    await expect(releaseDraft(draft, { db, runEvals: async (_d, h) => report(h), hook: hook(), log })).rejects.toThrow(/pnpm corpus activate/);
  });

  it('refuses an empty draft (null content hash)', async () => {
    const empty = await db.createDraft('empty');
    const runEvals = vi.fn(async (_d: CorpusDoc[], h: string) => report(h));
    await expect(releaseDraft(empty, { db, runEvals, hook: hook(), log })).rejects.toThrow(/no documents|empty/);
    expect(runEvals).not.toHaveBeenCalled();
  });

  it('hash changed between read and record: error surfaced, nothing activates', async () => {
    const h = hook();
    const runEvals = async (_d: CorpusDoc[], x: string) => {
      await db.insertDocs(draft, [{ ...doc, slug: 'extra' } as CorpusDoc]); // the draft changes while the evals run
      return report(x);
    };
    await expect(releaseDraft(draft, { db, runEvals, hook: h, log })).rejects.toThrow(/changed/);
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
    await expect(releaseDraft(draft, { db, runEvals: async (_d, x) => report(x), hook: h, log })).rejects.toThrow(/hash mismatch/);
    expect(calls).toEqual(['record']);
    expect(h).not.toHaveBeenCalled();
  });

  it('activation refused after the record: the version stays ready and the message says how to retry', async () => {
    db.failActivate = new Error('activate version: nope');
    const h = hook();
    await expect(releaseDraft(draft, { db, runEvals: async (_d, x) => report(x), hook: h, log })).rejects.toThrow(/ready.*pnpm corpus activate/s);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('ready');
  });

  it('hook failure after activation: stays active, DeployHookError with re-run advice', async () => {
    const failing = vi.fn(async () => {
      throw new DeployHookError('deploy hook responded 500');
    });
    await expect(releaseDraft(draft, { db, runEvals: async (_d, x) => report(x), hook: failing, log })).rejects.toThrow(
      new RegExp(`is active.*pnpm corpus activate ${draft}`, 's'),
    );
    expect((await db.getVersion(draft)).status).toBe('active');
  });

  it('an evals runner that throws changes nothing and surfaces the error', async () => {
    const h = hook();
    await expect(releaseDraft(draft, { db, runEvals: async () => { throw new Error('api down'); }, hook: h, log })).rejects.toThrow('api down');
    expect(calls).toEqual([]);
    expect(h).not.toHaveBeenCalled();
    expect((await db.getVersion(draft)).status).toBe('draft');
  });

  it('onReport sees the report before any DB change', async () => {
    const seen: string[] = [];
    await releaseDraft(draft, { db, runEvals: async (_d, x) => report(x), hook: hook(), log, onReport: () => void seen.push(`report after ${calls.length} calls`) });
    expect(seen).toEqual(['report after 0 calls']);
  });
});

describe('trimReport', () => {
  const big = (): GateReport => {
    const long = 'x'.repeat(5000);
    const cases = Array.from({ length: 30 }, (_, i) => ({ id: `case-${String(i).padStart(2, '0')}`, category: 'facts', critical: i % 2 === 0, passed: 3, runs: 3, pass: true }));
    const results: Result[] = cases.flatMap((c) =>
      [1, 2, 3].map((run) => ({ id: c.id, run, pass: true, failures: [], answer: long, judge: 'fine '.repeat(60) })),
    );
    return report('h', { cases, results, casesRun: 30, casesTotal: 30 });
  };

  it('a full 30 x 3 passing report is well under 10 KB and has no answers', () => {
    const trimmed = trimReport(big());
    expect(JSON.stringify(trimmed).length).toBeLessThan(10_000);
    expect(JSON.stringify(trimmed)).not.toContain('xxxx');
  });

  it('keeps failing-run info: clipped failures, truncated answer, judge; and stays small', () => {
    const r = big();
    r.pass = false;
    r.results[4] = { id: 'case-01', run: 2, pass: false, failures: ['f'.repeat(1000), 'second'], answer: 'a'.repeat(5000), judge: 'unsupported claim' };
    const trimmed = trimReport(r) as { results: Array<Record<string, unknown>> };
    const failing = trimmed.results.find((x) => x['pass'] === false)!;
    expect((failing['failures'] as string[])[0]!.length).toBeLessThanOrEqual(305);
    expect((failing['failures'] as string[])[1]).toBe('second');
    expect((failing['answer'] as string).length).toBeLessThanOrEqual(505);
    expect(failing['judge']).toBe('unsupported claim');
    const passing = trimmed.results.find((x) => x['pass'] === true)!;
    expect(Object.keys(passing).sort()).toEqual(['failures', 'id', 'pass', 'run']);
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
  it('defaults the model to CHAT_MODEL and leaves max cost to the evals default', () => {
    expect(parseReleaseArgs(['abc'], {})).toEqual({ command: 'release', draftId: 'abc', model: 'claude-opus-5-5', maxCostUsd: undefined });
  });
  it('parses --model and --max-cost', () => {
    expect(parseReleaseArgs(['abc'], { model: 'claude-sonnet-5-5', 'max-cost': '1.5' })).toEqual({ command: 'release', draftId: 'abc', model: 'claude-sonnet-5-5', maxCostUsd: 1.5 });
  });
  it.each([
    [[], {}],
    [['a', 'b'], {}],
    [['a'], { model: 'gpt-9' }],
    [['a'], { 'max-cost': '0' }],
    [['a'], { 'max-cost': 'abc' }],
    [['a'], { 'max-cost': '' }],
  ])('rejects %j %j', (rest, values) => {
    expect(() => parseReleaseArgs(rest, values)).toThrow();
  });
});
