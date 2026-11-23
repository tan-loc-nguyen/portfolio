// The Vercel side: the CLI for changes, and `vercel api` (the same login) for reads, whose JSON is the documented REST shape.
import { LOGIN_CHECK_TIMEOUT_MS, runCli, runJson, runOk, type Runner } from './run';

export type VercelProject = { projectId: string; orgId: string; name: string };
export type DeployHook = { id: string; name: string; ref: string; url: string };

type RawProject = { id: string; name: string; accountId: string; link?: { deployHooks?: DeployHook[] } };
type RawDomain = { name: string; verified?: boolean; redirect?: string | null; gitBranch?: string | null };

/** Commands act on this project without writing a .vercel link file. */
const projectEnv = (project: VercelProject) => ({ VERCEL_ORG_ID: project.orgId, VERCEL_PROJECT_ID: project.projectId });

/** Team scope goes in the query; a personal account has none. */
function withScope(path: string, orgId: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ ...(orgId.startsWith('team_') && { teamId: orgId }), ...extra }).toString();
  return query === '' ? path : `${path}${path.includes('?') ? '&' : '?'}${query}`;
}

const toProject = (raw: RawProject): VercelProject => ({ projectId: raw.id, orgId: raw.accountId, name: raw.name });

function assertDomain(domain: string): void {
  if (!/^([a-z0-9-]+\.)+[a-z0-9-]+$/i.test(domain)) throw new Error(`'${domain}' is not a domain name`);
}

export function createVercel(deps: { run?: Runner } = {}) {
  const run = deps.run ?? runCli;
  const get = <T>(path: string) => runJson<T>(run, 'vercel', ['api', path, '--raw']);
  const raw = (project: VercelProject) => get<RawProject>(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}`, project.orgId));

  async function findHook(project: VercelProject, name: string, ref: string): Promise<DeployHook | undefined> {
    return (await raw(project)).link?.deployHooks?.find((h) => h.name === name && h.ref === ref);
  }

  return {
    async listProjects(): Promise<VercelProject[]> {
      return (await get<{ projects: RawProject[] }>('/v9/projects?limit=100')).projects.map(toProject);
    },

    async createProject(name: string): Promise<VercelProject> {
      await runOk(run, 'vercel', ['project', 'create', name]);
      return toProject(await get<RawProject>(`/v9/projects/${encodeURIComponent(name)}`));
    },

    async inspectProject(project: VercelProject): Promise<{ productionDomain: string | null }> {
      const { domains } = await get<{ domains: RawDomain[] }>(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}/domains`, project.orgId));
      const production = domains.filter((d) => d.verified !== false && !d.redirect && !d.gitBranch).map((d) => d.name);
      return { productionDomain: production.find((n) => !n.endsWith('.vercel.app')) ?? production[0] ?? null };
    },

    /** Sets (or replaces) a production variable; the value goes through stdin. */
    async envAdd(project: VercelProject, name: string, value: string, { sensitive }: { sensitive: boolean }): Promise<void> {
      const args = ['env', 'add', name, '--environment', 'production', sensitive ? '--sensitive' : '--no-sensitive', '--force', '--yes'];
      await runOk(run, 'vercel', args, { input: value, secrets: sensitive ? [value] : [], env: projectEnv(project) });
    },

    /** The names of the production variables; values are never kept. */
    async envNames(project: VercelProject): Promise<string[]> {
      const { envs } = await get<{ envs: Array<{ key: string; target?: string | string[] }> }>(withScope(`/v10/projects/${encodeURIComponent(project.projectId)}/env`, project.orgId));
      return envs.filter((e) => [e.target ?? []].flat().includes('production')).map((e) => e.key);
    },

    /** The hook with this name on this branch, created only when it does not exist yet. */
    async ensureDeployHook(project: VercelProject, name: string, ref: string): Promise<DeployHook> {
      const existing = await findHook(project, name, ref);
      if (existing !== undefined) return existing;
      await runOk(run, 'vercel', ['deploy-hooks', 'create', name, '--git-branch', ref, '--project', project.projectId], { env: projectEnv(project) });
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

    /** `ok` once the domain is verified and its DNS points here; `details` is the CLI's table of DNS records. */
    async domainsVerify(project: VercelProject, domain: string): Promise<{ ok: boolean; details: string }> {
      assertDomain(domain);
      const attached = await get<{ verified?: boolean }>(withScope(`/v9/projects/${encodeURIComponent(project.projectId)}/domains/${domain}`, project.orgId));
      const config = await get<{ misconfigured?: boolean }>(withScope(`/v6/domains/${domain}/config`, project.orgId, { projectIdOrName: project.projectId }));
      // exits non-zero while the DNS is not right yet; its output is the instructions
      const shown = await run('vercel', ['domains', 'verify', domain, '--project', project.name], { env: projectEnv(project) });
      return { ok: attached.verified === true && config.misconfigured === false, details: (shown.stdout || shown.stderr).trim() };
    },

    async gitConnect(project: VercelProject): Promise<void> {
      await runOk(run, 'vercel', ['git', 'connect', '--yes'], { env: projectEnv(project) });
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
