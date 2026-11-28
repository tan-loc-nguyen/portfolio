// What the Supabase and Vercel steps share: the --project/--create flags and the record of a started creation.
import { readState, writeState, type PendingProject, type State } from '@portfolio/platform-tools/state';
import { redact } from '@portfolio/platform-tools/run';
import { UsageError, type Context, type Flags, type Prompts } from '../step';

// the shape of a real key: a prefix as it is issued, then at least 32 more characters (31 for sb_secret_)
const KEY_LIKE = /^((sk-|sbp_|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{32,}|sb_secret_[A-Za-z0-9_-]{31,})$/;

/** Runs a step whose --name has the shape of a key with that name masked in all it prints, asks and throws; the name is used as given. */
export async function withNameMasked(ctx: Context, flags: Flags, run: (ctx: Context) => Promise<void>): Promise<void> {
  const name = flags['name'];
  if (typeof name !== 'string' || !KEY_LIKE.test(name.trim())) return run(ctx);
  const mask = (text: string) => redact(text, [name]);
  type Options = Parameters<Prompts['select']>[1];
  const masked = <T extends Options>(options: T) => options.map((option) => ({ ...option, label: mask(option.label), ...(option.hint !== undefined && { hint: mask(option.hint) }) })) as T;
  const ui: Prompts = {
    confirm: (message, initial) => ctx.ui.confirm(mask(message), initial),
    select: (message, options) => ctx.ui.select(mask(message), masked(options)),
    multiselect: (message, options) => ctx.ui.multiselect(mask(message), masked(options)),
    text: (message, fallback) => ctx.ui.text(mask(message), fallback),
    password: (message) => ctx.ui.password(mask(message)),
  };
  try {
    await run({ ...ctx, ui, log: (line) => ctx.log(mask(line)) });
  } catch (error) {
    if (error instanceof Error) error.message = mask(error.message);
    throw error;
  }
}

export const PROJECT_FLAGS = { project: { type: 'string' }, create: { type: 'boolean' }, replace: { type: 'boolean' }, name: { type: 'string' } } as const;

/** `createOnly` are the flags that mean nothing without --create. */
export function checkProjectFlags(flags: Flags, createOnly: string[]): void {
  if (flags['create'] === true) {
    if (flags['project'] !== undefined) throw new UsageError('--project picks an existing project and --create makes a new one: pass one of them');
    return;
  }
  const stray = createOnly.find((name) => flags[name] !== undefined);
  if (stray) throw new UsageError(`--${stray} goes with --create. Nothing was done.`);
}

/** Written before a project is created, and removed (undefined) once one is picked. */
export function markCreating(root: string, platform: keyof NonNullable<State['creating']>, pending: PendingProject | undefined): void {
  // an undefined value is left out of the JSON, which removes the key
  writeState(root, { creating: { ...readState(root).creating, [platform]: pending } as NonNullable<State['creating']> });
}
