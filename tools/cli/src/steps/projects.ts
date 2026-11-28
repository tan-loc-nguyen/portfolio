// What the Supabase and Vercel steps share: the --project/--create flags and the record of a started creation.
import { readState, writeState, type PendingProject, type State } from '@portfolio/platform-tools/state';
import { UsageError, type Flags } from '../step';

// the prefixes of the keys and tokens this setup handles, with enough after them to be one
const TOKEN_LIKE = /^(sk-|sbp_|sb_secret_|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{16,}$/i;

/** A name is shown, saved and sent as an argument, so one that looks like a pasted token is refused without being repeated. */
export function refuseTokenAsName(name: unknown): void {
  if (typeof name === 'string' && TOKEN_LIKE.test(name.trim())) {
    throw new UsageError('--name looks like a token or key, not a name, so it was not used and is not repeated here. If it is a real one, treat it as exposed and replace it. Nothing was done.');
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
