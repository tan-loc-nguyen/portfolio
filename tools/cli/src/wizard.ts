// Runs the steps in order, and keeps .portfolio/state.json to what really happened.
import { readState, writeState, type State, type StepId } from '@portfolio/platform-tools/state';
import { IncompleteError, type Context, type Flags, type Step } from './step';

const record = (ctx: Context, id: StepId) => void writeState(ctx.root, { steps: { [id]: 'done' } });

function forget(ctx: Context, id: StepId): void {
  // an undefined value is left out of the JSON, which removes the key
  if (readState(ctx.root).steps[id]) writeState(ctx.root, { steps: { [id]: undefined } as unknown as State['steps'] });
}

export async function runStep(step: Step, ctx: Context, flags: Flags): Promise<void> {
  try {
    await step.run(ctx, flags);
  } catch (error) {
    // only an unfinished step takes back an earlier done; a cancel or a network error says nothing about it
    if (error instanceof IncompleteError) forget(ctx, step.id);
    throw error;
  }
  record(ctx, step.id);
}

/** Skips what is already done, runs the rest, and stops at the first step that does not finish. */
export async function runWizard(steps: Step[], ctx: Context): Promise<void> {
  for (const [index, step] of steps.entries()) {
    const label = `Step ${index + 1} of ${steps.length}: ${step.title}`;
    const status = await ctx.task(`Checking: ${step.title}`, () => step.detect(ctx), { quiet: true });
    if (status === 'done') {
      record(ctx, step.id);
      ctx.log(`${label} (already done)`, 'success');
      continue;
    }
    forget(ctx, step.id);
    ctx.log(`\n${label}${status === 'partial' ? ' (partly done)' : ''}`, 'step');
    await runStep(step, ctx, {});
  }
}
