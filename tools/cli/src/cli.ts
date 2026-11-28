// `portfolio`: no argument runs the wizard and then the menu; a step or action id runs that one without ever prompting.
import { parseArgs } from 'node:util';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { runMenu } from './menu';
import type { Level } from './output';
import { CancelledError, UsageError, type Action, type Context, type Flags, type Step } from './step';
import { runStep, runWizard } from './wizard';

export type Deps = {
  steps: Step[];
  actions: Action[];
  /** A person can answer prompts. */
  tty: boolean;
  log(line: string, level?: Level): void;
  error(line: string): void;
  context(interactive: boolean): Context;
};

type Command = Step | Action;

const isStep = (command: Command): command is Step => 'detect' in command;

const flagsOf = (command: Command) => Object.entries(command.options ?? {}).map(([name, { type }]) => `--${name}${type === 'string' ? ' <value>' : ''}`).join(' ');

function usage(deps: Deps): string {
  const list = (commands: Command[]) => commands.map((command) => `  ${command.id.padEnd(10)}${command.title}${command.options ? `  [${flagsOf(command)}]` : ''}`);
  return [
    'Usage:',
    `  ${portfolioCommand()}    guided setup, then the menu (needs a terminal)`,
    `  ${portfolioCommand('<command>', '[--yes]', '[flags]')}    one step or action, without prompts`,
    '',
    'Setup steps:',
    ...list(deps.steps),
    '',
    'Actions:',
    ...list(deps.actions),
  ].join('\n');
}

function parseCommand(args: string[], deps: Deps): { command: Command; flags: Flags } {
  const [id = '', ...rest] = args;
  const command = [...deps.steps, ...deps.actions].find((c) => c.id === id);
  // nothing unknown is repeated, here or below: it may be a pasted secret
  if (!command) throw new UsageError(`unknown step or action (what you typed is not repeated, in case it is a secret)\n\n${usage(deps)}`);
  try {
    // strict: a mistyped flag must not be ignored
    return { command, flags: { ...parseArgs({ args: rest, options: { ...command.options, yes: { type: 'boolean' } } }).values } };
  } catch {
    // nor is Node's own message, which quotes the argument
    throw new UsageError(
      `could not read the command line of the ${id} ${isStep(command) ? 'step' : 'command'}, which takes only ${['--yes', flagsOf(command)].filter(Boolean).join(' ')}. What you typed is not repeated, in case it holds a secret: no command takes a secret there. If you typed one, it is now in your shell history, so replace it.`,
    );
  }
}

async function wizardAndMenu(deps: Deps): Promise<void> {
  const ctx = deps.context(true);
  await runWizard(deps.steps, ctx);
  ctx.log('Setup is complete.\nNothing else is required. The menu that follows is optional.', 'done');
  await runMenu(deps.steps, deps.actions, ctx);
}

/** Returns the exit code. */
export async function main(argv: string[], deps: Deps): Promise<number> {
  // pnpm passes a `--` through to the script
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  if (args.includes('--help') || args.includes('-h')) {
    deps.log(usage(deps));
    return 0;
  }
  const single = args[0] !== undefined && !args[0].startsWith('-');
  /** Set once a one-command form is running at a terminal, where a person may expect to be asked. */
  let neverAsksHere = false;
  try {
    if (single) {
      const { command, flags } = parseCommand(args, deps);
      neverAsksHere = deps.tty && flags['yes'] !== true;
      const ctx = deps.context(false);
      if (isStep(command)) await runStep(command, ctx, flags);
      else await command.run(ctx, flags);
      deps.log(`${command.title}: done.`, 'success');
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
    if (neverAsksHere && error instanceof UsageError) deps.error(`This form never asks, because it is made for scripts. To be asked instead, run \`${portfolioCommand()}\` and use the menu.`);
    if (error instanceof UsageError) return 2;
    if (!single) deps.error(`Run \`${portfolioCommand()}\` again to carry on: finished steps are skipped.`);
    return 1;
  }
}
