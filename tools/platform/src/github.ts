// The GitHub side, through `gh` (logged in by the user).
import { CliError, runCli, runJson, runOk, runProcess, workspaceRoot, type Runner } from './run';

export type CiState = 'success' | 'failure' | 'running' | 'none';
export type Visibility = 'private' | 'public';
export type Repo = { nameWithOwner: string; owner: string; visibility: string; url: string };

type Deps = { sleep?: (ms: number) => Promise<void>; originUrl?: () => Promise<string | null> };

const NO_REPO = /no git remotes found|none of the git remotes|could not resolve to a repository/i;

async function gitOriginUrl(): Promise<string | null> {
  const result = await runProcess('git', ['remote', 'get-url', 'origin'], { cwd: workspaceRoot() }, 'git');
  return result.code === 0 ? result.stdout.trim() : null;
}

export function createGithub(run: Runner = runCli, deps: Deps = {}) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  const latestDispatch = async (repo: string, file: string): Promise<number | null> => {
    const runs = await runJson<Array<{ databaseId: number }>>(run, 'gh', ['run', 'list', '--repo', repo, '--workflow', file, '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId']);
    return runs[0]?.databaseId ?? null;
  };

  const set = async (kind: 'secret' | 'variable', repo: string, env: string, name: string, value: string) => {
    // no --body: gh reads the value from stdin
    await runOk(run, 'gh', [kind, 'set', name, '--env', env, '--repo', repo], { input: value, secrets: kind === 'secret' ? [value] : [] });
  };

  return {
    async currentUser(): Promise<string> {
      return (await runOk(run, 'gh', ['api', 'user', '--jq', '.login'])).stdout.trim();
    },

    /** The repo `origin` points to, or null when there is none on GitHub. Any other failure throws. */
    async repoView(): Promise<Repo | null> {
      const args = ['repo', 'view', '--json', 'nameWithOwner,owner,visibility,url'];
      const result = await run('gh', args);
      if (result.code !== 0) {
        if (NO_REPO.test(result.stderr)) return null;
        throw new CliError(`gh repo view failed (exit ${result.code}): ${result.stderr.trim().slice(-2000)}`);
      }
      const repo = JSON.parse(result.stdout) as { nameWithOwner: string; owner: { login: string }; visibility: string; url: string };
      return { nameWithOwner: repo.nameWithOwner, owner: repo.owner.login, visibility: repo.visibility, url: repo.url };
    },

    /** Creates the repo from this clone and pushes the current branch. */
    async createRepo(name: string, visibility: Visibility): Promise<void> {
      // gh creates the repo before it adds the remote: with an origin in place that leaves an empty repo and no push
      if ((await (deps.originUrl ?? gitOriginUrl)()) !== null) {
        throw new Error('this clone already has a remote called origin: keep it under another name with `git remote rename origin upstream`, then run this again');
      }
      await runOk(run, 'gh', ['repo', 'create', name, `--${visibility}`, '--source', '.', '--remote', 'origin', '--push']);
    },

    async ensureEnvironment(repo: string, env: 'production'): Promise<void> {
      await runOk(run, 'gh', ['api', '--method', 'PUT', `repos/${repo}/environments/${env}`]);
    },

    setSecret: (repo: string, env: string, name: string, value: string) => set('secret', repo, env, name, value),
    setVariable: (repo: string, env: string, name: string, value: string) => set('variable', repo, env, name, value),

    async listSecretNames(repo: string, env: string): Promise<string[]> {
      const rows = await runJson<Array<{ name: string }>>(run, 'gh', ['secret', 'list', '--env', env, '--repo', repo, '--json', 'name']);
      return rows.map((r) => r.name);
    },

    /** The CI result of the commit at the tip of main. */
    async mainTipCi(repo: string): Promise<CiState> {
      const sha = (await runOk(run, 'gh', ['api', `repos/${repo}/commits/main`, '--jq', '.sha'])).stdout.trim();
      const [latest] = await runJson<Array<{ status: string; conclusion: string }>>(run, 'gh', ['run', 'list', '--repo', repo, '--workflow', 'ci.yml', '--commit', sha, '--limit', '1', '--json', 'status,conclusion']);
      if (latest === undefined) return 'none';
      if (latest.status !== 'completed') return 'running';
      return latest.conclusion === 'success' ? 'success' : 'failure';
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
      if (status !== 'completed') throw new Error(`could not watch the run, which is still ${status}: follow it at https://github.com/${repo}/actions/runs/${id}`);
      return conclusion === 'success';
    },
  };
}

export type Github = ReturnType<typeof createGithub>;
