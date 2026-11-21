import { describe, expect, it } from 'vitest';
import { createGithub } from './github';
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

  const view = { tool: 'gh' as const, args: ['repo', 'view', '--json', 'nameWithOwner,owner,visibility,url'] };

  it.each(['no git remotes found', 'none of the git remotes configured for this repository point to a known GitHub host', 'GraphQL: Could not resolve to a Repository with the name \'a/b\'. (repository)'])(
    'repoView is null without a GitHub repo (%s)',
    async (stderr) => {
      expect(await createGithub(fakeRunner([{ ...view, stderr, code: 1 }])).repoView()).toBeNull();
    },
  );

  it('repoView fails, and never says there is no repo, when gh itself fails', async () => {
    const run = fakeRunner([{ ...view, stderr: 'error connecting to api.github.com', code: 1 }]);
    await expect(createGithub(run).repoView()).rejects.toThrow(/error connecting/);
  });

  it('createRepo refuses while origin exists, before gh creates anything', async () => {
    const run = fakeRunner([]);
    await expect(createGithub(run, { originUrl: async () => 'https://github.com/other/site.git' }).createRepo('site', 'private')).rejects.toThrow(/git remote rename origin upstream/);
    run.done();
  });

  it('createRepo creates from this clone and pushes', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['repo', 'create', 'site', '--private', '--source', '.', '--remote', 'origin', '--push'] }]);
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

  const watch = { tool: 'gh' as const, args: ['run', 'watch', '8', '--repo', REPO, '--exit-status'], code: 1 };
  const state = { tool: 'gh' as const, args: ['run', 'view', '8', '--repo', REPO, '--json', 'status,conclusion'] };

  it('watchRun asks for the result when watching breaks off, and a successful run stays successful', async () => {
    expect(await createGithub(fakeRunner([watch, { ...state, stdout: '{"status":"completed","conclusion":"success"}' }])).watchRun(REPO, 8)).toBe(true);
  });

  it('watchRun says it cannot tell when the run is still going', async () => {
    await expect(createGithub(fakeRunner([watch, { ...state, stdout: '{"status":"in_progress","conclusion":""}' }])).watchRun(REPO, 8)).rejects.toThrow(/still in_progress/);
  });
});
