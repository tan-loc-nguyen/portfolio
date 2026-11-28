// The menu after the wizard: each entry runs its step or action with prompts, never with a yes in advance.
import { providerKeyName } from '@portfolio/env-tools/sync';
import { CancelledError, type Action, type Context, type Flags, type Step } from './step';
import { openQuestionCount } from './steps/review';
import { replaceable } from './steps/secrets';
import { PUSH_REMINDER } from './untested';
import { runStep } from './wizard';

type Option = { value: string; label: string };

const BACK = { value: 'back', label: 'Back' };

export async function runMenu(steps: Step[], actions: Action[], ctx: Context): Promise<void> {
  const pick = (question: string, options: Option[]) => ctx.ui.select(question, [...options, BACK]);

  /** A failure is shown and the menu comes back; only a cancel leaves it. */
  const attempt = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      if (error instanceof CancelledError) throw error;
      ctx.log(error instanceof Error ? error.message : String(error), 'error');
    }
  };
  const step = (id: string, flags: Flags = {}) =>
    attempt(async () => {
      const found = steps.find((s) => s.id === id);
      if (!found) return;
      await runStep(found, ctx, flags);
      ctx.log(`${found.title}: done.`, 'success');
    });
  const action = (id: string, flags: Flags = {}) => attempt(async () => actions.find((a) => a.id === id)?.run(ctx, flags));

  async function corpus(): Promise<void> {
    const choice = await pick('Corpus', [
      { value: 'preview', label: 'Preview locally' },
      { value: 'release', label: 'Release data/personal' },
      { value: 'rollback', label: 'Roll back to an earlier version' },
    ]);
    if (choice === 'release') return step('release');
    if (choice === 'rollback') return action('rollback');
    if (choice !== 'preview') return;
    const preview = await pick('Preview what?', [
      { value: 'page', label: 'The page only (no Docker)' },
      { value: 'chat', label: 'The page and the chat (needs Docker; chat questions cost money)' },
    ]);
    if (preview !== 'back') await action('preview', preview === 'chat' ? { chat: true } : {});
  }

  async function settings(): Promise<void> {
    const choice = await pick('Settings', [
      { value: 'domain', label: 'Domain' },
      { value: 'provider', label: 'Chat provider and models' },
      { value: 'prices', label: 'Refresh prices' },
      { value: 'secret', label: 'Replace a secret' },
      { value: 'evalkey', label: 'Eval key' },
    ]);
    if (choice === 'domain') return action('domain');
    if (choice === 'provider') return step('provider');
    if (choice === 'evalkey') return action('eval-key');
    // run, not recorded: declining new prices says nothing about whether a provider was chosen
    if (choice === 'prices') return attempt(async () => steps.find((s) => s.id === 'provider')?.run(ctx, { 'refresh-prices': true }));
    if (choice !== 'secret') return;
    const name = await pick('Replace which secret?', replaceable(providerKeyName(ctx.root)).map((value) => ({ value, label: value })));
    if (name !== 'back') await step('secrets', { replace: name });
  }

  ctx.log(PUSH_REMINDER);
  // asked once, and again after a review: it takes a call to the live project
  let waiting = await openQuestionCount(ctx);
  for (;;) {
    const choice = await ctx.ui.select('Anything else? Nothing here is required.', [
      { value: 'corpus', label: 'Corpus: preview, release, roll back' },
      { value: 'review', label: waiting ? `Review questions (${waiting} new)` : 'Review questions' },
      { value: 'status', label: 'Status' },
      { value: 'deploy', label: 'Deploy now' },
      { value: 'check', label: 'Check before push' },
      { value: 'settings', label: 'Settings' },
      { value: 'step', label: 'Run a setup step again' },
      { value: 'exit', label: 'Exit' },
    ], 'exit');
    if (choice === 'exit') return;
    if (choice === 'corpus') await corpus();
    else if (choice === 'settings') await settings();
    else if (choice === 'deploy') await step('deploy');
    else if (choice === 'review') {
      await action('review');
      waiting = await openQuestionCount(ctx);
    }
    else if (choice === 'step') {
      const id = await pick('Which step?', steps.map((s) => ({ value: s.id, label: s.title })));
      if (id !== 'back') await step(id);
    } else await action(choice);
  }
}
