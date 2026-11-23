import { describe, expect, it } from 'vitest';
import { createVercel } from './vercel';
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
      { tool: 'vercel', args: ['git', 'connect', '--yes'] },
    ]);
    const vercel = createVercel({ run });
    await vercel.domainsAdd(PROJECT, 'example.com');
    await vercel.gitConnect(PROJECT);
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

  it('inspectProject prefers a verified custom production domain over vercel.app', async () => {
    const domains = [
      { name: 'site.vercel.app', verified: true },
      { name: 'old.example.com', verified: true, redirect: 'example.com' },
      { name: 'preview.example.com', verified: true, gitBranch: 'dev' },
      { name: 'unverified.example.com', verified: false },
      { name: 'example.com', verified: true },
    ];
    const run = fakeRunner([get('/v9/projects/prj_1/domains?teamId=team_9', { domains })]);
    expect(await createVercel({ run }).inspectProject(PROJECT)).toEqual({ productionDomain: 'example.com' });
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
  });

  // a logged-out CLI that waits for a login of its own must not hang the wizard
  it('the login check gives up after 30 s', async () => {
    const run = fakeRunner([{ tool: 'vercel', args: ['whoami'] }]);
    await createVercel({ run }).loggedIn();
    expect(run.calls[0]?.opts?.timeoutMs).toBe(30_000);
  });
});
