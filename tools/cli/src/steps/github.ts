// The fork's own GitHub repo. A new repo rather than a GitHub fork, because a fork of a public repo has to stay public.
import { lstatSync } from 'node:fs';
import { basename, join } from 'node:path';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { githubSlug, type Repo, type Visibility } from '@portfolio/platform-tools/github';
import { readState, writeState } from '@portfolio/platform-tools/state';
import { confirmed, IncompleteError, MissingFlagError, UsageError, type Context, type Flags, type Step, type StepStatus } from '../step';

const VISIBILITIES: Visibility[] = ['private', 'public'];
// on GitHub Free a private repo has no environments, and the deploy secrets all go into one
const PRIVATE_NOTE = 'deploys need GitHub Pro or Team on a private repo';
const REPO_NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/;
const DOT_GIT = /\.git$/i;
// the repo would not get the name that is shown and checked
const DOT_GIT_RULE = 'GitHub drops a trailing .git from a repo name, so choose a name without it.';
const dotGitRefusal = (name: string) => `'${name}' ends in .git. ${DOT_GIT_RULE}`;
// any capitals: macOS and Windows folders do not mind them
const PERSONAL = [':(icase)data/personal'];
// `*` stops at a slash, so what is inside a folder with such a name needs the second pattern
const ENV_FILES = [':(icase,glob)**/.env*', ':(icase,glob)**/.env*/**', ':(exclude,icase,glob)**/.env.example'];

// with GIT_LITERAL_PATHSPECS set, ls-files and log take patterns for file names and silently find nothing (check-ignore fails)
const PATTERNS = { env: { GIT_LITERAL_PATHSPECS: '0' } };

const quoted = (pathspecs: string[]) => pathspecs.map((pathspec) => `"${pathspec}"`).join(' ');
// -f because an env file is often edited after its commit; with --cached nothing on disk is touched
const NEW_HISTORY = `To remove them from the history, start a new one (the files stay on your disk): run \`git checkout --orphan clean-start\`, then \`git rm -r -f --cached --ignore-unmatch ${quoted(PERSONAL)}\`, then \`git rm -r -f --cached --ignore-unmatch ${quoted(ENV_FILES)}\`, then \`git commit -m "Initial commit"\`. Keep \`data/personal/\`, \`.env*\` and \`!.env.example\` in .gitignore.`;
const ROTATE = 'Also rotate every key that was ever in those env files (make a new one and revoke the old one): other copies of the old history may exist.';

/** A remote URL can carry a token. */
const hideCredentials = (text: string) => text.replace(/\/\/[^/@\s]+@/g, '//***@');

const messageOf = (error: unknown) => hideCredentials(error instanceof Error ? error.message : String(error));

const isMine = (repo: Repo, me: string) => repo.owner.toLowerCase() === me.toLowerCase();

/** git cannot look through a link, so it cannot say what is behind it or whether that is ignored. */
const linkedDataPath = (root: string) => ['data', 'data/personal'].find((path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink());

const linkedWarning = (path: string) => `${path} is a symbolic link, so git cannot check that data/personal is ignored or left out of a push`;

export async function warnIfPersonalDataNotIgnored(ctx: Context): Promise<void> {
  const linked = linkedDataPath(ctx.root);
  if (linked) {
    // check-ignore exits 128 here
    ctx.log(`WARNING: ${linkedWarning(linked)}. See that neither the link nor what it points to is committed (\`git status\`), or replace it with a real folder.`);
    return;
  }
  // the slash matters: without it a folder that does not exist yet never matches `data/personal/`
  const result = await ctx.git(['check-ignore', '-q', 'data/personal/'], PATTERNS);
  if (result.code === 0) return;
  if (result.code !== 1) throw new Error(`git check-ignore failed: ${result.stderr.trim()}`);
  ctx.log(
    'WARNING: data/personal is not ignored by git, so your private data could be committed and pushed. Add the line `data/personal/` to .gitignore. If the line is there, files in that folder are already committed: run `git rm -r --cached data/personal` and commit (earlier commits still hold them).',
  );
}

async function remoteUrl(ctx: Context, name: string): Promise<string | null> {
  const result = await ctx.git(['remote', 'get-url', name]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/** What git printed; a failure throws, so it can never read as "nothing there". */
async function gitOk(ctx: Context, args: string[], opts?: Parameters<Context['git']>[1]): Promise<string> {
  const result = await ctx.git(args, opts);
  if (result.code !== 0) throw new IncompleteError(hideCredentials(`git ${args[0]} ${args[1]} failed (exit ${result.code}): ${result.stderr.trim()}`));
  return result.stdout.trim();
}

async function currentBranch(ctx: Context): Promise<string> {
  const result = await ctx.git(['symbolic-ref', '-q', '--short', 'HEAD']);
  if (result.code === 0) return result.stdout.trim();
  if (result.code !== 1) throw new Error(`git symbolic-ref failed: ${result.stderr.trim()}`);
  throw new IncompleteError('HEAD is detached, so there is no branch to push. Switch to one (`git switch <branch>`, or `git switch -c <new-name>` to keep what is checked out), then run this step again.');
}

/** Where git saw these paths: in the index, else in the history of `commit`; null when in neither. */
async function seen(ctx: Context, commit: string, pathspecs: string[]): Promise<string | null> {
  if ((await gitOk(ctx, ['ls-files', '--', ...pathspecs], PATTERNS)) !== '') return 'tracked by git';
  // --full-history: without it a merged side branch drops out of the answer, although it is pushed
  const found = await gitOk(ctx, ['--no-replace-objects', 'log', '-1', '--format=%h', '--full-history', commit, '--', ...pathspecs], PATTERNS);
  return found === '' ? null : `in the history that would be pushed (see commit ${found})`;
}

/** check-ignore is not enough: a file removed with `git rm --cached` is still in the history that gets pushed. */
async function checkPrivateFiles(ctx: Context, commit: string, slug: string, visibility: string): Promise<void> {
  const linked = linkedDataPath(ctx.root);
  const data = await seen(ctx, commit, PERSONAL);
  const env = await seen(ctx, commit, ENV_FILES);
  const found = [...(linked ? [linkedWarning(linked)] : []), ...(data ? [`data/personal is ${data}`] : []), ...(env ? [`an env file (not .env.example) is ${env}`] : [])];
  if (found.length === 0) return;
  const fix = [
    ...(data || env ? [NEW_HISTORY] : []),
    ...(env ? [ROTATE] : []),
    ...(linked ? [`Replace the link ${linked} with a real folder.`] : []),
  ].join(' ');
  if (visibility === 'private') {
    ctx.log(`WARNING: ${found.join('; ')}. ${slug} is private; never make it public like this. ${fix}`);
    return;
  }
  throw new IncompleteError(
    `${found.join('; ')}, and ${slug} is ${visibility}. Publishing private data or keys cannot be undone, so nothing was changed or pushed. Removing the files is not enough, because earlier commits keep them. Use a private repo, or fix this and run this step again. ${fix}`,
  );
}

async function currentHead(ctx: Context): Promise<{ branch: string; commit: string }> {
  const branch = await currentBranch(ctx);
  return { branch, commit: await gitOk(ctx, ['rev-parse', '--verify', 'HEAD']) };
}

/** What a yes was given for. */
type Approved = { slug: string; visibility: string; branch: string; commit: string };

/** A prompt or gh can take minutes, and another terminal can commit or switch meanwhile. */
async function assertSameHead(ctx: Context, approved: Approved): Promise<void> {
  const now = await currentHead(ctx);
  if (now.branch !== approved.branch || now.commit !== approved.commit) {
    throw new IncompleteError(`Your branch or HEAD changed while this step was running (it was ${approved.branch} at ${approved.commit.slice(0, 7)}), so nothing was pushed. Run this step again to check what is there now.`);
  }
}

/** The one gate before a push, passed before any remote changes. `first` is what happens before the push. */
async function confirmPush(ctx: Context, flags: Flags, target: { slug: string; visibility: string }, first: string[] = []): Promise<Approved> {
  const { slug } = target;
  const visibility = target.visibility.toLowerCase();
  const asked = flags['visibility'];
  if (asked !== undefined && asked !== visibility) {
    throw new UsageError(`${slug} is ${visibility}, but you passed --visibility ${asked}. Nothing was changed or pushed. Change the repo's visibility on GitHub, or pass the one it has if that is what you want.`);
  }
  // the checks below start from this folder, but a push sends the whole repository
  const below = await gitOk(ctx, ['rev-parse', '--show-prefix']);
  if (below !== '') {
    throw new IncompleteError(`This project is not at the top of its git repository (it is in ${below}), so a push would send files that are not checked. Nothing was changed or pushed. Give the project its own repository, then run this step again.`);
  }
  // read first, so what is checked, shown and pushed is one commit
  const approved = { slug, visibility, ...(await currentHead(ctx)) };
  await checkPrivateFiles(ctx, approved.commit, slug, visibility);
  // publishing without a person watching has to be asked for by name
  if (visibility !== 'private' && !ctx.interactive && asked !== 'public') {
    if (visibility !== 'public') throw new IncompleteError(`${slug} is ${visibility}, not private, so pushing to it needs your answer: run \`${portfolioCommand()}\` in a terminal.`);
    throw new MissingFlagError('--visibility public', `${slug} is public, so anyone can read what is pushed`);
  }
  const warning = visibility === 'public' ? ' Anyone will be able to read it.' : visibility === 'private' ? ` Note: ${PRIVATE_NOTE}.` : '';
  const plan = `This will ${[...first, `push your branch ${approved.branch} to the ${visibility} repo ${slug} as main`].join(', ')}.${warning}`;
  if (flags['yes'] === true) ctx.log(plan);
  // it writes to a real account, so Enter alone is a no
  if (!(await confirmed(ctx, flags, `${plan} Continue?`, false))) throw new IncompleteError('Nothing was changed or pushed.');
  await assertSameHead(ctx, approved);
  return approved;
}

/** Without a terminal git must fail rather than wait for a password, a credential window or a key passphrase. */
async function unattendedEnv(ctx: Context): Promise<Record<string, string>> {
  const env = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  // GIT_SSH_COMMAND overrides git config, so the user's own command is carried into it
  const own = process.env['GIT_SSH_COMMAND'] || (await ctx.git(['config', '--get', 'core.sshCommand'])).stdout.trim();
  // a GIT_SSH program (plink, say) may not take ssh options
  if (!own && process.env['GIT_SSH']) return env;
  return { ...env, GIT_SSH_COMMAND: `${own || 'ssh'} -o BatchMode=yes` };
}

/** What GitHub says now: the yes was for this name, shown with this visibility, and an empty repo. */
async function assertRepoAsApproved(ctx: Context, { slug, visibility }: Approved): Promise<void> {
  const now = await ctx.github.findRepo(slug);
  let changed: string | null = null;
  if (!now) changed = `${slug} cannot be found on GitHub`;
  else if (now.nameWithOwner.toLowerCase() !== slug.toLowerCase()) changed = `${slug} now leads to ${now.nameWithOwner}`;
  else if (now.visibility.toLowerCase() !== visibility) changed = `${slug} is ${now.visibility.toLowerCase()}, not ${visibility} as shown`;
  else if (!now.empty) changed = `${slug} is no longer empty`;
  if (changed) throw new IncompleteError(`${changed}. Nothing was pushed: run this step again to see what is there now.`);
}

/** git pushes to origin's push addresses, which can differ from the address the repo was looked up by. */
async function assertPushesTo(ctx: Context, slug: string): Promise<void> {
  const targets = (await gitOk(ctx, ['remote', 'get-url', '--push', '--all', 'origin'])).split('\n');
  if (targets.some((url) => githubSlug(url)?.toLowerCase() !== slug.toLowerCase())) {
    throw new IncompleteError(
      `origin's push address is not ${slug}, so nothing was pushed (see \`git remote -v\`). If origin uses an old name of it, run \`git remote set-url origin https://github.com/${slug}.git\`. If another push address is set, remove it with \`git config --unset-all remote.origin.pushurl\`.`,
    );
  }
}

/** Pushes the approved commit, as main (CI, Deploy and the deploy hook run from it), to the approved repo and no other. */
async function push(ctx: Context, approved: Approved): Promise<void> {
  const { slug, branch, commit } = approved;
  const options = ctx.interactive ? { interactive: true } : { env: await unattendedEnv(ctx) };
  // after the last prompt, and after gh: the network look first, so the local ones are the latest
  await assertRepoAsApproved(ctx, approved);
  await assertSameHead(ctx, approved);
  await assertPushesTo(ctx, slug);
  // by id: a commit made after the check above is not sent
  await gitOk(ctx, ['push', 'origin', `${commit}:refs/heads/main`], options);
  // `push -u` cannot set it for a commit id
  const upstream = await ctx.git(['branch', '--set-upstream-to=origin/main', branch]);
  if (upstream.code !== 0) ctx.log(`Pushed, but ${branch} does not track origin/main yet: run \`git branch --set-upstream-to=origin/main ${branch}\`.`);
}

const record = (ctx: Context, repo: Repo) => void writeState(ctx.root, { github: { repo: repo.nameWithOwner } });

/** `repo` is the one to use: finish a push that never happened, and record it. */
async function keep(ctx: Context, flags: Flags, repo: Repo): Promise<void> {
  if (repo.empty) {
    // origin may still use an old name that GitHub redirects: say so before asking about the new one
    await assertPushesTo(ctx, repo.nameWithOwner);
    await push(ctx, await confirmPush(ctx, flags, { slug: repo.nameWithOwner, visibility: repo.visibility }));
  } else {
    const visibility = repo.visibility.toLowerCase();
    ctx.log(`origin is ${repo.nameWithOwner} (${visibility}): keeping it.${visibility === 'private' ? ` Note: ${PRIVATE_NOTE}.` : ''}`);
  }
  record(ctx, repo);
}

function checkFlags(flags: Flags): void {
  const { visibility, name } = flags;
  if (visibility !== undefined && !VISIBILITIES.includes(visibility as Visibility)) throw new UsageError('--visibility is private or public');
  // a refused value is not repeated: it may be a secret pasted after the wrong flag
  if (typeof name === 'string' && !REPO_NAME.test(name)) throw new UsageError('--name is a repo name on your own account (letters, digits, - _ .)');
  if (typeof name === 'string' && DOT_GIT.test(name)) throw new UsageError(`--name ends in .git. ${DOT_GIT_RULE}`);
}

async function chooseName(ctx: Context, flags: Flags): Promise<string> {
  if (typeof flags['name'] === 'string') return flags['name'];
  const folder = basename(ctx.root).replace(/[^A-Za-z0-9_.]+/g, '-').replace(/^-+|-+$/g, '').replace(DOT_GIT, '') || 'portfolio';
  if (!ctx.interactive) return folder;
  const name = await ctx.ui.text('Name for your new GitHub repo', folder);
  if (!REPO_NAME.test(name)) throw new IncompleteError(`'${name}' is not a repo name: use letters, digits, - _ .`);
  if (DOT_GIT.test(name)) throw new IncompleteError(dotGitRefusal(name));
  return name;
}

async function chooseVisibility(ctx: Context, flags: Flags): Promise<Visibility> {
  if (flags['visibility'] !== undefined) return flags['visibility'] as Visibility;
  if (!ctx.interactive) throw new MissingFlagError('--visibility private|public', `needed to create the repo (${PRIVATE_NOTE})`);
  return ctx.ui.select<Visibility>('Who can see the repo?', [
    { value: 'private', label: `Private (${PRIVATE_NOTE})` },
    { value: 'public', label: 'Public', hint: 'anyone can read the code' },
  ]);
}

/** Creates the user's repo (or reuses an empty one of that name) and pushes, keeping any old origin as `upstream`. */
async function createOwn(ctx: Context, flags: Flags, me: string): Promise<void> {
  const origin = await remoteUrl(ctx, 'origin');
  if (origin !== null && (await remoteUrl(ctx, 'upstream')) !== null) {
    throw new IncompleteError(`origin has to be renamed, but a remote called upstream already exists. Rename or remove one of them yourself (see \`git remote -v\`), then run this step again.`);
  }
  const name = await chooseName(ctx, flags);
  const slug = `${me}/${name}`;
  const existing = await ctx.github.findRepo(slug);
  // GitHub answers for a repo's old name with the repo it became
  if (existing && existing.nameWithOwner.toLowerCase() !== slug.toLowerCase()) {
    throw new IncompleteError(`${slug} now leads to ${existing.nameWithOwner}, a repo that was renamed or moved, so nothing was changed. Choose another name (--name). If ${existing.nameWithOwner} is your copy of this project, make it origin yourself and run this step again.`);
  }
  if (existing && !existing.empty) {
    throw new IncompleteError(`${slug} already exists and has commits. Choose another name (--name). If it already is your copy of this project, point origin at ${existing.url} yourself and run this step again.`);
  }
  const visibility = existing ? existing.visibility.toLowerCase() : await chooseVisibility(ctx, flags);
  const approved = await confirmPush(ctx, flags, { slug, visibility }, [
    ...(origin === null ? [] : ['rename the remote origin to upstream']),
    existing ? `connect the empty repo ${slug} as origin` : `create the ${visibility} repo ${slug}`,
  ]);

  if (origin !== null) await gitOk(ctx, ['remote', 'rename', 'origin', 'upstream']);
  let created: Repo;
  try {
    if (existing) await gitOk(ctx, ['remote', 'add', 'origin', `${existing.url}.git`]);
    else await ctx.github.createRepo(name, visibility as Visibility);
    // origin has to have ended up on a repo of yours
    const found = await ctx.github.repoView();
    if (!found || !isMine(found, me)) throw new IncompleteError(`origin does not point to a repo of ${me}, so nothing was pushed: check \`git remote -v\`.`);
    await push(ctx, approved);
    created = found;
  } catch (error) {
    let rollback = '';
    // with no new origin, the clone goes back to how it was
    try {
      if (origin !== null && (await remoteUrl(ctx, 'origin')) === null) await gitOk(ctx, ['remote', 'rename', 'upstream', 'origin']);
    } catch (failure) {
      rollback = `\nPutting origin back failed too: ${messageOf(failure)}\nYour old origin is still there as upstream. To restore it: \`git remote rename upstream origin\`.`;
    }
    throw new IncompleteError(
      `${messageOf(error)}\nTo carry on, run \`${portfolioCommand('github', '--name', name)}\` (add --yes and --visibility without a terminal), or \`${portfolioCommand()}\` and give the same name. If ${slug} was created, it is reused.${rollback}`,
    );
  }
  record(ctx, created);
  ctx.log(`Your repo: ${created.url}`);
}

export const githubStep: Step = {
  id: 'github',
  title: 'GitHub repo',
  options: { name: { type: 'string' }, visibility: { type: 'string' }, 'keep-origin': { type: 'boolean' } },

  async detect(ctx): Promise<StepStatus> {
    const me = await ctx.github.currentUser();
    const repo = await ctx.github.repoView();
    const recorded = repo !== null && readState(ctx.root).github?.repo === repo.nameWithOwner;
    // an organisation repo counts only once chosen
    if (!repo || !(isMine(repo, me) || (repo.canAdminister && recorded))) return 'todo';
    if (repo.empty || !recorded) return 'partial';
    // a done step is skipped, and .gitignore can lose the line at any time
    await warnIfPersonalDataNotIgnored(ctx);
    return 'done';
  },

  async run(ctx, flags) {
    checkFlags(flags);
    // before anything can be pushed
    await warnIfPersonalDataNotIgnored(ctx);
    const me = await ctx.github.currentUser();
    const repo = await ctx.github.repoView();
    if (repo && isMine(repo, me)) return keep(ctx, flags, repo);
    if (flags['keep-origin'] === true) {
      if (!repo?.canAdminister) throw new UsageError('--keep-origin works only when origin is a GitHub repo you can administer');
      return keep(ctx, flags, repo);
    }
    if (repo?.canAdminister) {
      if (readState(ctx.root).github?.repo === repo.nameWithOwner) return keep(ctx, flags, repo);
      if (ctx.interactive) {
        const choice = await ctx.ui.select(`origin is ${repo.nameWithOwner}. You can administer it, but ${me} does not own it. Use it as your repo?`, [
          { value: 'keep', label: `Keep ${repo.nameWithOwner}` },
          { value: 'create', label: `Create my own repo under ${me}` },
        ]);
        if (choice === 'keep') return keep(ctx, flags, repo);
      } else if (flags['visibility'] === undefined) {
        throw new MissingFlagError('--keep-origin', `origin is ${repo.nameWithOwner}, which you can administer but do not own. Pass --keep-origin to use it, or --visibility private|public --yes to create your own`);
      }
    }
    const origin = await remoteUrl(ctx, 'origin');
    if (origin === null) ctx.log('This clone has no origin remote.');
    else ctx.log(repo ? `origin is ${repo.nameWithOwner}, which ${me} does not own.` : `origin (${hideCredentials(origin)}) is not a GitHub repo that ${me} can see.`);
    return createOwn(ctx, flags, me);
  },
};
