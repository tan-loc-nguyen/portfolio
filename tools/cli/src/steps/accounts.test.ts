import { writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError } from '../step';
import { fakeContext, removeTempRoots } from '../testkit';
import { accountsStep } from './accounts';

afterEach(removeTempRoots);

describe('accounts step', () => {
  it('shows a link for each platform and asks, with no as the default', async () => {
    const { ctx, output, asked } = fakeContext({ answers: [true] });
    await accountsStep.run(ctx, {});
    for (const link of ['https://github.com/signup', 'https://supabase.com/dashboard/sign-up', 'https://vercel.com/signup']) expect(output()).toContain(link);
    expect(asked).toMatchObject([{ kind: 'confirm', initial: false }]);
  });

  it('is not finished when the user says no', async () => {
    const { ctx } = fakeContext({ answers: [false] });
    await expect(accountsStep.run(ctx, {})).rejects.toThrow(IncompleteError);
  });

  it('is done only once recorded: nothing else can show that the accounts exist', async () => {
    const { ctx } = fakeContext();
    expect(await accountsStep.detect(ctx)).toBe('todo');
    writeState(ctx.root, { steps: { accounts: 'done' } });
    expect(await accountsStep.detect(ctx)).toBe('done');
  });
});
