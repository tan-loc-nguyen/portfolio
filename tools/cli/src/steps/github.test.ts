import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeRunner, type FakeCall } from '@portfolio/platform-tools/fakes';
import { runProcess, workspaceRoot, type Runner } from '@portfolio/platform-tools/run';
import { readState, writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IncompleteError, MissingFlagError, UsageError, type Context, type Flags } from '../step';
import { failed, fakeContext, fakeGit, HEAD_COMMIT, ok, removeTempRoots, tempRoot, type FakeOptions } from '../testkit';
import { githubStep, warnIfPersonalDataNotIgnored } from './github';

afterEach(() => {
  vi.unstubAllEnvs();
  removeTempRoots();
});

const THEIRS = 'https://github.com/someone/site.git';
const MINE = 'https://github.com/me/site.git';
const ME: FakeCall = { tool: 'gh', args: ['api', 'user', '--jq', '.login'], stdout: 'me\n' };
const viewArgs = (slug: string) => ['repo', 'view', slug, '--json', 'nameWithOwner,owner,visibility,url,isEmpty,viewerCanAdminister'];
function view(slug: string, over: { isEmpty?: boolean; viewerCanAdminister?: boolean; visibility?: string } = {}): FakeCall {
  const owner = slug.split('/')[0] ?? '';
  const repo = { nameWithOwner: slug, owner: { login: owner }, visibility: 'PRIVATE', url: `https://github.com/${slug}`, isEmpty: false, viewerCanAdminister: owner === 'me', ...over };
  return { tool: 'gh', args: viewArgs(slug), stdout: JSON.stringify(repo) };
}
const absent = (slug: string): FakeCall => ({ tool: 'gh', args: viewArgs(slug), stderr: `GraphQL: Could not resolve to a Repository with the name '${slug}'. (repository)`, code: 1 });
const create = (visibility = 'private'): FakeCall => ({ tool: 'gh', args: ['repo', 'create', 'site', `--${visibility}`, '--source', '.', '--remote', 'origin'] });
/** The look at the new repo, before anything is pushed to it. */
const made = (visibility = 'PRIVATE') => view('me/site', { isEmpty: true, visibility });
const PUSH = `push origin ${HEAD_COMMIT}:refs/heads/main`;
const PUSHED = [PUSH, 'branch --set-upstream-to=origin/main main'];
const ENV_SPECS = ':(icase,glob)**/.env* :(icase,glob)**/.env*/** :(exclude,icase,glob)**/.env.example';
const logOf = (specs: string) => `--no-replace-objects log -1 --format=%h --full-history ${HEAD_COMMIT} -- ${specs}`;
const HISTORY = logOf(':(icase)data/personal');
const TRACKED = 'ls-files -- :(icase)data/personal';
const ENV_HISTORY = logOf(ENV_SPECS);
const ENV_TRACKED = `ls-files -- ${ENV_SPECS}`;
const BRANCH = 'symbolic-ref -q --short HEAD';
const COMMIT = 'rev-parse --verify HEAD';

/** A clone in a folder called `site`. `created` is what a successful (or half successful) `gh repo create` does to the remotes. */
function clone(remotes: Record<string, string>, script: FakeCall[], options: FakeOptions & { created?: boolean; replies?: Parameters<typeof fakeGit>[1] } = {}) {
  const { created = true, replies, ...rest } = options;
  const root = join(tempRoot(), 'site');
  mkdirSync(root);
  const git = fakeGit(remotes, replies);
  const gh = fakeRunner(script);
  const run: Runner = async (tool, args, opts) => {
    const result = await gh(tool, args, opts);
    if (args[0] === 'repo' && args[1] === 'create' && created) git.remotes['origin'] = MINE;
    return result;
  };
  return { ...fakeContext({ root, git: git.git, run, ...rest }), git, gh, root };
}

describe('github step: creating the repo', () => {
  it('a --name with the shape of a key is used, and masked in everything shown', async () => {
    const name = 'ghp_SENTINEL0123456789abcdef0123456789';
    const t = clone({}, [ME, absent(`me/${name}`), { ...create('public'), args: ['repo', 'create', name, '--public', '--source', '.', '--remote', 'origin'], stderr: `name ${name} is taken`, code: 1 }, absent(`me/${name}`)], { interactive: false, created: false });
    const error = (await githubStep.run(t.ctx, { name, visibility: 'public', yes: true }).catch((e: unknown) => e)) as Error;
    expect(t.gh.calls.some((call) => call.args[1] === 'create' && call.args[2] === name)).toBe(true);
    expect(`${error.message}\n${t.output()}`).toContain('***');
    expect(`${error.message}\n${t.output()}`).not.toMatch(/SENTINEL|exposed/);
  });

  it('github step offers a repo when origin is someone else’s', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site'), create(), made(), made()], { answers: ['', 'private', true] });
    await githubStep.run(t.ctx, {});
    t.gh.done();
    expect(t.asked.map((a) => a.kind)).toEqual(['text', 'select', 'confirm']);
    expect(t.asked[1]?.values).toEqual(['private', 'public']);
    // the confirmation says what happens to the old remote
    expect(t.asked[2]?.message).toMatch(/upstream/);
    expect(t.output()).toContain('someone/site');
    expect(t.git.changes()).toEqual(['remote rename origin upstream', ...PUSHED]);
    expect(t.git.remotes).toEqual({ origin: MINE, upstream: THEIRS });
    expect(readState(t.root).github).toEqual({ repo: 'me/site' });
  });

  it('offers a repo when there is no origin, with nothing to rename', async () => {
    const t = clone({}, [ME, absent('me/site'), create('public'), made('PUBLIC'), made('PUBLIC')], { interactive: false });
    await githubStep.run(t.ctx, { visibility: 'public', yes: true });
    t.gh.done();
    expect(t.git.changes()).toEqual(PUSHED);
    expect(readState(t.root).github).toEqual({ repo: 'me/site' });
  });

  it('changes nothing when the user says no', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site')], { answers: ['', 'private', false] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    t.gh.done();
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('non-interactive needs --yes before it renames or creates', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site')], { interactive: false });
    await expect(githubStep.run(t.ctx, { visibility: 'private' })).rejects.toThrow(MissingFlagError);
    expect(t.git.changes()).toEqual([]);
  });

  it.each([{ visibility: 'internal' }, { name: 'org/site' }, { name: '-x' }])('refuses %j before changing anything', async (flags) => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site')], { interactive: false });
    await expect(githubStep.run(t.ctx, { yes: true, ...flags })).rejects.toThrow(UsageError);
    expect(t.git.changes()).toEqual([]);
  });

  it.each([
    [{ name: 'ghp_SENTINEL/value' }, /--name is a repo name/],
    [{ name: 'ghp_SENTINEL.git' }, /--name ends in \.git/],
    [{ visibility: 'ghp_SENTINEL' }, /--visibility is private or public/],
  ])('the invalid value in %j is not repeated', async (flags, message) => {
    const t = clone({ origin: THEIRS }, [], { interactive: false });
    const error = (await githubStep.run(t.ctx, { yes: true, ...flags }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toMatch(message);
    expect(`${error.message}\n${t.output()}`).not.toContain('SENTINEL');
  });

  it.each(['site.git', 'Site.GIT', '.git'])('refuses --name %s before changing anything', async (name) => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site')], { interactive: false });
    const result = githubStep.run(t.ctx, { name, visibility: 'private', yes: true });
    await expect(result).rejects.toThrow(UsageError);
    await expect(result).rejects.toThrow(/GitHub drops a trailing \.git/);
    expect(t.git.changes()).toEqual([]);
  });

  it('refuses a name ending in .git typed at the prompt', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site')], { answers: ['site.git'] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(/GitHub drops a trailing \.git/);
    t.gh.done();
    expect(t.git.changes()).toEqual([]);
  });

  it('leaves .git off the default taken from the folder name', async () => {
    const root = join(tempRoot(), 'site.git');
    mkdirSync(root);
    const { ctx } = fakeContext({ root, interactive: false, run: fakeRunner([ME, absent('me/site')]) });
    await expect(githubStep.run(ctx, { visibility: 'private' })).rejects.toThrow(/--yes/);
  });

  it('leaves every trailing .git off the default taken from the folder name', async () => {
    const root = join(tempRoot(), 'site.git.git');
    mkdirSync(root);
    const { ctx } = fakeContext({ root, interactive: false, run: fakeRunner([ME, absent('me/site')]) });
    await expect(githubStep.run(ctx, { visibility: 'private' })).rejects.toThrow(/--yes/);
  });

  it('turns a folder name GitHub would not take into one it does', async () => {
    const root = join(tempRoot(), 'my site (copy)');
    mkdirSync(root);
    const { ctx } = fakeContext({ root, interactive: false, run: fakeRunner([ME, absent('me/my-site-copy')]) });
    await expect(githubStep.run(ctx, { visibility: 'private' })).rejects.toThrow(/--yes/);
  });

  it('stops when a remote called upstream already exists', async () => {
    const t = clone({ origin: THEIRS, upstream: 'https://github.com/else/site.git' }, [ME, view('someone/site')], { interactive: false });
    await expect(githubStep.run(t.ctx, { visibility: 'private', yes: true })).rejects.toThrow(/upstream.*git remote -v/s);
    expect(t.git.changes()).toEqual([]);
  });

  it('stops when the name is taken by a repo that has commits', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), view('me/site')], { interactive: false });
    await expect(githubStep.run(t.ctx, { visibility: 'private', yes: true })).rejects.toThrow(/me\/site already exists.*--name/s);
    t.gh.done();
    expect(t.git.changes()).toEqual([]);
  });

  it('puts origin back when gh fails before it adds the new one', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site'), { ...create(), code: 1, stderr: 'error connecting to api.github.com' }], { interactive: false, created: false });
    await expect(githubStep.run(t.ctx, { visibility: 'private', yes: true })).rejects.toThrow(/error connecting.*npm run portfolio -- github/s);
    expect(t.git.remotes).toEqual({ origin: THEIRS });
    expect(readState(t.root).github).toBeUndefined();
  });

  it('keeps the new origin when only the push failed, and a re-run pushes without creating again', async () => {
    const first = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site'), create(), made(), made()], { interactive: false, replies: { [PUSH]: failed('push failed') } });
    await expect(githubStep.run(first.ctx, { visibility: 'private', yes: true })).rejects.toThrow(/push failed.*npm run portfolio -- github/s);
    expect(first.git.remotes).toEqual({ origin: MINE, upstream: THEIRS });
    expect(readState(first.root).github).toBeUndefined();

    const again = clone(first.git.remotes, [ME, made(), made()], { interactive: false });
    await githubStep.run(again.ctx, { visibility: 'private', yes: true });
    again.gh.done();
    expect(again.git.changes()).toEqual(PUSHED);
    expect(readState(again.root).github).toEqual({ repo: 'me/site' });
  });

  it('keeps the first error and its advice when putting origin back fails too', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site'), { ...create(), code: 1, stderr: 'error connecting to api.github.com' }], {
      interactive: false,
      created: false,
      replies: { 'remote rename upstream origin': failed('error: could not lock config file') },
    });
    const error = await githubStep.run(t.ctx, { visibility: 'private', yes: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IncompleteError);
    for (const part of [/error connecting/, /npm run portfolio -- github --name site/, /could not lock config file/, /git remote rename upstream origin/]) expect(String(error)).toMatch(part);
  });

  it('reuses an empty repo of that name instead of creating a second one', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), view('me/site', { isEmpty: true }), view('me/site', { isEmpty: true }), view('me/site', { isEmpty: true })], { interactive: false });
    await githubStep.run(t.ctx, { yes: true });
    t.gh.done();
    expect(t.git.changes()).toEqual(['remote rename origin upstream', `remote add origin ${MINE}`, ...PUSHED]);
  });

  it('shows the push on the terminal when someone is there', async () => {
    const t = clone({ origin: MINE }, [ME, view('me/site', { isEmpty: true }), view('me/site', { isEmpty: true })], { answers: [true] });
    await githubStep.run(t.ctx, {});
    expect(t.git.calls.find((c) => c.line.startsWith('push'))?.opts).toEqual({ interactive: true });
  });

  it('is not recorded when that push fails, and shows no credentials', async () => {
    const t = clone({ origin: MINE }, [ME, view('me/site', { isEmpty: true }), view('me/site', { isEmpty: true })], { interactive: false, replies: { [PUSH]: failed("fatal: unable to access 'https://x:ghp_SECRET@github.com/me/site.git/'") } });
    const error = await githubStep.run(t.ctx, { yes: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(String(error)).toContain('unable to access');
    expect(String(error)).not.toContain('ghp_SECRET');
    expect(readState(t.root).github).toBeUndefined();
  });

  it('never prints credentials kept in the origin URL', async () => {
    const t = clone({ origin: 'https://x:ghp_SECRET@gitlab.com/a/b.git' }, [ME, absent('me/site')], { answers: ['', 'private', false] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    const shown = [t.output(), ...t.asked.map((a) => a.message)].join('\n');
    expect(shown).toContain('gitlab.com/a/b');
    expect(shown).not.toContain('ghp_SECRET');
  });
});

// on GitHub Free a private repo has no environments, and every deploy secret lives in one
describe('github step: what a private repo costs', () => {
  const NOTE = 'deploys need GitHub Pro or Team on a private repo';

  it('labels the Private choice', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site')], { answers: ['', 'private', false] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    const select = t.asked.find((a) => a.kind === 'select');
    expect(select?.labels).toEqual([`Private (${NOTE})`, 'Public']);
    expect(t.asked.at(-1)?.message.toLowerCase()).toContain(NOTE.toLowerCase());
  });

  it('says it when --visibility is missing without a terminal', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site')], { interactive: false });
    await expect(githubStep.run(t.ctx, { yes: true })).rejects.toThrow(new RegExp(`--visibility.*${NOTE}`, 's'));
  });

  it('says it in the plan that --yes accepts, and not for a public repo', async () => {
    const asPrivate = clone({}, [ME, absent('me/site'), create(), made(), made()], { interactive: false });
    await githubStep.run(asPrivate.ctx, { visibility: 'private', yes: true });
    expect(asPrivate.output().toLowerCase()).toContain(NOTE.toLowerCase());
    const asPublic = clone({}, [ME, absent('me/site'), create('public'), made('PUBLIC'), made('PUBLIC')], { interactive: false });
    await githubStep.run(asPublic.ctx, { visibility: 'public', yes: true });
    expect(asPublic.output().toLowerCase()).not.toContain('github pro');
  });

  it('says it when a private repo is kept', async () => {
    const t = clone({ origin: MINE }, [ME, view('me/site')], { interactive: false });
    await githubStep.run(t.ctx, {});
    expect(t.output().toLowerCase()).toContain(NOTE.toLowerCase());
  });
});

describe('github step: a repo that is already yours', () => {
  it('keeps it and records it, changing nothing', async () => {
    const t = clone({ origin: MINE }, [ME, view('me/site')]);
    await githubStep.run(t.ctx, {});
    t.gh.done();
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toEqual({ repo: 'me/site' });
  });

  it('compares the owner without minding case', async () => {
    const t = clone({ origin: MINE }, [{ ...ME, stdout: 'Me\n' }, view('me/site')]);
    await githubStep.run(t.ctx, {});
    expect(readState(t.root).github).toEqual({ repo: 'me/site' });
  });

  const ORG = 'https://github.com/acme/site.git';
  const orgView = view('acme/site', { viewerCanAdminister: true });

  it('asks about an organisation repo you can administer', async () => {
    const t = clone({ origin: ORG }, [ME, orgView], { answers: ['keep'] });
    await githubStep.run(t.ctx, {});
    expect(t.asked[0]).toMatchObject({ kind: 'select', values: ['keep', 'create'] });
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toEqual({ repo: 'acme/site' });
  });

  it('does not decide that for a non-interactive run, even with --yes', async () => {
    const t = clone({ origin: ORG }, [ME, orgView], { interactive: false });
    await expect(githubStep.run(t.ctx, { yes: true })).rejects.toThrow(/--keep-origin/);
    expect(t.git.changes()).toEqual([]);
  });

  it('--keep-origin uses it, and a later run remembers', async () => {
    const t = clone({ origin: ORG }, [ME, orgView, ME, orgView], { interactive: false });
    await githubStep.run(t.ctx, { 'keep-origin': true });
    await githubStep.run(t.ctx, {});
    t.gh.done();
    expect(readState(t.root).github).toEqual({ repo: 'acme/site' });
  });

  it('refuses --keep-origin for a repo you cannot administer', async () => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site')], { interactive: false });
    await expect(githubStep.run(t.ctx, { 'keep-origin': true })).rejects.toThrow(UsageError);
    expect(readState(t.root).github).toBeUndefined();
  });
});

describe('github step: detect', () => {
  const detect = async (origin: string | null, script: FakeCall[], recorded?: string) => {
    const t = clone(origin ? { origin } : {}, script);
    if (recorded) writeState(t.root, { github: { repo: recorded } });
    return githubStep.detect(t.ctx);
  };

  it('is done for your own pushed repo that state knows about', async () => {
    expect(await detect(MINE, [ME, view('me/site')], 'me/site')).toBe('done');
  });

  it('is partial until state knows the repo, since later steps read it', async () => {
    expect(await detect(MINE, [ME, view('me/site')])).toBe('partial');
  });

  it('is partial while nothing was pushed', async () => {
    expect(await detect(MINE, [ME, view('me/site', { isEmpty: true })], 'me/site')).toBe('partial');
  });

  it('is todo without an origin or with someone else’s, whatever state says', async () => {
    expect(await detect(null, [ME], 'me/site')).toBe('todo');
    expect(await detect(THEIRS, [ME, view('someone/site')], 'someone/site')).toBe('todo');
  });

  it('counts an organisation repo only once you chose it', async () => {
    const org = view('acme/site', { viewerCanAdminister: true });
    expect(await detect('https://github.com/acme/site.git', [ME, org])).toBe('todo');
    expect(await detect('https://github.com/acme/site.git', [ME, org], 'acme/site')).toBe('done');
  });

  it('fails, never says done or todo, when gh fails', async () => {
    await expect(detect(MINE, [ME, { tool: 'gh', args: viewArgs('me/site'), stderr: 'error connecting', code: 1 }], 'me/site')).rejects.toThrow('error connecting');
  });

  it('still warns about data/personal when the step is skipped', async () => {
    const t = clone({ origin: MINE }, [ME, view('me/site')], { replies: { 'check-ignore -q data/personal/': failed('') } });
    writeState(t.root, { github: { repo: 'me/site' } });
    expect(await githubStep.detect(t.ctx)).toBe('done');
    expect(t.output()).toMatch(/WARNING.*data\/personal/);
  });
});

describe('data/personal', () => {
  it('warns when data/personal is not ignored', async () => {
    const t = clone({ origin: MINE }, [ME, view('me/site')], { replies: { 'check-ignore -q data/personal/': failed('') } });
    await githubStep.run(t.ctx, {});
    expect(t.output()).toMatch(/WARNING.*data\/personal.*not ignored/);
    expect(t.output()).toContain('.gitignore');
  });

  it('warns before it offers to push anything', async () => {
    const t = clone({}, [ME, absent('me/site')], { answers: ['', 'public', false], replies: { 'check-ignore -q data/personal/': failed('') } });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    expect(t.lines[0]).toMatch(/WARNING/);
  });

  it('says nothing when it is ignored', async () => {
    const t = fakeContext({ git: async () => ok });
    await warnIfPersonalDataNotIgnored(t.ctx);
    expect(t.lines).toEqual([]);
  });

  it('does not read a git failure as an answer', async () => {
    const t = fakeContext({ git: async () => failed('fatal: not a git repository', 128) });
    await expect(warnIfPersonalDataNotIgnored(t.ctx)).rejects.toThrow('not a git repository');
  });

  // the real git: without the trailing slash, a folder that does not exist yet reads as not ignored
  const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  async function realWarning(ignore: string, tracked = false) {
    const root = tempRoot();
    git(root, 'init', '-q');
    writeFileSync(join(root, '.gitignore'), ignore);
    if (tracked) {
      mkdirSync(join(root, 'data/personal'), { recursive: true });
      writeFileSync(join(root, 'data/personal/profile.yaml'), 'x');
      git(root, 'add', '-f', 'data/personal/profile.yaml');
    }
    const t = fakeContext({ root, git: (args) => runProcess('git', args, { cwd: root }, 'git') });
    await warnIfPersonalDataNotIgnored(t.ctx);
    return t.output();
  }

  it('this repo’s .gitignore passes on a fresh fork, where the folder does not exist', async () => {
    expect(await realWarning(readFileSync(join(workspaceRoot(), '.gitignore'), 'utf8'))).toBe('');
  });

  it('warns when the line is gone', async () => {
    expect(await realWarning('node_modules/\n')).toMatch(/WARNING/);
  });

  it('warns when files there were committed despite the line', async () => {
    expect(await realWarning('data/personal/\n', true)).toMatch(/WARNING.*git rm -r --cached data\/personal/s);
  });

});

describe('github step: what is checked after creating, before pushing', () => {
  /** `after` is the look at the new origin, `atPush` the one just before the push. */
  const attempt = async (after: FakeCall, atPush = after) => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site'), create(), after, atPush], { interactive: false });
    const error = await githubStep.run(t.ctx, { visibility: 'private', yes: true }).catch((e: unknown) => e);
    return { ...t, error };
  };

  it('neither pushes to nor records a repo someone else owns', async () => {
    // the later look is fine, so only the check on the new origin can stop this one
    const t = await attempt({ ...view('other/site'), args: viewArgs('me/site') }, made());
    expect(t.error).toBeInstanceOf(IncompleteError);
    expect(t.git.changes()).not.toContain(PUSH);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('does not push when the new repo is more visible than asked', async () => {
    const t = await attempt(made('PUBLIC'));
    expect(String(t.error)).toMatch(/me\/site is public, not private.*Nothing was pushed/s);
    expect(t.git.changes()).not.toContain(PUSH);
    expect(readState(t.root).github).toBeUndefined();
  });
});

describe('github step: an empty repo that is already yours', () => {
  const empty = view('me/site', { isEmpty: true });

  it('pushes and records nothing after a No', async () => {
    const t = clone({ origin: MINE }, [ME, empty], { answers: [false] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('without a terminal needs --yes before it pushes', async () => {
    const t = clone({ origin: MINE }, [ME, empty], { interactive: false });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(MissingFlagError);
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toBeUndefined();
  });

  // origin's fetch address is what was looked up; git pushes to the push address
  it.each(['https://github.com/me/open.git', 'https://github.com/me/site.git\nhttps://github.com/me/open.git', '/somewhere/else.git'])(
    'does not push when origin pushes somewhere else (%s)',
    async (urls) => {
      const t = clone({ origin: MINE }, [ME, empty], { interactive: false, replies: { 'remote get-url --push --all origin': { ...ok, stdout: `${urls}\n` } } });
      await expect(githubStep.run(t.ctx, { yes: true })).rejects.toThrow(/push address/);
      expect(t.git.changes()).toEqual([]);
      expect(readState(t.root).github).toBeUndefined();
    },
  );
});

describe('github step: the push goes to the repo that was approved, and no other', () => {
  const empty = view('me/site', { isEmpty: true });

  // fetch and push address still agree with each other, so only the approved name shows the swap
  it('pushes nothing when origin is changed to another repo while the prompt waits', async () => {
    const t = clone({ origin: MINE }, [ME, empty, empty], { answers: [true] });
    const ask = t.ctx.ui.confirm;
    t.ctx.ui.confirm = async (message, initial) => {
      const answer = await ask(message, initial);
      t.git.remotes['origin'] = 'https://github.com/me/open.git';
      return answer;
    };
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(/push address.*me\/site/s);
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('refuses an origin that still uses the old name of the repo, and says how to update it', async () => {
    const t = clone({ origin: 'https://github.com/me/old-name.git' }, [ME, { ...empty, args: viewArgs('me/old-name') }], { interactive: false });
    await expect(githubStep.run(t.ctx, { yes: true })).rejects.toThrow('git remote set-url origin https://github.com/me/site.git');
    expect(t.git.changes()).toEqual([]);
  });

  it('says so before asking anything, at a terminal too', async () => {
    // no answers: a prompt would fail the test
    const t = clone({ origin: 'https://github.com/me/old-name.git' }, [ME, { ...empty, args: viewArgs('me/old-name') }]);
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow('git remote set-url origin https://github.com/me/site.git');
    expect(t.asked).toEqual([]);
    expect(t.git.changes()).toEqual([]);
  });

  it.each<[string, FakeCall, RegExp]>([
    ['is gone', absent('me/site'), /me\/site cannot be found/],
    ['was renamed', { ...view('me/moved', { isEmpty: true }), args: viewArgs('me/site') }, /me\/site now leads to me\/moved/],
    ['is internal', view('me/site', { isEmpty: true, visibility: 'INTERNAL' }), /me\/site is internal, not private/],
    ['got commits', view('me/site'), /me\/site is no longer empty/],
    ['cannot be looked up', { tool: 'gh', args: viewArgs('me/site'), code: 1, stderr: 'error connecting to api.github.com' }, /error connecting/],
  ])('pushes nothing when, after the yes, the repo %s', async (_name, atPush, message) => {
    const t = clone({ origin: MINE }, [ME, empty, atPush], { answers: [true] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(message);
    t.gh.done();
    expect(t.git.changes()).toEqual([]);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('does not mind capitals', async () => {
    const t = clone({ origin: 'git@github.com:Me/Site.git' }, [ME, { ...empty, args: viewArgs('Me/Site') }, empty], { interactive: false });
    await githubStep.run(t.ctx, { yes: true });
    expect(t.git.changes()).toEqual(PUSHED);
  });

  it('pushes nothing when HEAD moves while gh creates the repo', async () => {
    const replies: Record<string, typeof ok> = {};
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), absent('me/site'), create(), made(), made()], { interactive: false, replies });
    const github = t.ctx.github;
    t.ctx.github = {
      ...github,
      createRepo: async (...args) => {
        await github.createRepo(...args);
        replies[COMMIT] = { ...ok, stdout: `${'b'.repeat(40)}\n` };
      },
    };
    await expect(githubStep.run(t.ctx, { visibility: 'private', yes: true })).rejects.toThrow(/changed.*nothing was pushed/is);
    expect(t.git.changes()).not.toContain(PUSH);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('stays a success, with a note, when only setting the upstream fails', async () => {
    const t = clone({ origin: MINE }, [ME, empty, empty], { interactive: false, replies: { 'branch --set-upstream-to=origin/main main': failed('fatal: no such ref') } });
    await githubStep.run(t.ctx, { yes: true });
    expect(t.output()).toContain('git branch --set-upstream-to=origin/main main');
    expect(readState(t.root).github).toEqual({ repo: 'me/site' });
  });

  // GitHub answers for a repo's old name with the repo it became, but the name is free for a new repo
  const forwards = (isEmpty: boolean): FakeCall => ({ ...view('me/kept', { isEmpty, visibility: 'PUBLIC' }), args: viewArgs('me/site') });

  it.each([true, false])('creates a repo under a renamed repo’s old name, after saying the forwarding ends (renamed repo empty: %j)', async (isEmpty) => {
    const t = clone({ origin: THEIRS }, [ME, view('someone/site'), forwards(isEmpty), create(), made(), made()], { answers: ['', 'private', true] });
    await githubStep.run(t.ctx, {});
    t.gh.done();
    expect(t.asked.map((a) => a.kind)).toEqual(['text', 'select', 'confirm']);
    expect(t.asked[2]?.message).toMatch(/create the private repo me\/site.*me\/site now forwards to me\/kept.*forwarding stops.*git remote set-url/s);
    expect(t.git.changes()).toEqual(['remote rename origin upstream', ...PUSHED]);
    expect(readState(t.root).github).toEqual({ repo: 'me/site' });
  });

  it('keeps the forwarding when the user says no', async () => {
    const t = clone({}, [ME, forwards(false)], { answers: ['', 'private', false] });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    t.gh.done();
    expect(t.git.changes()).toEqual([]);
  });

  it('prints that the forwarding ends when --yes accepts it', async () => {
    const t = clone({}, [ME, forwards(false), create(), made(), made()], { interactive: false });
    await githubStep.run(t.ctx, { visibility: 'private', yes: true });
    expect(t.output()).toMatch(/me\/site now forwards to me\/kept/);
  });

  it('pushes nothing if the name still forwards after the create', async () => {
    const t = clone({}, [ME, forwards(false), create(), made(), forwards(true)], { interactive: false });
    await expect(githubStep.run(t.ctx, { visibility: 'private', yes: true })).rejects.toThrow(/me\/site now leads to me\/kept.*Nothing was pushed/s);
    expect(t.git.changes()).not.toContain(PUSH);
    expect(readState(t.root).github).toBeUndefined();
  });
});

describe('github step: git without a terminal cannot stop to ask', () => {
  const pushEnv = async (replies: Parameters<typeof fakeGit>[1] = {}) => {
    const t = clone({ origin: MINE }, [ME, view('me/site', { isEmpty: true }), view('me/site', { isEmpty: true })], { interactive: false, replies });
    await githubStep.run(t.ctx, { yes: true });
    return t.git.calls.find((c) => c.line === PUSH)?.opts?.env;
  };
  const noSsh = () => {
    vi.stubEnv('GIT_SSH_COMMAND', '');
    vi.stubEnv('GIT_SSH', '');
  };

  it('no password, credential or passphrase prompt', async () => {
    noSsh();
    expect(await pushEnv()).toEqual({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });
  });

  const configured = { 'config --get core.sshCommand': { ...ok, stdout: 'ssh -i ~/.ssh/work\n' } };

  it('keeps the ssh command from git config', async () => {
    noSsh();
    expect((await pushEnv(configured))?.['GIT_SSH_COMMAND']).toBe('ssh -i ~/.ssh/work -o BatchMode=yes');
  });

  it('keeps GIT_SSH_COMMAND, which wins over git config', async () => {
    noSsh();
    vi.stubEnv('GIT_SSH_COMMAND', 'ssh -i /keys/a');
    expect((await pushEnv(configured))?.['GIT_SSH_COMMAND']).toBe('ssh -i /keys/a -o BatchMode=yes');
  });

  it('leaves a GIT_SSH program alone: it may not take ssh options', async () => {
    noSsh();
    vi.stubEnv('GIT_SSH', 'plink.exe');
    expect(await pushEnv()).toEqual({ GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
  });
});

/** Every way the step can push. The same gate has to hold on each. */
const ORG_REMOTE = 'https://github.com/acme/site.git';
const PATHS: Array<{ name: string; slug: string; remote: string; flags: Flags; answers: Array<string | boolean>; exists: boolean; script(visibility: string): FakeCall[] }> = [
  { name: 'a new repo', slug: 'me/site', remote: THEIRS, flags: {}, answers: [''], exists: false, script: (v) => [ME, view('someone/site'), absent('me/site'), create(v), made(v.toUpperCase()), made(v.toUpperCase())] },
  { name: 'an empty repo of that name', slug: 'me/site', remote: THEIRS, flags: {}, answers: [''], exists: true, script: (v) => [ME, view('someone/site'), made(v.toUpperCase()), made(v.toUpperCase()), made(v.toUpperCase())] },
  { name: 'an origin that is already yours', slug: 'me/site', remote: MINE, flags: {}, answers: [], exists: true, script: (v) => [ME, made(v.toUpperCase()), made(v.toUpperCase())] },
  {
    name: 'a kept organisation repo',
    slug: 'acme/site',
    remote: ORG_REMOTE,
    flags: { 'keep-origin': true },
    answers: [],
    exists: true,
    script: (v) => {
      const org = view('acme/site', { isEmpty: true, viewerCanAdminister: true, visibility: v.toUpperCase() });
      return [ME, org, org];
    },
  },
];

describe.each(PATHS)('github step: the push gate on $name', (path) => {
  const quiet = (visibility: string, flags: Flags, replies: Parameters<typeof fakeGit>[1] = {}) => {
    const t = clone({ origin: path.remote }, path.script(visibility), { interactive: false, replies });
    return { ...t, result: githubStep.run(t.ctx, { ...path.flags, ...flags }) };
  };
  const untouched = (t: ReturnType<typeof quiet> | ReturnType<typeof clone>) => {
    expect(t.git.changes()).toEqual([]);
    expect(t.gh.calls.some((c) => c.args[1] === 'create')).toBe(false);
    expect(readState(t.root).github).toBeUndefined();
  };

  it.each(['private', 'public'])('asks about the %s repo by name, says the branch becomes main, and defaults to No', async (visibility) => {
    // only a repo that does not exist yet asks who may see it
    const answers = [...path.answers, ...(path.exists ? [] : [visibility]), false];
    const t = clone({ origin: path.remote }, path.script(visibility), { answers, replies: { [BRANCH]: { ...ok, stdout: 'work\n' } } });
    await expect(githubStep.run(t.ctx, path.flags)).rejects.toThrow(IncompleteError);
    const confirm = t.asked.at(-1);
    expect(confirm).toMatchObject({ kind: 'confirm', initial: false });
    for (const part of [`${visibility} repo ${path.slug}`, 'your branch work', 'as main']) expect(confirm?.message).toContain(part);
    if (visibility === 'public') expect(confirm?.message).toMatch(/anyone/i);
    untouched(t);
  });

  it('with --yes still says what it does, and pushes the branch as main', async () => {
    const t = quiet('private', { yes: true, visibility: 'private' });
    await t.result;
    expect(t.output()).toContain(`private repo ${path.slug} as main`);
    expect(t.git.changes()).toContain(PUSH);
    expect(readState(t.root).github).toEqual({ repo: path.slug });
  });

  it('publishes without a terminal once --visibility public asks for it', async () => {
    const t = quiet('public', { yes: true, visibility: 'public' });
    await t.result;
    expect(t.git.changes()).toContain(PUSH);
  });

  it.runIf(path.exists)('needs --visibility public without a terminal, even with --yes', async () => {
    const t = quiet('public', { yes: true });
    await expect(t.result).rejects.toThrow(MissingFlagError);
    await expect(t.result).rejects.toThrow('--visibility public');
    untouched(t);
  });

  it.runIf(path.exists).each([
    ['public', 'private'],
    ['private', 'public'],
  ])('stops when the repo is %s and --visibility says %s', async (actual, asked) => {
    const t = quiet(actual, { yes: true, visibility: asked });
    await expect(t.result).rejects.toThrow(UsageError);
    await expect(t.result).rejects.toThrow(new RegExp(`${path.slug} is ${actual}.*--visibility ${asked}`, 's'));
    untouched(t);
  });

  it.each([
    ['in its history', { [HISTORY]: { ...ok, stdout: 'abc1234\n' } }],
    ['tracked now', { [TRACKED]: { ...ok, stdout: 'data/personal/profile.yaml\n' } }],
  ])('refuses to publish data/personal %s, and says how to fix it', async (_name, replies) => {
    const t = quiet('public', { yes: true, visibility: 'public' }, replies);
    await expect(t.result).rejects.toThrow(IncompleteError);
    await expect(t.result).rejects.toThrow(/data\/personal.*git checkout --orphan.*git rm -r -f --cached --ignore-unmatch ":\(icase\)data\/personal"/s);
    untouched(t);
  });

  it.each([
    ['in its history', { [ENV_HISTORY]: { ...ok, stdout: 'abc1234\n' } }],
    ['tracked now', { [ENV_TRACKED]: { ...ok, stdout: 'supabase/functions/.env\n' } }],
  ])('refuses to publish an env file %s, and says to remove it from history and rotate the keys', async (_name, replies) => {
    const t = quiet('public', { yes: true, visibility: 'public' }, replies);
    await expect(t.result).rejects.toThrow(IncompleteError);
    await expect(t.result).rejects.toThrow(/env file.*git checkout --orphan.*:\(exclude,icase,glob\)\*\*\/\.env\.example.*rotate every key/is);
    untouched(t);
  });

  it.each([
    ['in its history', { [ENV_HISTORY]: { ...ok, stdout: 'abc1234\n' } }],
    ['tracked now', { [ENV_TRACKED]: { ...ok, stdout: '.envrc\n' } }],
  ])('only warns about an env file %s when the repo is private', async (_name, replies) => {
    const t = quiet('private', { yes: true, visibility: 'private' }, replies);
    await t.result;
    expect(t.output()).toMatch(/WARNING.*env file.*git checkout --orphan.*rotate every key/is);
    expect(t.git.changes()).toContain(PUSH);
  });

  it.each(['private', 'public'])('refuses a %s push when the project is not at the top of its git repo', async (visibility) => {
    const t = quiet(visibility, { yes: true, visibility }, { 'rev-parse --show-prefix': { ...ok, stdout: 'app/\n' } });
    await expect(t.result).rejects.toThrow(/top of its git repository.*app\//s);
    untouched(t);
  });

  /** Answers the confirm with yes, after `meanwhile` has happened. */
  const whileAsking = (meanwhile: (t: ReturnType<typeof clone>, replies: Record<string, typeof ok>) => void) => {
    const replies: Record<string, typeof ok> = {};
    const t = clone({ origin: path.remote }, path.script('private'), { answers: [...path.answers, ...(path.exists ? [] : ['private']), true], replies });
    const ask = t.ctx.ui.confirm;
    t.ctx.ui.confirm = async (message, initial) => {
      const answer = await ask(message, initial);
      meanwhile(t, replies);
      return answer;
    };
    return { t, result: githubStep.run(t.ctx, path.flags) };
  };

  it.each([
    ['HEAD moves', COMMIT, 'b'.repeat(40)],
    ['the branch is switched', BRANCH, 'other'],
  ])('changes nothing when %s while the prompt waits', async (_name, line, value) => {
    const { t, result } = whileAsking((_t, replies) => void (replies[line] = { ...ok, stdout: `${value}\n` }));
    await expect(result).rejects.toThrow(/changed.*nothing was pushed/is);
    untouched(t);
  });

  it('pushes nothing when origin is repointed while the prompt waits', async () => {
    // after a new repo is created, its origin is what gh made: the swap has to happen on the push address
    const { t, result } = whileAsking((_t, replies) => void (replies['remote get-url --push --all origin'] = { ...ok, stdout: 'https://github.com/me/open.git\n' }));
    await expect(result).rejects.toThrow(/push address/);
    expect(t.git.changes()).not.toContain(PUSH);
    expect(readState(t.root).github).toBeUndefined();
  });

  // every look at the repo after the yes says it is public, whichever call the step makes
  it('pushes nothing when the repo turns public while the prompt waits', async () => {
    let flipped = false;
    const script = path.script('private').map((call) => ({
      ...call,
      get stdout() {
        const stdout = call.stdout ?? '';
        return flipped && call.args[2] === path.slug ? stdout.replace('"PRIVATE"', '"PUBLIC"') : stdout;
      },
    }));
    const t = clone({ origin: path.remote }, script, { answers: [...path.answers, ...(path.exists ? [] : ['private']), true] });
    const ask = t.ctx.ui.confirm;
    t.ctx.ui.confirm = async (message, initial) => {
      const answer = await ask(message, initial);
      flipped = true;
      return answer;
    };
    await expect(githubStep.run(t.ctx, path.flags)).rejects.toThrow(new RegExp(`${path.slug} is public, not private.*Nothing was pushed`, 's'));
    expect(t.git.changes()).not.toContain(PUSH);
    expect(readState(t.root).github).toBeUndefined();
  });

  it('only warns about data/personal when the repo is private', async () => {
    const t = quiet('private', { yes: true, visibility: 'private' }, { [HISTORY]: { ...ok, stdout: 'abc1234\n' } });
    await t.result;
    expect(t.output()).toMatch(/WARNING.*data\/personal.*public/s);
    expect(t.git.changes()).toContain(PUSH);
  });

  it('does not read a failed history check as clean', async () => {
    const t = quiet('public', { yes: true, visibility: 'public' }, { [HISTORY]: failed('fatal: bad object HEAD', 128) });
    await expect(t.result).rejects.toThrow('bad object HEAD');
    untouched(t);
  });

  it('stops on a detached HEAD before changing anything', async () => {
    const t = quiet('private', { yes: true, visibility: 'private' }, { [BRANCH]: failed('', 1) });
    await expect(t.result).rejects.toThrow(/detached.*git switch/s);
    untouched(t);
  });
});

describe('github step: an internal repo', () => {
  const internal = view('me/site', { isEmpty: true, visibility: 'INTERNAL' });

  it('is not private: without a terminal it is not pushed to', async () => {
    const t = clone({ origin: MINE }, [ME, internal], { interactive: false });
    await expect(githubStep.run(t.ctx, { yes: true })).rejects.toThrow(/internal.*terminal/s);
    expect(t.git.changes()).toEqual([]);
  });

  it('is refused for data/personal history like a public one', async () => {
    const t = clone({ origin: MINE }, [ME, internal], { replies: { [HISTORY]: { ...ok, stdout: 'abc1234\n' } } });
    await expect(githubStep.run(t.ctx, {})).rejects.toThrow(/data\/personal/);
    expect(t.git.changes()).toEqual([]);
  });
});

// throwaway clones with a local bare repo as the remote: nothing here can reach the network
describe('github step: pushing with real git', () => {
  function realClone(branch = 'main', project = '') {
    const base = tempRoot();
    const root = join(base, 'site');
    const bare = join(base, 'remote.git');
    const config = join(base, 'gitconfig');
    writeFileSync(config, '');
    const env = {
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    };
    const run = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    run(base, 'init', '-q', '--bare', '-b', 'main', bare);
    run(base, 'init', '-q', '-b', branch, root);
    const here = (...args: string[]) => run(root, ...args);
    const commit = (path: string, ...add: string[]) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), path);
      here('add', ...add, path);
      here('commit', '-qm', path);
    };
    writeFileSync(join(root, '.gitignore'), 'data/personal/\n');
    here('add', '.gitignore');
    commit('README');
    here('remote', 'add', 'origin', THEIRS);

    const projectRoot = join(root, project);
    mkdirSync(projectRoot, { recursive: true });
    type Hooks = { asking?: () => void; creating?: () => void; pushing?: () => void };
    const publish = async (visibility: 'private' | 'public', hooks: Hooks = {}) => {
      const git: Context['git'] = async (args, opts) => {
        if (args[0] === 'push') hooks.pushing?.();
        // always captured, whatever the step asks, so a test run prints nothing
        const result = await runProcess('git', args, { cwd: projectRoot, env: { ...env, ...opts?.env } }, 'git');
        // gh would give origin a GitHub address; here it is the bare repo, shown to the step as that address
        return args[1] === 'get-url' ? { ...result, stdout: result.stdout.replaceAll(bare, MINE) } : result;
      };
      const gh = fakeRunner([ME, ...(here('remote', 'get-url', 'origin') === THEIRS ? [view('someone/site')] : []), absent('me/site'), create(visibility), made(visibility.toUpperCase()), made(visibility.toUpperCase())]);
      const interactive = hooks.asking !== undefined;
      const fake = fakeContext({
        root: projectRoot,
        interactive,
        git,
        answers: interactive ? ['site', visibility, true] : [],
        run: async (tool, args, opts) => {
          const result = await gh(tool, args, opts);
          if (args[1] === 'create') {
            here('remote', 'add', 'origin', bare);
            hooks.creating?.();
          }
          return result;
        },
      });
      const ask = fake.ctx.ui.confirm;
      fake.ctx.ui.confirm = async (message, initial) => {
        const answer = await ask(message, initial);
        hooks.asking?.();
        return answer;
      };
      // the repo is named `site` whatever folder the project is in
      const flags = interactive ? {} : { visibility, name: 'site', yes: true };
      const error = await githubStep.run(fake.ctx, flags).then(() => null, (e: unknown) => e);
      return { error, output: fake.output(), ctx: fake.ctx };
    };
    const pushed = () => run(bare, 'for-each-ref', '--format=%(refname)').split('\n').filter(Boolean);
    return { root, bare, here, commit, publish, pushed, run };
  }

  it('pushes the current branch as main, and only that', async () => {
    const t = realClone('work');
    expect((await t.publish('public')).error).toBeNull();
    expect(t.pushed()).toEqual(['refs/heads/main']);
    expect(t.run(t.bare, 'rev-parse', 'main')).toBe(t.here('rev-parse', 'HEAD'));
    expect(t.here('rev-parse', '--abbrev-ref', 'work@{upstream}')).toBe('origin/main');
    expect(t.here('remote', 'get-url', 'upstream')).toBe(THEIRS);
  });

  it('stops on a detached HEAD with the remotes as they were', async () => {
    const t = realClone();
    t.here('checkout', '-q', '--detach');
    expect(String((await t.publish('private')).error)).toMatch(/detached/);
    expect(t.here('remote')).toBe('origin');
    expect(t.pushed()).toEqual([]);
  });

  type Real = ReturnType<typeof realClone>;
  const stage = (t: Real, path: string) => {
    mkdirSync(join(t.root, path, '..'), { recursive: true });
    writeFileSync(join(t.root, path), 'x');
    t.here('add', '-f', path);
  };
  const untracked = (t: Real, path: string) => {
    t.commit(path, '-f');
    t.here('rm', '-q', '--cached', path);
    t.here('commit', '-qm', 'untrack');
  };
  // a plain path-limited git log drops such a side branch from its answer, although it is pushed
  const onMergedBranch = (t: Real, path: string) => {
    t.here('switch', '-qc', 'side');
    t.commit(path, '-f');
    t.here('rm', '-q', path);
    t.here('commit', '-qm', 'remove');
    t.here('switch', '-q', 'main');
    t.commit('other');
    t.here('merge', '-q', '--no-ff', 'side', '-m', 'merge');
  };
  const DATA = /data\/personal/;
  const ENV = /env file/;
  const LEAKS: Array<[string, RegExp, (t: Real) => void]> = [
    ['data/personal is committed', DATA, (t) => t.commit('data/personal/profile.yaml', '-f')],
    ['data/personal is only staged', DATA, (t) => stage(t, 'data/personal/profile.yaml')],
    ['data/personal was removed with git rm --cached', DATA, (t) => untracked(t, 'data/personal/profile.yaml')],
    ['data/personal came and went on a merged branch', DATA, (t) => onMergedBranch(t, 'data/personal/profile.yaml')],
    ['data/personal was committed with other capitals', DATA, (t) => t.commit('Data/Personal/profile.yaml', '-f')],
    ['.env.local is committed', ENV, (t) => t.commit('.env.local', '-f')],
    ['a nested .env is only staged', ENV, (t) => stage(t, 'supabase/functions/.env')],
    ['.envrc was removed with git rm --cached', ENV, (t) => untracked(t, '.envrc')],
    ['a nested .env came and went on a merged branch', ENV, (t) => onMergedBranch(t, 'supabase/functions/.env')],
    ['an env file was committed with other capitals', ENV, (t) => t.commit('apps/web/.ENV.Production', '-f')],
    ['a file inside a .env folder was removed', ENV, (t) => untracked(t, 'config/.env.d/keys')],
  ];

  describe.each(LEAKS)('when %s', (_name, named, leak) => {
    it('never reaches a public repo', async () => {
      const t = realClone();
      leak(t);
      const { error } = await t.publish('public');
      expect(String(error)).toMatch(named);
      expect(t.pushed()).toEqual([]);
      expect(t.here('remote', '-v')).toContain(THEIRS);
      expect(t.here('remote')).toBe('origin');
    });

    it('goes to a private repo with a warning', async () => {
      const t = realClone();
      leak(t);
      const { error, output } = await t.publish('private');
      expect(error).toBeNull();
      expect(output).toMatch(new RegExp(`WARNING.*${named.source}`));
      expect(t.pushed()).toEqual(['refs/heads/main']);
    });
  });

  // with this set, ls-files and log read `:(icase)...` as a file name, find nothing and say nothing
  it.each(['data/personal/profile.yaml', '.env'])('still finds %s when the environment makes pathspecs literal', async (path) => {
    const t = realClone();
    untracked(t, path);
    const staged = path === '.env' ? 'apps/web/.env' : 'data/personal/other.yaml';
    stage(t, staged);
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');
    expect(String((await t.publish('public')).error)).toMatch(/tracked by git/);
    t.here('rm', '-q', '--cached', staged);
    // history alone
    expect(String((await t.publish('public')).error)).toMatch(/in the history/);
    expect(t.pushed()).toEqual([]);
  });

  it('publishes .env.example files, at any depth and in any capitals', async () => {
    const t = realClone();
    for (const path of ['.env.example', 'supabase/functions/.env.example', 'apps/.Env.Example']) t.commit(path, '-f');
    t.commit('src/env.ts');
    expect((await t.publish('public')).error).toBeNull();
  });

  // each moment at which someone, in another terminal, could add a commit
  it.each(['asking', 'creating'] as const)('pushes nothing when a commit arrives while %s', async (moment) => {
    const t = realClone();
    const { error } = await t.publish('public', { [moment]: () => t.commit('data/personal/profile.yaml', '-f') });
    expect(String(error)).toMatch(/changed/);
    expect(t.pushed()).toEqual([]);
  });

  it('sends exactly the checked commit, even when one arrives just before git push', async () => {
    const t = realClone();
    const checked = t.here('rev-parse', 'HEAD');
    const { error } = await t.publish('public', { pushing: () => t.commit('data/personal/profile.yaml', '-f') });
    expect(error).toBeNull();
    expect(t.run(t.bare, 'rev-parse', 'main')).toBe(checked);
    expect(t.run(t.bare, 'log', '--all', '--full-history', '--format=%h', '--', 'data/personal')).toBe('');
  });

  // a junction needs no extra rights on Windows; elsewhere the type is ignored
  const link = (t: Real, path: 'data' | 'data/personal') => {
    const target = join(t.root, '..', 'elsewhere');
    mkdirSync(join(target, 'personal'), { recursive: true });
    writeFileSync(join(target, 'personal', 'profile.yaml'), 'x');
    mkdirSync(join(t.root, path, '..'), { recursive: true });
    symlinkSync(target, join(t.root, path), 'junction');
  };

  describe.each(['data/personal', 'data'] as const)('when %s is a symbolic link', (path) => {
    it('is not published', async () => {
      const t = realClone();
      link(t, path);
      const { error, output } = await t.publish('public');
      expect(error).toBeInstanceOf(IncompleteError);
      expect(String(error)).toMatch(new RegExp(`${path} is a symbolic link`));
      expect(output).toMatch(/WARNING.*symbolic link/);
      expect(t.pushed()).toEqual([]);
      expect(t.here('remote')).toBe('origin');
    });

    it('goes to a private repo with a warning, and detect does not fail over it', async () => {
      const t = realClone();
      link(t, path);
      const { error, output, ctx } = await t.publish('private');
      expect(error).toBeNull();
      expect(output).toMatch(/WARNING.*symbolic link/);
      expect(t.pushed()).toEqual(['refs/heads/main']);
      const looked = fakeContext({ root: ctx.root, git: ctx.git, run: fakeRunner([ME, view('me/site')]) });
      writeState(ctx.root, { github: { repo: 'me/site' } });
      expect(await githubStep.detect(looked.ctx)).toBe('done');
      expect(looked.output()).toMatch(/WARNING.*symbolic link/);
    });
  });

  it.each(['private', 'public'] as const)('pushes nothing to a %s repo from a project below the git root', async (visibility) => {
    const t = realClone('main', 'app');
    t.commit('data/personal/profile.yaml', '-f');
    expect(String((await t.publish(visibility)).error)).toMatch(/top of its git repository/);
    expect(t.pushed()).toEqual([]);
    expect(t.here('remote')).toBe('origin');
  });

  it('publishes when only a branch that is not pushed ever held data/personal', async () => {
    const t = realClone();
    t.here('switch', '-qc', 'private-notes');
    t.commit('data/personal/profile.yaml', '-f');
    t.here('switch', '-q', 'main');
    expect((await t.publish('public')).error).toBeNull();
  });

  /** Runs the git commands the refusal prints, as written, and publishes again. */
  async function followAdvice(t: Real) {
    const refused = String((await t.publish('public')).error);
    const commands = [...refused.matchAll(/`git ((?:checkout|rm|commit) [^`]+)`/g)].map((match) => (match[1]?.match(/"[^"]*"|\S+/g) ?? []).map((arg) => arg.replace(/^"|"$/g, '')));
    expect(commands.map((args) => args[0])).toEqual(['checkout', 'rm', 'rm', 'commit']);
    for (const args of commands) t.here(...args);
    return t.publish('public');
  }
  const inHistory = (t: Real, path: string) => t.run(t.bare, 'log', '--all', '--full-history', '--format=%h', '--', path);

  it('the advice it gives works: a new history without the files, which stay on disk', async () => {
    const t = realClone();
    t.commit('.env.example', '-f');
    t.commit('data/personal/profile.yaml', '-f');
    t.commit('.env.local', '-f');
    t.commit('supabase/functions/.env', '-f');
    // edited since the commit, which is usual for an env file
    writeFileSync(join(t.root, '.env.local'), 'edited');
    expect((await followAdvice(t)).error).toBeNull();
    for (const path of ['data/personal', '.env.local', 'supabase/functions/.env']) expect(inHistory(t, path)).toBe('');
    expect(inHistory(t, '.env.example')).not.toBe('');
    expect(readFileSync(join(t.root, '.env.local'), 'utf8')).toBe('edited');
    expect(readFileSync(join(t.root, 'data/personal/profile.yaml'), 'utf8')).not.toBe('');
  });

  it.each(['data/personal/profile.yaml', '.env', 'Data/Personal/profile.yaml'])('the advice also works when only %s was ever committed', async (path) => {
    const t = realClone();
    untracked(t, path);
    expect((await followAdvice(t)).error).toBeNull();
  });
});
