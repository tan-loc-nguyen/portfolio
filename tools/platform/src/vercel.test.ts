import { describe, expect, it } from 'vitest';
import { createVercel } from './vercel';
import { CliTimeoutError, type Runner } from './run';
import { fakeRunner } from './fakes';

const PROJECT = { projectId: 'prj_1', orgId: 'team_9', name: 'site' };
const HOOK_URL = 'https://api.vercel.com/v1/integrations/deploy/prj_1/SECRETHOOK';
const get = (path: string, stdout: unknown) => ({ tool: 'vercel' as const, args: ['api', path, '--raw'], stdout: JSON.stringify(stdout) });
const project = (hooks: unknown[]) => get('/v9/projects/prj_1?teamId=team_9', { id: 'prj_1', name: 'site', accountId: 'team_9', link: { deployHooks: hooks } });
const hook = { id: 'h1', name: 'corpus-release', ref: 'main', url: HOOK_URL };

describe('vercel', () => {
  it('ensureDeployHook reuses an existing hook', async () => {
    const run = fakeRunner([project([hook])]);
    expect(await createVercel({ run }).ensureDeployHook(PROJECT, 'corpus-release', 'main')).toEqual(hook);
    run.done();
  });

  it('ensureDeployHook creates one when there is none for that name and branch', async () => {
    const run = fakeRunner([
      project([{ ...hook, ref: 'dev' }]),
      { tool: 'vercel', args: ['deploy-hooks', 'create', 'corpus-release', '--git-branch', 'main', '--project', 'prj_1'] },
      project([hook]),
    ]);
    expect((await createVercel({ run }).ensureDeployHook(PROJECT, 'corpus-release', 'main')).url).toBe(HOOK_URL);
    run.done();
    expect(run.calls[1]?.opts?.env).toEqual({ VERCEL_ORG_ID: 'team_9', VERCEL_PROJECT_ID: 'prj_1' });
  });

  it('deployHookUrl is null when the project has no such hook', async () => {
    expect(await createVercel({ run: fakeRunner([project([])]) }).deployHookUrl(PROJECT, 'corpus-release', 'main')).toBeNull();
  });

  it('deployHookUrl picks the hook of the asked branch, not the first with that name', async () => {
    const other = { id: 'h0', name: 'corpus-release', ref: 'dev', url: 'https://api.vercel.com/dev-hook' };
    expect(await createVercel({ run: fakeRunner([project([other, hook])]) }).deployHookUrl(PROJECT, 'corpus-release', 'main')).toBe(HOOK_URL);
  });

  it('domainsAdd and gitConnect act on the picked project', async () => {
    const run = fakeRunner([
      { tool: 'vercel', args: ['domains', 'add', 'example.com', 'site'] },
      { tool: 'vercel', args: ['git', 'connect', 'https://github.com/me/my.site', '--yes'] },
    ]);
    const vercel = createVercel({ run });
    await vercel.domainsAdd(PROJECT, 'example.com');
    await vercel.gitConnect(PROJECT, 'me/my.site');
    run.done();
    for (const call of run.calls) expect(call.opts?.env).toEqual({ VERCEL_ORG_ID: 'team_9', VERCEL_PROJECT_ID: 'prj_1' });
  });

  it('envAdd sends the value on stdin, never in args', async () => {
    const run = fakeRunner([{ tool: 'vercel', args: ['env', 'add', 'SUPABASE_SERVICE_ROLE_KEY', '--environment', 'production', '--sensitive', '--force', '--yes'] }]);
    await createVercel({ run }).envAdd(PROJECT, 'SUPABASE_SERVICE_ROLE_KEY', 'sb_secret_abc', { sensitive: true });
    expect(run.calls[0]?.opts?.input).toBe('sb_secret_abc');
    expect(run.calls[0]?.opts?.secrets).toContain('sb_secret_abc');
    expect(run.calls[0]?.args.join(' ')).not.toContain('sb_secret_abc');
    expect(run.calls[0]?.opts?.env).toEqual({ VERCEL_ORG_ID: 'team_9', VERCEL_PROJECT_ID: 'prj_1' });
  });

  it('envNames returns the production names and drops every value', async () => {
    const run = fakeRunner([get('/v10/projects/prj_1/env?teamId=team_9', { envs: [{ key: 'SITE_URL', value: 'x', target: ['production'] }, { key: 'DEV_ONLY', target: ['development'] }, { key: 'S', target: 'production' }] })]);
    expect(await createVercel({ run }).envNames(PROJECT)).toEqual(['SITE_URL', 'S']);
  });

  const add = (name: string, sensitivity: string) => ({ tool: 'vercel' as const, args: ['env', 'add', name, '--environment', 'production', sensitivity, '--force', '--yes'], code: 2 });

  it('a failed sensitive envAdd reports the exit code and nothing the CLI printed', async () => {
    const value = 'sb_secret_SENTINELVALUE';
    const printed = `rejected ${value.slice(0, 18)} ${Buffer.from(value).toString('base64')}`;
    const run = fakeRunner([{ ...add('SUPABASE_SERVICE_ROLE_KEY', '--sensitive'), stderr: printed, stdout: printed }]);
    const error = await createVercel({ run }).envAdd(PROJECT, 'SUPABASE_SERVICE_ROLE_KEY', value, { sensitive: true }).catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/vercel env add SUPABASE_SERVICE_ROLE_KEY failed \(exit 2\)/);
    expect((error as Error).message).not.toMatch(/rejected|SENTINEL|c2Jf/);
  });

  it('a failed envAdd of a public value still says why', async () => {
    const run = fakeRunner([{ ...add('SITE_URL', '--no-sensitive'), stderr: 'Project not found' }]);
    await expect(createVercel({ run }).envAdd(PROJECT, 'SITE_URL', 'https://x.example', { sensitive: false })).rejects.toThrow(/Project not found/);
  });

  it.each([{}, { envs: {} }, { envs: [{ name: 'SITE_URL', target: ['production'] }] }, { envs: [{ key: '', target: ['production'] }] }, { envs: [null] }])('refuses a variable list it cannot read (%j)', async (body) => {
    const run = fakeRunner([get('/v10/projects/prj_1/env?teamId=team_9', body)]);
    await expect(createVercel({ run }).envNames(PROJECT)).rejects.toThrow(/unexpected environment variable list/);
  });

  it('a personal account gets no teamId in API paths', async () => {
    const run = fakeRunner([get('/v9/projects?limit=100', { projects: [{ id: 'prj_2', name: 'p', accountId: 'user_1' }] })]);
    expect(await createVercel({ run }).listProjects()).toEqual([{ projectId: 'prj_2', orgId: 'user_1', name: 'p' }]);
  });

  it('createProject creates then reads the ids back', async () => {
    const run = fakeRunner([{ tool: 'vercel', args: ['project', 'create', 'site'] }, get('/v9/projects/site', { id: 'prj_1', name: 'site', accountId: 'team_9' })]);
    expect(await createVercel({ run }).createProject('site')).toEqual(PROJECT);
    run.done();
  });

  it.each([
    [true, false, true],
    [true, true, false],
    [false, false, false],
  ])('domainsVerify: verified=%s misconfigured=%s is ok=%s', async (verified, misconfigured, ok) => {
    const run = fakeRunner([
      get('/v9/projects/prj_1/domains/example.com?teamId=team_9', { name: 'example.com', verified }),
      get('/v6/domains/example.com/config?teamId=team_9&projectIdOrName=prj_1', { misconfigured }),
      { tool: 'vercel', args: ['domains', 'verify', 'example.com', '--project', 'site'], stdout: 'records table' },
    ]);
    expect(await createVercel({ run }).domainsVerify(PROJECT, 'example.com')).toEqual({ ok, details: 'records table' });
  });

  it('refuses a domain that could break out of an API path', async () => {
    await expect(createVercel({ run: fakeRunner([]) }).domainsVerify(PROJECT, 'a.com/../x?y')).rejects.toThrow(/not a domain/);
  });

  it('login takes the terminal', async () => {
    const run = fakeRunner([{ tool: 'vercel', args: ['login'] }]);
    await createVercel({ run }).login();
    expect(run.calls[0]?.opts?.interactive).toBe(true);
    // a person is logging in: no time limit
    expect(run.calls[0]?.opts?.timeoutMs).toBeUndefined();
  });

  // a logged-out CLI that waits for a login of its own must not hang the wizard
  it('the login check gives up after 30 s', async () => {
    const run = fakeRunner([{ tool: 'vercel', args: ['whoami'] }]);
    await createVercel({ run }).loggedIn();
    expect(run.calls[0]?.opts?.timeoutMs).toBe(30_000);
  });

  // a CLI that starts a login of its own waits with the URL in output nobody sees
  it('every other call gives up after 90 s', async () => {
    const raw = { id: 'prj_1', name: 'site', accountId: 'team_9' };
    const run = fakeRunner([
      { tool: 'vercel', args: ['project', 'create', 'site'] },
      get('/v9/projects/site', raw),
      { tool: 'vercel', args: ['whoami', '--json'], stdout: '{"username":"me","team":null}' },
      { tool: 'vercel', args: ['env', 'add', 'SITE_URL', '--environment', 'production', '--no-sensitive', '--force', '--yes'] },
      project([]),
      { tool: 'vercel', args: ['deploy-hooks', 'create', 'corpus-release', '--git-branch', 'main', '--project', 'prj_1'] },
      project([hook]),
      { tool: 'vercel', args: ['domains', 'add', 'example.com', 'site'] },
      { tool: 'vercel', args: ['git', 'connect', 'https://github.com/me/site', '--yes'] },
    ]);
    const vercel = createVercel({ run });
    await vercel.createProject('site');
    await vercel.currentScope();
    await vercel.envAdd(PROJECT, 'SITE_URL', 'https://x.example', { sensitive: false });
    await vercel.ensureDeployHook(PROJECT, 'corpus-release', 'main');
    await vercel.domainsAdd(PROJECT, 'example.com');
    await vercel.gitConnect(PROJECT, 'me/site');
    run.done();
    expect(run.calls.map((c) => c.opts?.timeoutMs)).toEqual(run.calls.map(() => 90_000));
    // the rest of a call's options are kept
    expect(run.calls[3]?.opts).toMatchObject({ input: 'https://x.example', env: { VERCEL_PROJECT_ID: 'prj_1' } });
  });

  const hangs: Runner = async () => {
    throw new CliTimeoutError('vercel timed out after 90 s');
  };

  it.each([
    ['a read', (v: ReturnType<typeof createVercel>) => v.findProject('site')],
    ['a write', (v: ReturnType<typeof createVercel>) => v.domainsAdd(PROJECT, 'example.com')],
    ['a secret', (v: ReturnType<typeof createVercel>) => v.envAdd(PROJECT, 'SUPABASE_SERVICE_ROLE_KEY', 'sb_secret_SENTINEL', { sensitive: true })],
  ])('%s that times out names both causes: no login, or Vercel asking to wait', async (_what, call) => {
    const error = await call(createVercel({ run: hangs })).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(CliTimeoutError);
    expect((error as Error).message).toBe(
      'vercel timed out after 90 s. Either the Vercel CLI is not logged in (`npx --no -- vercel login`), or Vercel told it to wait (HTTP 429, too many requests): then wait a few minutes and run this again.',
    );
  });

  // the login step already says what to run
  it('a login check that times out is passed on as it is', async () => {
    await expect(createVercel({ run: hangs }).loggedIn()).rejects.toThrow(/^vercel timed out after 90 s$/);
  });

  // with no repo named, the CLI picks one from the clone's remotes, and a clone can have origin and upstream
  it.each(['', 'site', 'https://github.com/me/site', 'me/site/extra', '-x/site', 'me/..'])('gitConnect refuses %j before any call', async (repo) => {
    await expect(createVercel({ run: fakeRunner([]) }).gitConnect(PROJECT, repo)).rejects.toThrow(/not a GitHub repo/);
  });

  const one = (link?: unknown) => get('/v9/projects/prj_1?teamId=team_9', { id: 'prj_1', name: 'site', accountId: 'team_9', ...(link !== undefined && { link }) });

  it('gitLink is null for a project with no repo', async () => {
    expect(await createVercel({ run: fakeRunner([one()]) }).gitLink(PROJECT)).toBeNull();
  });

  it('gitLink names the connected repo and its production branch', async () => {
    const run = fakeRunner([one({ type: 'github', org: 'me', repo: 'site', productionBranch: 'main', deployHooks: [hook] })]);
    expect(await createVercel({ run }).gitLink(PROJECT)).toEqual({ type: 'github', repo: 'me/site', productionBranch: 'main' });
  });

  it('gitLink reports a repo on another provider as connected', async () => {
    const run = fakeRunner([one({ type: 'gitlab', projectNamespace: 'me', productionBranch: 'main' })]);
    expect(await createVercel({ run }).gitLink(PROJECT)).toMatchObject({ type: 'gitlab' });
  });

  // "not connected" would make the caller connect, which replaces whatever is there
  it.each([{ type: 'github', repo: 'site' }, { type: 'github' }, { deployHooks: [] }])('gitLink throws on a link it cannot read (%j)', async (link) => {
    await expect(createVercel({ run: fakeRunner([one(link)]) }).gitLink(PROJECT)).rejects.toThrow(/unexpected/);
  });

  // "no hooks listed" would add one more hook on every run
  it('does not create a hook when the connected project does not say which hooks it has', async () => {
    const run = fakeRunner([one({ type: 'github', org: 'me', repo: 'site' })]);
    await expect(createVercel({ run }).ensureDeployHook(PROJECT, 'corpus-release', 'main')).rejects.toThrow(/unexpected deploy hook/);
    run.done();
  });

  const notFound = { error: { code: 'not_found', message: 'Project not found.' } };

  it('findProject looks one up by name in the given scope', async () => {
    const run = fakeRunner([get('/v9/projects/site?teamId=team_9', { id: 'prj_1', name: 'site', accountId: 'team_9' })]);
    expect(await createVercel({ run }).findProject('site', 'team_9')).toEqual(PROJECT);
  });

  // an error body is never read as a project, whatever the exit code
  it.each([
    ['not_found', 0],
    ['not_found', 1],
    ['forbidden', 0],
  ])('findProject is null for %s (exit %s)', async (code, exit) => {
    const run = fakeRunner([{ ...get('/v9/projects/site', { error: { code, message: 'no' } }), code: exit }]);
    expect(await createVercel({ run }).findProject('site')).toBeNull();
  });

  // 67.0.0 throws on a 4xx: nothing on stdout, the status on stderr, exit 1
  const refusal = (stderr: string) => ({ tool: 'vercel' as const, args: ['api', '/v9/projects/site', '--raw'], stderr, code: 1 });

  it.each([
    'Error: Project not found. (404)\n',
    'Error: Not authorized (403)\nLearn More: https://err.sh/vercel/example\n',
    '\u001b[31mError:\u001b[39m Project not found. (404)\r\n',
  ])('findProject is null for the refusal the CLI prints (%j)', async (stderr) => {
    expect(await createVercel({ run: fakeRunner([refusal(stderr)]) }).findProject('site')).toBeNull();
  });

  it.each([
    'Error: Too many requests (429)\n',
    'Error: Response Error (500)\n',
    'Error: The specified token is not valid. Use `vercel login` to generate a new token.\n',
    'socket hang up while reading (404) bytes\n',
  ])('findProject throws on another refusal (%j)', async (stderr) => {
    await expect(createVercel({ run: fakeRunner([refusal(stderr)]) }).findProject('site')).rejects.toThrow(/vercel api failed \(exit 1\)/);
  });

  it('any other read of a refused request fails with what the CLI said', async () => {
    const run = fakeRunner([{ ...refusal('Error: Project not found. (404)\n'), args: ['api', '/v9/projects?limit=100', '--raw'] }]);
    await expect(createVercel({ run }).listProjects()).rejects.toThrow(/Project not found\. \(404\)/);
  });

  it('findProject throws on any other failure, so it never reads as "no such project"', async () => {
    const path = '/v9/projects/site';
    const run = fakeRunner([get(path, { error: { code: 'rate_limited', message: 'slow down' } }), { tool: 'vercel', args: ['api', path, '--raw'], stderr: 'network down', code: 1 }, get(path, { hello: 1 })]);
    const vercel = createVercel({ run });
    await expect(vercel.findProject('site')).rejects.toThrow(/slow down/);
    await expect(vercel.findProject('site')).rejects.toThrow(/network down/);
    await expect(vercel.findProject('site')).rejects.toThrow(/unexpected/);
  });

  it.each(['..', '.', 'a/b', 'a?b', '-a', ''])('findProject refuses %j, which could change the API path', async (name) => {
    await expect(createVercel({ run: fakeRunner([]) }).findProject(name)).rejects.toThrow(/not a project/);
  });

  it('an error reply with exit 0 is never read as a project list', async () => {
    const run = fakeRunner([get('/v9/projects?limit=100', notFound)]);
    await expect(createVercel({ run }).listProjects()).rejects.toThrow(/Project not found/);
  });

  it('listProjects and createProject can name the team', async () => {
    const raw = { id: 'prj_1', name: 'site', accountId: 'team_9' };
    const run = fakeRunner([get('/v9/projects?limit=100&teamId=team_9', { projects: [raw] }), { tool: 'vercel', args: ['project', 'create', 'site'] }, get('/v9/projects/site?teamId=team_9', raw)]);
    const vercel = createVercel({ run });
    expect(await vercel.listProjects('team_9')).toEqual([PROJECT]);
    expect(await vercel.createProject('site', 'team_9')).toEqual(PROJECT);
    run.done();
  });

  const whoami = (stdout: unknown) => ({ tool: 'vercel' as const, args: ['whoami', '--json'], stdout: JSON.stringify(stdout) });

  it.each([
    [{ username: 'me', team: { id: 'team_9', slug: 'acme', name: 'Acme' } }, { orgId: 'team_9', label: 'the team Acme (acme)' }],
    [{ username: 'me', team: null }, { orgId: null, label: 'your personal account (me)' }],
  ])('currentScope says where a new project would go', async (reply, scope) => {
    expect(await createVercel({ run: fakeRunner([whoami(reply)]) }).currentScope()).toEqual(scope);
  });

  it.each([{}, { team: { slug: 'acme' } }, { loggedIn: false }])('currentScope throws rather than guess (%j)', async (reply) => {
    await expect(createVercel({ run: fakeRunner([whoami(reply)]) }).currentScope()).rejects.toThrow(/unexpected/);
  });

  // the CLI prints the new hook's URL: cut or in a form not known here, no pattern would catch it
  it.each([
    ['short', 'stderr', `created ${HOOK_URL} but then failed`],
    // only the last 2000 characters of an output are quoted: here that cut falls inside the URL
    ['long, cut inside the URL', 'stderr', `${HOOK_URL}${'x'.repeat(1990)}`],
    ['long, cut inside the URL, on stdout', 'stdout', `${HOOK_URL}${'x'.repeat(1990)}`],
    ['of an unknown URL form', 'stderr', 'created https://hooks.example/SECRETHOOK'],
  ] as const)('a failed hook creation quotes none of its output (%s)', async (_what, stream, text) => {
    const run = fakeRunner([project([]), { tool: 'vercel', args: ['deploy-hooks', 'create', 'corpus-release', '--git-branch', 'main', '--project', 'prj_1'], [stream]: text, code: 1 }]);
    const error = await createVercel({ run }).ensureDeployHook(PROJECT, 'corpus-release', 'main').catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain('SECRETHOOK');
    expect((error as Error).message).toContain('deploy-hooks create failed (exit 1)');
    expect((error as Error).cause).toBeUndefined();
  });

  it('a failed read with a long output cut inside a hook URL keeps no part of it', async () => {
    const run = fakeRunner([{ ...project([]), stdout: '', stderr: `${HOOK_URL}${'x'.repeat(1990)}`, code: 1 }]);
    const error = await createVercel({ run }).deployHookUrl(PROJECT, 'corpus-release', 'main').catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain('SECRETHOOK');
  });

  it('a failed project read never quotes a hook URL', async () => {
    const run = fakeRunner([{ ...project([hook]), code: 1 }]);
    const error = await createVercel({ run }).deployHookUrl(PROJECT, 'corpus-release', 'main').catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain('SECRETHOOK');
  });
});

describe('vercel: domains', () => {
  const path = '/v9/projects/prj_1/domains/example.com?teamId=team_9';

  it('hasDomain is true for an attached domain, verified or not', async () => {
    const run = fakeRunner([get(path, { name: 'example.com', verified: false })]);
    expect(await createVercel({ run }).hasDomain(PROJECT, 'example.com')).toBe(true);
  });

  it('hasDomain is false only for a not_found reply; anything else throws', async () => {
    const missing = fakeRunner([{ tool: 'vercel', args: ['api', path, '--raw'], stderr: 'Error: Not found (404)\n', code: 1 }]);
    expect(await createVercel({ run: missing }).hasDomain(PROJECT, 'example.com')).toBe(false);
    const broken = fakeRunner([{ tool: 'vercel', args: ['api', path, '--raw'], stderr: 'no network', code: 1 }]);
    await expect(createVercel({ run: broken }).hasDomain(PROJECT, 'example.com')).rejects.toThrow(/no network/);
  });

  it('addRedirect attaches the name as a permanent redirect, through the API', async () => {
    const args = ['api', '/v10/projects/prj_1/domains?teamId=team_9', '-X', 'POST', '-f', 'name=example.com', '-f', 'redirect=www.example.com', '-F', 'redirectStatusCode=308', '--raw'];
    const run = fakeRunner([{ tool: 'vercel', args, stdout: JSON.stringify({ name: 'example.com' }) }]);
    await createVercel({ run }).addRedirect(PROJECT, 'example.com', 'www.example.com');
    run.done();
  });

  it('addRedirect throws what the API refused with', async () => {
    const run = async () => ({ stdout: JSON.stringify({ error: { code: 'domain_already_in_use', message: 'example.com is already in use' } }), stderr: '', code: 1 });
    await expect(createVercel({ run }).addRedirect(PROJECT, 'example.com', 'www.example.com')).rejects.toThrow(/already in use/);
  });

  it('domainEntry says where an attached name redirects, and null for one that is not attached', async () => {
    const on = fakeRunner([get(path, { name: 'example.com', redirect: 'www.example.com' })]);
    expect(await createVercel({ run: on }).domainEntry(PROJECT, 'example.com')).toEqual({ redirect: 'www.example.com' });
    const missing = fakeRunner([{ tool: 'vercel', args: ['api', path, '--raw'], stderr: 'Error: Not found (404)\n', code: 1 }]);
    expect(await createVercel({ run: missing }).domainEntry(PROJECT, 'example.com')).toBeNull();
  });

  it.each(['--force', 'exa mple.com', 'example.com/x'])('refuses %s as a domain before any call', async (domain) => {
    const run = fakeRunner([]);
    await expect(createVercel({ run }).hasDomain(PROJECT, domain)).rejects.toThrow(/not a domain/);
  });

  it('domainsAdd never forces a domain away from another project', async () => {
    const run = fakeRunner([{ tool: 'vercel', args: ['domains', 'add', 'example.com', 'site'] }]);
    await createVercel({ run }).domainsAdd(PROJECT, 'example.com');
    expect(run.calls.flatMap((c) => c.args)).not.toContain('--force');
  });

  it('productionDomains lists the verified domains that serve the project itself', async () => {
    const domains = [
      { name: 'site.vercel.app', verified: true },
      { name: 'old.example.com', verified: true, redirect: 'example.com' },
      { name: 'preview.example.com', verified: true, gitBranch: 'dev' },
      { name: 'unverified.example.com', verified: false },
      { name: 'example.com', verified: true },
    ];
    const run = fakeRunner([get('/v9/projects/prj_1/domains?teamId=team_9', { domains })]);
    expect(await createVercel({ run }).productionDomains(PROJECT)).toEqual(['site.vercel.app', 'example.com']);
  });
});
