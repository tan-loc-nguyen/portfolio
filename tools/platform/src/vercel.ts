// The Vercel side: the CLI for changes, and `vercel api` (the same login) for reads, whose JSON is the documented REST shape.
import { toolCommand } from './commands';
import { CliError, CliTimeoutError, LOGIN_CHECK_TIMEOUT_MS, runCli, runJson, runOk, tail, type Runner } from './run';

export type VercelProject = { projectId: string; orgId: string; name: string };
export type DeployHook = { id: string; name: string; ref: string; url: string };
/** The repo a project builds from; `repo` is `owner/name` on GitHub, else only what kind it is. */
export type GitLink = { type: string; repo: string; productionBranch: string | null };
/** Where the CLI creates and lists projects; `orgId` is null for a personal account without a team. */
export type VercelScope = { orgId: string | null; label: string };

type RawLink = { type?: string; org?: string; repo?: string; productionBranch?: string; deployHooks?: DeployHook[] };
type RawProject = { id: string; name: string; accountId: string; link?: RawLink };
type ApiError = { code?: string; message?: string };
type RawDomain = { name: string; verified?: boolean; redirect?: string | null; gitBranch?: string | null };

/** Commands act on this project without writing a .vercel link file. */
const projectEnv = (project: VercelProject) => ({ VERCEL_ORG_ID: project.orgId, VERCEL_PROJECT_ID: project.projectId });

/** Team scope goes in the query; a personal account has none. */
function withScope(path: string, orgId: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ ...(orgId.startsWith('team_') && { teamId: orgId }), ...extra }).toString();
  return query === '' ? path : `${path}${path.includes('?') ? '&' : '?'}${query}`;
}

const unexpected = (what: string) => new CliError(`unexpected ${what} reply from the Vercel CLI`);

function toProject(raw: RawProject): VercelProject {
  if (typeof raw?.id !== 'string' || typeof raw.accountId !== 'string' || typeof raw.name !== 'string') throw unexpected('project');
  return { projectId: raw.id, orgId: raw.accountId, name: raw.name };
}

const HOOK_URL = /https:\/\/api\.vercel\.com\/v1\/integrations\/deploy\/[^\s"'\\]+/g;

// a hook URL is a secret that is only known after the call, so the runner cannot redact it
const hideHookUrls = (text: string) => text.replace(HOOK_URL, '***');

// a 4xx makes `vercel api` exit 1 with nothing on stdout and `Error: <message> (<status>)` on stderr
const REFUSAL_STATUS = /Error:.*\((\d{3})\)\s*$/m;
const REFUSAL_CODES: Record<string, string> = { '403': 'forbidden', '404': 'not_found' };

// one segment of an API path or a CLI argument: nothing that adds to the path or reads as a flag
const PROJECT_ID_OR_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[A-Za-z0-9._-]+$/;

function assertDomain(domain: string): void {
  if (!/^([a-z0-9-]+\.)+[a-z0-9-]+$/i.test(domain)) throw new Error(`'${domain}' is not a domain name`);
}

// without a working login the CLI can start one of its own and wait, with the URL in output nobody sees
const CALL_TIMEOUT_MS = 90_000;

/** Every call gets a time limit, except an interactive one and one that brings its own. */
function timed(base: Runner): Runner {
  return async (tool, args, opts = {}) => {
    if (opts.interactive || opts.timeoutMs !== undefined) return base(tool, args, opts);
    try {
      return await base(tool, args, { ...opts, timeoutMs: CALL_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof CliTimeoutError)) throw error;
      // the CLI also waits, silently, when Vercel answers 429
      throw new CliTimeoutError(
        `${error.message}. Either the Vercel CLI is not logged in (\`${toolCommand('vercel', 'login')}\`), or Vercel told it to wait (HTTP 429, too many requests): then wait a few minutes and run this again.`,
      );
    }
  };
}

export function createVercel(deps: { run?: Runner } = {}) {
  const run = timed(deps.run ?? runCli);

  /** The reply of `vercel api`, or why it was refused. An error body on stdout is never read as data. */
  async function call(path: string, request: string[] = []): Promise<{ body: unknown; error: ApiError | undefined }> {
    const result = await run('vercel', ['api', path, ...request, '--raw']);
    let body: unknown;
    try {
      body = JSON.parse(result.stdout) as unknown;
    } catch {
      body = undefined;
    }
    const error = (body as { error?: ApiError } | null | undefined)?.error;
    if (error) return { body, error };
    if (result.code !== 0) {
      const code = REFUSAL_CODES[REFUSAL_STATUS.exec(result.stderr)?.[1] ?? ''];
      // stdout is never quoted: a project's reply holds its hook URLs
      const said = tail(hideHookUrls(result.stderr.trim()));
      if (code) return { body, error: { code, message: said } };
      throw new CliError(`vercel api failed (exit ${result.code}): ${said}`);
    }
    if (typeof body !== 'object' || body === null) throw new CliError('vercel api did not return JSON');
    return { body, error: undefined };
  }

  const refused = (error: ApiError) => new CliError(`vercel api failed: ${hideHookUrls(error.message ?? error.code ?? 'unknown error')}`);

  async function get<T>(path: string): Promise<T> {
    const { body, error } = await call(path);
    if (error) throw refused(error);
    return body as T;
  }

  const raw = (project: VercelProject) => get<RawProject>(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}`, project.orgId));

  async function findHook(project: VercelProject, name: string, ref: string): Promise<DeployHook | undefined> {
    const { link } = await raw(project);
    // "none listed" would add one more hook on every run
    if (link && !Array.isArray(link.deployHooks)) throw unexpected('deploy hook');
    return link?.deployHooks?.find((h) => h.name === name && h.ref === ref);
  }

  /** The verified domains that serve the project itself: no redirects and no branch domains. */
  async function productionDomains(project: VercelProject): Promise<string[]> {
    const { domains } = await get<{ domains: RawDomain[] }>(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}/domains`, project.orgId));
    return domains.filter((d) => d.verified !== false && !d.redirect && !d.gitBranch).map((d) => d.name);
  }

  return {
    productionDomains,

    /** At most 100: `findProject` reaches any other. */
    async listProjects(orgId = ''): Promise<VercelProject[]> {
      const { projects } = await get<{ projects?: RawProject[] }>(withScope('/v9/projects?limit=100', orgId));
      if (!Array.isArray(projects)) throw unexpected('project list');
      return projects.map(toProject);
    },

    /** The project with this id or name, or null when this login cannot see one. Any other failure throws. */
    async findProject(idOrName: string, orgId: string | null = null): Promise<VercelProject | null> {
      if (!PROJECT_ID_OR_NAME.test(idOrName)) throw new Error(`'${idOrName}' is not a project name or id`);
      const { body, error } = await call(withScope(`/v9/projects/${idOrName}`, orgId ?? ''));
      if (!error) return toProject(body as RawProject);
      if (error.code === 'not_found' || error.code === 'forbidden') return null;
      throw refused(error);
    },

    async createProject(name: string, orgId: string | null = null): Promise<VercelProject> {
      await runOk(run, 'vercel', ['project', 'create', name]);
      return toProject(await get<RawProject>(withScope(`/v9/projects/${encodeURIComponent(name)}`, orgId ?? '')));
    },

    async currentScope(): Promise<VercelScope> {
      const reply = await runJson<{ username?: string; team?: { id?: string; slug?: string; name?: string } | null }>(run, 'vercel', ['whoami', '--json']);
      const { username, team } = reply;
      if (team?.id) return { orgId: team.id, label: `the team ${team.name ?? team.slug} (${team.slug ?? team.id})` };
      if (team === null && username) return { orgId: null, label: `your personal account (${username})` };
      throw unexpected('whoami');
    },

    async gitLink(project: VercelProject): Promise<GitLink | null> {
      const { link } = await raw(project);
      if (!link) return null;
      // "not connected" would make the caller connect, which replaces what is there, so an unreadable link throws
      if (!link.type || (link.type === 'github' && !(link.org && link.repo))) throw unexpected('git connection');
      const repo = link.type === 'github' ? `${link.org}/${link.repo}` : `a ${link.type} repository`;
      return { type: link.type, repo, productionBranch: link.productionBranch ?? null };
    },

    /** Sets (or replaces) a production variable; the value goes through stdin. */
    async envAdd(project: VercelProject, name: string, value: string, { sensitive }: { sensitive: boolean }): Promise<void> {
      const args = ['env', 'add', name, '--environment', 'production', sensitive ? '--sensitive' : '--no-sensitive', '--force', '--yes'];
      const opts = { input: value, secrets: sensitive ? [value] : [], env: projectEnv(project) };
      if (!sensitive) return void (await runOk(run, 'vercel', args, opts));
      // not runOk: the CLI could repeat the value cut short or encoded, which no redaction matches
      const { code } = await run('vercel', args, opts);
      if (code !== 0) {
        throw new CliError(`vercel env add ${name} failed (exit ${code}). Its output is not shown, because it can repeat the value. Check that the Vercel CLI is logged in to the account that has ${project.name}.`);
      }
    },

    /** The names of the production variables; values are never kept. */
    async envNames(project: VercelProject): Promise<string[]> {
      const { envs } = await get<{ envs?: Array<{ key?: unknown; target?: string | string[] } | null> }>(withScope(`/v10/projects/${encodeURIComponent(project.projectId)}/env`, project.orgId));
      const readable = (e: { key?: unknown; target?: string | string[] } | null): e is { key: string; target?: string | string[] } => typeof e?.key === 'string' && e.key !== '';
      if (!Array.isArray(envs) || !envs.every(readable)) throw unexpected('environment variable list');
      return envs.filter((e) => [e.target ?? []].flat().includes('production')).map((e) => e.key);
    },

    /** The hook with this name on this branch, created only when it does not exist yet. */
    async ensureDeployHook(project: VercelProject, name: string, ref: string): Promise<DeployHook> {
      const existing = await findHook(project, name, ref);
      if (existing !== undefined) return existing;
      // not runOk: the output holds the new hook's URL, and a cut or an unknown URL form would get past a scrub
      const { code } = await run('vercel', ['deploy-hooks', 'create', name, '--git-branch', ref, '--project', project.projectId], { env: projectEnv(project) });
      if (code !== 0) {
        throw new CliError(`vercel deploy-hooks create failed (exit ${code}). Its output is not shown, because it can hold the hook URL. Running this again looks for the hook first. To see what is wrong, open the project's Git settings in the Vercel dashboard.`);
      }
      const created = await findHook(project, name, ref);
      if (created === undefined) throw new Error(`the deploy hook ${name} was created but the project does not list it`);
      return created;
    },

    /** Anyone with this URL can trigger a deploy: use it, never print it. */
    async deployHookUrl(project: VercelProject, name: string, ref: string): Promise<string | null> {
      return (await findHook(project, name, ref))?.url ?? null;
    },

    async domainsAdd(project: VercelProject, domain: string): Promise<void> {
      assertDomain(domain);
      await runOk(run, 'vercel', ['domains', 'add', domain, project.name], { env: projectEnv(project) });
    },

    /** True when the domain is attached to this project, verified or not. */
    async hasDomain(project: VercelProject, domain: string): Promise<boolean> {
      assertDomain(domain);
      const { error } = await call(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}/domains/${domain}`, project.orgId));
      if (error && error.code !== 'not_found') throw refused(error);
      return !error;
    },

    /** Where an attached name redirects (null: it serves the project); null as a whole when it is not attached. */
    async domainEntry(project: VercelProject, domain: string): Promise<{ redirect: string | null } | null> {
      assertDomain(domain);
      const { body, error } = await call(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}/domains/${domain}`, project.orgId));
      if (!error) return { redirect: (body as RawDomain).redirect ?? null };
      if (error.code === 'not_found') return null;
      throw refused(error);
    },

    /** Attaches `from` as a permanent redirect to `to`. The CLI has no command for it, so this is the API. */
    async addRedirect(project: VercelProject, from: string, to: string): Promise<void> {
      assertDomain(from);
      assertDomain(to);
      const path = withScope(`/v10/projects/${encodeURIComponent(project.projectId)}/domains`, project.orgId);
      const { error } = await call(path, ['-X', 'POST', '-f', `name=${from}`, '-f', `redirect=${to}`, '-F', 'redirectStatusCode=308']);
      if (error) throw refused(error);
    },

    /** `ok` once the domain is verified and its DNS points here; `details` is the CLI's table of DNS records. */
    async domainsVerify(project: VercelProject, domain: string): Promise<{ ok: boolean; details: string }> {
      assertDomain(domain);
      const attached = await get<{ verified?: boolean }>(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}/domains/${domain}`, project.orgId));
      const config = await get<{ misconfigured?: boolean }>(withScope(`/v6/domains/${domain}/config`, project.orgId, { projectIdOrName: project.projectId }));
      // exits non-zero while the DNS is not right yet; its output is the instructions
      const shown = await run('vercel', ['domains', 'verify', domain, '--project', project.name], { env: projectEnv(project) });
      return { ok: attached.verified === true && config.misconfigured === false, details: (shown.stdout || shown.stderr).trim() };
    },

    /** Check `gitLink` first: with --yes the CLI replaces another connected repo. With no URL it picks from the clone's remotes. */
    async gitConnect(project: VercelProject, repo: string): Promise<void> {
      if (!GITHUB_REPO.test(repo)) throw new Error(`'${repo}' is not a GitHub repo (owner/name)`);
      await runOk(run, 'vercel', ['git', 'connect', `https://github.com/${repo}`, '--yes'], { env: projectEnv(project) });
    },

    /** True when the CLI is logged in. */
    async loggedIn(): Promise<boolean> {
      return (await run('vercel', ['whoami'], { timeoutMs: LOGIN_CHECK_TIMEOUT_MS })).code === 0;
    },

    async login(): Promise<void> {
      await runOk(run, 'vercel', ['login'], { interactive: true });
    },
  };
}

export type Vercel = ReturnType<typeof createVercel>;
