import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import { FakeCorpusDb } from './fake-db';
import { checkFingerprint, recheckActive } from './fingerprint';
import type { GateReport } from './release';

const doc = { slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as unknown as CorpusDoc;
type Result = GateReport['results'][number];

function report(hash: string, over: Partial<GateReport> = {}): GateReport {
  return {
    pass: true,
    model: CHAT_CONFIG.model,
    judgeModel: 'claude-opus-5-5',
    contentHashOrFixture: hash,
    today: '2026-11-20',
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
    results: [1, 2, 3].flatMap((run) => ['a', 'b'].map((id): Result => ({ id, run, pass: true, failures: [], answer: 'answer', judge: 'ok' }))),
    ...over,
  };
}

let db: FakeCorpusDb;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;
let id: string;
let hash: string;

/** An active version; its recorded fingerprint is `fingerprint`, 'current' (the right one) or null (recorded through the legacy path). */
async function activeVersion(fingerprint: string | 'current' | null): Promise<void> {
  id = await db.createDraft('t');
  await db.insertDocs(id, [doc]);
  hash = (await db.getVersion(id)).content_hash as string;
  await db.recordEvalPass(id, hash, {}, fingerprint === 'current' ? await evalFingerprint(hash) : (fingerprint ?? 'f'.repeat(64)), 'full', ['a']);
  await db.activate(id);
  if (fingerprint === null) db.versions.get(id)!.eval_full_fingerprint = null;
}

beforeEach(() => {
  db = new FakeCorpusDb();
  log = vi.fn();
});

describe('checkFingerprint (the free check of the active version)', () => {
  it('passes when the recorded fingerprint is the current one', async () => {
    await activeVersion('current');
    expect(await checkFingerprint(db, 'local')).toEqual({ ok: true, mode: 'full' });
  });

  it('fails with advice when the prompt/model/config part changed (recorded fingerprint differs)', async () => {
    await activeVersion('c'.repeat(64));
    const result = await checkFingerprint(db, 'local');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/prompt, tools, config or model changed since the last full eval.*pnpm corpus recheck/s);
  });

  it('fails when the active version has no fingerprint (a legacy pass can never satisfy it)', async () => {
    await activeVersion(null);
    const result = await checkFingerprint(db, 'local');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/no recorded full eval.*pnpm corpus recheck/s);
  });

  it('fails when there is no active version', async () => {
    const result = await checkFingerprint(db, 'local');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/no active corpus version/);
  });

  it('uses the config it is given (a model change is detected)', async () => {
    await activeVersion('current');
    const other = { ...CHAT_CONFIG, maxTokens: CHAT_CONFIG.maxTokens + 1 };
    expect((await checkFingerprint(db, 'local', other)).ok).toBe(false);
  });
});

describe('recheckActive (pnpm corpus recheck)', () => {
  it('a passing eval records the new fingerprint for the active version and changes nothing else', async () => {
    await activeVersion('c'.repeat(64));
    const runEvals = vi.fn(async (_docs: CorpusDoc[], h: string) => report(h));
    const result = await recheckActive({ db, target: 'local', runEvals, log });
    expect(result.pass).toBe(true);
    expect(runEvals).toHaveBeenCalledWith([doc], hash);
    expect((await db.getVersion(id)).eval_fingerprint).toBe(await evalFingerprint(hash));
    expect((await db.getVersion(id)).status).toBe('active');
    expect(await checkFingerprint(db, 'local')).toEqual({ ok: true, mode: 'full' });
  });

  it('a failing eval records nothing', async () => {
    await activeVersion('c'.repeat(64));
    const failing = (h: string) => report(h, { pass: false, cases: report(h).cases.map((c) => (c.id === 'b' ? { ...c, passed: 1, pass: false } : c)) });
    const result = await recheckActive({ db, target: 'local', runEvals: async (_d, h) => failing(h), log });
    expect(result.pass).toBe(false);
    expect((await db.getVersion(id)).eval_fingerprint).toBe('c'.repeat(64));
  });

  it('a report that is not a full run on this content is refused and records nothing', async () => {
    await activeVersion('c'.repeat(64));
    const result = await recheckActive({ db, target: 'local', runEvals: async (_d, h) => report(h, { partial: true }), log });
    expect(result.pass).toBe(false);
    expect((await db.getVersion(id)).eval_fingerprint).toBe('c'.repeat(64));
  });

  it('refuses when there is no active version', async () => {
    await expect(recheckActive({ db, target: 'local', runEvals: async (_d, h) => report(h), log })).rejects.toThrow(/no active corpus version/);
  });

  it('refuses when the active version changed while the evals ran', async () => {
    await activeVersion('c'.repeat(64));
    const runEvals = async (_d: CorpusDoc[], h: string) => {
      await activeVersion('d'.repeat(64)); // another version becomes active mid-run
      return report(h);
    };
    await expect(recheckActive({ db, target: 'local', runEvals, log })).rejects.toThrow(/changed while the evals ran/);
  });

  it('onReport sees the report before anything is recorded', async () => {
    await activeVersion('c'.repeat(64));
    let seen = '';
    await recheckActive({ db, target: 'local', runEvals: async (_d, h) => report(h), log, onReport: async () => void (seen = (await db.getVersion(id)).eval_fingerprint as string) });
    expect(seen).toBe('c'.repeat(64));
  });
});
