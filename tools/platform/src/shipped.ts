// Deploy ships GitHub's main, not this clone: this compares the two, and commits, pushes and moves no ref.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { portfolioCommand } from './commands';
import { githubSlug, type Github } from './github';
import type { CliResult } from './run';

export type Git = (args: string[], opts?: { env?: Record<string, string>; timeoutMs?: number }) => Promise<CliResult>;

export type MainCheck = {
  /** Set when model.yaml differs, so no Deploy may start from here: what to type. */
  stop: string | null;
  /** Empty only when main is known to hold what this clone has. */
  warnings: string[];
  /** Set when the comparison with a saved repo could not be made: what to type before a deploy. */
  unchecked?: string;
};

const MODEL = 'content/assistant/model.yaml';
const COMMIT = [`git add ${MODEL}`, 'git commit -m "chore: choose the chat model"'];
const PUSH = 'git push origin HEAD:main';
const byYourself = (commands: string[]) => ['Run this yourself (nothing here commits, pulls or pushes for you):', ...commands.map((command) => `  ${command}`)];
const NOT_MAINS = `${MODEL} here is not the one on GitHub's main, which is what Deploy ships: it would deploy main's chat provider and model, while the secrets and evals follow this clone's.`;
const deploysByItself = () =>
  `Once the production secrets are set, that push also deploys by itself after CI passes, so the chat function must have the key of the provider in that file first: \`${portfolioCommand('secrets')}\`.`;

/** Goes with every \`git push\` this CLI suggests: a push reaches whatever origin is, which may not be the saved repo. */
export const originCheck = (repo: string | undefined): string =>
  repo === undefined
    ? `First check \`git remote -v\`: both \`origin\` lines (fetch and push) must be your own repo (none is on record yet: \`${portfolioCommand('github')}\`). If not, do not push until you have fixed that.`
    : `First check \`git remote -v\`: both \`origin\` lines (fetch and push) must be ${repo}. If not, do not push until you have fixed that (\`git remote set-url origin https://github.com/${repo}.git\`, or \`git remote add origin https://github.com/${repo}.git\` if there is none; also remove any other push URL).`;

const beforeDeploy = (repo: string) => [
  `Before you deploy, commit and push ${MODEL}, so that GitHub's main has your file (if it is already committed, only the push is needed).`,
  originCheck(repo),
  ...byYourself([...COMMIT, PUSH]),
].join('\n');
const modelWarning = (repo: string) =>
  `${MODEL} here differs from GitHub's main, so Deploy would ship main's chat provider and model, not this clone's. ${originCheck(repo)} Then, after the secrets step, commit it and \`${PUSH}\``;

// what shapes the live chat and its evals: content, the chat core, content:build, the function, the database and the deploy itself
const SHIPPED = [
  'content/assistant',
  'packages/shared/src',
  'tools/content/src',
  'supabase/config.toml',
  'supabase/functions',
  'supabase/migrations',
  'vercel.json',
  '.github/workflows/deploy.yml',
  '.github/actions',
  ':(exclude,glob)**/*.test.ts',
  ':(exclude,glob)**/testkit.ts',
  ':(exclude,glob)**/__fixtures__/**',
  ':(exclude)supabase/functions/chat/integration',
];

const LOOK_MS = 30_000;
const FETCH_MS = 60_000;
const NAMED = 5;

/** So that git fails rather than waits for a password, a credential window or a key passphrase. */
export async function unattendedGitEnv(git: Git): Promise<Record<string, string>> {
  const env = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  // GIT_SSH_COMMAND overrides git config, so the user's own command is carried into it
  const own = process.env['GIT_SSH_COMMAND'] || (await git(['config', '--get', 'core.sshCommand'])).stdout.trim();
  // a GIT_SSH program (plink, say) may not take ssh options
  if (!own && process.env['GIT_SSH']) return env;
  return { ...env, GIT_SSH_COMMAND: `${own || 'ssh'} -o BatchMode=yes` };
}

/** A reason that is safe to show: git's own output can hold a remote's address, and a token in it. */
class Unknown extends Error {}

/** What git printed; any failure means nothing is known. */
async function read(git: Git, args: string[], opts?: Parameters<Git>[1]): Promise<string> {
  const result = await git(args, opts);
  if (result.code !== 0) throw new Unknown(`git ${args[0]} failed`);
  return result.stdout;
}

/** The commit at the tip of main on GitHub, with its files fetched into this clone and nothing else changed. */
async function mainCommit(git: Git, repo: string): Promise<string> {
  const origin = await git(['remote', 'get-url', 'origin']);
  if (origin.code !== 0 || githubSlug(origin.stdout)?.toLowerCase() !== repo.toLowerCase()) throw new Unknown(`origin is not ${repo}`);
  const env = await unattendedGitEnv(git);
  const listed = await read(git, ['ls-remote', 'origin', 'refs/heads/main'], { env, timeoutMs: LOOK_MS }).catch(() => {
    throw new Unknown('GitHub could not be read: offline, or git could not log in without asking');
  });
  const commit = /^([0-9a-f]{40,64})\trefs\/heads\/main$/m.exec(listed)?.[1];
  if (!commit) throw new Unknown('GitHub has no main branch yet');
  const here = async () => (await git(['cat-file', '-e', `${commit}^{commit}`])).code === 0;
  if (!(await here())) {
    // no ref, remote-tracking ref or FETCH_HEAD is written: only the objects arrive
    await read(git, ['fetch', '--quiet', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', 'origin', 'refs/heads/main'], { env, timeoutMs: FETCH_MS });
    if (!(await here())) throw new Unknown('main changed while it was being read');
  }
  return commit;
}

/** The shipped files that differ between that commit and the working tree, uncommitted and untracked ones included. */
async function differing(git: Git, commit: string): Promise<string[]> {
  // with GIT_LITERAL_PATHSPECS set, the patterns would be taken for file names and silently match nothing
  const opts = { env: { GIT_LITERAL_PATHSPECS: '0' } };
  const changed = await read(git, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--relative', commit, '--', ...SHIPPED], opts);
  const untracked = await read(git, ['ls-files', '-z', '--others', '--exclude-standard', '--', ...SHIPPED], opts);
  return [...new Set(`${changed}${untracked}`.split('\0').filter(Boolean))].sort();
}

/** What gets this clone's model.yaml and main to agree; the user runs it, never this. */
async function howToShip(git: Git, commit: string, repo: string): Promise<string> {
  const uncommitted = (await read(git, ['diff', '--name-only', 'HEAD', '--', MODEL])).trim() !== '';
  const holds = async (older: string, newer: string) => (await git(['merge-base', '--is-ancestor', older, newer])).code === 0;
  const pushable = await holds(commit, 'HEAD');
  // behind main with no commit or change of its own: there is nothing to push
  const onlyBehind = !pushable && !uncommitted && (await holds('HEAD', commit));
  const commands = [
    ...(uncommitted ? COMMIT : []),
    ...(pushable ? [] : ['git pull --no-rebase origin main']),
    ...(onlyBehind ? [] : [PUSH]),
  ];
  return [
    NOT_MAINS,
    ...(pushable ? [] : ["GitHub's main has commits this clone does not have, so they come first (if model.yaml conflicts, keep the one you want)."]),
    ...(onlyBehind ? [] : [originCheck(repo)]),
    ...byYourself(commands),
    ...(onlyBehind ? [] : [deploysByItself()]),
  ].join('\n');
}

/** For when git cannot compare: gh reads main's model.yaml, and this clone's is read from `root`. */
export type ThroughGh = { root: string; github: Pick<Github, 'fileOnMain'> };

const lines = (text: string) => text.replace(/\r\n?/g, '\n');

/** Whether main's model.yaml, as gh reads it, is this clone's; any failure throws. */
async function sameModelThroughGh({ root, github }: ThroughGh, repo: string): Promise<boolean> {
  return lines(await github.fileOnMain(repo, MODEL)) === lines(readFileSync(join(root, MODEL), 'utf8'));
}

/** The stop of the normal path, without what only git knows: whether the file is committed, and whether main is ahead. */
const howToShipUnseen = (repo: string) => [
  NOT_MAINS,
  'gh read the file on main, as git could not compare: if it is already committed here, only the push is needed, and if the push is refused, `git pull --no-rebase origin main` comes first.',
  originCheck(repo),
  ...byYourself([...COMMIT, PUSH]),
  deploysByItself(),
].join('\n');

const named = (files: string[]) => `${files.slice(0, NAMED).join(', ')}${files.length > NAMED ? ` and ${files.length - NAMED} more` : ''}`;

export async function compareWithMain(git: Git, repo: string | undefined, throughGh?: ThroughGh): Promise<MainCheck> {
  const uncompared = (why: string) => `what GitHub's main would deploy could not be compared with this clone (${why})`;
  const unknown = (why: string): MainCheck => ({ stop: null, warnings: [uncompared(why)], ...(repo !== undefined && { unchecked: beforeDeploy(repo) }) });
  if (repo === undefined) return unknown(`no GitHub repo is on record: ${portfolioCommand('github')}`);
  try {
    const commit = await mainCommit(git, repo);
    const files = await differing(git, commit);
    const others = files.filter((file) => file !== MODEL);
    const model = files.includes(MODEL);
    return {
      stop: model ? await howToShip(git, commit, repo) : null,
      warnings: [
        ...(model ? [modelWarning(repo)] : []),
        ...(others.length > 0
          ? [`GitHub's main differs from this clone in ${named(others)} (not committed, not pushed, or main is ahead): Deploy ships main, so what is checked here may not be what goes live`]
          : []),
      ],
    };
  } catch (error) {
    const why = error instanceof Unknown ? error.message : 'git could not run';
    const same = throughGh && (await sameModelThroughGh(throughGh, repo).catch(() => undefined));
    if (same === undefined) return unknown(why);
    // the other shipped files stay unknown either way
    if (same) return { stop: null, warnings: [uncompared(`${why}; gh shows that ${MODEL} on main is the one here, and nothing else is known`)] };
    return { stop: howToShipUnseen(repo), warnings: [uncompared(why), modelWarning(repo)] };
  }
}
