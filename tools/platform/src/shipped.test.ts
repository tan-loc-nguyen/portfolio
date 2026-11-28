// What GitHub's main will deploy against what this clone has, with the real git and a local bare repo as GitHub.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitSandbox, removeSandboxes } from './gitSandbox';
import { compareWithMain, originCheck, type Git, type ThroughGh } from './shipped';

afterEach(removeSandboxes);

const REPO = 'me/site';
const MODEL = 'content/assistant/model.yaml';
const PROMPT = 'content/assistant/system-prompt.md';
const COMMANDS = ['git add content/assistant/model.yaml', 'git commit -m "chore: choose the chat model"', 'git push origin HEAD:main'];
const FILES = {
  [MODEL]: 'chat: anthropic\n',
  [PROMPT]: 'prompt\n',
  'packages/shared/src/chat/run.ts': 'run\n',
  'supabase/functions/chat/index.ts': 'index\n',
  'supabase/migrations/0001.sql': 'select 1;\n',
  'apps/web/app/root.tsx': 'page\n',
};

const sandbox = () => gitSandbox(REPO, FILES);
const check = (git: Git) => compareWithMain(git, REPO);

describe('what main deploys, compared with this clone', () => {
  it('is silent when main holds what the clone has', async () => {
    const repo = await sandbox();
    expect(await check(repo.git)).toEqual({ stop: null, warnings: [] });
  });

  it('an uncommitted model.yaml stops, with the three commands and their explicit refspec', async () => {
    const repo = await sandbox();
    // a branch that is not called main: a plain push would be refused
    await repo.run('switch', '--quiet', '-c', 'fork-ready');
    repo.write({ [MODEL]: 'chat: openai\n' });
    const found = await check(repo.git);
    const lines = found.stop?.split('\n').map((line) => line.trim()) ?? [];
    expect(lines.filter((line) => line.startsWith('git '))).toEqual(COMMANDS);
    expect(found.stop).toMatch(/also deploys by itself.*CI.*npm run portfolio -- secrets/s);
    expect(found.warnings.join('\n')).toMatch(/model\.yaml.*main/);
  });

  it('committed but not pushed still stops, and only the push is left; pushed, it is clean', async () => {
    const repo = await sandbox();
    repo.write({ [MODEL]: 'chat: openai\n' });
    await repo.run('commit', '--quiet', '-am', 'model');
    const found = await check(repo.git);
    expect(found.stop).toContain('git push origin HEAD:main');
    expect(found.stop).not.toMatch(/git commit|git pull/);
    await repo.run('push', '--quiet', 'origin', 'HEAD:main');
    expect(await check(repo.git)).toEqual({ stop: null, warnings: [] });
  });

  it.each([
    ['an uncommitted prompt edit', { [PROMPT]: 'another prompt\n' }, PROMPT],
    ['a new migration git does not track yet', { 'supabase/migrations/0002.sql': 'select 2;\n' }, 'supabase/migrations/0002.sql'],
    ['the chat core', { 'packages/shared/src/chat/run.ts': 'changed\n' }, 'packages/shared/src/chat/run.ts'],
    ['the function', { 'supabase/functions/chat/index.ts': 'changed\n' }, 'supabase/functions/chat/index.ts'],
    ['content:build, which writes what the function bundles', { 'tools/content/src/build.ts': 'changed\n' }, 'tools/content/src/build.ts'],
    ['the Deploy workflow', { '.github/workflows/deploy.yml': 'changed\n' }, '.github/workflows/deploy.yml'],
    ['the Vercel settings', { 'vercel.json': '{}\n' }, 'vercel.json'],
  ])('warns, without stopping, about %s', async (_what, files, named) => {
    const repo = await sandbox();
    repo.write(files);
    const found = await check(repo.git);
    expect(found.stop).toBeNull();
    expect(found.warnings.join('\n')).toContain(named);
  });

  it('tests, fixtures, the page code and ignored files ship no chat and warn of nothing', async () => {
    const repo = await sandbox();
    repo.write({
      'packages/shared/src/chat/run.test.ts': 'x\n',
      'packages/shared/src/__fixtures__/a.ts': 'x\n',
      'packages/shared/src/generated/model.ts': 'x\n',
      'supabase/functions/chat/integration/seed.ts': 'x\n',
      'supabase/functions/.env': 'x\n',
      'apps/web/app/root.tsx': 'changed\n',
    });
    expect(await check(repo.git)).toEqual({ stop: null, warnings: [] });
  });

  it('warns when main is ahead of the clone, and fetches it without moving a ref, the branch or a file', async () => {
    const repo = await sandbox();
    await repo.pushElsewhere({ [PROMPT]: 'from elsewhere\n' });
    const before = await repo.snapshot();
    const found = await check(repo.git);
    expect(found.stop).toBeNull();
    expect(found.warnings.join('\n')).toContain(PROMPT);
    expect(await repo.snapshot()).toBe(before);
    expect(existsSync(join(repo.root, '.git', 'FETCH_HEAD'))).toBe(false);
  });

  it('a model.yaml that main has and the clone lacks is pulled, not pushed', async () => {
    const repo = await sandbox();
    await repo.pushElsewhere({ [MODEL]: 'chat: openrouter\n' });
    const found = await check(repo.git);
    expect(found.stop).toContain('git pull --no-rebase origin main');
    expect(found.stop).not.toMatch(/git commit|git push/);
  });

  it('with main ahead and a local model.yaml, it commits, pulls, then pushes', async () => {
    const repo = await sandbox();
    await repo.pushElsewhere({ [PROMPT]: 'from elsewhere\n' });
    repo.write({ [MODEL]: 'chat: openai\n' });
    const lines = (await check(repo.git)).stop?.split('\n').map((line) => line.trim()) ?? [];
    expect(lines.filter((line) => line.startsWith('git '))).toEqual([COMMANDS[0], COMMANDS[1], 'git pull --no-rebase origin main', COMMANDS[2]]);
  });

  it('offline, or with no main there, it says it cannot compare', async () => {
    const repo = await sandbox();
    rmSync(repo.bare, { recursive: true, force: true });
    const found = await check(repo.git);
    expect(found.stop).toBeNull();
    expect(found.warnings.join('\n')).toMatch(/could not be compared/);
  });

  it('a git that cannot run at all is the same', async () => {
    const found = await check(async () => Promise.reject(new Error('could not run git')));
    expect(found).toEqual({ stop: null, warnings: [expect.stringMatching(/could not be compared/)], unchecked: expect.stringContaining('git push origin HEAD:main') });
  });

  it('without a repo on record, or with an origin that is another repo, it cannot compare, and shows no address', async () => {
    const repo = await sandbox();
    expect((await compareWithMain(repo.git, undefined)).warnings.join('\n')).toMatch(/could not be compared.*npm run portfolio -- github/);
    const other: Git = async (args, opts) =>
      args.join(' ') === 'remote get-url origin' ? { stdout: 'https://SENTINEL@github.com/other/repo.git\n', stderr: '', code: 0 } : repo.git(args, opts);
    const found = await check(other);
    expect(found.warnings.join('\n')).toMatch(/could not be compared.*origin is not me\/site/);
    expect(JSON.stringify(found)).not.toContain('SENTINEL');
  });

  it.each([
    ['offline', async (repo: Awaited<ReturnType<typeof sandbox>>): Promise<Git> => (rmSync(repo.bare, { recursive: true, force: true }), repo.git)],
    [
      'origin is another repo',
      async (repo: Awaited<ReturnType<typeof sandbox>>): Promise<Git> => async (args, opts) =>
        args.join(' ') === 'remote get-url origin' ? { stdout: 'https://github.com/other/repo.git\n', stderr: '', code: 0 } : repo.git(args, opts),
    ],
    ['git cannot run', async (): Promise<Git> => async () => Promise.reject(new Error('could not run git'))],
  ])('%s: the commands come after a check that origin is the saved repo', async (_what, broken) => {
    const lines = (await check(await broken(await sandbox()))).unchecked?.split('\n') ?? [];
    const line =
      'First check `git remote -v`: both `origin` lines (fetch and push) must be me/site. If not, do not push until you have fixed that (`git remote set-url origin https://github.com/me/site.git`, or `git remote add origin https://github.com/me/site.git` if there is none; also remove any other push URL).';
    expect(lines).toContain(line);
    for (const command of COMMANDS) expect(lines.indexOf(line)).toBeLessThan(lines.indexOf(`  ${command}`));
  });

  it('with no repo on record there is nothing to check origin against, so no push is suggested', async () => {
    const repo = await sandbox();
    expect((await compareWithMain(repo.git, undefined)).unchecked).toBeUndefined();
  });

  it('every stop and warning that names a push says first to check that origin is the saved repo', async () => {
    const repo = await sandbox();
    repo.write({ [MODEL]: 'chat: openai\n' });
    const found = await check(repo.git);
    const lines = found.stop?.split('\n') ?? [];
    expect(lines).toContain(originCheck(REPO));
    expect(lines.indexOf(originCheck(REPO))).toBeLessThan(lines.indexOf('  git push origin HEAD:main'));
    const warning = found.warnings.find((line) => line.includes('git push')) ?? '';
    expect(warning).toContain(originCheck(REPO));
    expect(warning.indexOf(originCheck(REPO))).toBeLessThan(warning.indexOf('git push origin HEAD:main'));
    // nothing to push, nothing to check
    const behind = await sandbox();
    await behind.pushElsewhere({ [MODEL]: 'chat: openrouter\n' });
    expect((await check(behind.git)).stop).not.toContain('git remote -v');
  });

  it('the origin check names the saved repo, or says that none is on record', () => {
    expect(originCheck(REPO)).toMatch(/^First check `git remote -v`: both `origin` lines \(fetch and push\) must be me\/site\. If not, do not push/);
    expect(originCheck(undefined)).toMatch(/^First check `git remote -v`.*your own repo.*npm run portfolio -- github.*do not push/);
  });

  it('commits and pushes nothing, whatever it finds', async () => {
    const repo = await sandbox();
    repo.write({ [MODEL]: 'chat: openai\n' });
    const called: string[] = [];
    const before = await repo.snapshot();
    await check(async (args, opts) => (called.push(args[0] ?? ''), repo.git(args, opts)));
    expect(called.filter((command) => ['commit', 'push', 'add', 'pull', 'merge', 'checkout', 'switch', 'reset', 'stash'].includes(command))).toEqual([]);
    expect(await repo.snapshot()).toBe(before);
  });
});

describe('when git cannot compare, gh reads the model.yaml of main', () => {
  const noGit: Git = async () => Promise.reject(new Error('could not run git'));
  const through = (root: string, onMain: string | Error) => {
    const asked: string[][] = [];
    const throughGh: ThroughGh = {
      root,
      github: {
        async fileOnMain(repo, path) {
          asked.push([repo, path]);
          if (onMain instanceof Error) throw onMain;
          return onMain;
        },
      },
    };
    return { throughGh, asked };
  };

  it('another model.yaml on main stops, as the comparison by git would', async () => {
    const repo = await sandbox();
    const { throughGh, asked } = through(repo.root, 'chat: openai\n');
    const found = await compareWithMain(noGit, REPO, throughGh);
    expect(asked).toEqual([[REPO, MODEL]]);
    const lines = found.stop?.split('\n') ?? [];
    expect(lines[0]).toMatch(/model\.yaml here is not the one on GitHub's main, which is what Deploy ships/);
    expect(lines.map((line) => line.trim()).filter((line) => line.startsWith('git '))).toEqual(COMMANDS);
    expect(lines.indexOf(originCheck(REPO))).toBeLessThan(lines.indexOf('  git push origin HEAD:main'));
    expect(lines.indexOf(originCheck(REPO))).toBeGreaterThan(0);
    expect(found.stop).toMatch(/also deploys by itself.*npm run portfolio -- secrets/s);
    // what else differs is still not known
    expect(found.warnings.join('\n')).toMatch(/could not be compared.*model\.yaml here differs/s);
  });

  it('the same model.yaml does not stop, and still says that nothing else could be compared', async () => {
    const repo = await sandbox();
    const found = await compareWithMain(noGit, REPO, through(repo.root, 'chat: anthropic\n').throughGh);
    expect(found.stop).toBeNull();
    expect(found.warnings).toEqual([expect.stringMatching(/could not be compared.*gh shows that content\/assistant\/model\.yaml on main is the one here/)]);
    expect(found.unchecked).toBeUndefined();
  });

  it('line endings alone are no difference', async () => {
    const repo = await sandbox();
    repo.write({ [MODEL]: 'chat: anthropic\r\nmore: 1\r\n' });
    expect((await compareWithMain(noGit, REPO, through(repo.root, 'chat: anthropic\nmore: 1\n').throughGh)).stop).toBeNull();
  });

  it('when gh fails too, or the file here cannot be read, the warning is the one without gh', async () => {
    const repo = await sandbox();
    const without = await compareWithMain(noGit, REPO);
    expect(await compareWithMain(noGit, REPO, through(repo.root, new Error('gh: HTTP 401 SENTINEL')).throughGh)).toEqual(without);
    expect(await compareWithMain(noGit, REPO, through(join(repo.root, 'nowhere'), 'chat: anthropic\n').throughGh)).toEqual(without);
    expect(without.unchecked).toContain('git push origin HEAD:main');
  });

  it('gh is not asked when git can compare, or when no repo is on record', async () => {
    const repo = await sandbox();
    const { throughGh, asked } = through(repo.root, 'chat: openai\n');
    expect(await compareWithMain(repo.git, REPO, throughGh)).toEqual({ stop: null, warnings: [] });
    expect((await compareWithMain(noGit, undefined, throughGh)).stop).toBeNull();
    expect(asked).toEqual([]);
  });
});
