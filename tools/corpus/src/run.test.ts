// How the CLI resolves its target, confirms and wires eval modes: no real database, CLI or eval.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYOUT, corpusDir } from '@portfolio/content-tools';
import type { State } from '@portfolio/platform-tools/state';
import { evalFingerprint } from '@portfolio/shared/chat';
import { FakeCorpusDb } from './fake-db';
import { CliUsageError, parseArgs, runCorpus, type RunDeps } from './cli';

let events: string[];
let db: FakeCorpusDb;

beforeEach(() => {
  events = [];
  db = new FakeCorpusDb();
});

const state: State = { supabase: { ref: 'abc', name: 's', orgId: 'o' }, vercel: { projectId: 'p', orgId: 'team_1', name: 's' }, github: { repo: 'me/s' }, steps: {} };

const deps = (over: Partial<RunDeps> = {}): RunDeps => ({
  env: {},
  log: (m) => events.push(m),
  interactive: false,
  ask: async () => {
    throw new Error('asked in a non-interactive run');
  },
  state: () => state,
  supabase: {
    localStatus: async () => ({ url: 'http://127.0.0.1:54321', serviceRoleKey: 'k' }),
    listProjects: async () => [{ ref: 'abc', name: 'my site', orgId: 'o', region: 'r' }],
    apiKeys: async () => ({ url: 'https://abc.supabase.co', serviceRoleKey: 'k' }),
  },
  vercel: { deployHookUrl: vi.fn(async () => 'https://api.vercel.com/hook') },
  github: { mainTipCi: async () => 'success' },
  mainWarnings: async () => [],
  makeDb: (url) => {
    events.push(`db:${url}`);
    return db;
  },
  triggerHook: vi.fn(async () => void events.push('hook')),
  loadEvals: async () => {
    throw new Error('evals loaded');
  },
  // data/personal is the owner's own and may not exist: not checked here
  checkContent: () => {},
  importDir: () => '/nonexistent/corpus',
  ...over,
});

const run = (argv: string[], over: Partial<RunDeps> = {}) => runCorpus(parseArgs(argv), deps(over));

async function readyDraft(): Promise<string> {
  const id = await db.createDraft('t');
  await db.insertDocs(id, [{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as never]);
  await db.recordEvalSkip(id, (await db.getVersion(id)).content_hash as string);
  return id;
}

describe('target', () => {
  it.each([['activate', 'v'], ['import'], ['release', 'v'], ['publish', '--evals', 'none'], ['recheck'], ['export', 'v', 'out'], ['fingerprint-check']])(
    'no --target in non-interactive mode exits 2 (%s), before any database',
    async (...argv) => {
      const error = await run(argv).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CliUsageError);
      expect((error as Error).message).toMatch(/--target local\|prod is required/);
      expect(events).toEqual([]);
    },
  );

  it('target label printed before any write', async () => {
    const id = await readyDraft();
    await run(['activate', id, '--target', 'prod', '--yes']);
    expect(events.slice(0, 2)).toEqual(['Target: hosted project my site (abc)', 'db:https://abc.supabase.co']);
    expect(events).toContain('hook');
  });

  it('a write without --yes in non-interactive mode exits 2 naming it, before any database', async () => {
    const error = await run(['activate', 'v', '--target', 'prod']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliUsageError);
    expect((error as Error).message).toMatch(/--yes/);
    expect(events).toEqual(['Target: hosted project my site (abc)']);
  });

  it('interactive: asks for the target and to confirm; "n" changes nothing', async () => {
    const id = await readyDraft();
    const answers = ['prod', 'n'];
    await expect(run(['activate', id], { interactive: true, ask: async () => answers.shift() as string })).rejects.toThrow(/cancelled/);
    expect((await db.getVersion(id)).status).toBe('ready');
    expect(events).not.toContain('hook');
  });

  it('the local target activates without a hook', async () => {
    const id = await readyDraft();
    const triggerHook = vi.fn(async () => {});
    await run(['activate', id, '--target', 'local', '--yes'], { triggerHook });
    expect(await db.activeVersionId()).toBe(id);
    expect(triggerHook).not.toHaveBeenCalled();
  });

  it('prod reads the deploy hook from Vercel, never from the environment', async () => {
    const id = await readyDraft();
    const vercel = { deployHookUrl: vi.fn(async () => 'https://api.vercel.com/hook-from-vercel') };
    const triggerHook = vi.fn(async () => {});
    await run(['activate', id, '--target', 'prod', '--yes'], { vercel, triggerHook, env: { VERCEL_DEPLOY_HOOK_URL: 'https://env.example' } });
    expect(vercel.deployHookUrl).toHaveBeenCalledWith(state.vercel, 'corpus-release', 'main');
    expect(triggerHook).toHaveBeenCalledWith('https://api.vercel.com/hook-from-vercel');
  });
});

describe('active-version and maintenance read the environment (CI)', () => {
  const env = { SUPABASE_URL: 'https://ci.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' };

  it('prints the active id', async () => {
    const id = await readyDraft();
    await db.activate(id);
    expect(await run(['active-version'], { env })).toBe(0);
    expect(events).toEqual(['db:https://ci.supabase.co', id]);
  });

  it('active-version exits 3 with none', async () => {
    expect(await run(['active-version'], { env })).toBe(3);
  });

  it('takes no --target', () => {
    expect(() => parseArgs(['active-version', '--target', 'prod'])).toThrow(CliUsageError);
    expect(() => parseArgs(['maintenance', '--target', 'prod'])).toThrow(CliUsageError);
  });
});

describe('eval flags', () => {
  it.each([
    [['release', 'v', '--evals', 'pick']],
    [['release', 'v', '--evals', 'none', '--categories', 'fact']],
    [['release', 'v', '--evals', 'pick', '--categories', 'bogus']],
    [['release', 'v', '--evals', 'some']],
    [['import', '--evals', 'none']],
    [['activate', 'v', '--categories', 'fact']],
    [['import', '--target', 'staging']],
  ])('rejects %j', (argv) => {
    expect(() => parseArgs(argv)).toThrow(CliUsageError);
  });

  it('parses pick with categories', () => {
    expect(parseArgs(['publish', '--target', 'prod', '--evals', 'pick', '--categories', 'fact,attack', '--yes'])).toMatchObject({ command: 'publish', target: 'prod', yes: true, evals: { mode: 'pick', categories: ['fact', 'attack'] } });
  });

  it('publish without --evals in non-interactive mode exits 2', async () => {
    const error = await run(['publish', '--target', 'local', '--yes']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliUsageError);
    expect((error as Error).message).toMatch(/--evals all\|none\|pick/);
  });

  it('release --evals none records a skip, activates, and loads no eval code', async () => {
    const id = await db.createDraft('t');
    await db.insertDocs(id, [{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as never]);
    expect(await run(['release', id, '--target', 'local', '--evals', 'none', '--yes'])).toBe(0);
    expect(await db.getActive()).toMatchObject({ id, eval_mode: 'skipped' });
  });
});

describe('warnings before activate and release (spec 7.8)', () => {
  const STALE = 'f'.repeat(64);
  const PROMPT_CHANGED = 'warning: the prompt, config or model changed since the last full eval';

  async function draft(): Promise<{ id: string; hash: string }> {
    const id = await db.createDraft('t');
    await db.insertDocs(id, [{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: `b${db.versions.size}` } as never]);
    return { id, hash: (await db.getVersion(id)).content_hash as string };
  }

  /** A version with a full pass, recorded for `fingerprint` ('current': today's prompt). */
  async function fullVersion(fingerprint: string): Promise<string> {
    const { id, hash } = await draft();
    await db.recordEvalPass(id, hash, {}, fingerprint === 'current' ? await evalFingerprint(hash) : fingerprint, 'full', ['a']);
    return id;
  }

  async function partialVersion(): Promise<string> {
    const { id, hash } = await draft();
    await db.recordEvalPass(id, hash, {}, STALE, 'partial', ['a', 'b']);
    return id;
  }

  const warnings = () => events.filter((e) => e.startsWith('warning: '));

  /** Interactive, answering no: the log up to the question is what the user saw. */
  const refusing: Partial<RunDeps> = {
    interactive: true,
    ask: async (question) => {
      events.push(`ask:${question}`);
      return 'n';
    },
  };

  it('activate prints them with --yes too, before it activates', async () => {
    const id = await readyDraft();
    await run(['activate', id, '--target', 'prod', '--yes']);
    expect(events).toEqual([
      'Target: hosted project my site (abc)',
      'db:https://abc.supabase.co',
      'warning: evals were skipped for this corpus',
      'It makes this version live and rebuilds your production site.',
      `corpus version ${id} is now active`,
      'hook',
    ]);
  });

  it('activate prints them before it asks', async () => {
    const id = await readyDraft();
    await expect(run(['activate', id, '--target', 'prod'], refusing)).rejects.toThrow(/cancelled/);
    expect(events.slice(2)).toEqual(['warning: evals were skipped for this corpus', 'ask:Write to this database (prod)? It makes this version live and rebuilds your production site. [y/N] ']);
    expect((await db.getVersion(id)).status).toBe('ready');
  });

  it('activate names the case ids recorded for a partial version', async () => {
    const id = await partialVersion();
    await run(['activate', id, '--target', 'prod', '--yes']);
    expect(warnings()).toEqual(['warning: only a, b were checked']);
  });

  it('a rollback compares today\'s prompt with that version\'s own last full eval', async () => {
    const old = await fullVersion(STALE);
    await db.activate(old);
    await db.activate(await fullVersion('current'));
    await run(['activate', old, '--target', 'prod', '--yes']);
    expect(warnings()).toEqual([PROMPT_CHANGED]);
  });

  it('a version whose own full eval is current says nothing, however old the active one is', async () => {
    await db.activate(await fullVersion(STALE));
    await run(['activate', await fullVersion('current'), '--target', 'prod', '--yes']);
    expect(warnings()).toEqual([]);
  });

  it('a version that never had a full eval is compared with the active version\'s', async () => {
    await db.activate(await fullVersion(STALE));
    await run(['activate', await partialVersion(), '--target', 'prod', '--yes']);
    expect(warnings()).toEqual([PROMPT_CHANGED, 'warning: only a, b were checked']);
  });

  it.each([
    ['activate', async () => ['activate', await readyDraft()], ' It makes this version live and rebuilds your production site.'],
    ['release', async () => ['release', (await draft()).id, '--evals', 'none'], ''],
  ])('%s warns when CI on main is red, before it asks', async (_name, argv, effect) => {
    await expect(run([...(await argv()), '--target', 'prod'], { ...refusing, github: { mainTipCi: async () => 'failure' } })).rejects.toThrow(/cancelled/);
    expect(events.slice(-2)).toEqual(['warning: CI on main is failure', `ask:Write to this database (prod)?${effect} [y/N] `]);
  });

  it.each([
    ['gh fails', { github: { mainTipCi: async () => { throw new Error('gh: not logged in'); } } }],
    ['no repo is picked', { state: () => ({ ...state, github: undefined }) as unknown as State }],
  ] satisfies Array<[string, Partial<RunDeps>]>)('says so when CI cannot be read (%s)', async (_name, over) => {
    await run(['activate', await fullVersion('current'), '--target', 'prod', '--yes'], over);
    expect(warnings()).toEqual(['warning: CI on main could not be checked']);
  });

  it.each([
    ['activate', async () => ['activate', await readyDraft()]],
    ['release', async () => ['release', (await draft()).id, '--evals', 'none']],
  ])('%s on the local target does not check CI', async (_name, argv) => {
    const mainTipCi = vi.fn(async () => 'failure' as const);
    await run([...(await argv()), '--target', 'local', '--yes'], { github: { mainTipCi } });
    expect(mainTipCi).not.toHaveBeenCalled();
    expect(warnings()).toEqual(['warning: evals were skipped for this corpus']);
  });

  it('release --evals none warns about the skip and the changed prompt before it records anything', async () => {
    await db.activate(await fullVersion(STALE));
    const { id } = await draft();
    await expect(run(['release', id, '--target', 'prod', '--evals', 'none'], refusing)).rejects.toThrow(/cancelled/);
    expect(warnings()).toEqual([PROMPT_CHANGED, 'warning: evals were skipped for this corpus']);
    expect(events.at(-1)).toMatch(/^ask:/);
    expect((await db.getVersion(id)).status).toBe('draft');
  });

  it('release --evals pick names the picked categories before it asks, and loads no eval code on a no', async () => {
    const { id } = await draft();
    await expect(run(['release', id, '--target', 'local', '--evals', 'pick', '--categories', 'fact,attack'], refusing)).rejects.toThrow(/cancelled/);
    expect(warnings()).toEqual(['warning: only fact, attack were checked']);
  });

  it('release with every eval has no prompt comparison: it is about to check today\'s prompt', async () => {
    await db.activate(await fullVersion(STALE));
    await expect(run(['release', (await draft()).id, '--target', 'prod'], refusing)).rejects.toThrow(/cancelled/);
    expect(warnings()).toEqual([]);
  });

  it('release without --yes in non-interactive mode still exits 2 before any database call', async () => {
    const error = await run(['release', 'v', '--target', 'prod', '--evals', 'none']).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliUsageError);
    expect(events).toEqual(['Target: hosted project my site (abc)']);
  });
});

// the deploy hook rebuilds the site from GitHub's main, and the live function came from it
describe('what main deploys is part of the warnings', () => {
  const DIFFERS = "GitHub's main differs from this clone";
  const mainWarnings = async () => [DIFFERS];
  const refusing: Partial<RunDeps> = { interactive: true, ask: async () => 'n', mainWarnings };

  it.each([
    ['activate', async () => ['activate', await readyDraft()]],
    ['release', async () => ['release', await readyDraft()]],
    ['recheck', async () => ['recheck']],
  ])('%s shows it before it asks', async (_name, argv) => {
    await expect(run([...(await argv()), '--target', 'prod'], refusing)).rejects.toThrow(/cancelled/);
    expect(events).toContain(`warning: ${DIFFERS}`);
  });

  it('recheck prints it with --yes too, and nothing else (it records no version, and no site is rebuilt)', async () => {
    const recheckCommand = async () => (events.push('recheck'), { pass: true });
    const loadEvals = async () => ({ recheckCommand }) as unknown as Awaited<ReturnType<RunDeps['loadEvals']>>;
    await run(['recheck', '--target', 'prod', '--yes'], { mainWarnings, loadEvals });
    expect(events.filter((e) => e.startsWith('warning:'))).toEqual([`warning: ${DIFFERS}`]);
    expect(events.indexOf(`warning: ${DIFFERS}`)).toBeLessThan(events.indexOf('recheck'));
  });

  it('publish shows it before it asks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-'));
    cpSync(corpusDir(LAYOUT.example), join(dir, 'corpus'), { recursive: true });
    // an example.com address is the fictional person, which never reaches a hosted database
    const profile = join(dir, 'corpus/profile.md');
    writeFileSync(profile, readFileSync(profile, 'utf8').replace(/@(?:[a-z0-9-]+\.)*example\.(?:com|net|org)/g, '@forker.dev'));
    let atQuestion: string[] = [];
    await run(['publish', '--target', 'prod', '--evals', 'none'], {
      interactive: true,
      ask: async () => ((atQuestion = [...events]), 'n'),
      mainWarnings,
      importDir: () => join(dir, 'corpus'),
    });
    expect(atQuestion).toContain(`warning: ${DIFFERS}`);
  });

  it('a comparison that throws is a warning, not silence', async () => {
    const id = await readyDraft();
    await run(['activate', id, '--target', 'prod', '--yes'], { mainWarnings: async () => Promise.reject(new Error('x')) });
    expect(events.join('\n')).toMatch(/warning: what GitHub's main would deploy could not be compared/);
  });

  it('the local target has no site to rebuild, so it does not look', async () => {
    const looked = vi.fn(mainWarnings);
    await run(['activate', await readyDraft(), '--target', 'local', '--yes'], { mainWarnings: looked });
    expect(looked).not.toHaveBeenCalled();
  });

  it('a recheck on the local target does not look either', async () => {
    const looked = vi.fn(mainWarnings);
    const loadEvals = async () => ({ recheckCommand: async () => ({ pass: true }) }) as unknown as Awaited<ReturnType<RunDeps['loadEvals']>>;
    await run(['recheck', '--target', 'local', '--yes'], { mainWarnings: looked, loadEvals });
    expect(looked).not.toHaveBeenCalled();
  });
});

describe('release --evals none: a failed activation', () => {
  it.each(['local', 'prod'] as const)('names the retry on %s', async (target) => {
    const id = await db.createDraft('t');
    await db.insertDocs(id, [{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as never]);
    db.failActivate = new Error('nope');
    const error = await run(['release', id, '--target', target, '--evals', 'none', '--yes']).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/activation failed: nope/);
    expect((error as Error).message).toContain(`\`pnpm corpus activate ${id} --target ${target}\``);
  });
});

describe('the eval commands are told the target (their hints name it)', () => {
  it.each(['local', 'prod'] as const)('%s', async (target) => {
    const releaseCommand = vi.fn(async () => ({ pass: true }));
    const recheckCommand = vi.fn(async () => ({ pass: true }));
    const loadEvals = async () => ({ releaseCommand, recheckCommand }) as unknown as Awaited<ReturnType<RunDeps['loadEvals']>>;
    await run(['release', await readyDraft(), '--target', target, '--yes'], { loadEvals });
    await run(['recheck', '--target', target, '--yes'], { loadEvals });
    expect(releaseCommand).toHaveBeenCalledWith(expect.objectContaining({ target }));
    expect(recheckCommand).toHaveBeenCalledWith(expect.objectContaining({ target }));
  });
});

describe('the evals get their keys from deps.env, which is not process.env', () => {
  it('release, recheck and publish each pass it on', async () => {
    const env: NodeJS.ProcessEnv = { OPENAI_EVAL_API_KEY: 'k' };
    const releaseCommand = vi.fn(async () => ({ pass: true }));
    const recheckCommand = vi.fn(async () => ({ pass: true }));
    const createGate = vi.fn(async () => {
      throw new Error('stop at the gate');
    });
    const loadEvals = async () => ({ releaseCommand, recheckCommand, createGate }) as unknown as Awaited<ReturnType<RunDeps['loadEvals']>>;
    await run(['release', await readyDraft(), '--target', 'local', '--yes'], { env, loadEvals });
    await run(['recheck', '--target', 'local', '--yes'], { env, loadEvals });
    await expect(run(['publish', '--evals', 'all', '--target', 'local', '--yes'], { env, loadEvals })).rejects.toThrow('stop at the gate');
    for (const command of [releaseCommand, recheckCommand, createGate]) expect((command.mock.calls[0] as unknown as [{ env: NodeJS.ProcessEnv }])[0].env).toBe(env);
  });
});

describe('activate, which is also the roll back, rebuilds the production site', () => {
  const REBUILDS = /rebuilds your production site/;

  it('says so with --yes, before it activates', async () => {
    const id = await readyDraft();
    await run(['activate', id, '--target', 'prod', '--yes']);
    const said = events.findIndex((e) => REBUILDS.test(e));
    expect(said).toBeGreaterThanOrEqual(0);
    expect(said).toBeLessThan(events.indexOf(`corpus version ${id} is now active`));
  });

  it('the local target has no site, and says nothing of one', async () => {
    const id = await readyDraft();
    await run(['activate', id, '--target', 'local', '--yes']);
    expect(events.join('\n')).not.toMatch(REBUILDS);
  });
});
