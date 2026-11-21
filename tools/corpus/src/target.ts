// Which database a command writes to (spec 7.5): the local stack, or the hosted project this clone picked. Never .env.local.
import type { State } from '@portfolio/platform-tools/state';
import type { Supabase } from '@portfolio/platform-tools/supabase';

export type TargetKind = 'local' | 'prod';

export type Target = { kind: TargetKind; label: string; url: string; serviceRoleKey: string };

export type TargetDeps = {
  state: State;
  supabase: Pick<Supabase, 'localStatus' | 'listProjects' | 'apiKeys'>;
};

export async function resolveTarget(kind: TargetKind, { state, supabase }: TargetDeps): Promise<Target> {
  if (kind === 'local') {
    const local = await supabase.localStatus();
    if (local === null) throw new Error('the local Supabase stack is not running: run `pnpm db:start` first');
    return { kind, label: `Target: LOCAL (${local.url})`, ...local };
  }
  const ref = state.supabase?.ref;
  if (ref === undefined) throw new Error('no Supabase project picked yet for this clone: run `pnpm portfolio supabase`');
  const project = (await supabase.listProjects()).find((p) => p.ref === ref);
  if (project === undefined) {
    throw new Error(`project ${ref} is not in the Supabase account the CLI is logged into: run \`pnpm supabase login\` with the right account, or pick the project again with \`pnpm portfolio supabase\``);
  }
  return { kind, label: `Target: hosted project ${project.name} (${ref})`, ...(await supabase.apiKeys(ref)) };
}
