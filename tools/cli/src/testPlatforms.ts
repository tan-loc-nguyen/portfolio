// A GitHub repo, a Vercel project and a Supabase project that keep what is written to them, with the values they were sent.
import type { Runner, RunOptions } from '@portfolio/platform-tools/run';
import { redact, ToolMissingError } from '@portfolio/platform-tools/run';

export const REPO = 'me/site';
export const REF = 'abcdefgh';
export const PROJECT = { projectId: 'prj_site', orgId: 'team_9', name: 'site' };
export const SITE = 'https://site.vercel.app';
export const POOLER = 'aws-0-eu-central-1.pooler.supabase.com';
// one per project, without the ref in it (a real key has none), so redacting the ref cannot cut the key apart
export const serviceKeyOf = (ref: string) => `sb_secret_SENTINELservice_${ref.toUpperCase()}`;

export type PlatformOptions = {
  environment?: boolean;
  admin?: boolean;
  visibility?: 'PUBLIC' | 'PRIVATE';
  /** GitHub answers for the old name with this one. */
  renamedTo?: string;
  /** What `gh secret list` fails with. */
  secretListFails?: string;
  /** What `supabase secrets list` prints instead of the names. */
  functionList?: unknown;
  vercelInstalled?: boolean;
  /** What is already set. */
  github?: Record<string, string>;
  vercel?: Record<string, string>;
  functions?: Record<string, string>;
  /** content/assistant/model.yaml as gh reads it on main; without it that read fails. */
  mainModel?: string;
  /** What the CI run of main's tip says. */
  ci?: 'success' | 'failure' | 'running' | 'none';
  deploy?: {
    fails?: boolean;
    /** The job that deploys; skipped when the production environment misses something. */
    job?: 'success' | 'skipped' | 'failure';
    /** `gh run view --log-failed`. */
    log?: string;
    watchBreaks?: boolean;
  };
  /** The project's domains; its vercel.app one is verified. */
  domains?: Array<{ name: string; verified?: boolean; redirect?: string }>;
  /** How many looks at an added domain find its DNS not in place yet. */
  dnsLooks?: number;
  /** Another project has the domain, so adding it fails. */
  domainTaken?: boolean;
};

export const RUN_ID = 42;

export function platforms(options: PlatformOptions = {}) {
  let looks = 0;
  const state = {
    domains: (options.domains ?? [{ name: 'site.vercel.app', verified: true }]).map((domain) => ({ ...domain })),
    dispatched: false,
    environment: options.environment ?? Object.keys(options.github ?? {}).length > 0,
    github: new Map(Object.entries(options.github ?? {})),
    variables: new Map<string, string>(),
    vercel: new Map(Object.entries(options.vercel ?? {}).map(([name, value]) => [name, { value, sensitive: false }])),
    /** By Supabase ref. */
    functions: new Map([[REF, new Map(Object.entries(options.functions ?? {}))]]),
  };
  const functionsOf = (ref: string) => state.functions.get(ref) ?? state.functions.set(ref, new Map()).get(ref)!;
  const calls: Array<{ tool: string; args: string[]; opts: RunOptions | undefined }> = [];
  /** Every write that took effect, in order. */
  const writes: string[] = [];
  const failures: Array<{ match: string; stderr: string }> = [];
  /** The next write whose name starts with `match` fails, with no effect. */
  const failOnce = (match: string, stderr = 'connection reset') => void failures.push({ match, stderr });
  const failure = (name: string) => {
    const index = failures.findIndex((f) => name.startsWith(f.match));
    return index < 0 ? undefined : failures.splice(index, 1)[0];
  };
  const reply = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '', code: 0 });
  const done = { stdout: '', stderr: '', code: 0 };
  const fail = (stderr: string) => ({ stdout: '', stderr, code: 1 });
  const write = (name: string, apply: () => void) => {
    const failed = failure(name);
    if (failed) return fail(failed.stderr);
    apply();
    writes.push(name);
    return done;
  };

  const answer = (tool: string, args: string[], opts: RunOptions | undefined) => {
    const line = args.join(' ');
    const input = opts?.input ?? '';
    if (tool === 'gh') {
      if (args[0] === 'repo') return reply({ nameWithOwner: options.renamedTo ?? REPO, owner: { login: 'me' }, visibility: options.visibility ?? 'PUBLIC', url: `https://github.com/${REPO}`, isEmpty: false, viewerCanAdminister: options.admin ?? true });
      if (line === `api repos/${REPO}/commits/main --jq .sha`) return { ...done, stdout: 'sha1\n' };
      if (line.startsWith(`api repos/${REPO}/contents/`)) return options.mainModel === undefined ? fail('gh: Not Found (HTTP 404)') : { ...done, stdout: options.mainModel };
      if (line.startsWith(`run list --repo ${REPO} --workflow ci.yml`)) {
        const ci = options.ci ?? 'success';
        return reply(ci === 'none' ? [] : [ci === 'running' ? { status: 'in_progress', conclusion: '' } : { status: 'completed', conclusion: ci }]);
      }
      if (line.startsWith(`run list --repo ${REPO} --workflow deploy.yml`)) return reply(state.dispatched ? [{ databaseId: RUN_ID }] : [{ databaseId: 1 }]);
      if (line === `workflow run deploy.yml --repo ${REPO} --ref main`) return write('dispatch deploy.yml', () => (state.dispatched = true));
      if (line === `run watch ${RUN_ID} --repo ${REPO} --exit-status`) return options.deploy?.fails || options.deploy?.watchBreaks ? fail('watching stopped') : done;
      if (line === `run view ${RUN_ID} --repo ${REPO} --json status,conclusion`) return reply({ status: options.deploy?.watchBreaks ? 'in_progress' : 'completed', conclusion: options.deploy?.fails ? 'failure' : 'success' });
      if (line === `run view ${RUN_ID} --repo ${REPO} --json jobs`) return reply({ jobs: [{ name: 'gate', conclusion: 'success' }, { name: 'supabase', conclusion: options.deploy?.job ?? 'success' }] });
      if (line === `run view ${RUN_ID} --repo ${REPO} --log-failed`) return { ...done, stdout: options.deploy?.log ?? '' };
      if (line === `api repos/${REPO}/environments/production --silent`) return state.environment ? done : fail('gh: Not Found (HTTP 404)');
      if (line === `api --method PUT repos/${REPO}/environments/production`) return write('github environment', () => (state.environment = true));
      if (!state.environment) return fail('HTTP 404: Not Found');
      if (args[0] === 'variable' && args[1] === 'list') return reply([...state.variables.keys()].map((name) => ({ name })));
      if (args[1] === 'list') return options.secretListFails ? fail(options.secretListFails) : reply([...state.github.keys()].map((name) => ({ name })));
      const [kind, , name = ''] = args;
      const target = kind === 'secret' ? state.github : state.variables;
      return write(`github ${kind} ${name}`, () => target.set(name, input));
    }
    if (tool === 'vercel') {
      if (options.vercelInstalled === false) throw new ToolMissingError('vercel is not installed in /clone: run `npm run setup`');
      if (args[0] === 'api') {
        if (args.includes('POST')) {
          const field = (key: string) => args.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';
          const added = { name: field('name'), verified: true, redirect: field('redirect') };
          const done = write(`vercel redirect ${added.name} -> ${added.redirect} (${field('redirectStatusCode')})`, () => state.domains.push(added));
          return done.code === 0 ? reply(added) : done;
        }
        // as the real reply: a plain variable's value comes with its name
        if (args[1]?.startsWith('/v10/')) return reply({ envs: [...state.vercel].map(([key, entry]) => ({ key, value: entry.value, target: ['production'] })) });
        const path = new URL(args[1] ?? '', 'https://api.example').pathname.split('/').slice(1);
        const [, , , sub, domain] = path;
        if (path[0] === 'v6' && path[1] === 'domains') return reply({ misconfigured: ++looks <= (options.dnsLooks ?? 0) });
        if (sub === 'domains' && !domain) return reply({ domains: state.domains });
        if (sub === 'domains') {
          const found = state.domains.find((d) => d.name === domain);
          return found ? reply(found) : { ...fail('Error: Not found. (404)\n') };
        }
        return reply({ id: PROJECT.projectId, name: PROJECT.name, accountId: PROJECT.orgId });
      }
      if (args[0] === 'domains' && args[1] === 'verify') return { ...done, stdout: `A  ${args[2]}  76.76.21.21\n`, code: 1 };
      if (args[0] === 'domains' && args[1] === 'add') {
        const added = args[2] ?? '';
        if (options.domainTaken) return fail(`Error: ${added} is already assigned to another project.`);
        return write(`vercel domain add ${added}`, () => state.domains.push({ name: added, verified: true }));
      }
      const name = args[2] ?? '';
      return write(`vercel ${name}`, () => state.vercel.set(name, { value: input, sensitive: args.includes('--sensitive') }));
    }
    const ref = args.find((a) => a.startsWith('--remote='))?.slice('--remote='.length) ?? '';
    if (args[0] === 'projects' && args[1] === 'list') return reply([{ ref: REF, name: 'db', organization_id: 'o1', region: 'eu-central-1' }]);
    if (args[1] === 'list' && options.functionList !== undefined) return reply(options.functionList);
    if (args[1] === 'list') return reply([...functionsOf(ref).keys()].map((name) => ({ name, value: 'digest' })));
    if (args[1] === 'api-keys') return reply([{ name: 'default', type: 'secret', api_key: serviceKeyOf(ref) }]);
    throw new Error(`unexpected ${tool} ${line}`);
  };

  const run: Runner = async (tool, args, opts) => {
    calls.push({ tool, args, opts });
    const result = answer(tool, args, opts);
    // as the real runner does: what the call carried is redacted from what comes back
    const secrets = [...(opts?.secrets ?? []), ...(opts?.input ? [opts.input.trim()] : [])];
    return { stdout: redact(result.stdout, secrets), stderr: redact(result.stderr, secrets), code: result.code };
  };

  /** The Management API: the pooler config and the function secrets. */
  const api = { token: undefined as string | undefined, reply: undefined as ((url: string, init: RequestInit) => Response | undefined) | undefined, requests: [] as Array<{ url: string; method: string; body: string }> };
  const fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    api.requests.push({ url, method, body: String(init.body ?? '') });
    const scripted = api.reply?.(url, init);
    if (scripted) return scripted;
    if (api.token !== undefined && new Headers(init.headers).get('authorization') !== `Bearer ${api.token}`) return new Response('{"message":"Unauthorized"}', { status: 401 });
    const ref = /\/projects\/([^/]+)\//.exec(url)?.[1] ?? '';
    if (method === 'GET' && url.endsWith('/config/database/pooler')) return new Response(JSON.stringify([{ database_type: 'PRIMARY', db_host: POOLER }]));
    if (method === 'POST' && url.endsWith('/secrets')) {
      const values = JSON.parse(String(init.body)) as Array<{ name: string; value: string }>;
      const result = write(`function ${values.map((v) => v.name).join('+')}`, () => values.forEach((v) => functionsOf(ref).set(v.name, v.value)));
      return result.code === 0 ? new Response(null, { status: 201 }) : new Response(String(init.body), { status: 500 });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  }) as typeof globalThis.fetch;

  return { run, fetch, api, state, calls, writes, failOnce, functionsOf };
}
