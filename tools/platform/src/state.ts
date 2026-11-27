// .portfolio/state.json: which projects this clone is set up against. Non-secret ids only.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { portfolioCommand } from './commands';

export type StepId = 'tools' | 'github' | 'accounts' | 'login' | 'supabase' | 'vercel' | 'provider' | 'secrets' | 'data' | 'release' | 'deploy';

/** A project a creation was started for; it stays until a project is picked, so a half-finished run is found again. */
export type PendingProject = { orgId: string; name: string };

/** What the production secrets name. */
export type SetFor = { repo: string; ref: string; projectId: string; siteUrl: string };

export type State = {
  github?: { repo: string };
  supabase?: { ref: string; name: string; orgId: string };
  vercel?: { projectId: string; orgId: string; name: string };
  siteUrl?: string;
  /** Saved secrets cannot be read back, so this is how the secrets step notices that they belong to other projects. */
  secrets?: {
    /** Which project the database password on GitHub is for; `ref` is '' after a write of it that did not finish. */
    dbPasswordFor?: { repo: string; ref: string };
    /** What each token on GitHub was last saved or vouched for. */
    accessTokenFor?: { repo: string; ref: string };
    vercelTokenFor?: { repo: string; orgId: string; projectId: string };
    /** Names only: replacements asked for whose new value has not arrived, so the old one may still be there. */
    replacing?: string[];
    /** Where each of those old values is: the repo (lowercase) of a GitHub secret, else the Supabase ref. */
    replacingAt?: Record<string, string[]>;
    /** What a finished run set everything for. */
    setFor?: SetFor;
    /** `setFor` as it was while a change of the site address has not finished: only that change may go on from it. */
    switching?: SetFor;
  };
  creating?: { supabase?: PendingProject; vercel?: PendingProject };
  steps: Partial<Record<StepId, 'done'>>;
};

const stateFile = (root: string) => join(root, '.portfolio', 'state.json');

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function readState(root: string): State {
  const file = stateFile(root);
  if (!existsSync(file)) return { steps: {} };
  const invalid = () => new Error(`${file} is not valid: fix it, or delete it and run \`${portfolioCommand()}\` again (it finds your existing projects)`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw invalid();
  }
  if (!isObject(parsed) || (parsed['steps'] !== undefined && !isObject(parsed['steps']))) throw invalid();
  return { ...(parsed as Partial<State>), steps: (parsed['steps'] ?? {}) as State['steps'] };
}

/** Merges `patch` (steps are merged, other keys replaced) and writes the file in one rename. */
export function writeState(root: string, patch: Partial<State>): State {
  const current = readState(root);
  const next: State = { ...current, ...patch, steps: { ...current.steps, ...patch.steps } };
  const file = stateFile(root);
  mkdirSync(join(root, '.portfolio'), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return next;
}
