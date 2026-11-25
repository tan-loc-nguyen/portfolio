// What the Supabase and Vercel steps share: the --project/--create flags and the record of a started creation.
import { readState, writeState, type PendingProject, type State } from '@portfolio/platform-tools/state';
import { UsageError, type Flags } from '../step';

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
