// Test only: a clone with a local bare repo as its GitHub, run by the real git, apart from the user's git config.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runProcess } from './run';
import type { Git } from './shipped';

const dirs: string[] = [];
export const removeSandboxes = () => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export async function gitSandbox(repo: string, files: Record<string, string>) {
  const base = mkdtempSync(join(tmpdir(), 'sandbox-'));
  dirs.push(base);
  const config = join(base, 'gitconfig');
  writeFileSync(config, '[user]\n\tname = t\n\temail = t@localhost\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n');
  const isolated = { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  const bare = join(base, 'github.git');

  /** The clone's git as the CLI is given it; only the address origin reports is GitHub's. */
  const gitIn = (cwd: string): Git => async (args, opts) =>
    args.join(' ') === 'remote get-url origin'
      ? { stdout: `https://github.com/${repo}.git\n`, stderr: '', code: 0 }
      : runProcess('git', args, { cwd, ...opts, env: { ...isolated, ...opts?.env } }, 'git');

  const must = async (cwd: string, ...args: string[]) => {
    const result = await runProcess('git', args, { cwd, env: isolated }, 'git');
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };

  const write = (root: string, more: Record<string, string>) => {
    for (const [path, text] of Object.entries(more)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  };

  const root = join(base, 'clone');
  mkdirSync(bare);
  mkdirSync(root);
  await must(bare, 'init', '--bare', '--quiet');
  await must(root, 'init', '--quiet');
  write(root, { '.gitignore': '.portfolio/\npackages/shared/src/generated/\n.env*\n', ...files });
  await must(root, 'add', '-A');
  await must(root, 'commit', '--quiet', '-m', 'first');
  await must(root, 'remote', 'add', 'origin', bare);
  await must(root, 'push', '--quiet', 'origin', 'HEAD:main');

  const run = (...args: string[]) => must(root, ...args);

  return {
    root,
    bare,
    git: gitIn(root),
    run,
    write: (more: Record<string, string>) => write(root, more),
    /** Commits everything and pushes it to main, as the user is told to. */
    async push() {
      await run('add', '-A');
      await run('commit', '--quiet', '-m', 'next');
      await run('push', '--quiet', 'origin', 'HEAD:main');
    },
    /** A commit that reaches main from elsewhere, so this clone does not have it. */
    async pushElsewhere(more: Record<string, string>) {
      const other = join(base, 'elsewhere');
      await must(base, 'clone', '--quiet', bare, other);
      write(other, more);
      await must(other, 'add', '-A');
      await must(other, 'commit', '--quiet', '-m', 'elsewhere');
      await must(other, 'push', '--quiet', 'origin', 'HEAD:main');
    },
    onMain: (path: string) => must(bare, 'show', `main:${path}`),
    /** What the comparison must leave as it was. */
    snapshot: async () => [await run('for-each-ref'), await run('symbolic-ref', 'HEAD'), await run('rev-parse', 'HEAD'), await run('status', '--porcelain')].join('\n'),
  };
}
