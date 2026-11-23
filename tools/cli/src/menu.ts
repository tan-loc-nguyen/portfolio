// The menu shown after the wizard. So far it only re-runs setup steps; the rest is named so nobody takes it for working.
import { CancelledError, type Context, type Step } from './step';
import { runStep } from './wizard';

const NOT_BUILT = [
  { value: 'corpus', label: 'Corpus: preview, release, roll back', name: 'Corpus' },
  { value: 'status', label: 'Status', name: 'Status' },
  { value: 'deploy', label: 'Deploy now', name: 'Deploy now' },
  { value: 'settings', label: 'Settings', name: 'Settings' },
];

export async function runMenu(steps: Step[], ctx: Context): Promise<void> {
  for (;;) {
    const choice = await ctx.ui.select('What now?', [
      { value: 'step', label: 'Run a setup step again' },
      ...NOT_BUILT.map(({ value, label }) => ({ value, label, hint: 'not built yet' })),
      { value: 'exit', label: 'Exit' },
    ]);
    if (choice === 'exit') return;
    if (choice !== 'step') {
      ctx.log(`${NOT_BUILT.find((entry) => entry.value === choice)?.name}: not built yet. Nothing was done.`);
      continue;
    }
    const id = await ctx.ui.select('Which step?', [...steps.map((s) => ({ value: s.id as string, label: s.title })), { value: 'back', label: 'Back' }]);
    const step = steps.find((s) => s.id === id);
    if (!step) continue;
    try {
      await runStep(step, ctx, {});
      ctx.log(`${step.title}: done.`);
    } catch (error) {
      if (error instanceof CancelledError) throw error;
      ctx.log(error instanceof Error ? error.message : String(error));
    }
  }
}
