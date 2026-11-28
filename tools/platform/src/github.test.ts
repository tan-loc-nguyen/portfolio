import { describe, expect, it } from 'vitest';
import { createGithub, githubSlug, runUrl } from './github';
import { fakeRunner } from './fakes';

const SECRET = 'sbp_TOKEN_0123456789';
const REPO = 'me/site';

describe('github', () => {
  it('passes secrets on stdin, never in args', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['secret', 'set', 'SUPABASE_ACCESS_TOKEN', '--env', 'production', '--repo', REPO] }]);
    await createGithub(run).setSecret(REPO, 'production', 'SUPABASE_ACCESS_TOKEN', SECRET);
    run.done();
    expect(run.calls[0]?.opts?.input).toBe(SECRET);
    expect(run.calls[0]?.opts?.secrets).toContain(SECRET);
    expect(run.calls.flatMap((c) => c.args).join(' ')).not.toContain(SECRET);
  });

  it('sets a variable through stdin as well', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['variable', 'set', 'SITE_URL', '--env', 'production', '--repo', REPO] }]);
    await createGithub(run).setVariable(REPO, 'production', 'SITE_URL', 'https://x.vercel.app');
    expect(run.calls[0]?.opts?.input).toBe('https://x.vercel.app');
  });

  it('lists secret names of an environment', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['secret', 'list', '--env', 'production', '--repo', REPO, '--json', 'name'], stdout: '[{"name":"A"},{"name":"B"}]' }]);
    expect(await createGithub(run).listSecretNames(REPO, 'production')).toEqual(['A', 'B']);
  });

  it('fileOnMain reads a file of main raw, through gh api', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['api', `repos/${REPO}/contents/content/assistant/model.yaml?ref=main`, '-H', 'Accept: application/vnd.github.raw'], stdout: 'chat: x\n' }]);
    expect(await createGithub(run).fileOnMain(REPO, 'content/assistant/model.yaml')).toBe('chat: x\n');
    run.done();
    const missing = fakeRunner([{ tool: 'gh', args: ['api', `repos/${REPO}/contents/a?ref=main`, '-H', 'Accept: application/vnd.github.raw'], stderr: 'gh: Not Found (HTTP 404)', code: 1 }]);
    await expect(createGithub(missing).fileOnMain(REPO, 'a')).rejects.toThrow(/HTTP 404/);
  });

  const tip = { tool: 'gh' as const, args: ['api', `repos/${REPO}/commits/main`, '--jq', '.sha'], stdout: 'abc123\n' };
  const runs = (stdout: string) => ({ tool: 'gh' as const, args: ['run', 'list', '--repo', REPO, '--workflow', 'ci.yml', '--commit', 'abc123', '--limit', '1', '--json', 'status,conclusion'], stdout });

  it.each([
    ['[]', 'none'],
    ['[{"status":"in_progress","conclusion":""}]', 'running'],
    ['[{"status":"queued","conclusion":""}]', 'running'],
    ['[{"status":"completed","conclusion":"success"}]', 'success'],
    ['[{"status":"completed","conclusion":"failure"}]', 'failure'],
    ['[{"status":"completed","conclusion":"cancelled"}]', 'failure'],
  ])('mainTipCi maps run conclusions: %s is %s', async (stdout, state) => {
    const run = fakeRunner([tip, runs(stdout)]);
    expect(await createGithub(run).mainTipCi(REPO)).toBe(state);
    run.done();
  });

  const FIELDS = 'nameWithOwner,owner,visibility,url,isEmpty,viewerCanAdminister';
  const view = { tool: 'gh' as const, args: ['repo', 'view', REPO, '--json', FIELDS] };
  const withOrigin = (url: string | null) => ({ originUrl: async () => url });
  const ORIGIN = withOrigin(`https://github.com/${REPO}.git`);

  it('repoView is null when GitHub has no such repo', async () => {
    const stderr = "GraphQL: Could not resolve to a Repository with the name 'a/b'. (repository)";
    expect(await createGithub(fakeRunner([{ ...view, stderr, code: 1 }]), ORIGIN).repoView()).toBeNull();
  });

  it('repoView fails, and never says there is no repo, when gh itself fails', async () => {
    const run = fakeRunner([{ ...view, stderr: 'error connecting to api.github.com', code: 1 }]);
    await expect(createGithub(run, ORIGIN).repoView()).rejects.toThrow(/error connecting/);
  });

  // with no argument gh prefers a remote called upstream over origin, so the repo is always named
  it('repoView asks about the repo origin points to', async () => {
    const stdout = JSON.stringify({ nameWithOwner: REPO, owner: { login: 'me' }, visibility: 'PRIVATE', url: `https://github.com/${REPO}`, isEmpty: true, viewerCanAdminister: true });
    const run = fakeRunner([{ ...view, stdout }]);
    expect(await createGithub(run, ORIGIN).repoView()).toEqual({ nameWithOwner: REPO, owner: 'me', visibility: 'PRIVATE', url: `https://github.com/${REPO}`, empty: true, canAdminister: true });
    run.done();
  });

  it.each([null, 'https://gitlab.com/me/site.git', '/somewhere/site.git'])('repoView asks gh nothing when origin is %s', async (url) => {
    const run = fakeRunner([]);
    expect(await createGithub(run, withOrigin(url)).repoView()).toBeNull();
    run.done();
  });

  it('findRepo looks a repo up by name', async () => {
    const run = fakeRunner([{ ...view, stderr: 'GraphQL: Could not resolve to a Repository', code: 1 }]);
    expect(await createGithub(run).findRepo(REPO)).toBeNull();
    run.done();
  });

  it.each([
    'https://github.com/me/site',
    'https://github.com/me/site.git',
    'https://github.com/me/site/',
    'https://x-access-token:abc@github.com/me/site.git',
    'git@github.com:me/site.git',
    'ssh://git@github.com/me/site.git',
    'ssh://git@ssh.github.com:443/me/site.git',
  ])('githubSlug reads %s', (url) => {
    expect(githubSlug(url)).toBe('me/site');
  });

  it.each(['https://gitlab.com/me/site.git', 'https://github.com.evil.example/me/site', 'https://evil.example/github.com/me/site', 'git@evil.example:github.com/me/site', 'https://github.com/me'])('githubSlug refuses %s', (url) => {
    expect(githubSlug(url)).toBeNull();
  });

  it('keeps the dots of a repo name', () => {
    expect(githubSlug('git@github.com:me/me.github.io.git')).toBe('me/me.github.io');
  });

  it('loggedIn reads gh auth status, and login takes the terminal', async () => {
    const status = { tool: 'gh' as const, args: ['auth', 'status', '--hostname', 'github.com'] };
    const run = fakeRunner([status, { ...status, code: 1 }, { tool: 'gh', args: ['auth', 'login'] }]);
    const github = createGithub(run);
    expect(await github.loggedIn()).toBe(true);
    expect(await github.loggedIn()).toBe(false);
    expect(run.calls[0]?.opts?.timeoutMs).toBe(30_000);
    await github.login();
    expect(run.calls[2]?.opts?.interactive).toBe(true);
  });

  it('createRepo refuses while origin exists, before gh creates anything', async () => {
    const run = fakeRunner([]);
    await expect(createGithub(run, { originUrl: async () => 'https://github.com/other/site.git' }).createRepo('site', 'private')).rejects.toThrow(/git remote rename origin upstream/);
    run.done();
  });

  // gh --push would push the branch under its own name, and CI, Deploy and the deploy hook all expect main
  it('createRepo creates the repo and adds origin, and pushes nothing', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['repo', 'create', 'site', '--private', '--source', '.', '--remote', 'origin'] }]);
    await createGithub(run, { originUrl: async () => null }).createRepo('site', 'private');
    run.done();
  });

  it('runWorkflow returns the id of the new dispatch run, and watchRun reports its result', async () => {
    const list = { tool: 'gh' as const, args: ['run', 'list', '--repo', REPO, '--workflow', 'deploy.yml', '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId'] };
    const run = fakeRunner([
      { ...list, stdout: '[{"databaseId":7}]' },
      { tool: 'gh', args: ['workflow', 'run', 'deploy.yml', '--repo', REPO, '--ref', 'main'] },
      { ...list, stdout: '[{"databaseId":7}]' },
      { ...list, stdout: '[{"databaseId":8}]' },
      { tool: 'gh', args: ['run', 'watch', '8', '--repo', REPO, '--exit-status'], code: 1 },
      { tool: 'gh', args: ['run', 'view', '8', '--repo', REPO, '--json', 'status,conclusion'], stdout: '{"status":"completed","conclusion":"failure"}' },
    ]);
    const github = createGithub(run, { sleep: async () => {} });
    const id = await github.runWorkflow(REPO, 'deploy.yml');
    expect(id).toBe(8);
    expect(await github.watchRun(REPO, id)).toBe(false);
    run.done();
  });

  const environment = { tool: 'gh' as const, args: ['api', `repos/${REPO}/environments/production`, '--silent'] };

  // asked before creating: the PUT that creates an environment also updates one, and could reset its protection rules
  it('hasEnvironment tells a missing environment apart from a failed look', async () => {
    expect(await createGithub(fakeRunner([environment])).hasEnvironment(REPO, 'production')).toBe(true);
    expect(await createGithub(fakeRunner([{ ...environment, stderr: 'gh: Not Found (HTTP 404)', code: 1 }])).hasEnvironment(REPO, 'production')).toBe(false);
    await expect(createGithub(fakeRunner([{ ...environment, stderr: 'error connecting to api.github.com', code: 1 }])).hasEnvironment(REPO, 'production')).rejects.toThrow(/error connecting/);
  });

  // gh could repeat the value cut short or encoded, which no redaction matches
  it('a failed secret write reports the exit code and nothing gh printed', async () => {
    const stderr = `bad value ${SECRET.slice(0, 12)} base64 ${Buffer.from(SECRET).toString('base64')} url ${encodeURIComponent(`${SECRET}&`)}`;
    const run = fakeRunner([{ tool: 'gh', args: ['secret', 'set', 'VERCEL_TOKEN', '--env', 'production', '--repo', REPO], stderr, stdout: stderr, code: 4 }]);
    const error = await createGithub(run).setSecret(REPO, 'production', 'VERCEL_TOKEN', SECRET).catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/gh secret set VERCEL_TOKEN failed \(exit 4\)/);
    expect((error as Error).message).not.toMatch(/bad value|sbp_|base64 c2J/);
  });

  it('a failed variable write still says why', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['variable', 'set', 'SITE_URL', '--env', 'production', '--repo', REPO], stderr: 'HTTP 403', code: 1 }]);
    await expect(createGithub(run).setVariable(REPO, 'production', 'SITE_URL', 'https://x.example')).rejects.toThrow(/HTTP 403/);
  });

  // read as "nothing set", an unreadable list would have secrets replaced without anyone asking
  it.each(['[{"title":"A"}]', '[{"name":""}]', '[null]', '{"secrets":[]}'])('refuses a secret list it cannot read (%s)', async (stdout) => {
    const run = fakeRunner([{ tool: 'gh', args: ['secret', 'list', '--env', 'production', '--repo', REPO, '--json', 'name'], stdout }]);
    await expect(createGithub(run).listSecretNames(REPO, 'production')).rejects.toThrow(/unexpected secret list/);
  });

  const watch = { tool: 'gh' as const, args: ['run', 'watch', '8', '--repo', REPO, '--exit-status'], code: 1 };
  const state = { tool: 'gh' as const, args: ['run', 'view', '8', '--repo', REPO, '--json', 'status,conclusion'] };

  it('watchRun asks for the result when watching breaks off, and a successful run stays successful', async () => {
    expect(await createGithub(fakeRunner([watch, { ...state, stdout: '{"status":"completed","conclusion":"success"}' }])).watchRun(REPO, 8)).toBe(true);
  });

  it('watchRun says it cannot tell when the run is still going', async () => {
    await expect(createGithub(fakeRunner([watch, { ...state, stdout: '{"status":"in_progress","conclusion":""}' }])).watchRun(REPO, 8)).rejects.toThrow(/still in_progress/);
  });
});

describe('github: a workflow run', () => {
  const view = (...rest: string[]) => ['run', 'view', '7', '--repo', REPO, ...rest];

  it('names its page', () => {
    expect(runUrl(REPO, 7)).toBe(`https://github.com/${REPO}/actions/runs/7`);
  });

  it('lists the jobs with their conclusions, so a skipped deploy is not read as a success', async () => {
    const run = fakeRunner([{ tool: 'gh', args: view('--json', 'jobs'), stdout: '{"jobs":[{"name":"gate","conclusion":"success","steps":[]},{"name":"supabase","conclusion":"skipped"}]}' }]);
    expect(await createGithub(run).runJobs(REPO, 7)).toEqual([{ name: 'gate', conclusion: 'success' }, { name: 'supabase', conclusion: 'skipped' }]);
  });

  it.each(['{}', '{"jobs":{}}', '{"jobs":[{"conclusion":"success"}]}'])('refuses a job list it cannot read (%s)', async (stdout) => {
    const run = fakeRunner([{ tool: 'gh', args: view('--json', 'jobs'), stdout }]);
    await expect(createGithub(run).runJobs(REPO, 7)).rejects.toThrow(/unexpected job list/);
  });

  it('reads the log of the failed steps', async () => {
    const run = fakeRunner([{ tool: 'gh', args: view('--log-failed'), stdout: 'supabase\tSmoke test\tHTTP 503\n' }]);
    expect(await createGithub(run).failedLog(REPO, 7)).toContain('HTTP 503');
  });

  it('lists variable names of an environment, and refuses a list it cannot read', async () => {
    const args = ['variable', 'list', '--env', 'production', '--repo', REPO, '--json', 'name'];
    const run = fakeRunner([{ tool: 'gh', args, stdout: '[{"name":"SITE_URL"}]' }, { tool: 'gh', args, stdout: '[{}]' }]);
    const github = createGithub(run);
    expect(await github.listVariableNames(REPO, 'production')).toEqual(['SITE_URL']);
    await expect(github.listVariableNames(REPO, 'production')).rejects.toThrow(/unexpected variable list/);
  });
});
