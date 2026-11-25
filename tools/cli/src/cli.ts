// `portfolio`: no argument runs the wizard and then the menu; a step id runs that one step without ever prompting.
import { parseArgs } from 'node:util';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import type { StepId } from '@portfolio/platform-tools/state';
import { runMenu } from './menu';
import { CancelledError, UsageError, type Context, type Flags, type Step } from './step';
import { runStep, runWizard } from './wizard';

export type Deps = {
  steps: Step[];
  /** Every step that may not be built yet; the ones missing from `steps` are not. */
  planned: Array<{ id: StepId; title: string }>;
  /** A person can answer prompts. */
  tty: boolean;
  log(line: string): void;
  error(line: string): void;
  context(interactive: boolean): Context;
};

const notBuilt = (deps: Deps) => deps.planned.filter((planned) => !deps.steps.some((step) => step.id === planned.id));

const flagsOf = (step: Step) => Object.entries(step.options ?? {}).map(([name, { type }]) => `--${name}${type === 'string' ? ' <value>' : ''}`).join(' ');

function usage(deps: Deps): string {
  return [
    'Usage:',
    `  ${portfolioCommand()}    guided setup, then the menu (needs a terminal)`,
    `  ${portfolioCommand('<step>', '[--yes]', '[flags]')}    one step, without prompts`,
    '',
    'Steps:',
    ...deps.steps.map((step) => `  ${step.id.padEnd(10)}${step.title}${step.options ? `  [${flagsOf(step)}]` : ''}`),
    ...(notBuilt(deps).length > 0 ? ['', `Not built yet: ${notBuilt(deps).map((s) => s.id).join(', ')}`] : []),
  ].join('\n');
}

function parseStep(args: string[], deps: Deps): { step: Step; flags: Flags } {
  const [id = '', ...rest] = args;
  const step = deps.steps.find((s) => s.id === id);
  if (!step) {
    if (notBuilt(deps).some((s) => s.id === id)) throw new UsageError(`the ${id} step is not built yet. Nothing was done.`);
    // nothing unknown is repeated, here or below: it may be a pasted secret
    throw new UsageError(`unknown step (what you typed is not repeated, in case it is a secret)\n\n${usage(deps)}`);
  }
  try {
    // strict: a mistyped flag must not be ignored
    return { step, flags: { ...parseArgs({ args: rest, options: { ...step.options, yes: { type: 'boolean' } } }).values } };
  } catch {
    // nor is Node's own message, which quotes the argument
    throw new UsageError(
      `could not read the command line of the ${id} step, which takes only ${['--yes', flagsOf(step)].filter(Boolean).join(' ')}. What you typed is not repeated, in case it holds a secret: no step takes a secret there. If you typed one, it is now in your shell history, so replace it.`,
    );
  }
}

async function wizardAndMenu(deps: Deps): Promise<void> {
  const ctx = deps.context(true);
  await runWizard(deps.steps, ctx);
  const rest = notBuilt(deps);
  ctx.log(
    rest.length > 0
      ? `\nThe steps built so far are done. Setup is not complete: these steps are not built yet: ${rest.map((s) => s.title).join(', ')}.`
      : '\nSetup is complete.',
  );
  await runMenu(deps.steps, ctx);
}

/** Returns the exit code. */
export async function main(argv: string[], deps: Deps): Promise<number> {
  // pnpm passes a `--` through to the script
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  if (args.includes('--help') || args.includes('-h')) {
    deps.log(usage(deps));
    return 0;
  }
  const oneStep = args[0] !== undefined && !args[0].startsWith('-');
  try {
    if (oneStep) {
      const { step, flags } = parseStep(args, deps);
      await runStep(step, deps.context(false), flags);
      deps.log(`${step.title}: done.`);
      return 0;
    }
    if (!deps.tty) {
      throw new UsageError(`the guided setup asks questions, so it needs a terminal. Run \`${portfolioCommand()}\` in one, or run one step at a time.\n\n${usage(deps)}`);
    }
    // not repeated: one of them may be a secret
    if (args.length > 0) throw new UsageError(`flags go with a step: ${portfolioCommand('<step>', '[flags]')}`);
    await wizardAndMenu(deps);
    return 0;
  } catch (error) {
    if (error instanceof CancelledError) {
      deps.log('Cancelled. The step you were in is not recorded as done.');
      return 130;
    }
    deps.error(error instanceof Error ? error.message : String(error));
    if (error instanceof UsageError) return 2;
    if (!oneStep) deps.error(`Run \`${portfolioCommand()}\` again to carry on: finished steps are skipped.`);
    return 1;
  }
}
