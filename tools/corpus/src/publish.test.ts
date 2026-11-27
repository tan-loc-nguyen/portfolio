// `pnpm corpus publish`: import, evaluate in the chosen mode, warn, confirm, activate, rebuild.
import { mkdtempSync } from 'node:fs';
import { cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYOUT, corpusDir } from '@portfolio/content-tools';
import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import { FakeCorpusDb } from './fake-db';
import { publishCorpus, type PublishDeps } from './publish';
import type { GateReport } from './release';

const dir = (() => {
  const root = mkdtempSync(join(tmpdir(), 'publish-'));
  cpSync(corpusDir(LAYOUT.example), join(root, 'corpus'), { recursive: true });
  return join(root, 'corpus');
})();

function report(hash: string, pass = true): GateReport {
  return {
    pass, model: CHAT_CONFIG.model, judgeModel: 'claude-opus-5-5', contentHashOrFixture: hash, today: '2026-11-20', corpusTokens: 1, costUsd: 0.1, costComplete: true,
    repeats: 3, casesRun: 1, casesTotal: 1, partial: false,
    cases: [{ id: 'a', category: 'fact', critical: false, passed: pass ? 3 : 0, runs: 3, pass }],
    results: [1, 2, 3].map((run) => ({ id: 'a', run, pass, failures: pass ? [] : ['no'], answer: 'x', judge: 'ok' })),
  };
}

let db: FakeCorpusDb;
let events: string[];
let lines: string[];

beforeEach(() => {
  db = new FakeCorpusDb();
  events = [];
  lines = [];
});

const deps = (over: Partial<PublishDeps<GateReport>> = {}): PublishDeps<GateReport> => ({
  db,
  dir,
  note: 'n',
  target: 'local',
  targetUrl: 'http://127.0.0.1:1',
  evals: { mode: 'all' },
  runEvals: async (_docs: CorpusDoc[], hash: string) => {
    events.push('evals');
    return report(hash);
  },
  confirm: async (reasons) => {
    events.push(`confirm:${reasons.join('|')}`);
    return true;
  },
  hook: async () => void events.push('hook'),
  log: (m) => lines.push(m),
  ...over,
});

async function previousFull(fingerprint?: string): Promise<void> {
  const id = await db.createDraft('previous');
  await db.insertDocs(id, [{ slug: 'p', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'old' } as unknown as CorpusDoc]);
  const hash = (await db.getVersion(id)).content_hash as string;
  await db.recordEvalPass(id, hash, {}, fingerprint ?? (await evalFingerprint(hash)), 'full', ['a']);
  await db.activate(id);
}

describe('publishCorpus', () => {
  it('imports, evaluates, confirms, activates, then rebuilds', async () => {
    await previousFull();
    const result = await publishCorpus(deps({ ci: async () => 'success' }));
    expect(result.published).toBe(true);
    expect(events).toEqual(['evals', 'confirm:', 'hook']);
    expect(await db.getActive()).toMatchObject({ id: result.versionId, eval_mode: 'full' });
  });

  it('a failed eval never activates or calls the hook, and names the skip alternative', async () => {
    await previousFull();
    const before = await db.activeVersionId();
    const result = await publishCorpus(deps({ runEvals: async (_d, h) => report(h, false) }));
    expect(result.published).toBe(false);
    expect(events).toEqual([]);
    expect(await db.activeVersionId()).toBe(before);
    expect((await db.getVersion(result.versionId)).status).toBe('draft');
    expect(lines.join('\n')).toMatch(/nothing was published[\s\S]*--evals none/i);
  });

  it('--evals none records a skip, runs no eval and warns before activating', async () => {
    const runEvals = vi.fn();
    const result = await publishCorpus(deps({ evals: { mode: 'none' }, runEvals }));
    expect(result.published).toBe(true);
    expect(runEvals).not.toHaveBeenCalled();
    expect(events).toEqual(['confirm:evals were skipped for this corpus', 'hook']);
    expect(await db.getActive()).toMatchObject({ eval_mode: 'skipped' });
  });

  it('a skip after a prompt change warns about both', async () => {
    await previousFull('a'.repeat(64));
    await publishCorpus(deps({ evals: { mode: 'none' } }));
    expect(events[0]).toBe('confirm:the prompt, config or model changed since the last full eval|evals were skipped for this corpus');
  });

  it('a full pass on a changed prompt has nothing to warn about the prompt', async () => {
    await previousFull('a'.repeat(64));
    await publishCorpus(deps());
    expect(events[1]).toBe('confirm:');
  });

  it('a partial run names the categories', async () => {
    const result = await publishCorpus(deps({ evals: { mode: 'pick', categories: ['fact'], caseIds: ['a'] }, runEvals: async (_d, h) => ({ ...report(h), casesTotal: 4, partial: true }) }));
    expect(result.published).toBe(true);
    expect(events[0]).toBe('confirm:only fact were checked');
    expect(await db.getActive()).toMatchObject({ eval_mode: 'partial', eval_cases: ['a'] });
  });

  it('publish warns when CI on main is red', async () => {
    await publishCorpus(deps({ ci: async () => 'failure' }));
    expect(events[1]).toBe('confirm:CI on main is failure');
    expect(lines).toContain('warning: CI on main is failure');
  });

  it('says so when the CI result cannot be read', async () => {
    await publishCorpus(deps({ ci: async () => { throw new Error('gh: not logged in'); } }));
    expect(lines.join('\n')).toMatch(/warning: CI on main could not be checked/);
  });

  it('a refused confirmation leaves a ready version, activates nothing and calls no hook', async () => {
    await previousFull();
    const before = await db.activeVersionId();
    const result = await publishCorpus(deps({ confirm: async () => false }));
    expect(result.published).toBe(false);
    expect(events).toEqual(['evals']);
    expect(await db.activeVersionId()).toBe(before);
    expect(lines.join('\n')).toContain(`pnpm corpus activate ${result.versionId}`);
  });

  it('without a hook (the local target) it activates and says the site is not rebuilt', async () => {
    const result = await publishCorpus(deps({ hook: null }));
    expect(result.published).toBe(true);
    expect(lines.join('\n')).toMatch(/no site rebuild/);
  });

  it('a failed activation names the retry and says the paid pass is kept', async () => {
    db.failActivate = new Error('nope');
    const error = (await publishCorpus(deps({ target: 'prod' })).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/the eval passed and version [\w-]+ is ready, but activation failed: nope/);
    expect(error.message).toMatch(/Run `pnpm corpus activate [\w-]+ --target prod` to retry\. Do not publish again/);
  });

  it('refuses example content for a hosted database before any write', async () => {
    await expect(publishCorpus(deps({ targetUrl: 'https://abc.supabase.co' }))).rejects.toThrow(/fixture content/);
    expect(db.versions.size).toBe(0);
  });
});

describe('publishCorpus: a run stopped by the cost limit', () => {
  it('suggests raising --max-cost first, says the spend is gone, then names the skip', async () => {
    const result = await publishCorpus(deps({ runEvals: async (_d, h) => ({ ...report(h, false), aborted: true, abortReason: '--max-cost $3.00 exceeded' }) }));
    expect(result.published).toBe(false);
    expect(lines.join('\n')).toMatch(/nothing was published[\s\S]*cost limit[\s\S]*spent[\s\S]*higher --max-cost[\s\S]*--evals none/i);
  });

  it('a failure for another reason does not mention the limit', async () => {
    await publishCorpus(deps({ runEvals: async (_d, h) => report(h, false) }));
    expect(lines.join('\n')).not.toMatch(/--max-cost/);
  });
});
