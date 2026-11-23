import { readState, writeState, type StepId } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { CancelledError, IncompleteError, type Step, type StepStatus } from './step';
import { fakeContext, removeTempRoots } from './testkit';
import { runStep, runWizard } from './wizard';

afterEach(removeTempRoots);

/** A step that reports `status` and records its runs. */
function step(id: StepId, status: StepStatus, run: () => Promise<void> = async () => {}) {
  const ran: StepId[] = [];
  const value: Step = {
    id,
    title: `${id} title`,
    detect: async () => status,
    run: async () => {
      ran.push(id);
      await run();
    },
  };
  return { ...value, ran };
}

const failing = (error: Error) => async () => {
  throw error;
};

describe('runWizard', () => {
  it('resumes at the first step not done', async () => {
    const { ctx } = fakeContext();
    writeState(ctx.root, { steps: { tools: 'done', accounts: 'done' } });
    const order: string[] = [];
    const steps = [step('tools', 'done'), step('accounts', 'done'), step('login', 'todo'), step('github', 'partial')].map((s) => ({
      ...s,
      run: async () => void order.push(s.id),
    }));
    await runWizard(steps, ctx);
    expect(order).toEqual(['login', 'github']);
    expect(readState(ctx.root).steps).toEqual({ tools: 'done', accounts: 'done', login: 'done', github: 'done' });
  });

  it('a step reporting done is skipped', async () => {
    const { ctx, output } = fakeContext();
    const done = step('tools', 'done');
    await runWizard([done], ctx);
    expect(done.ran).toEqual([]);
    expect(output()).toContain('tools title');
    // it is really done, so it is recorded even though this clone never ran it
    expect(readState(ctx.root).steps).toEqual({ tools: 'done' });
  });

  it('does not trust a stale done in state: detect decides', async () => {
    const { ctx } = fakeContext();
    writeState(ctx.root, { steps: { login: 'done' } });
    const login = step('login', 'todo', failing(new IncompleteError('not logged in')));
    await expect(runWizard([login], ctx)).rejects.toThrow('not logged in');
    expect(login.ran).toEqual(['login']);
    expect(readState(ctx.root).steps).toEqual({});
  });

  it('stops at a step that did not finish, and never records it or runs the next', async () => {
    const { ctx } = fakeContext();
    const next = step('github', 'todo');
    await expect(runWizard([step('tools', 'done'), step('login', 'todo', failing(new Error('network'))), next], ctx)).rejects.toThrow('network');
    expect(next.ran).toEqual([]);
    expect(readState(ctx.root).steps).toEqual({ tools: 'done' });
  });

  it('a detect that fails is not a done step', async () => {
    const { ctx } = fakeContext();
    const broken = { ...step('github', 'todo'), detect: failing(new Error('gh is down')) as () => Promise<StepStatus> };
    await expect(runWizard([broken], ctx)).rejects.toThrow('gh is down');
    expect(readState(ctx.root).steps).toEqual({});
  });
});

describe('runStep', () => {
  it('a cancelled step is not written as done', async () => {
    const { ctx } = fakeContext();
    await expect(runStep(step('accounts', 'todo', failing(new CancelledError())), ctx, {})).rejects.toThrow(CancelledError);
    expect(readState(ctx.root).steps).toEqual({});
  });

  it('a cancelled re-run keeps what was already recorded', async () => {
    const { ctx } = fakeContext();
    writeState(ctx.root, { steps: { accounts: 'done' } });
    await expect(runStep(step('accounts', 'done', failing(new CancelledError())), ctx, {})).rejects.toThrow(CancelledError);
    expect(readState(ctx.root).steps).toEqual({ accounts: 'done' });
  });

  it('a re-run that finds the step unfinished removes the old done', async () => {
    const { ctx } = fakeContext();
    writeState(ctx.root, { steps: { accounts: 'done', tools: 'done' } });
    await expect(runStep(step('accounts', 'done', failing(new IncompleteError('no'))), ctx, {})).rejects.toThrow(IncompleteError);
    expect(readState(ctx.root).steps).toEqual({ tools: 'done' });
  });
});
