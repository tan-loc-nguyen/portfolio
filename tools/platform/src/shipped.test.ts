// What GitHub's main will deploy against what this clone has, with the real git and a local bare repo as GitHub.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitSandbox, removeSandboxes } from './gitSandbox';
import { compareWithMain, type Git } from './shipped';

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
