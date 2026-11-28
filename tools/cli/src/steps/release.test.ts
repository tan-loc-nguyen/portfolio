// The release step with the real corpus publish: the database, platforms, evals, keys and deploy hook are all fakes.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvalsEntry } from '@portfolio/corpus-tools/cli';
import { FakeCorpusDb } from '@portfolio/corpus-tools/fake-db';
import { workspaceRoot } from '@portfolio/platform-tools/run';
import { CHAT_CONFIG } from '@portfolio/shared/chat';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError, UsageError } from '../step';
import { liveCorpus, onPlatforms, outputAtQuestion, SAVED, type OnOptions } from '../testLive';
import { REF } from '../testPlatforms';
import { MODEL_YAML, removeTempRoots, tempRoot } from '../testkit';
import { releaseStep, rollbackAction } from './release';

afterEach(removeTempRoots);

const KEY = 'sk-ant-SENTINEL-eval';
const TARGET = `Target: hosted project db (${REF})`;
const PUBLISH = /Publish data\/personal\/corpus to/;

function clone(): string {
  const root = tempRoot();
  cpSync(join(workspaceRoot(), 'content'), join(root, 'content'), { recursive: true });
  writeFileSync(join(root, 'content/assistant/model.yaml'), MODEL_YAML);
  cpSync(join(workspaceRoot(), 'data/example'), join(root, 'data/personal'), { recursive: true });
  const profile = join(root, 'data/personal/corpus/profile.md');
  // an example.com address is the fictional person, which never reaches a hosted database
  writeFileSync(profile, readFileSync(profile, 'utf8').replace(/@(?:[a-z0-9-]+\.)*example\.(?:com|net|org)/g, '@forker.dev'));
  return root;
}

const trusted = (hash: string, ids = ['a']) => ({
  pass: true, model: CHAT_CONFIG.model, judgeModel: 'judge', contentHashOrFixture: hash, today: '2026-11-27', corpusTokens: 1, costUsd: 0.1,
  costComplete: true, repeats: 3, casesRun: ids.length, casesTotal: ids.length, partial: false,
  cases: ids.map((id) => ({ id, category: 'fact', critical: false, passed: 3, runs: 3, pass: true })),
  results: ids.flatMap((id) => [1, 2, 3].map((run) => ({ id, run, pass: true, failures: [], answer: '', judge: '' }))),
});

/** What the picker is given and what the gate gets. Two cases per category, a dollar each. */
function fakeEvals(options: { fails?: boolean; allUsd?: number } = {}) {
  const gates: Array<{ env: Record<string, string | undefined>; choice: unknown; maxCostUsd: number | undefined; ran: boolean }> = [];
  const entry = {
    estimateGate: () => ({
      maxCostUsd: 3,
      of: (categories?: readonly string[]) => (categories ? { cases: categories.length * 2, upperBoundUsd: categories.length } : { cases: 18, upperBoundUsd: options.allUsd ?? 2.5 }),
    }),
    createGate: async ({ env, choice, maxCostUsd }: Parameters<EvalsEntry['createGate']>[0]) => {
      const gate = { env: { ...env }, choice, maxCostUsd, ran: false };
      gates.push(gate);
      return {
        selection: choice.mode === 'pick' ? { ...choice, caseIds: ['a'] } : choice,
        run: async (_docs: unknown, hash: string) => {
          gate.ran = true;
          return options.fails ? { ...trusted(hash), pass: false } : trusted(hash);
        },
        format: () => 'EVAL REPORT',
      };
    },
  } as unknown as EvalsEntry;
  return { entry, gates };
}

async function release(options: OnOptions & { evals?: ReturnType<typeof fakeEvals> } = {}) {
  const { evals = fakeEvals(), ...rest } = options;
  const hooks: Array<string | null> = [];
  let loads = 0;
  const result = await onPlatforms({
    root: clone(),
    db: rest.db ?? new FakeCorpusDb(),
    loadEvals: async () => (loads++, evals.entry),
    triggerHook: async (url) => void hooks.push(url),
    ...rest,
  });
  return { ...result, evals, hooks, loads: () => loads };
}
type Result = Awaited<ReturnType<typeof release>>;
const run = (result: Result, flags = {}) => releaseStep.run(result.ctx, flags).then(() => undefined, (e: unknown) => e as Error);
const written = (result: Result) => result.db.versions.size;
const filesUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
/** The pasted key is nowhere on screen, in an error, in a prompt, or in any file of the clone. */
function noKeyShown(result: Result, error?: Error) {
  const seen = [result.output(), error?.message ?? '', JSON.stringify(result.asked), JSON.stringify(result.fake.calls), ...filesUnder(result.ctx.root).map((f) => readFileSync(f, 'utf8'))].join('\n');
  expect(seen).not.toContain('SENTINEL-eval');
}

describe('release: the eval picker', () => {
  it('shows the cases and the projected cost of every choice before one is made', async () => {
    const result = await release({ answers: ['none', false] });
    let before = '';
    const select = result.ctx.ui.select;
    result.ctx.ui.select = async (message, options) => {
      before = result.output();
      return select(message, options);
    };
    await run(result);
    const [choice] = result.asked;
    expect(choice?.values).toEqual(['all', 'pick', 'none']);
    expect(choice?.labels?.[0]).toMatch(/All: 18 case\(s\), at most \$2\.50/);
    expect(choice?.labels?.[2]).toMatch(/None: 0 cases, \$0\.00.*skipped/);
    // each category, for the pick
    expect(before).toMatch(/fact: 2 case\(s\), at most \$1\.00/);
    expect(before).toMatch(/attack: 2 case\(s\), at most \$1\.00/);
  });

  it('a pick shows each category with its cost, then the picked set, before anything is confirmed', async () => {
    const result = await release({ env: { ANTHROPIC_EVAL_API_KEY: 'k' }, answers: ['pick', ['fact', 'attack'], false] });
    const atQuestion = outputAtQuestion(result, PUBLISH);
    await run(result);
    expect(result.asked[1]?.kind).toBe('multiselect');
    expect(result.asked[1]?.labels).toContain('fact: 2 case(s), at most $1.00');
    expect(atQuestion()).toMatch(/Picked fact, attack: 4 case\(s\), at most \$2\.00/);
    expect(result.asked.at(-1)?.message).toMatch(/4 paid eval case\(s\).*at most \$2\.00.*stops above \$3\.00/);
  });

  it('leaves All out, and says why, when there are no checks of your own', async () => {
    const result = await release({ answers: ['none', false] });
    rmSync(join(result.ctx.root, 'data/personal/checks'), { recursive: true });
    await run(result);
    expect(result.asked[0]?.values).toEqual(['pick', 'none']);
    expect(result.output()).toMatch(/All: not possible.*data\/personal\/checks/);
  });

  it('asks for the limit when the upper bound is above it, and passes it to the gate', async () => {
    const evals = fakeEvals({ allUsd: 12 });
    const result = await release({ evals, env: { ANTHROPIC_EVAL_API_KEY: 'k' }, answers: ['all', 'nonsense', '15', true, false] });
    await run(result);
    expect(result.asked.filter((a) => a.kind === 'text')).toHaveLength(2);
    expect(evals.gates[0]?.maxCostUsd).toBe(15);
  });

  it('shows the cases and the highest cost without a terminal too', async () => {
    const result = await release({ interactive: false, env: { ANTHROPIC_EVAL_API_KEY: 'k' } });
    await run(result, { evals: 'pick', categories: 'fact', yes: true });
    const shown = result.output().indexOf('2 eval case(s)');
    expect(shown).toBeGreaterThanOrEqual(0);
    expect(shown).toBeLessThan(result.output().indexOf('EVAL REPORT'));
    expect(result.output()).toMatch(/at most \$1\.00.*stops above \$3\.00/);
  });
});

describe('release: eval keys', () => {
  it('asks for a key only when none resolves: hidden, for this run only, never shown or saved', async () => {
    const result = await release({ answers: ['all', KEY, true, true] });
    expect(await run(result)).toBeUndefined();
    expect(result.asked.map((a) => a.kind)).toEqual(['select', 'password', 'confirm', 'confirm']);
    expect(result.asked[1]?.message).toMatch(/ANTHROPIC_EVAL_API_KEY.*hidden.*this run only.*not saved/s);
    expect(result.evals.gates[0]?.env['ANTHROPIC_EVAL_API_KEY']).toBe(KEY);
    // the process environment is not changed
    expect(result.ctx.env['ANTHROPIC_EVAL_API_KEY']).toBeUndefined();
    noKeyShown(result);
  });

  it.each([
    ['your shell', { ANTHROPIC_API_KEY: 'k' }, ''],
    ['.env.local, the eval key', {}, 'ANTHROPIC_EVAL_API_KEY=k\n'],
    ['.env.local, the chat key', {}, 'ANTHROPIC_API_KEY=k\n'],
  ])('does not ask when %s has one', async (_where, env, file) => {
    const result = await release({ env, answers: ['all', false] });
    if (file) writeFileSync(join(result.ctx.root, '.env.local'), file);
    await run(result);
    expect(result.asked.map((a) => a.kind)).toEqual(['select', 'confirm']);
  });

  it('never asks for a key, or loads the evals, with --evals none', async () => {
    const result = await release({ interactive: false });
    expect(await run(result, { evals: 'none', yes: true })).toBeUndefined();
    expect(result.loads()).toBe(0);
    expect(result.asked).toEqual([]);
  });

  it('picking None at the prompt asks for no key either', async () => {
    const result = await release({ answers: ['none', true, true] });
    expect(await run(result)).toBeUndefined();
    expect(result.asked.map((a) => a.kind)).toEqual(['select', 'confirm', 'confirm']);
  });

  it('without a terminal and without a key it stops before writing, naming the variables', async () => {
    const result = await release({ interactive: false });
    const error = await run(result, { evals: 'all', yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).toMatch(/ANTHROPIC_EVAL_API_KEY.*ANTHROPIC_API_KEY/);
    expect(written(result)).toBe(0);
  });

  it('an empty paste publishes nothing', async () => {
    const result = await release({ answers: ['all', '  '] });
    expect(await run(result)).toBeInstanceOf(IncompleteError);
    expect(written(result)).toBe(0);
  });

  it('hides the key if an error repeats it', async () => {
    const evals = fakeEvals();
    evals.entry.createGate = async () => {
      throw new Error(`401: bad key ${KEY}`);
    };
    const result = await release({ evals, answers: ['all', KEY, true] });
    const error = await run(result);
    expect(error?.message).toContain('401: bad key ***');
    noKeyShown(result, error);
  });
});

describe('release: publishing', () => {
  it('names the target and asks, with No as the default, before anything is written', async () => {
    const result = await release({ answers: ['none', false] });
    const atQuestion = outputAtQuestion(result, PUBLISH);
    const error = await run(result);
    expect(atQuestion()).toContain(TARGET);
    expect(result.asked.at(-1)?.initial).toBe(false);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(written(result)).toBe(0);
    expect(result.hooks).toEqual([]);
  });

  it('shows what is untested and asks again before it goes live', async () => {
    const result = await release({ platform: { ci: 'failure' }, answers: ['none', true, false] });
    const atQuestion = outputAtQuestion(result, /Publish this corpus/);
    const error = await run(result);
    expect(atQuestion()).toContain('warning: evals were skipped for this corpus');
    expect(atQuestion()).toContain('warning: CI on main is failure');
    expect(result.asked.at(-1)?.initial).toBe(false);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(await result.db.activeVersionId()).toBeNull();
    expect(result.hooks).toEqual([]);
  });

  it('a yes publishes: the version is active and the deploy hook is called', async () => {
    const result = await release({ answers: ['none', true, true] });
    expect(await run(result)).toBeUndefined();
    const active = await result.db.getActive();
    expect(active?.eval_mode).toBe('skipped');
    expect(result.hooks).toHaveLength(1);
  });

  it('--yes publishes without a terminal, and still prints the warnings', async () => {
    const result = await release({ interactive: false });
    expect(await run(result, { evals: 'none', yes: true })).toBeUndefined();
    expect(result.output()).toContain('warning: evals were skipped for this corpus');
    expect(await result.db.activeVersionId()).not.toBeNull();
  });

  it('a passing run records the mode it ran', async () => {
    const result = await release({ interactive: false, env: { ANTHROPIC_EVAL_API_KEY: 'k' } });
    await run(result, { evals: 'pick', categories: 'fact', yes: true });
    expect((await result.db.getActive())?.eval_mode).toBe('partial');
    expect(result.evals.gates[0]).toMatchObject({ ran: true, choice: { mode: 'pick', categories: ['fact'] } });
  });

  // running the release again would pay for the evals again
  it.each([
    ['all', { ANTHROPIC_EVAL_API_KEY: 'k' }],
    ['none', {}],
  ])('when activation fails after --evals %s, it prints the retry as a forker types it', async (evals, env) => {
    const result = await release({ interactive: false, env });
    result.db.failActivate = new Error('activate version: connection reset');
    const error = await run(result, { evals, yes: true });
    const [ready] = [...result.db.versions].find(([, version]) => version.status === 'ready')!;
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toContain(`npm run corpus -- activate ${ready} --target prod`);
    expect(result.hooks).toEqual([]);
  });

  it('a failing run publishes nothing', async () => {
    const result = await release({ evals: fakeEvals({ fails: true }), interactive: false, env: { ANTHROPIC_EVAL_API_KEY: 'k' } });
    const error = await run(result, { evals: 'all', yes: true });
    expect(error).toBeInstanceOf(IncompleteError);
    expect(await result.db.activeVersionId()).toBeNull();
    expect(result.hooks).toEqual([]);
  });

  it('commands the corpus tools suggest are ones a forker can type', async () => {
    const result = await release({ interactive: false });
    result.ctx.triggerHook = async () => {
      const { DeployHookError } = await import('@portfolio/corpus-tools/deploy-hook');
      throw new DeployHookError('deploy hook responded 500');
    };
    const error = await run(result, { evals: 'none', yes: true });
    expect(error?.message).toMatch(/is active, but the deploy hook failed.*npm run corpus -- activate/s);
    expect(error?.message).not.toContain('pnpm');
  });

  it.each([
    [{ evals: 'none' }, '--yes'],
    [{ yes: true }, '--evals'],
  ])('without a terminal, %j still needs %s and writes nothing', async (flags, named) => {
    const result = await release({ interactive: false });
    const error = await run(result, flags);
    expect(error).toBeInstanceOf(MissingFlagError);
    expect(error?.message).toContain(named);
    expect(written(result)).toBe(0);
  });

  it.each([{ evals: 'SENTINEL' }, { evals: 'pick' }, { evals: 'pick', categories: 'fact,SENTINEL' }, { categories: 'fact' }, { evals: 'none', 'max-cost': 'SENTINEL' }])('refuses %j without repeating it', async (flags) => {
    const result = await release({ interactive: false });
    const error = await run(result, { ...flags, yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).not.toContain('SENTINEL');
    expect(written(result)).toBe(0);
  });

  it('data that fails content:check is stopped before the picker', async () => {
    const result = await release({ answers: [] });
    rmSync(join(result.ctx.root, 'data/personal/corpus/profile.md'));
    const error = await run(result);
    expect(error?.message).toMatch(/profile\.md is missing/);
    expect(written(result)).toBe(0);
  });

  it('needs the Supabase project and data/personal', async () => {
    const noProject = await release({ state: {} });
    expect((await run(noProject))?.message).toMatch(/npm run portfolio -- supabase/);
    const noData = await release();
    rmSync(join(noData.ctx.root, 'data/personal'), { recursive: true });
    expect((await run(noData))?.message).toMatch(/npm run portfolio -- data/);
  });
});

// the wizard releases before the first deploy, and Deploy is what applies the migrations
describe('release: a hosted database without tables', () => {
  function empty() {
    const db = new FakeCorpusDb();
    let migrated = false;
    const real = db.activeVersionId.bind(db);
    db.activeVersionId = async () => {
      if (!migrated) throw new Error("read active version: Could not find the table 'public.corpus_versions' in the schema cache");
      return real();
    };
    return { db, migrate: () => (migrated = true) };
  }

  it('offers the Deploy that creates them, after its warnings, with No as the default', async () => {
    const { db } = empty();
    const result = await release({ db, answers: [false] });
    const atQuestion = outputAtQuestion(result, /Run the Deploy workflow now/);
    const error = await run(result);
    expect(atQuestion()).toMatch(/does not have this project's tables yet/);
    expect(atQuestion()).toMatch(/warning: /);
    expect(result.asked.map((a) => a.initial)).toEqual([false]);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(result.fake.writes).toEqual([]);
  });

  it('after a yes and a good run it carries on with the release', async () => {
    const { db, migrate } = empty();
    const result = await release({ db, answers: [true, 'none', true, true] });
    const writes = result.fake.writes;
    const push = writes.push.bind(writes);
    writes.push = (...names) => {
      if (names.includes('dispatch deploy.yml')) migrate();
      return push(...names);
    };
    expect(await run(result)).toBeUndefined();
    expect(writes).toContain('dispatch deploy.yml');
    expect(await result.db.activeVersionId()).not.toBeNull();
  });

  it('without a terminal it names the deploy command and deploys nothing', async () => {
    const result = await release({ db: empty().db, interactive: false });
    const error = await run(result, { evals: 'none', yes: true });
    expect(error?.message).toMatch(/npm run portfolio -- deploy --yes/);
    expect(result.fake.writes).toEqual([]);
  });

  // the text is PostgREST's and Postgres's to change: their codes say the same
  it.each(['PGRST205', '42P01'])('knows the missing tables by the code %s too, whatever the text says', async (code) => {
    const db = new FakeCorpusDb();
    db.activeVersionId = async () => {
      throw Object.assign(new Error('read active version: worded some other way'), { code });
    };
    const result = await release({ db, interactive: false });
    expect((await run(result, { evals: 'none', yes: true }))?.message).toMatch(/npm run portfolio -- deploy --yes/);
    expect(result.output()).toMatch(/does not have this project's tables yet/);
    expect(await releaseStep.detect(result.ctx)).toBe('todo');
  });

  it('another database error is reported, with the key hidden, and offers nothing', async () => {
    const db = new FakeCorpusDb();
    db.activeVersionId = async () => {
      throw new Error('read active version: JWT sb_secret_SENTINELservice_ABCDEFGH expired');
    };
    const result = await release({ db, answers: [] });
    const error = await run(result);
    expect(error?.message).toMatch(/could not be read.*JWT \*\*\* expired/s);
    expect(error?.message).not.toContain('SENTINEL');
  });

  it('detect: todo with nothing live or no tables, done with an active version', async () => {
    expect(await releaseStep.detect((await release()).ctx)).toBe('todo');
    expect(await releaseStep.detect((await release({ db: empty().db })).ctx)).toBe('todo');
    expect(await releaseStep.detect((await release({ db: await liveCorpus('skipped') })).ctx)).toBe('done');
    const unsaved = await release({ state: {} });
    expect(await releaseStep.detect(unsaved.ctx)).toBe('todo');
  });
});

describe('roll back', () => {
  /** Two released versions: the older one is archived. */
  async function twoVersions() {
    const db = await liveCorpus('skipped');
    const [old] = db.versions.keys();
    const next = await db.createDraft('second');
    await db.insertDocs(next, await db.getDocs(old!));
    await db.recordEvalSkip(next, (await db.getVersion(next)).content_hash as string);
    await db.activate(next);
    return { db, old: old!, next };
  }
  const roll = (result: Result, flags = {}) => rollbackAction.run(result.ctx, flags).then(() => undefined, (e: unknown) => e as Error);

  it('lists the earlier versions, warns, and activates the picked one only after a yes', async () => {
    const { db, old } = await twoVersions();
    const result = await release({ db, answers: [old, true] });
    const atQuestion = outputAtQuestion(result, /Write to this database/);
    expect(await roll(result)).toBeUndefined();
    expect(result.asked[0]?.values).toEqual([old, 'back']);
    expect(result.asked[0]?.labels?.[0]).toMatch(/archived.*live.*evals: skipped/);
    expect(atQuestion()).toContain(TARGET);
    expect(atQuestion()).toContain('warning: evals were skipped for this corpus');
    expect(result.asked.at(-1)?.initial).toBe(false);
    expect(await db.activeVersionId()).toBe(old);
    expect(result.hooks).toHaveLength(1);
  });

  it('a No changes nothing', async () => {
    const { db, old, next } = await twoVersions();
    const result = await release({ db, answers: [old, false] });
    expect(await roll(result)).toBeInstanceOf(IncompleteError);
    expect(await db.activeVersionId()).toBe(next);
    expect(result.hooks).toEqual([]);
  });

  it('without a terminal takes --version and --yes, and lists the ids when the version is missing', async () => {
    const { db, old, next } = await twoVersions();
    const result = await release({ db, interactive: false });
    expect((await roll(result, { yes: true }))?.message).toContain('--version');
    expect(result.output()).toContain(old);
    expect((await roll(result, { version: old }))?.message).toContain('--yes');
    expect(await db.activeVersionId()).toBe(next);
    expect(await roll(result, { version: old, yes: true })).toBeUndefined();
    expect(await db.activeVersionId()).toBe(old);
  });

  it('refuses a version that does not look like an id, without repeating it', async () => {
    const result = await release({ interactive: false });
    const error = await roll(result, { version: '--SENTINEL x', yes: true });
    expect(error).toBeInstanceOf(UsageError);
    expect(error?.message).not.toContain('SENTINEL');
  });

  it('says so when there is nothing to roll back to', async () => {
    const result = await release({ db: await liveCorpus('skipped') });
    expect((await roll(result))?.message).toMatch(/no earlier version/);
  });
});

// the deploy hook rebuilds the site with what the Vercel project holds, which is what the secrets step wrote there
describe('release and roll back: the site the hook rebuilds', () => {
  const setFor = (other: Partial<NonNullable<NonNullable<typeof SAVED.secrets>['setFor']>>) => ({ ...SAVED, secrets: { setFor: { ...SAVED.secrets!.setFor!, ...other } } });

  it.each([
    ['another Supabase project', { ref: 'otherref' }],
    ['another Vercel project', { projectId: 'prj_old' }],
  ])('refuses when Vercel was set up for %s, before anything is written', async (_what, other) => {
    const result = await release({ state: setFor(other), answers: [] });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/rebuild.*another (Supabase|Vercel) project.*npm run portfolio -- secrets.*Nothing was published/is);
    expect(written(result)).toBe(0);
    expect(result.hooks).toEqual([]);
  });

  it.each([
    ['no finished secrets run', { ...SAVED, secrets: {} }],
    ['another site address', setFor({ siteUrl: 'https://old.example.com' })],
  ])('with %s it warns before the publish question', async (_what, state) => {
    const result = await release({ state, answers: ['none', false] });
    const atQuestion = outputAtQuestion(result, PUBLISH);
    await run(result);
    expect(atQuestion()).toMatch(/warning: .*npm run portfolio -- secrets/);
  });

  it('says nothing of the kind when they agree, or when there is no Vercel project to rebuild', async () => {
    for (const state of [SAVED, { ...SAVED, vercel: undefined as never, secrets: {} }]) {
      const result = await release({ state, answers: ['none', false] });
      await run(result);
      expect(result.output()).not.toMatch(/npm run portfolio -- secrets/);
    }
  });

  it('a roll back is refused the same way', async () => {
    const db = await liveCorpus('skipped');
    const result = await release({ db, state: setFor({ ref: 'otherref' }), interactive: false });
    const [old] = db.versions.keys();
    const error = await rollbackAction.run(result.ctx, { version: old!, yes: true }).then(() => undefined, (e: unknown) => e as Error);
    expect(error?.message).toMatch(/another Supabase project/);
    expect(result.hooks).toEqual([]);
  });

  it('a roll back says that it rebuilds the production site, before it asks', async () => {
    const db = await liveCorpus('skipped');
    const [old] = db.versions.keys();
    const next = await db.createDraft('second');
    await db.insertDocs(next, await db.getDocs(old!));
    await db.recordEvalSkip(next, (await db.getVersion(next)).content_hash as string);
    await db.activate(next);
    const result = await release({ db, answers: [old!, false] });
    await rollbackAction.run(result.ctx, {}).catch(() => {});
    expect(result.asked.at(-1)?.message).toMatch(/rebuilds your production site/);
  });
});

describe('release: what the cost limit means', () => {
  it('says that what is spent past the limit is spent, and nothing is published', async () => {
    const result = await release({ env: { ANTHROPIC_EVAL_API_KEY: 'k' }, answers: ['all', false] });
    await run(result);
    expect(result.asked.at(-1)?.message).toMatch(/stops above \$3\.00.*money already spent is spent and nothing is published/s);
  });

  it('says it where the limit is asked for too', async () => {
    const result = await release({ evals: fakeEvals({ allUsd: 12 }), env: { ANTHROPIC_EVAL_API_KEY: 'k' }, answers: ['all', '15', false] });
    await run(result);
    expect(result.asked.find((a) => a.kind === 'text')?.message).toMatch(/money already spent is spent and nothing is published/);
  });
});
