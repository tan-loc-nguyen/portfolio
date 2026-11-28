import { CliError, ToolMissingError, type Runner } from '@portfolio/platform-tools/run';
import { readState, writeState, type State } from '@portfolio/platform-tools/state';
import { createVercel } from '@portfolio/platform-tools/vercel';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError, UsageError } from '../step';
import { fakeContext, fakeGit, removeTempRoots, type FakeOptions } from '../testkit';
import { vercelStep } from './vercel';

afterEach(removeTempRoots);

const HOOK_SECRET = 'SECRETHOOKTOKEN';
const REPO = 'me/site';

type Hook = { id: string; name: string; ref: string; url: string };
type Link = { type: string; org?: string; repo?: string; productionBranch?: string; deployHooks: Hook[] };
type Project = { id: string; name: string; accountId: string; link?: Link; domains: Array<{ name: string; verified?: boolean; redirect?: string | null; gitBranch?: string | null }> };

const hook = (name: string, ref: string, n = 1): Hook => ({ id: `hook${n}`, name, ref, url: `https://api.vercel.com/v1/integrations/deploy/prj/${HOOK_SECRET}${n}` });
const linked = (repo: string, hooks: Hook[] = [], productionBranch = 'main'): Link => {
  const [org = '', name = ''] = repo.split('/');
  return { type: 'github', org, repo: name, productionBranch, deployHooks: hooks };
};
const project = (name: string, over: Partial<Project> = {}): Project => ({ id: `prj_${name}`, name, accountId: 'team_9', domains: [{ name: `${name}.vercel.app`, verified: true }], ...over });
/** Connected to the user's repo, with the hook: nothing left to change. */
const ready = (name: string, over: Partial<Project> = {}) => project(name, { link: linked(REPO, [hook('corpus-release', 'main')]), ...over });

/** All but `refused` take effect first. `offline`: the next lookup fails too. */
type Failure = 'lost' | 'refused' | 'offline';
type AccountOptions = {
  projects?: Project[];
  /** Projects beyond the 100 a list returns. */
  unlisted?: Project[];
  createFails?: Failure;
  connectFails?: Exclude<Failure, 'offline'>;
  hookFails?: 'lost';
  /** A new project has no domain yet. */
  noDomain?: boolean;
  /** The team the CLI is switched to: a lookup by name finds only its projects. */
  team?: string;
};

/** A Vercel account that really changes. Like the real CLI, `git connect --yes` replaces another connected repo. */
function account(options: AccountOptions = {}) {
  const projects = [...(options.projects ?? [])];
  const unlisted = options.unlisted ?? [];
  const calls: Array<{ line: string; args: string[]; env: Record<string, string | undefined> | undefined }> = [];
  const failing = { create: options.createFails, connect: options.connectFails, hook: options.hookFails };
  const take = <K extends keyof typeof failing>(key: K) => {
    const value = failing[key];
    failing[key] = undefined;
    return value;
  };
  let offline = false;
  const reply = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '', code: 0 });
  const done = { stdout: '', stderr: '', code: 0 };
  const team = options.team ?? 'team_9';
  const find = (idOrName: string, scope = team) => [...projects, ...unlisted].find((p) => p.id === idOrName || (p.name === idOrName && p.accountId === scope));
  const run: Runner = async (tool, args, opts) => {
    if (tool !== 'vercel') throw new Error(`unexpected tool ${tool}`);
    const line = args.join(' ');
    calls.push({ line, args, env: opts?.env });
    if (line === 'whoami --json') return reply({ username: 'me', team: { id: team, slug: 'acme', name: 'Acme' } });
    if (args[0] === 'api') {
      if (offline) {
        offline = false;
        return { stdout: '', stderr: 'no network', code: 1 };
      }
      const url = new URL(args[1] ?? '', 'https://api.example');
      const [, , , idOrName, sub] = url.pathname.split('/');
      if (!idOrName) return reply({ projects });
      const found = find(idOrName, url.searchParams.get('teamId') ?? team);
      if (!found) return { stdout: '', stderr: 'Error: Project not found. (404)\n', code: 1 };
      if (sub === 'domains') return reply({ domains: found.domains });
      // domains come from their own path; JSON leaves an undefined value out
      return reply({ ...found, domains: undefined });
    }
    if (args[0] === 'project' && args[1] === 'create') {
      const name = args[2] ?? '';
      const failure = take('create');
      if (failure === 'refused' || find(name)) return { ...done, stderr: 'Project limit reached or name taken', code: 1 };
      projects.push(project(name, options.noDomain ? { domains: [] } : {}));
      offline = failure === 'offline';
      if (failure === 'lost' || failure === 'offline') return { ...done, stderr: 'socket hang up', code: 1 };
      return done;
    }
    const target = find(opts?.env?.['VERCEL_PROJECT_ID'] ?? '');
    if (!target) throw new Error(`no project for ${line}`);
    if (args[0] === 'git' && args[1] === 'connect') {
      const failure = take('connect');
      if (failure === 'refused') return { ...done, stderr: 'Failed to connect me/site. Make sure there are no typos and that you have access to the repository.', code: 1 };
      const slug = /^https:\/\/github\.com\/(.+)$/.exec(args[2] ?? '')?.[1];
      if (!slug) throw new Error(`git connect without a repo URL: ${line}`);
      target.link = linked(slug);
      return failure === 'lost' ? { ...done, stderr: 'socket hang up', code: 1 } : done;
    }
    if (args[0] === 'deploy-hooks' && args[1] === 'create') {
      if (!target.link) return { ...done, stderr: 'connect a repository first', code: 1 };
      const made = hook(args[2] ?? '', args[4] ?? '', target.link.deployHooks.length + 1);
      target.link.deployHooks.push(made);
      return take('hook') ? { ...done, stderr: `Created ${made.url} then lost the connection`, code: 1 } : { ...done, stdout: made.url };
    }
    throw new Error(`unexpected vercel ${line}`);
  };
  const matching = (prefix: string) => calls.filter((c) => c.line.startsWith(prefix));
  return {
    run,
    calls,
    projects,
    created: () => matching('project create').length,
    connected: () => matching('git connect'),
    hooked: () => matching('deploy-hooks create').length,
    changes: () => calls.map((c) => c.line).filter((line) => !line.startsWith('api ') && line !== 'whoami --json'),
  };
}

type Account = ReturnType<typeof account>;

/** A context where the GitHub step has recorded REPO. origin is someone else's on purpose: it must not matter. */
function on(fake: Account, options: FakeOptions & { state?: Partial<State> } = {}) {
  const { state = { github: { repo: REPO } }, ...rest } = options;
  const result = fakeContext({ git: fakeGit({ origin: 'https://github.com/someone/else.git' }).git, ...rest, run: fake.run });
  if (Object.keys(state).length > 0) writeState(result.ctx.root, state);
  return result;
}

const scripted = (fake: Account, options: Parameters<typeof on>[1] = {}) => on(fake, { interactive: false, ...options });
const stateText = (root: string) => readFileSync(join(root, '.portfolio/state.json'), 'utf8');
const CREATE = { create: true, name: 'portfolio', yes: true };
const saved = (name: string) => ({ projectId: `prj_${name}`, orgId: 'team_9', name });

describe('vercel step: picking', () => {
  it('picking an existing project writes state and creates nothing', async () => {
    const fake = account({ projects: [ready('mine'), project('other')] });
    const { ctx, asked } = on(fake, { answers: ['prj_mine'] });
    await vercelStep.run(ctx, {});
    expect(readState(ctx.root).vercel).toEqual(saved('mine'));
    expect(readState(ctx.root).siteUrl).toBe('https://mine.vercel.app');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual(['prj_mine', 'prj_other', '+other', '+create']);
    expect(fake.changes()).toEqual([]);
  });

  it('--project reaches a project the list of 100 does not hold, by name or id', async () => {
    for (const wanted of ['hidden', 'prj_hidden']) {
      const fake = account({ unlisted: [ready('hidden')] });
      const { ctx } = scripted(fake);
      await vercelStep.run(ctx, { project: wanted });
      expect(readState(ctx.root).vercel).toEqual(saved('hidden'));
      expect(fake.calls.map((c) => c.line)).toContain(`api /v9/projects/${wanted}?teamId=team_9 --raw`);
      expect(fake.changes()).toEqual([]);
    }
  });

  it('at a terminal a project outside the list can be named', async () => {
    const fake = account({ unlisted: [ready('hidden')] });
    const { ctx } = on(fake, { answers: ['+other', 'hidden'] });
    await vercelStep.run(ctx, {});
    expect(readState(ctx.root).vercel).toEqual(saved('hidden'));
  });

  it('a name that is not there changes nothing', async () => {
    const fake = account();
    const { ctx } = scripted(fake);
    await expect(vercelStep.run(ctx, { project: 'nope' })).rejects.toThrow(/no Vercel project with the name or id you gave.*Acme.*vercel switch/is);
    expect(readState(ctx.root).vercel).toBeUndefined();
  });

  it.each([
    [{ project: 'vck_SENTINELvalue' }, /no Vercel project/i],
    [{ project: '../SENTINEL' }, /--project is a project name or id/],
    [{ create: true, name: 'SENTINEL value', yes: true }, /--name cannot be used: lowercase/],
  ])('the invalid value in %j is not repeated', async (flags, message) => {
    const fake = account();
    const { ctx, output } = scripted(fake);
    const error = (await vercelStep.run(ctx, flags).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(message);
    expect(`${error.message}\n${output()}`).not.toContain('SENTINEL');
    expect(fake.changes()).toEqual([]);
  });

  it('a --name with the shape of a key is used, and masked in everything shown', async () => {
    const name = 'sk-ant-sentinel0123456789abcdef0123456789';
    const fake = account();
    const { ctx, output } = scripted(fake);
    const error = (await vercelStep.run(ctx, { create: true, name, yes: true }).catch((e: unknown) => e)) as Error | undefined;
    expect(fake.changes().join('\n')).toContain(name);
    expect(`${error?.message ?? ''}\n${output()}`).not.toContain('sentinel');
    expect(`${error?.message ?? ''}\n${output()}`).toContain('***');
  });

  it('without a terminal and with nothing saved, names the flags', async () => {
    const fake = account({ projects: [ready('mine')] });
    const error = await vercelStep.run(scripted(fake).ctx, { yes: true }).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(MissingFlagError);
    expect((error as Error).message).toMatch(/--project/);
    expect(fake.changes()).toEqual([]);
  });

  it.each([
    [{ project: 'a', create: true }],
    [{ name: 'a' }],
    [{ replace: true }],
    [{ ...CREATE, name: '-x' }],
    [{ ...CREATE, name: 'Has Space' }],
    [{ ...CREATE, name: 'a---b' }],
    [{ ...CREATE, name: '' }],
    [{ project: '../teams' }],
  ])('refuses the flags %j before any call', async (flags) => {
    const fake = account();
    await expect(vercelStep.run(scripted(fake).ctx, flags)).rejects.toThrow(UsageError);
    expect(fake.calls).toEqual([]);
  });

  it('needs --name to create without a terminal', async () => {
    const fake = account();
    await expect(vercelStep.run(scripted(fake).ctx, { create: true, yes: true })).rejects.toThrow(/--name/);
    expect(fake.calls).toEqual([]);
  });
});

// the CLI can be switched to another team that has its own project of the saved one's name
describe('vercel step: the saved project and a team switch', () => {
  const before: Partial<State> = { github: { repo: REPO }, vercel: saved('site'), siteUrl: 'https://site.vercel.app' };
  const twin = project('site', { id: 'prj_twin', accountId: 'team_2' });
  const asks = [
    ['--project <name>', { project: 'site', yes: true }],
    ['--create --name <name>', { create: true, name: 'site', yes: true }],
    ['--create --name <name> --replace', { create: true, name: 'site', replace: true, yes: true }],
  ] as const;

  it.each(asks)('%s stops when the current team has another project of that name', async (_what, flags) => {
    // the saved one still needs its connection and hook, so taking it would change it
    const fake = account({ projects: [project('site'), twin], team: 'team_2' });
    const { ctx } = scripted(fake, { state: before });
    const error = await vercelStep.run(ctx, { ...flags }).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(IncompleteError);
    for (const part of ['prj_twin', 'prj_site', 'team_9', '--project']) expect((error as Error).message).toContain(part);
    expect(fake.changes()).toEqual([]);
    expect(readState(ctx.root)).toMatchObject(before);
  });

  it.each(asks)('%s keeps the saved one when the current team has no other, and names it, its id and team', async (_what, flags) => {
    const fake = account({ projects: [ready('site')], team: 'team_2' });
    const { ctx, output } = scripted(fake, { state: before });
    await vercelStep.run(ctx, { ...flags });
    expect(output()).toMatch(/keeping.*site \(prj_site\).*team_9/is);
    expect(readState(ctx.root).vercel).toEqual(saved('site'));
    expect(fake.created()).toBe(0);
  });

  it('the saved id is taken as it is, whatever team the CLI is on', async () => {
    const fake = account({ projects: [ready('site'), twin], team: 'team_2' });
    const { ctx } = scripted(fake, { state: before });
    await vercelStep.run(ctx, { project: 'prj_site' });
    expect(readState(ctx.root).vercel).toEqual(saved('site'));
    expect(fake.calls.map((c) => c.line)).not.toContain('whoami --json');
  });

  it('the other one is picked by its id', async () => {
    const fake = account({ projects: [ready('site'), ready('site', { id: 'prj_twin', accountId: 'team_2' })], team: 'team_2' });
    const { ctx } = scripted(fake, { state: before });
    await vercelStep.run(ctx, { project: 'prj_twin' });
    expect(readState(ctx.root).vercel).toEqual({ projectId: 'prj_twin', orgId: 'team_2', name: 'site' });
  });
});

describe('vercel step: the GitHub repo', () => {
  it('is the one the GitHub step recorded, whatever origin says', async () => {
    const fake = account({ projects: [project('mine')] });
    const { ctx, asked } = on(fake, { answers: ['prj_mine', true] });
    await vercelStep.run(ctx, {});
    expect(fake.connected().map((c) => c.line)).toEqual([`git connect https://github.com/${REPO} --yes`]);
    expect(fake.connected()[0]?.env).toEqual({ VERCEL_ORG_ID: 'team_9', VERCEL_PROJECT_ID: 'prj_mine' });
    const confirm = asked.at(-1)!;
    for (const part of ['mine', REPO, 'corpus-release']) expect(confirm.message).toContain(part);
    expect(confirm.initial).toBe(false);
  });

  it('with none recorded, nothing is called', async () => {
    const fake = account();
    const { ctx } = scripted(fake, { state: {} });
    await expect(vercelStep.run(ctx, CREATE)).rejects.toThrow(/portfolio -- github/);
    expect(fake.calls).toEqual([]);
  });

  it('changes nothing after a No, and records nothing', async () => {
    const fake = account({ projects: [project('mine')] });
    const { ctx } = on(fake, { answers: ['prj_mine', false] });
    await expect(vercelStep.run(ctx, {})).rejects.toThrow(IncompleteError);
    expect(fake.changes()).toEqual([]);
    expect(readState(ctx.root).vercel).toBeUndefined();
  });

  it('without a terminal needs --yes before it connects', async () => {
    const fake = account({ projects: [project('mine')] });
    await expect(vercelStep.run(scripted(fake).ctx, { project: 'mine' })).rejects.toThrow(/--yes/);
    expect(fake.changes()).toEqual([]);
  });

  it('matches the connected repo whatever its capitals, and does not connect again', async () => {
    const fake = account({ projects: [project('mine', { link: linked('Me/Site') })] });
    await vercelStep.run(scripted(fake).ctx, { project: 'mine', yes: true });
    expect(fake.connected()).toEqual([]);
    expect(fake.hooked()).toBe(1);
  });

  it.each([
    ['another GitHub repo', linked('someone/else'), /someone\/else.*me\/site.*nothing was changed/is],
    ['another provider', { type: 'gitlab', deployHooks: [] }, /gitlab/],
    ['another production branch', linked(REPO, [], 'release'), /production branch.*release.*main/is],
    // with the hook in place nothing would be asked, so no later look would stop it
    ['another repo that has the hook', linked('someone/else', [hook('corpus-release', 'main')]), /someone\/else/],
    ['another production branch, with the hook', linked(REPO, [hook('corpus-release', 'main')], 'release'), /release/],
  ])('stops at a project connected to %s', async (_what, link, message) => {
    const fake = account({ projects: [project('mine', { link })] });
    const { ctx } = scripted(fake);
    await expect(vercelStep.run(ctx, { project: 'mine', yes: true })).rejects.toThrow(message);
    expect(fake.changes()).toEqual([]);
    expect(readState(ctx.root).vercel).toBeUndefined();
  });

  // `git connect --yes` replaces what it finds, so the look has to be the last thing before it
  it.each([
    ['another repo', linked('someone/else')],
    ['another production branch', linked(REPO, [], 'release')],
  ])('changes neither Vercel nor the state when %s turns up while the question waits', async (_what, link) => {
    const fake = account({ projects: [ready('old'), project('mine')] });
    const before: Partial<State> = { github: { repo: REPO }, vercel: saved('old'), siteUrl: 'https://old.vercel.app' };
    const { ctx } = on(fake, { state: before, answers: ['replace', 'prj_mine'] });
    ctx.ui.confirm = async () => {
      fake.projects[1]!.link = link;
      return true;
    };
    await expect(vercelStep.run(ctx, {})).rejects.toThrow(IncompleteError);
    expect(fake.changes()).toEqual([]);
    expect(readState(ctx.root)).toEqual({ ...before, steps: {} });
  });

  // `git connect --yes` replaces what it finds, so the look right before it stays needed after the earlier ones
  it('does not replace a repo that is connected just before the connect call', async () => {
    const fake = account({ projects: [project('mine')] });
    let root = '';
    const run: Runner = async (tool, args, opts) => {
      if (args[0] === 'api' && readState(root).vercel) fake.projects[0]!.link ??= linked('someone/else');
      return fake.run(tool, args, opts);
    };
    const { ctx } = scripted(fake);
    root = ctx.root;
    ctx.vercel = createVercel({ run });
    await expect(vercelStep.run(ctx, { project: 'mine', yes: true })).rejects.toThrow(/someone\/else/);
    expect(fake.connected()).toEqual([]);
    expect(fake.hooked()).toBe(0);
  });

  it('a lost reply to the connection is checked, not repeated', async () => {
    const fake = account({ projects: [project('mine')], connectFails: 'lost' });
    await vercelStep.run(scripted(fake).ctx, { project: 'mine', yes: true });
    expect(fake.connected()).toHaveLength(1);
    expect(fake.hooked()).toBe(1);
  });

  it('a refused connection keeps the project, says what to check, and a re-run creates nothing new', async () => {
    const fake = account({ connectFails: 'refused' });
    const { ctx } = scripted(fake);
    await expect(vercelStep.run(ctx, CREATE)).rejects.toThrow(/Failed to connect.*github\.com\/apps\/vercel/is);
    expect(readState(ctx.root).vercel?.name).toBe('portfolio');
    expect(await vercelStep.detect(ctx)).toBe('partial');
    await vercelStep.run(ctx, CREATE);
    expect(fake.created()).toBe(1);
    expect(fake.connected()).toHaveLength(2);
    expect(fake.hooked()).toBe(1);
  });
});

describe('vercel step: the deploy hook', () => {
  it('deploy hook is created once', async () => {
    const fake = account({ projects: [project('mine')] });
    const { ctx, output } = on(fake, { answers: ['prj_mine', true, 'keep'] });
    await vercelStep.run(ctx, {});
    await vercelStep.run(ctx, {});
    await vercelStep.run({ ...ctx, interactive: false }, {});
    expect(fake.hooked()).toBe(1);
    expect(fake.connected()).toHaveLength(1);
    expect(fake.projects[0]?.link?.deployHooks.map((h) => [h.name, h.ref])).toEqual([['corpus-release', 'main']]);
    expect(output()).not.toContain(HOOK_SECRET);
    expect(stateText(ctx.root)).not.toContain(HOOK_SECRET);
  });

  it('a hook on another branch is left alone, and one for main is added', async () => {
    const fake = account({ projects: [project('mine', { link: linked(REPO, [hook('corpus-release', 'dev')]) })] });
    await vercelStep.run(scripted(fake).ctx, { project: 'mine', yes: true });
    expect(fake.projects[0]?.link?.deployHooks.map((h) => h.ref)).toEqual(['dev', 'main']);
    expect(fake.hooked()).toBe(1);
  });

  it('a lost reply never leads to a second hook, and the error does not quote the URL', async () => {
    const fake = account({ projects: [project('mine')], hookFails: 'lost' });
    const { ctx, output } = scripted(fake);
    const error = await vercelStep.run(ctx, { project: 'mine', yes: true }).catch((e: unknown) => e as Error);
    expect((error as Error).message).toContain('deploy-hooks create failed');
    expect((error as Error).message + output()).not.toContain(HOOK_SECRET);
    await vercelStep.run(ctx, { project: 'mine', yes: true });
    expect(fake.hooked()).toBe(1);
  });
});

describe('vercel step: the site URL', () => {
  it('siteUrl comes from the production domain', async () => {
    const domains = [{ name: 'mine.vercel.app', verified: true }, { name: 'old.example.com', verified: true, redirect: 'www.example.com' }, { name: 'www.example.com', verified: true }];
    const fake = account({ projects: [ready('mine', { domains })] });
    const { ctx, output } = scripted(fake);
    await vercelStep.run(ctx, { project: 'mine' });
    expect(readState(ctx.root).siteUrl).toBe('https://www.example.com');
    expect(output()).toContain('https://www.example.com');
  });

  it.each([[[]], [[{ name: 'x.example.com', verified: false }]], [[{ name: 'bad.example.com/path', verified: true }]]])(
    'with no usable production domain it writes no URL and says what to do (%j)',
    async (domains) => {
      const fake = account({ projects: [ready('mine', { domains })] });
      const { ctx } = scripted(fake, { state: { github: { repo: REPO }, vercel: saved('mine'), siteUrl: 'https://stale.vercel.app' } });
      await expect(vercelStep.run(ctx, {})).rejects.toThrow(/no production domain.*Settings.*Domains/is);
      expect(readState(ctx.root).siteUrl).toBeUndefined();
      expect(readState(ctx.root).vercel).toEqual(saved('mine'));
    },
  );

  it('switching projects drops the old site URL even when the new one cannot be set up', async () => {
    const fake = account({ projects: [project('next')], connectFails: 'refused' });
    const { ctx } = scripted(fake, { state: { github: { repo: REPO }, vercel: saved('mine'), siteUrl: 'https://mine.vercel.app' } });
    await expect(vercelStep.run(ctx, { project: 'next', yes: true })).rejects.toThrow();
    expect(readState(ctx.root).siteUrl).toBeUndefined();
  });

  it('switching projects says that what was set up for the old one has to be set again', async () => {
    const fake = account({ projects: [ready('next')] });
    const { ctx, output } = scripted(fake, { state: { github: { repo: REPO }, vercel: saved('mine'), siteUrl: 'https://mine.vercel.app' } });
    await vercelStep.run(ctx, { project: 'next' });
    expect(output()).toMatch(/now uses.*next instead of mine \(prj_mine\).*secrets/is);
  });

  it('a first pick, and keeping the same project, warn about nothing', async () => {
    const fake = account({ projects: [ready('mine')] });
    const { ctx, output } = scripted(fake);
    await vercelStep.run(ctx, { project: 'mine' });
    await vercelStep.run(ctx, {});
    expect(output()).not.toMatch(/instead of|changed from/);
  });

  it('says so when the site URL changes', async () => {
    const fake = account({ projects: [ready('mine')] });
    const { ctx, output } = scripted(fake, { state: { github: { repo: REPO }, vercel: saved('mine'), siteUrl: 'https://old.example.com' } });
    await vercelStep.run(ctx, {});
    expect(output()).toMatch(/changed from https:\/\/old\.example\.com.*secrets/is);
  });

  // Settings, Domain can go back to vercel.app while the custom domain stays attached: this step must not undo it
  it.each(['https://mine.vercel.app', 'https://www.example.com'])('keeps %s while the project still serves it', async (chosen) => {
    const domains = [{ name: 'mine.vercel.app', verified: true }, { name: 'www.example.com', verified: true }];
    const fake = account({ projects: [ready('mine', { domains })] });
    const { ctx, output } = scripted(fake, { state: { github: { repo: REPO }, vercel: saved('mine'), siteUrl: chosen } });
    expect(await vercelStep.detect(ctx)).toBe('done');
    await vercelStep.run(ctx, {});
    expect(readState(ctx.root).siteUrl).toBe(chosen);
    expect(output()).not.toMatch(/changed from/);
  });
});

describe('vercel step: creating', () => {
  it('creates after a confirmation that names the scope, name, repo and that it is real; the default is No', async () => {
    const fake = account();
    const { ctx, asked } = on(fake, { answers: ['+create', 'portfolio', true] });
    await vercelStep.run(ctx, {});
    const confirm = asked.at(-1)!;
    for (const part of ['real Vercel project "portfolio"', 'the team Acme (acme)', REPO, 'corpus-release', 'plan']) expect(confirm.message).toContain(part);
    expect(confirm.initial).toBe(false);
    // one confirmation covers the project, its connection and its hook
    expect(asked.filter((a) => a.kind === 'confirm')).toHaveLength(1);
    expect(fake.changes()).toEqual(['project create portfolio', `git connect https://github.com/${REPO} --yes`, 'deploy-hooks create corpus-release --git-branch main --project prj_portfolio']);
    expect(readState(ctx.root).vercel).toEqual(saved('portfolio'));
    expect(readState(ctx.root).siteUrl).toBe('https://portfolio.vercel.app');
    expect(readState(ctx.root).creating?.vercel).toBeUndefined();
  });

  it('creates nothing after a No, or without --yes', async () => {
    const fake = account();
    await expect(vercelStep.run(on(fake, { answers: ['+create', 'portfolio', false] }).ctx, {})).rejects.toThrow(IncompleteError);
    await expect(vercelStep.run(scripted(fake).ctx, { ...CREATE, yes: false })).rejects.toThrow(/--yes/);
    expect(fake.changes()).toEqual([]);
  });

  it('re-run after create does not create a second project', async () => {
    const fake = account();
    const { ctx } = on(fake, { answers: ['+create', 'portfolio', true, 'keep'] });
    await vercelStep.run(ctx, {});
    expect(await vercelStep.detect(ctx)).toBe('done');
    await vercelStep.run(ctx, {});
    await vercelStep.run({ ...ctx, interactive: false }, CREATE);
    await vercelStep.run({ ...ctx, interactive: false }, {});
    expect(fake.created()).toBe(1);
    expect(fake.connected()).toHaveLength(1);
    expect(fake.hooked()).toBe(1);
  });

  // the yes was for a new project, so it must not carry over to one that turned up meanwhile
  it('looks again after the confirmation, and does not change a project that turned up under that yes', async () => {
    const fake = account();
    const { ctx } = on(fake, { answers: ['+create', 'portfolio'] });
    ctx.ui.confirm = async (message) => {
      if (/Use that one/.test(message)) return false;
      // another terminal creates it while this one waits
      fake.projects.push(project('portfolio'));
      return true;
    };
    await expect(vercelStep.run(ctx, {})).rejects.toThrow(/already exists.*nothing was created/is);
    expect(fake.changes()).toEqual([]);
    expect(readState(ctx.root).vercel).toBeUndefined();
  });

  it('saves the new project before anything else can fail', async () => {
    const fake = account();
    let reads = 0;
    const run: Runner = async (tool, args, opts) => {
      // the read right after the one that returns the new project
      if (fake.created() === 1 && args[0] === 'api' && ++reads === 2) return { stdout: '', stderr: 'no network', code: 1 };
      return fake.run(tool, args, opts);
    };
    const { ctx } = scripted(fake);
    ctx.vercel = createVercel({ run });
    await expect(vercelStep.run(ctx, CREATE)).rejects.toThrow('no network');
    expect(readState(ctx.root).vercel).toEqual(saved('portfolio'));
    await vercelStep.run(ctx, CREATE);
    expect(fake.created()).toBe(1);
  });

  it('a lost reply after the project was made adopts it', async () => {
    const fake = account({ createFails: 'lost' });
    const { ctx } = scripted(fake);
    await vercelStep.run(ctx, CREATE);
    expect(fake.created()).toBe(1);
    expect(readState(ctx.root).vercel).toEqual(saved('portfolio'));
  });

  it('a refused creation records no project', async () => {
    const fake = account({ createFails: 'refused' });
    const { ctx } = scripted(fake);
    await expect(vercelStep.run(ctx, CREATE)).rejects.toThrow(/Project limit/);
    expect(readState(ctx.root).vercel).toBeUndefined();
    expect(fake.connected()).toEqual([]);
  });

  it.each([
    ['offline', /could not check whether a project called "portfolio" was created/i],
    ['refused', /no project called "portfolio" shows up/i],
  ] as const)('after a %s failure, says whether the look-up failed or found none', async (createFails, message) => {
    const fake = account({ createFails });
    const { ctx } = scripted(fake);
    const error = (await vercelStep.run(ctx, CREATE).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(message);
    if (createFails === 'offline') expect(error.message).not.toMatch(/shows up/);
  });

  describe('after a run that stopped between creating and recording', () => {
    async function interrupted() {
      const fake = account({ createFails: 'offline' });
      const first = scripted(fake);
      await expect(vercelStep.run(first.ctx, CREATE)).rejects.toThrow(/socket hang up.*does not create a second one/s);
      expect(readState(first.ctx.root).vercel).toBeUndefined();
      expect(readState(first.ctx.root).creating?.vercel).toEqual({ orgId: 'team_9', name: 'portfolio' });
      return { fake, root: first.ctx.root };
    }

    it('offers the project it started, even before the list', async () => {
      const { fake, root } = await interrupted();
      const { ctx, asked } = on(fake, { root, state: {}, answers: [true, true] });
      await vercelStep.run(ctx, {});
      expect(asked[0]?.message).toMatch(/earlier run.*"portfolio".*with this name exists now.*prj_portfolio/s);
      // nothing proves that run made it: a refused creation leaves the same record
      expect(asked[0]?.initial).toBe(false);
      expect(readState(root).vercel).toEqual(saved('portfolio'));
      expect(readState(root).creating?.vercel).toBeUndefined();
      expect(fake.created()).toBe(1);
    });

    it.each([CREATE, { ...CREATE, name: 'another' }, { ...CREATE, name: 'another', replace: true }, {}])(
      'without a terminal it stops and names --project (%j)',
      async (flags) => {
        const { fake, root } = await interrupted();
        const error = await vercelStep.run(scripted(fake, { root, state: {} }).ctx, flags).catch((e: unknown) => e as Error);
        expect((error as Error).message).toContain('--project prj_portfolio');
        // it may be serving a site, so deleting it is never the advice, and a yes is not handed over in advance
        expect((error as Error).message).not.toMatch(/delete|--yes/i);
        expect(fake.created()).toBe(1);
      },
    );
  });

  it('a project of that name is offered instead, beyond the list too, and it is not changed without a yes', async () => {
    const fake = account({ unlisted: [project('portfolio')] });
    const { ctx, asked } = on(fake, { answers: ['+create', 'portfolio', true, false] });
    await expect(vercelStep.run(ctx, {})).rejects.toThrow(IncompleteError);
    expect(asked.map((a) => a.initial)).toEqual([undefined, undefined, false, false]);
    expect(fake.changes()).toEqual([]);
  });

  it('without a terminal a same-named project stops the creation and names --project', async () => {
    const fake = account({ projects: [project('portfolio')] });
    await expect(vercelStep.run(scripted(fake).ctx, CREATE)).rejects.toThrow(/--project prj_portfolio/);
    expect(fake.changes()).toEqual([]);
  });

  it.each([saved('mine'), saved('gone')])('--create beside the saved project $name needs --replace', async (before) => {
    const fake = account({ projects: [ready('mine')] });
    const { ctx } = scripted(fake, { state: { github: { repo: REPO }, vercel: before } });
    await expect(vercelStep.run(ctx, CREATE)).rejects.toThrow(/already uses.*--replace/s);
    expect(fake.created()).toBe(0);
    await vercelStep.run(ctx, { ...CREATE, replace: true });
    expect(fake.created()).toBe(1);
  });
});

describe('vercel step: detect', () => {
  const done: Partial<State> = { github: { repo: REPO }, vercel: saved('mine'), siteUrl: 'https://mine.vercel.app' };
  const check = async (projects: Project[], state: Partial<State> = done) => {
    const fake = account({ projects });
    const result = scripted(fake, { state });
    const status = await vercelStep.detect(result.ctx);
    expect(fake.changes()).toEqual([]);
    expect(result.output()).not.toContain(HOOK_SECRET);
    return { status, output: result.output() };
  };

  it('is todo with nothing saved', async () => {
    expect((await check([], { github: { repo: REPO } })).status).toBe('todo');
  });

  it('is done when the project, repo, hook and site URL are all really there', async () => {
    expect((await check([ready('mine')])).status).toBe('done');
  });

  it('does not trust a saved project the account cannot see, and says so', async () => {
    const result = await check([]);
    expect(result.status).toBe('partial');
    expect(result.output).toMatch(/cannot see.*mine \(prj_mine\)/s);
  });

  it.each([
    ['no connected repo', [project('mine')], done],
    ['another repo', [project('mine', { link: linked('someone/else', [hook('corpus-release', 'main')]) })], done],
    ['no hook for main', [project('mine', { link: linked(REPO, [hook('corpus-release', 'dev')]) })], done],
    ['another production branch', [project('mine', { link: linked(REPO, [hook('corpus-release', 'main')], 'dev') })], done],
    ['no production domain', [ready('mine', { domains: [] })], done],
    ['another domain than saved', [ready('mine', { domains: [{ name: 'new.example.com', verified: true }] })], done],
    ['no recorded repo', [ready('mine')], { ...done, github: undefined as never }],
  ])('is partial with %s', async (_what, projects, state) => {
    expect((await check(projects, state)).status).toBe('partial');
  });
});

describe('vercel step: without the Vercel CLI', () => {
  const missing: Runner = async () => {
    throw new ToolMissingError('vercel is not installed in /x');
  };

  it('says so cleanly, and detect does not crash', async () => {
    const { ctx, output } = fakeContext({ run: missing, interactive: false });
    writeState(ctx.root, { github: { repo: REPO } });
    expect(await vercelStep.detect(ctx)).toBe('todo');
    writeState(ctx.root, { vercel: saved('mine') });
    expect(await vercelStep.detect(ctx)).toBe('partial');
    expect(output()).toMatch(/Vercel CLI is not installed/);
    const error = await vercelStep.run(ctx, {}).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(IncompleteError);
    expect((error as Error).message).toMatch(/Vercel CLI is not installed.*npm run setup/s);
  });

  it('other failures are not hidden behind it', async () => {
    const broken: Runner = async () => {
      throw new CliError('network down');
    };
    const { ctx } = fakeContext({ run: broken, interactive: false });
    writeState(ctx.root, { github: { repo: REPO }, vercel: saved('mine') });
    await expect(vercelStep.detect(ctx)).rejects.toThrow('network down');
    await expect(vercelStep.run(ctx, {})).rejects.toThrow('network down');
  });
});
