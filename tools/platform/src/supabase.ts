// The Supabase side: the CLI (logged in by the user), plus the Management API for what the CLI only takes in argv or a file.
import { CliError, LOGIN_CHECK_TIMEOUT_MS, redact, runCli, runJson, runOk, tail, type Runner } from './run';

const JSON_OUT = ['--output-format', 'json'];
const API = 'https://api.supabase.com/v1';

export type SupabaseOrg = { id: string; name: string };
/** `status` is the API's (ACTIVE_HEALTHY once usable); absent when the CLI does not report one. */
export type SupabaseProject = { ref: string; name: string; orgId: string; region: string; status?: string };

type Deps = { run?: Runner; fetch?: typeof fetch; accessToken?: string };

type Row = Record<string, unknown>;

/** The CLI prints a bare array, or an object that wraps one: accept both. */
function rows(value: unknown, what: string): Row[] {
  if (Array.isArray(value)) return value as Row[];
  const nested = typeof value === 'object' && value !== null ? Object.values(value).find(Array.isArray) : undefined;
  if (nested === undefined) throw new Error(`unexpected ${what} output from the Supabase CLI`);
  return nested as Row[];
}

const text = (row: Row, ...keys: string[]): string => {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return '';
};

const toProject = (row: Row): SupabaseProject => ({
  ref: text(row, 'ref', 'id'),
  name: text(row, 'name'),
  orgId: text(row, 'organization_id', 'organization_slug'),
  region: text(row, 'region'),
  ...(text(row, 'status') !== '' && { status: text(row, 'status') }),
});

function assertRef(ref: string): void {
  if (!/^[a-z0-9-]+$/i.test(ref)) throw new Error(`'${ref}' is not a project ref`);
}

/** For local commands: an exported SUPABASE_ variable overrides config.toml, and could aim them at another stack. */
const withoutSupabaseEnv = (): Record<string, undefined> => Object.fromEntries(Object.keys(process.env).filter((name) => name.toUpperCase().startsWith('SUPABASE_')).map((name) => [name, undefined]));

const hideLocalKeys = (output: string) =>
  output
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***')
    .replace(/sb_(secret|publishable)_[\w-]+/g, '***')
    .replace(/(:\/\/[^:/@\s]+:)[^@\s]+@/g, '$1***@');

const isLoopback = (url: string) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(url);

export function createSupabase(deps: Deps = {}) {
  const run = deps.run ?? runCli;

  async function api(path: string, init: RequestInit = {}, secrets: string[] = []): Promise<unknown> {
    const token = deps.accessToken?.trim();
    const help = 'your Supabase access token (https://supabase.com/dashboard/account/tokens)';
    if (!token) throw new Error(`this step needs ${help}`);
    // checked here: fetch would quote the whole header in its own error
    if (!/^[\x21-\x7e]+$/.test(token)) throw new Error(`${help} has spaces, line breaks or other characters a token cannot have: paste it again`);
    const what = `Supabase API ${init.method ?? 'GET'} ${path}`;
    const hide = (message: string) => redact(message, [token, ...secrets]);
    let response: Response;
    let body: string;
    try {
      response = await (deps.fetch ?? fetch)(`${API}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      body = await response.text();
    } catch (error) {
      // no `cause`: the original error is not redacted
      // eslint-disable-next-line preserve-caught-error
      throw new Error(hide(`${what} failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    if (!response.ok) {
      // a reply to values we sent can echo part of one, which no redaction matches; else redact first, then cut
      const detail = secrets.length > 0 ? ' (the reply is not shown, because it can repeat the values sent)' : `: ${hide(body).slice(0, 500)}`;
      throw new Error(`${what} failed with HTTP ${response.status}${detail}`);
    }
    if (body === '') return null;
    try {
      return JSON.parse(body) as unknown;
    } catch {
      // JSON.parse quotes its input in its own error
      throw new Error(`${what} did not return JSON`);
    }
  }

  return {
    async listOrgs(): Promise<SupabaseOrg[]> {
      const out = await runJson(run, 'supabase', ['orgs', 'list', ...JSON_OUT]);
      return rows(out, 'orgs list').map((r) => ({ id: text(r, 'id', 'slug'), name: text(r, 'name') }));
    },

    async listProjects(): Promise<SupabaseProject[]> {
      const out = await runJson(run, 'supabase', ['projects', 'list', ...JSON_OUT]);
      const projects = rows(out, 'projects list').map(toProject);
      // an empty name would slip past a same-name check
      if (projects.some((p) => p.ref === '' || p.name === '')) throw new Error('unexpected projects list output from the Supabase CLI');
      return projects;
    },

    // the CLI takes the new database password only as a flag; it is redacted from everything that comes back.
    // --yes: a hosted change is refused without it, so the caller confirms with the user first
    async createProject(input: { orgId: string; name: string; region: string; dbPassword: string }): Promise<SupabaseProject> {
      const args = ['projects', 'create', input.name, '--org-id', input.orgId, '--region', input.region, '--db-password', input.dbPassword, '--yes', ...JSON_OUT];
      const project = toProject(await runJson<Row>(run, 'supabase', args, { secrets: [input.dbPassword] }));
      if (project.ref === '') throw new Error('the Supabase CLI created the project but did not return its ref: pick it from the list');
      return project;
    },

    /** The project URL and a service key, read on demand and never stored. */
    async apiKeys(ref: string): Promise<{ url: string; serviceRoleKey: string }> {
      assertRef(ref);
      // not runJson: a failed call there quotes the output, and here it can hold keys the runner cannot know to redact
      const { stdout, code } = await run('supabase', ['projects', 'api-keys', `--remote=${ref}`, '--reveal', ...JSON_OUT]);
      if (code !== 0) {
        throw new CliError(`supabase projects api-keys failed (exit ${code}). Its output is not shown, because it can hold the keys. Check that the CLI is logged in to the account that has project ${ref}.`);
      }
      let reply: unknown;
      try {
        reply = JSON.parse(stdout);
      } catch {
        throw new CliError('supabase projects api-keys did not return JSON');
      }
      const keys = rows(reply, 'api-keys');
      const key = keys.find((k) => k['type'] === 'secret') ?? keys.find((k) => k['name'] === 'service_role');
      const serviceRoleKey = key === undefined ? '' : text(key, 'api_key');
      if (serviceRoleKey === '') throw new Error(`no service key found for project ${ref} (check the project's API keys in the dashboard)`);
      return { url: `https://${ref}.supabase.co`, serviceRoleKey };
    },

    async setFunctionSecrets(ref: string, values: Record<string, string>): Promise<void> {
      assertRef(ref);
      const body = JSON.stringify(Object.entries(values).map(([name, value]) => ({ name, value })));
      await api(`/projects/${ref}/secrets`, { method: 'POST', body }, Object.values(values));
    },

    async listFunctionSecretNames(ref: string): Promise<string[]> {
      assertRef(ref);
      const names = rows(await runJson(run, 'supabase', ['secrets', 'list', `--remote=${ref}`, ...JSON_OUT]), 'secrets list').map((r) => text(r ?? {}, 'name'));
      // read as "not set", a name would have the provider key replaced and a new salt made without anyone asking
      if (names.includes('')) throw new Error('unexpected secrets list output from the Supabase CLI');
      return names;
    },

    /** The local stack's URL and service key, or null when it is not running. */
    async localStatus(): Promise<{ url: string; serviceRoleKey: string } | null> {
      const result = await run('supabase', ['status', ...JSON_OUT], { env: withoutSupabaseEnv() });
      if (result.code !== 0) return null;
      let env: Row;
      try {
        env = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'), result.stdout.lastIndexOf('}') + 1)) as Row;
      } catch {
        throw new Error('supabase status did not return JSON');
      }
      const url = text(env, 'API_URL');
      const serviceRoleKey = text(env, 'SERVICE_ROLE_KEY');
      if (url === '' || serviceRoleKey === '') return null;
      if (!isLoopback(url)) throw new Error('supabase status reported an address that is not a loopback address: refusing to treat it as the local stack');
      return { url, serviceRoleKey };
    },

    /** Starts this clone's local stack. Its stdout prints local keys, so none is passed on and stderr has keys hidden. */
    async startLocal(args: string[], workdir: string): Promise<void> {
      const { stderr, code } = await run('supabase', [...args, '--workdir', workdir], { env: withoutSupabaseEnv() });
      if (code !== 0) throw new CliError(`supabase start failed (exit ${code}): ${tail(hideLocalKeys(stderr.trim()))}`);
    },

    /** The session pooler host (SUPABASE_POOLER_HOST). */
    async poolerHost(ref: string): Promise<string> {
      assertRef(ref);
      const out = rows(await api(`/projects/${ref}/config/database/pooler`), 'pooler config');
      const host = text(out.find((r) => r['database_type'] === 'PRIMARY') ?? out[0] ?? {}, 'db_host');
      if (!host.endsWith('.pooler.supabase.com')) throw new Error(`no session pooler host found for project ${ref}`);
      return host;
    },

    /** True when the CLI is logged in. */
    async loggedIn(): Promise<boolean> {
      return (await run('supabase', ['projects', 'list', ...JSON_OUT], { timeoutMs: LOGIN_CHECK_TIMEOUT_MS })).code === 0;
    },

    async login(): Promise<void> {
      await runOk(run, 'supabase', ['login'], { interactive: true });
    },
  };
}

export type Supabase = ReturnType<typeof createSupabase>;
