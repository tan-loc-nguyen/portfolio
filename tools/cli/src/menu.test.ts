// Where each menu entry leads. The steps and actions here only record that they were reached, with their flags.
import { readState, writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { runMenu } from './menu';
import { CancelledError, IncompleteError, type Action, type Flags, type Step } from './step';
import { ACTIONS, STEPS } from './steps';
import { fakeContext, removeTempRoots } from './testkit';

afterEach(removeTempRoots);

type Reached = Array<[string, Flags]>;

function menu(answers: Array<boolean | string>, failing: Record<string, Error> = {}) {
  const reached: Reached = [];
  const record = (id: string) => async (_ctx: unknown, flags: Flags) => {
    reached.push([id, { ...flags }]);
    if (failing[id]) throw failing[id];
  };
  const steps: Step[] = STEPS.map((step) => ({ ...step, detect: async () => 'done', run: record(step.id) }));
  const actions: Action[] = ACTIONS.map((action) => ({ ...action, run: record(action.id) }));
  const result = fakeContext({ answers: [...answers] });
  return { ...result, reached, run: () => runMenu(steps, actions, result.ctx) };
}

describe('the menu', () => {
  it('offers corpus, the review of questions, status, deploy, check before push, settings and the setup steps', async () => {
    const result = menu(['exit']);
    await result.run();
    expect(result.asked[0]?.values).toEqual(['corpus', 'review', 'status', 'deploy', 'check', 'settings', 'step', 'exit']);
    expect(result.output()).toMatch(/plain git push shows no warning/);
  });

  it.each([
    [2, 'Review questions (2 new)'],
    [0, 'Review questions'],
  ])('with %i saved, the entry reads "%s"', async (saved, label) => {
    const { onPlatforms } = await import('./testLive');
    const result = await onPlatforms({ answers: ['exit'] });
    result.db.countOpenQuestions = async () => saved;
    await runMenu([], [], result.ctx);
    expect(result.asked[0]?.labels?.[1]).toBe(label);
  });

  it('shows the entry without a number when the count cannot be read, and the menu still works', async () => {
    const result = menu(['exit']);
    await result.run();
    expect(result.asked[0]?.labels?.[1]).toBe('Review questions');
  });

  it('says nothing is required and starts on Exit, so it is not read as another setup question', async () => {
    const result = menu(['exit']);
    await result.run();
    expect(result.asked[0]?.message).toMatch(/Anything else\? Nothing here is required/);
    expect(result.asked[0]?.picked).toBe('exit');
  });

  it('shows a failure as an error and a finished step as a success', async () => {
    const result = menu(['deploy', 'step', 'tools', 'exit'], { deploy: new IncompleteError('not deployed') });
    await result.run();
    expect(result.levels).toContainEqual(['error', 'not deployed']);
    expect(result.levels.some(([level, line]) => level === 'success' && /: done\.$/.test(line))).toBe(true);
  });

  it.each([
    [['corpus', 'preview', 'page'], 'preview', {}],
    [['corpus', 'preview', 'chat'], 'preview', { chat: true }],
    [['corpus', 'release'], 'release', {}],
    [['corpus', 'rollback'], 'rollback', {}],
    [['review'], 'review', {}],
    [['status'], 'status', {}],
    [['deploy'], 'deploy', {}],
    [['check'], 'check', {}],
    [['settings', 'domain'], 'domain', {}],
    [['settings', 'provider'], 'provider', {}],
    // lower list prices are kept: --allow-lower is never passed from here
    [['settings', 'prices'], 'provider', { 'refresh-prices': true }],
    [['settings', 'secret', 'VERCEL_TOKEN'], 'secrets', { replace: 'VERCEL_TOKEN' }],
    [['settings', 'evalkey'], 'eval-key', {}],
  ] as const)('%j reaches %s, with no flag that confirms anything', async (answers, id, flags) => {
    const result = menu([...answers, 'exit']);
    await result.run();
    expect(result.reached).toEqual([[id, flags]]);
  });

  it.each([
    [['corpus', 'back']],
    [['corpus', 'preview', 'back']],
    [['settings', 'back']],
    [['settings', 'secret', 'back']],
    [['step', 'back']],
  ])('%j goes back without doing anything', async (answers) => {
    const result = menu([...answers, 'exit']);
    await result.run();
    expect(result.reached).toEqual([]);
  });

  it('offers each secret that can be replaced, by name', async () => {
    const result = menu(['settings', 'secret', 'back', 'exit']);
    await result.run();
    expect(result.asked[2]?.values).toEqual(['SUPABASE_ACCESS_TOKEN', 'VERCEL_TOKEN', 'SUPABASE_DB_PASSWORD', 'ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'back']);
  });

  it('shows the error of what did not finish, and comes back', async () => {
    const result = menu(['status', 'check', 'exit'], { status: new Error('gh is down') });
    await result.run();
    expect(result.output()).toContain('gh is down');
    expect(result.reached.map(([id]) => id)).toEqual(['status', 'check']);
  });

  it('records a step run from here, and takes the record back when it does not finish', async () => {
    const done = menu(['deploy', 'exit']);
    await done.run();
    expect(readState(done.ctx.root).steps).toEqual({ deploy: 'done' });
    const failed = menu(['deploy', 'exit'], { deploy: new IncompleteError('no') });
    writeState(failed.ctx.root, { steps: { deploy: 'done' } });
    await failed.run();
    expect(readState(failed.ctx.root).steps).toEqual({});
  });

  // declining new prices says nothing about whether the provider was ever chosen
  it('a refresh of prices that is declined keeps the provider step done', async () => {
    const result = menu(['settings', 'prices', 'exit'], { provider: new IncompleteError('model.yaml was not changed') });
    writeState(result.ctx.root, { steps: { provider: 'done' } });
    await result.run();
    expect(readState(result.ctx.root).steps).toEqual({ provider: 'done' });
    expect(result.output()).toContain('model.yaml was not changed');
  });

  it('a cancel leaves the menu', async () => {
    const result = menu(['status'], { status: new CancelledError() });
    await expect(result.run()).rejects.toThrow(CancelledError);
  });
});
