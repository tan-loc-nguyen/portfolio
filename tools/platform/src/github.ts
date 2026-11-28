// The GitHub side, through `gh` (logged in by the user).
import { CliError, LOGIN_CHECK_TIMEOUT_MS, runCli, runJson, runOk, runProcess, tail, workspaceRoot, type Runner } from './run';

export type CiState = 'success' | 'failure' | 'running' | 'none';
export type Visibility = 'private' | 'public';
export type Repo = { nameWithOwner: string; owner: string; visibility: string; url: string; empty: boolean; canAdminister: boolean };

type Deps = { sleep?: (ms: number) => Promise<void>; originUrl?: () => Promise<string | null> };

const NO_REPO = /could not resolve to a repository/i;
const REPO_FIELDS = 'nameWithOwner,owner,visibility,url,isEmpty,viewerCanAdminister';
// the host has to be github.com itself, after an optional scheme and user
const GITHUB_URL = /^(?:(?:https?|ssh):\/\/(?:[^@/]*@)?(?:www\.|ssh\.)?github\.com(?::\d+)?\/|(?:[^@/:]+@)?github\.com:\/?)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;

/** `owner/name` for a github.com remote URL, else null. */
export const githubSlug = (url: string): string | null => GITHUB_URL.exec(url.trim())?.[1] ?? null;

async function gitOriginUrl(): Promise<string | null> {
  const result = await runProcess('git', ['remote', 'get-url', 'origin'], { cwd: workspaceRoot() }, 'git');
  return result.code === 0 ? result.stdout.trim() : null;
}

export const runUrl = (repo: string, id: number): string => `https://github.com/${repo}/actions/runs/${id}`;

export type RunJob = { name: string; conclusion: string };

/** The names in a `--json name` list; anything unreadable throws, because "not set" would read as safe to write. */
function namesIn(rows: unknown, what: string): string[] {
  const names = Array.isArray(rows) ? rows.map((r: { name?: unknown } | null) => r?.name) : undefined;
  if (!names?.every((name): name is string => typeof name === 'string' && name !== '')) throw new CliError(`unexpected ${what} from gh`);
  return names;
}

export function createGithub(run: Runner = runCli, deps: Deps = {}) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  const latestDispatch = async (repo: string, file: string): Promise<number | null> => {
    const runs = await runJson<Array<{ databaseId: number }>>(run, 'gh', ['run', 'list', '--repo', repo, '--workflow', file, '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId']);
    return runs[0]?.databaseId ?? null;
  };

  const set = async (kind: 'secret' | 'variable', repo: string, env: string, name: string, value: string) => {
    // no --body: gh reads the value from stdin
    const args = [kind, 'set', name, '--env', env, '--repo', repo];
    if (kind === 'variable') return void (await runOk(run, 'gh', args, { input: value }));
    // not runOk: gh could repeat the value cut short or encoded, which no redaction matches
    const { code } = await run('gh', args, { input: value, secrets: [value] });
    if (code !== 0) {
      throw new CliError(`gh secret set ${name} failed (exit ${code}). Its output is not shown, because it can repeat the value. Check that gh is logged in and has admin rights on ${repo}.`);
    }
  };

  const originUrl = deps.originUrl ?? gitOriginUrl;

  /** The named repo, or null when GitHub has none you can see. Any other failure throws. */
  const findRepo = async (slug: string): Promise<Repo | null> => {
    const result = await run('gh', ['repo', 'view', slug, '--json', REPO_FIELDS]);
    if (result.code !== 0) {
      if (NO_REPO.test(result.stderr)) return null;
      throw new CliError(`gh repo view failed (exit ${result.code}): ${tail(result.stderr.trim())}`);
    }
    const repo = JSON.parse(result.stdout) as { nameWithOwner: string; owner: { login: string }; visibility: string; url: string; isEmpty: boolean; viewerCanAdminister: boolean };
    return { nameWithOwner: repo.nameWithOwner, owner: repo.owner.login, visibility: repo.visibility, url: repo.url, empty: repo.isEmpty, canAdminister: repo.viewerCanAdminister };
  };

  return {
    async currentUser(): Promise<string> {
      return (await runOk(run, 'gh', ['api', 'user', '--jq', '.login'])).stdout.trim();
    },

    /** True when gh is logged in to github.com. */
    async loggedIn(): Promise<boolean> {
      return (await run('gh', ['auth', 'status', '--hostname', 'github.com'], { timeoutMs: LOGIN_CHECK_TIMEOUT_MS })).code === 0;
    },

    async login(): Promise<void> {
      await runOk(run, 'gh', ['auth', 'login'], { interactive: true });
    },

    findRepo,

    /** The repo `origin` points to, or null when there is none on GitHub. */
    async repoView(): Promise<Repo | null> {
      // always named: with no argument gh prefers a remote called upstream over origin
      const url = await originUrl();
      const slug = url === null ? null : githubSlug(url);
      return slug === null ? null : findRepo(slug);
    },

    /** Creates the repo for this clone and adds it as origin. It pushes nothing: gh would push the branch under its own name. */
    async createRepo(name: string, visibility: Visibility): Promise<void> {
      // gh creates the repo before it adds the remote: with an origin in place that leaves a repo no remote points to
      if ((await originUrl()) !== null) {
        throw new Error('this clone already has a remote called origin: keep it under another name with `git remote rename origin upstream`, then run this again');
      }
      await runOk(run, 'gh', ['repo', 'create', name, `--${visibility}`, '--source', '.', '--remote', 'origin']);
    },

    /** Asked first: the PUT that creates an environment also updates one, and could reset its protection rules. */
    async hasEnvironment(repo: string, env: 'production'): Promise<boolean> {
      const result = await run('gh', ['api', `repos/${repo}/environments/${env}`, '--silent']);
      if (result.code === 0) return true;
      if (result.stderr.includes('HTTP 404')) return false;
      throw new CliError(`gh api failed (exit ${result.code}): ${tail(result.stderr.trim())}`);
    },

    async ensureEnvironment(repo: string, env: 'production'): Promise<void> {
      await runOk(run, 'gh', ['api', '--method', 'PUT', `repos/${repo}/environments/${env}`]);
    },

    setSecret: (repo: string, env: string, name: string, value: string) => set('secret', repo, env, name, value),
    setVariable: (repo: string, env: string, name: string, value: string) => set('variable', repo, env, name, value),

    async listSecretNames(repo: string, env: string): Promise<string[]> {
      // read as "not set", a name would have a secret replaced without anyone asking
      return namesIn(await runJson<unknown>(run, 'gh', ['secret', 'list', '--env', env, '--repo', repo, '--json', 'name']), 'secret list');
    },

    async listVariableNames(repo: string, env: string): Promise<string[]> {
      return namesIn(await runJson<unknown>(run, 'gh', ['variable', 'list', '--env', env, '--repo', repo, '--json', 'name']), 'variable list');
    },

    /** The CI result of the commit at the tip of main. */
    async mainTipCi(repo: string): Promise<CiState> {
      const sha = (await runOk(run, 'gh', ['api', `repos/${repo}/commits/main`, '--jq', '.sha'])).stdout.trim();
      const [latest] = await runJson<Array<{ status: string; conclusion: string }>>(run, 'gh', ['run', 'list', '--repo', repo, '--workflow', 'ci.yml', '--commit', sha, '--limit', '1', '--json', 'status,conclusion']);
      if (latest === undefined) return 'none';
      if (latest.status !== 'completed') return 'running';
      return latest.conclusion === 'success' ? 'success' : 'failure';
    },

    /** A file of main, as it is there. */
    async fileOnMain(repo: string, path: string): Promise<string> {
      return (await runOk(run, 'gh', ['api', `repos/${repo}/contents/${path}?ref=main`, '-H', 'Accept: application/vnd.github.raw'], { timeoutMs: LOGIN_CHECK_TIMEOUT_MS })).stdout;
    },

    /** Starts the workflow on main and returns the id of the new run. */
    async runWorkflow(repo: string, file: string): Promise<number> {
      const before = await latestDispatch(repo, file);
      await runOk(run, 'gh', ['workflow', 'run', file, '--repo', repo, '--ref', 'main']);
      for (let attempt = 0; attempt < 30; attempt++) {
        const id = await latestDispatch(repo, file);
        if (id !== null && id !== before) return id;
        await sleep(2000);
      }
      throw new Error(`${file} was started but its run did not appear: check https://github.com/${repo}/actions`);
    },

    /** Waits for the run to finish; true when it succeeded. */
    async watchRun(repo: string, id: number): Promise<boolean> {
      if ((await run('gh', ['run', 'watch', String(id), '--repo', repo, '--exit-status'])).code === 0) return true;
      // watching can break off (network, token type) while the run is fine: ask for its result
      const { status, conclusion } = await runJson<{ status: string; conclusion: string }>(run, 'gh', ['run', 'view', String(id), '--repo', repo, '--json', 'status,conclusion']);
      if (status !== 'completed') throw new Error(`could not watch the run, which is still ${status}: follow it at ${runUrl(repo, id)}`);
      return conclusion === 'success';
    },

    /** A run whose jobs were skipped still ends as a success, so the jobs are what says something happened. */
    async runJobs(repo: string, id: number): Promise<RunJob[]> {
      const { jobs } = await runJson<{ jobs?: unknown }>(run, 'gh', ['run', 'view', String(id), '--repo', repo, '--json', 'jobs']);
      const readable = (job: Partial<RunJob> | null): job is RunJob => typeof job?.name === 'string' && typeof job.conclusion === 'string';
      if (!Array.isArray(jobs) || !jobs.every(readable)) throw new CliError('unexpected job list from gh');
      return jobs.map(({ name, conclusion }) => ({ name, conclusion }));
    },

    /** The log of the failed steps. Searched, never printed. */
    async failedLog(repo: string, id: number): Promise<string> {
      return (await runOk(run, 'gh', ['run', 'view', String(id), '--repo', repo, '--log-failed'])).stdout;
    },
  };
}

export type Github = ReturnType<typeof createGithub>;
