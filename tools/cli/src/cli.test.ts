import { readState, writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from './cli';
import { CancelledError, MissingFlagError, type Action, type Step } from './step';
import { ACTIONS, STEPS } from './steps';
import { fakeContext, fakeGit, removeTempRoots, type FakeOptions } from './testkit';

afterEach(removeTempRoots);

/** Runs `main` against a fake context; `created` lists the contexts it asked for. */
async function portfolio(args: string[], options: FakeOptions & { tty?: boolean; steps?: Step[]; actions?: Action[] } = {}) {
  const { tty = false, steps = STEPS, actions = ACTIONS, ...rest } = options;
  const out: string[] = [];
  const created: boolean[] = [];
  let fake: ReturnType<typeof fakeContext> | undefined;
  const code = await main(args, {
    steps,
    actions,
    tty,
    log: (line) => void out.push(line),
    error: (line) => void out.push(line),
    context: (interactive) => {
      created.push(interactive);
      fake = fakeContext({ ...rest, interactive });
      return fake.ctx;
    },
  });
  return { code, created, fake, output: [...out, ...(fake?.lines ?? [])].join('\n') };
}

const quick = (id: Step['id'], over: Partial<Step> = {}): Step => ({ id, title: `${id} title`, detect: async () => 'todo', run: async () => {}, ...over });

const OTHERS_REPO = {
  tool: 'gh' as const,
  args: ['repo', 'view', 'someone/site', '--json', 'nameWithOwner,owner,visibility,url,isEmpty,viewerCanAdminister'],
  stdout: JSON.stringify({ nameWithOwner: 'someone/site', owner: { login: 'someone' }, visibility: 'PUBLIC', url: 'https://github.com/someone/site', isEmpty: false, viewerCanAdminister: false }),
};
const ME = { tool: 'gh' as const, args: ['api', 'user', '--jq', '.login'], stdout: 'me\n' };

describe('the wizard steps', () => {
  it('lists the built steps in an order where logins come before the GitHub repo', () => {
    expect(STEPS.map((s) => s.id)).toEqual(['tools', 'accounts', 'login', 'github', 'supabase', 'vercel', 'provider', 'secrets', 'data', 'release', 'deploy']);
  });

  it('gives every other menu action a command of its own', () => {
    expect(ACTIONS.map((a) => a.id)).toEqual(['preview', 'rollback', 'review', 'status', 'check', 'domain', 'eval-key']);
  });
});

describe('pnpm portfolio <action>', () => {
  const action = (id: string, over: Partial<Action> = {}): Action => ({ id, title: `${id} title`, run: async () => {}, ...over });

  it('runs it with its flags, without prompts, and records nothing', async () => {
    const seen: unknown[] = [];
    const domain = action('domain', { options: { domain: { type: 'string' } }, run: async (ctx, flags) => void seen.push([ctx.interactive, { ...flags }]) });
    const result = await portfolio(['domain', '--domain', 'x.example.com', '--yes'], { actions: [domain], tty: true });
    expect(result.code).toBe(0);
    expect(seen).toEqual([[false, { domain: 'x.example.com', yes: true }]]);
    expect(readState(result.fake!.ctx.root).steps).toEqual({});
  });

  it('refuses a flag the action does not take, without repeating it', async () => {
    const result = await portfolio(['status', '--SENTINEL']);
    expect(result.code).toBe(2);
    expect(result.output).toContain('the status command');
    expect(result.output).not.toContain('SENTINEL');
    expect(result.created).toEqual([]);
  });

  it('exits 1 with the reason when it fails', async () => {
    const result = await portfolio(['check'], { actions: [action('check', { run: async () => Promise.reject(new Error('database down')) })] });
    expect(result.code).toBe(1);
    expect(result.output).toContain('database down');
  });
});

describe('pnpm portfolio <stepId>', () => {
  it('non-interactive step without a required flag exits 2 naming it', async () => {
    const root = fakeContext().ctx.root;
    const git = fakeGit({ origin: 'https://github.com/someone/site.git' });
    const result = await portfolio(['github', '--yes'], { root, git: git.git, script: [ME, OTHERS_REPO, { tool: 'gh', args: ['repo', 'view', `me/${root.split(/[\\/]/).at(-1)}`, ...OTHERS_REPO.args.slice(3)], stderr: 'GraphQL: Could not resolve to a Repository', code: 1 }] });
    expect(result.code).toBe(2);
    expect(result.output).toContain('--visibility');
    expect(git.changes()).toEqual([]);
    expect(readState(root).steps).toEqual({});
  });

  it('names --yes when only the confirmation is missing', async () => {
    const result = await portfolio(['accounts']);
    expect(result.code).toBe(2);
    expect(result.output).toContain('--yes');
  });

  it('never prompts, even on a terminal, and records a step that succeeded', async () => {
    // the fake prompts fail the test if one is opened
    const result = await portfolio(['accounts', '--yes'], { tty: true });
    expect(result.code).toBe(0);
    expect(result.created).toEqual([false]);
    expect(readState(result.fake!.ctx.root).steps).toEqual({ accounts: 'done' });
  });

  it('accepts the -- that npm and pnpm put before flags', async () => {
    expect((await portfolio(['--', 'accounts', '--yes'])).code).toBe(0);
  });

  it('passes the step its own flags', async () => {
    const seen: unknown[] = [];
    const step = quick('github', { options: { name: { type: 'string' } }, run: async (_ctx, flags) => void seen.push({ ...flags }) });
    expect((await portfolio(['github', '--name', 'site', '--yes'], { steps: [step] })).code).toBe(0);
    expect(seen).toEqual([{ name: 'site', yes: true }]);
  });

  it.each([
    [['accounts', '--yse'], 'the accounts step', 'yse'],
    [['accounts', 'extra'], 'the accounts step', 'extra'],
    [['nonsense'], 'unknown step', 'nonsense'],
    [['sk-ant-SENTINEL-as-a-step'], 'unknown step', 'SENTINEL'],
    [['github', '--visibility'], '--visibility', 'argument missing'],
    [['github', 'ghp_SENTINEL'], 'the github step', 'SENTINEL'],
    [['vercel', '--token=SENTINEL'], 'the vercel step', 'SENTINEL'],
    [['supabase', '--SENTINEL'], 'the supabase step', 'SENTINEL'],
  ])('%j exits 2 before anything runs, and repeats nothing it did not know', async (args, named, notRepeated) => {
    const result = await portfolio(args);
    expect(result.code).toBe(2);
    expect(result.output).toContain(named);
    expect(result.output).not.toContain(notRepeated);
    expect(result.created).toEqual([]);
  });

  it('exits 1 with the reason when a step fails', async () => {
    const step = quick('login', { run: async () => Promise.reject(new Error('gh broke')) });
    const result = await portfolio(['login'], { steps: [step] });
    expect(result.code).toBe(1);
    expect(result.output).toContain('gh broke');
    expect(result.output).not.toMatch(/^\s+at /m);
  });
});

describe('pnpm portfolio with no step', () => {
  it.each([[[]], [['--yes']]])('without a terminal says what to run and exits 2 (%j)', async (args) => {
    const result = await portfolio(args);
    expect(result.code).toBe(2);
    expect(result.output).toContain('npm run portfolio');
    expect(result.created).toEqual([]);
  });

  it('takes no flags in the wizard, so nothing there is ever pre-confirmed', async () => {
    const result = await portfolio(['--yes'], { tty: true });
    expect(result.code).toBe(2);
    expect(result.created).toEqual([]);
  });

  it('runs the wizard, says setup is complete, reminds about a plain push, then shows the menu', async () => {
    const result = await portfolio([], { tty: true, steps: [quick('tools')], answers: ['exit'] });
    expect(result.code).toBe(0);
    expect(result.created).toEqual([true]);
    expect(result.output).toContain('Setup is complete.');
    expect(result.output).toMatch(/plain git push shows no warning/);
    expect(result.fake!.asked.map((a) => a.kind)).toEqual(['select']);
  });

  it('the menu re-runs a done step, and comes back after one that did not finish', async () => {
    let runs = 0;
    const step = quick('accounts', { detect: async () => 'done', run: async () => void runs++ });
    const result = await portfolio([], { tty: true, steps: [step], answers: ['step', 'accounts', 'step', 'back', 'exit'] });
    expect(result.code).toBe(0);
    expect(runs).toBe(1);
  });

  it('cancel exits 130 and records nothing', async () => {
    const step = quick('accounts', { run: async () => Promise.reject(new CancelledError()) });
    const result = await portfolio([], { tty: true, steps: [step] });
    expect(result.code).toBe(130);
    expect(result.output).toContain('Cancelled');
    expect(readState(result.fake!.ctx.root).steps).toEqual({});
  });

  it('says how to carry on when a step does not finish', async () => {
    const root = fakeContext().ctx.root;
    writeState(root, { steps: { tools: 'done' } });
    const step = quick('accounts', { run: async () => Promise.reject(new Error('stopped here')) });
    const result = await portfolio([], { tty: true, root, steps: [step] });
    expect(result.code).toBe(1);
    expect(result.output).toContain('npm run portfolio');
  });
});

describe('help', () => {
  it.each([['--help'], ['-h']])('%s prints usage without touching anything', async (flag) => {
    const result = await portfolio([flag], { tty: true });
    expect(result.code).toBe(0);
    expect(result.created).toEqual([]);
    for (const command of [...STEPS, ...ACTIONS]) expect(result.output).toContain(command.id);
    // a forker has no pnpm on PATH after setup
    expect(result.output).not.toContain('pnpm ');
  });
});

describe('a one-command form that stops for want of an answer', () => {
  const needsFlag: Action = { id: 'domain', title: 'Site address', run: async () => { throw new MissingFlagError('--yes', 'needed to confirm'); } };

  it('at a terminal says that this form never asks, and where setup does', async () => {
    const result = await portfolio(['domain'], { actions: [needsFlag], tty: true });
    expect(result.output).toMatch(/This form never asks.*npm run portfolio.*menu/s);
  });

  it('in a script, or with --yes, adds nothing', async () => {
    for (const [args, tty] of [[['domain'], false], [['domain', '--yes'], true]] as const) {
      const result = await portfolio([...args], { actions: [needsFlag], tty });
      expect(result.output).not.toContain('This form never asks');
    }
  });
});
