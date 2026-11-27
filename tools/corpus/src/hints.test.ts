// Every `pnpm corpus ...` command a message suggests must run as written: the CLI refuses one without --target.
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { LAYOUT, corpusDir } from '@portfolio/content-tools';
import type { CorpusDoc } from '@portfolio/shared';
import { CHAT_CONFIG, evalFingerprint } from '@portfolio/shared/chat';
import { parseArgs } from './cli';
import { FakeCorpusDb } from './fake-db';
import { checkFingerprint, recheckActive } from './fingerprint';
import { publishCorpus } from './publish';
import { evaluateDraft, releaseDraft, type GateReport } from './release';
import type { TargetKind } from './target';

const doc = { slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as unknown as CorpusDoc;
const report = (hash: string): GateReport => ({
  pass: true, model: CHAT_CONFIG.model, judgeModel: 'claude-opus-5-5', contentHashOrFixture: hash, today: '2026-11-20', corpusTokens: 1, costUsd: 0.1, costComplete: true,
  repeats: 3, casesRun: 1, casesTotal: 1, partial: false,
  cases: [{ id: 'a', category: 'fact', critical: false, passed: 3, runs: 3, pass: true }],
  results: [1, 2, 3].map((run) => ({ id: 'a', run, pass: true, failures: [], answer: 'x', judge: 'ok' })),
});

/** Parses each suggested command with the CLI's own parser and checks it names the target in use. */
function expectRunnable(message: string, target: TargetKind) {
  const commands = [...message.matchAll(/`pnpm corpus ([^`]+)`/g)].map((m) => (m[1] as string).replace('<draftId>', 'abc'));
  expect(commands, message).not.toEqual([]);
  for (const command of commands) expect(parseArgs(command.split(' ')), command).toMatchObject({ target });
}

const messageOf = async (promise: Promise<unknown>) => ((await promise.catch((e: unknown) => e)) as Error).message;

let db: FakeCorpusDb;
let id: string;
let hash: string;

beforeEach(async () => {
  db = new FakeCorpusDb();
  id = await db.createDraft('t');
  await db.insertDocs(id, [doc]);
  hash = (await db.getVersion(id)).content_hash as string;
});

describe.each(['local', 'prod'] as const)('suggested commands on the %s target', (target) => {
  const releaseDeps = () => ({ db, target, runEvals: async (_d: CorpusDoc[], h: string) => report(h), hook: async () => {}, log: () => {} });

  it('release of an already ready version', async () => {
    await db.recordEvalSkip(id, hash);
    expectRunnable(await messageOf(evaluateDraft(id, releaseDeps())), target);
  });

  it('a failed record', async () => {
    db.recordEvalPass = async () => {
      throw new Error('fetch failed');
    };
    expectRunnable(await messageOf(releaseDraft(id, releaseDeps())), target);
  });

  it('a failed activation', async () => {
    db.failActivate = new Error('nope');
    expectRunnable(await messageOf(releaseDraft(id, releaseDeps())), target);
  });

  // without it the user runs publish again, and pays for the evals again
  it.each([
    ['after the evals passed', { mode: 'all' } as const, /eval passed.*is ready.*activation failed.*nope.*Do not publish again/s],
    ['with the evals skipped', { mode: 'none' } as const, /is ready.*recorded as skipped.*activation failed.*nope/s],
  ])('a failed activation inside publish, %s', async (_when, evals, said) => {
    db.failActivate = new Error('nope');
    const dir = join(mkdtempSync(join(tmpdir(), 'hints-')), 'corpus');
    cpSync(corpusDir(LAYOUT.example), dir, { recursive: true });
    const message = await messageOf(
      publishCorpus({ db, target, dir, note: 'n', targetUrl: 'http://127.0.0.1:1', evals, runEvals: async (_d, h) => report(h), confirm: async () => true, hook: null, log: () => {} }),
    );
    expect(message).toMatch(said);
    const ready = [...db.versions.keys()].at(-1)!;
    expect(message).toContain(`\`pnpm corpus activate ${ready} --target ${target}\``);
    expectRunnable(message, target);
  });

  it('every fingerprint check failure that suggests a command', async () => {
    const reasons: string[] = [];
    const check = async () => reasons.push((await checkFingerprint(db, target)).reason as string);
    await db.recordEvalSkip(id, hash);
    await db.activate(id);
    await check();
    db.versions.get(id)!.eval_mode = 'partial';
    await check();
    db.versions.get(id)!.eval_mode = 'full';
    await check();
    db.versions.get(id)!.eval_full_fingerprint = 'f'.repeat(64);
    await check();
    expect(new Set(reasons).size).toBe(4);
    for (const reason of reasons) expectRunnable(reason, target);
  });

  it('recheck without an active version, or one replaced during the run', async () => {
    expectRunnable(await messageOf(recheckActive(releaseDeps())), target);
    await db.recordEvalPass(id, hash, {}, await evalFingerprint(hash), 'full', ['a']);
    await db.activate(id);
    const runEvals = async (_d: CorpusDoc[], h: string) => {
      db.versions.get(id)!.status = 'archived';
      return report(h);
    };
    expectRunnable(await messageOf(recheckActive({ ...releaseDeps(), runEvals })), target);
  });

  it('a publish that is not confirmed', async () => {
    const lines: string[] = [];
    const dir = join(mkdtempSync(join(tmpdir(), 'hints-')), 'corpus');
    cpSync(corpusDir(LAYOUT.example), dir, { recursive: true });
    await publishCorpus({ db, target, dir, note: 'n', targetUrl: 'http://127.0.0.1:1', evals: { mode: 'none' }, confirm: async () => false, hook: null, log: (m) => lines.push(m) });
    expectRunnable(lines.at(-1) as string, target);
  });
});
