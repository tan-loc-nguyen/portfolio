import { originCheck } from '@portfolio/platform-tools/shipped';
import { readState, writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError } from '../step';
import { onPlatforms, outputAtQuestion, SAVED } from '../testLive';
import { REPO, RUN_ID, SITE } from '../testPlatforms';
import { removeTempRoots } from '../testkit';
import { runStep } from '../wizard';
import { deployStep } from './deploy';

afterEach(removeTempRoots);

const RUN_URL = `https://github.com/${REPO}/actions/runs/${RUN_ID}`;
const START = /Start the Deploy workflow/;
const dispatched = (result: { fake: { writes: string[] } }) => result.fake.writes.includes('dispatch deploy.yml');
const run = (result: Awaited<ReturnType<typeof onPlatforms>>, flags = {}) => deployStep.run(result.ctx, flags).then(() => undefined, (e: unknown) => e as Error);

describe('deploy now', () => {
  it('deploy now shows warnings before running', async () => {
    const result = await onPlatforms({ corpus: 'skipped', platform: { ci: 'failure' }, answers: [false] });
    const atQuestion = outputAtQuestion(result, START);
    const error = await run(result);
    expect(atQuestion()).toContain('warning: evals were skipped for this corpus');
    expect(atQuestion()).toContain('warning: CI on main is failure');
    // a No by default, and nothing was started
    expect(result.asked.map((a) => [a.kind, a.initial])).toEqual([['confirm', false]]);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(dispatched(result)).toBe(false);
  });

  it('warns when the prompt, config or model changed since the last full eval', async () => {
    const result = await onPlatforms({ corpus: 'stale', answers: [false] });
    await run(result);
    expect(result.output()).toContain('warning: the prompt, config or model changed since the last full eval');
  });

  it('says it builds main as GitHub has it, and that a run by hand does not wait for CI', async () => {
    const result = await onPlatforms({ answers: [false] });
    await run(result);
    expect(result.output()).toMatch(/main.*GitHub.*not pushed/is);
    expect(result.output()).toMatch(/does not wait for CI/i);
  });

  it('--yes starts it without a prompt, and still prints the warnings first', async () => {
    const result = await onPlatforms({ corpus: 'skipped', interactive: false });
    expect(await run(result, { yes: true })).toBeUndefined();
    expect(dispatched(result)).toBe(true);
    expect(result.output().indexOf('warning: evals were skipped')).toBeGreaterThanOrEqual(0);
    expect(result.output().indexOf('warning: evals were skipped')).toBeLessThan(result.output().indexOf(RUN_URL));
  });

  it('without a terminal and without --yes names the flag and starts nothing', async () => {
    const result = await onPlatforms({ interactive: false });
    expect(await run(result)).toBeInstanceOf(MissingFlagError);
    expect(dispatched(result)).toBe(false);
  });

  it('prints the run URL, and the site address once the run succeeded', async () => {
    const result = await onPlatforms({ answers: [true] });
    expect(await run(result)).toBeUndefined();
    expect(result.output()).toContain(RUN_URL);
    expect(result.output()).toContain(`Live: ${SITE}`);
  });

  it('a failed run says so with its URL, and names the function secrets when the smoke test got a 503', async () => {
    const log = 'supabase\tSmoke test\tHTTP 503\nsupabase\tSmoke test\tSENTINEL-log-line';
    const result = await onPlatforms({ answers: [true], platform: { deploy: { fails: true, log } } });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toContain(RUN_URL);
    expect(error?.message).toMatch(/FAILED/);
    expect(error?.message).toMatch(/function secrets are missing.*npm run portfolio -- secrets/s);
    // the other cause: main's function asks for another provider's key
    expect(error?.message).toMatch(/content\/assistant\/model\.yaml on GitHub's main names another provider.*git push origin HEAD:main/s);
    // a push is never named without the check of where it goes
    expect(error?.message).toContain(originCheck(REPO));
    expect(error?.message.indexOf(originCheck(REPO))).toBeLessThan(error?.message.indexOf('git push origin HEAD:main') ?? -1);
    // the log is searched, never shown
    expect(`${result.output()}${error?.message}`).not.toContain('SENTINEL');
    expect(result.output()).not.toContain('Live:');
  });

  it('a run that failed for another reason does not blame the secrets', async () => {
    // the failed step's own script is in the log, and mentions 503 itself
    const log = 'if [ "$status" = "503" ]; then echo "::error::function secrets missing or invalid"; fi\nerror: build failed';
    const result = await onPlatforms({ answers: [true], platform: { deploy: { fails: true, log } } });
    const error = await run(result);
    expect(error?.message).toContain(RUN_URL);
    expect(error?.message).not.toMatch(/function secrets/);
  });

  // the workflow's gate skips the deploy job when something is missing, and the run still ends green
  it('a run that skipped the deploy is not a deploy', async () => {
    const result = await onPlatforms({ answers: [true], platform: { deploy: { job: 'skipped' } } });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/nothing was deployed.*secrets/is);
    expect(error?.message).toContain(RUN_URL);
    expect(result.output()).not.toContain('Live:');
  });

  it('when watching breaks off, it claims neither success nor failure', async () => {
    const result = await onPlatforms({ answers: [true], platform: { deploy: { watchBreaks: true } } });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toContain(RUN_URL);
    expect(error?.message).not.toMatch(/FAILED/);
    expect(result.output()).not.toContain('Live:');
  });

  it('with no active corpus it warns first, and does not call the site live afterwards', async () => {
    const result = await onPlatforms({ corpus: 'none', answers: [true] });
    const atQuestion = outputAtQuestion(result, START);
    const error = await run(result);
    expect(atQuestion()).toMatch(/warning: there is no active corpus.*skips the site build/);
    expect(dispatched(result)).toBe(true);
    expect(error?.message).toMatch(/site was not built.*npm run portfolio -- release/is);
    expect(result.output()).not.toContain('Live:');
  });

  it('a corpus that cannot be read is a warning, with the key hidden, and CI is still reported', async () => {
    const result = await onPlatforms({ platform: { ci: 'failure' }, answers: [false] });
    result.db.getActive = async () => {
      throw new Error(`read active version: bad key sb_secret_SENTINELservice_ABCDEFGH`);
    };
    await run(result);
    expect(result.output()).toMatch(/warning: the live corpus could not be checked.*bad key \*\*\*/);
    expect(result.output()).toContain('warning: CI on main is failure');
    expect(result.output()).not.toContain('SENTINEL');
  });

  it('starts nothing when the saved repo now leads to another one', async () => {
    const result = await onPlatforms({ platform: { renamedTo: 'someone/else' } });
    expect(await run(result)).toBeInstanceOf(IncompleteError);
    expect(dispatched(result)).toBe(false);
  });

  it('needs the earlier steps', async () => {
    const result = await onPlatforms({ state: { github: { repo: REPO } } });
    expect((await run(result))?.message).toMatch(/npm run portfolio -- vercel/);
    expect(result.fake.calls).toEqual([]);
  });

  it('is done once a deploy is on record', async () => {
    const result = await onPlatforms();
    expect(await deployStep.detect(result.ctx)).toBe('todo');
    writeState(result.ctx.root, { ...SAVED, steps: { deploy: 'done' } });
    expect(await deployStep.detect(result.ctx)).toBe('done');
    expect(readState(result.ctx.root).steps.deploy).toBe('done');
  });
});

/** A hosted database that cannot be read until `after` reads have failed. */
function unreadable(result: Awaited<ReturnType<typeof onPlatforms>>, after = Number.POSITIVE_INFINITY) {
  let reads = 0;
  const fail = () => {
    if (reads++ < after) throw new Error("read active version: Could not find the table 'public.corpus_versions' in the schema cache");
  };
  const [getActive, activeVersionId] = [result.db.getActive.bind(result.db), result.db.activeVersionId.bind(result.db)];
  result.db.getActive = async () => (fail(), getActive());
  result.db.activeVersionId = async () => (fail(), activeVersionId());
}

describe('deploy: the site is live only when a corpus is known to be', () => {
  const recorded = (result: Awaited<ReturnType<typeof onPlatforms>>) => readState(result.ctx.root).steps.deploy;

  it('a corpus that stays unreadable after the run is not called live, and the step is not done', async () => {
    const result = await onPlatforms({ answers: [true] });
    unreadable(result);
    const error = await runStep(deployStep, result.ctx, {}).then(() => undefined, (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/whether the site was built is not known/i);
    expect(error?.message).toContain(RUN_URL);
    expect(result.output()).not.toContain('Live:');
    expect(recorded(result)).toBeUndefined();
  });

  it('read again after the run, no active corpus means the site was not built', async () => {
    const result = await onPlatforms({ corpus: 'none', answers: [true] });
    unreadable(result, 1);
    const error = await run(result);
    expect(error?.message).toMatch(/site was not built.*npm run portfolio -- release/is);
    expect(result.output()).not.toContain('Live:');
  });

  it('read again after the run, an active corpus means it is live', async () => {
    const result = await onPlatforms({ answers: [true] });
    unreadable(result, 1);
    expect(await run(result)).toBeUndefined();
    expect(result.output()).toContain(`Live: ${SITE}`);
  });
});

// the workflow writes to the projects named in GitHub's secrets, whatever this clone has picked since
describe('deploy: only to what the secrets were set for', () => {
  const OTHER = { ref: 'otherref', name: 'new db', orgId: 'o1' };

  it('after switching the Supabase project, nothing is dispatched until the secrets are set again', async () => {
    const result = await onPlatforms({ state: { ...SAVED, supabase: OTHER }, answers: [] });
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/secrets.*another Supabase project.*npm run portfolio -- secrets.*Nothing was deployed/is);
    expect(dispatched(result)).toBe(false);
  });

  it.each([
    ['GitHub repo', { repo: 'me/old-site' }],
    ['Vercel project', { projectId: 'prj_old' }],
    ['site address', { siteUrl: 'https://old.example.com' }],
  ])('refuses secrets set for another %s', async (what, other) => {
    const result = await onPlatforms({ state: { ...SAVED, secrets: { setFor: { ...SAVED.secrets!.setFor!, ...other } } }, answers: [] });
    expect((await run(result))?.message).toContain(what);
    expect(dispatched(result)).toBe(false);
  });

  it('refuses when no finished secrets run is on record', async () => {
    const result = await onPlatforms({ state: { ...SAVED, secrets: {} }, answers: [] });
    expect((await run(result))?.message).toMatch(/npm run portfolio -- secrets/);
    expect(dispatched(result)).toBe(false);
  });

  it('GitHub does not mind capitals in a repo name', async () => {
    const result = await onPlatforms({ state: { ...SAVED, secrets: { setFor: { ...SAVED.secrets!.setFor!, repo: 'Me/Site' } } }, answers: [true] });
    expect(await run(result)).toBeUndefined();
  });
});
