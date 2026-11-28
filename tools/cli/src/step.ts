// What a wizard step is, and what it is given. A new step is one Step object added to the list in steps/index.ts.
import type { EvalsEntry } from '@portfolio/corpus-tools/cli';
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import type { Github } from '@portfolio/platform-tools/github';
import type { Listener } from '@portfolio/platform-tools/local-stack';
import type { CliResult } from '@portfolio/platform-tools/run';
import type { StepId } from '@portfolio/platform-tools/state';
import type { Supabase } from '@portfolio/platform-tools/supabase';
import type { Vercel } from '@portfolio/platform-tools/vercel';
import type { Level, TaskOptions } from './output';
import type { ProcessSpec, Running } from './processes';
import type { Probe } from './steps/tools';

export type StepStatus = 'done' | 'todo' | 'partial';
export type Flags = Record<string, string | boolean | undefined>;

export type Step = {
  id: StepId;
  title: string;
  /** The step's own flags; --yes always exists. */
  options?: Record<string, { type: 'string' | 'boolean' }>;
  /** What is true now: the state file alone can be stale. */
  detect(ctx: Context): Promise<StepStatus>;
  /** Resolves only when the step really succeeded, because that records it as done; otherwise it throws. */
  run(ctx: Context, flags: Flags): Promise<void>;
};

/** A command that is not a wizard step: a menu action with its own `portfolio <id>`. Nothing about it is recorded. */
export type Action = {
  id: string;
  title: string;
  /** The action's own flags; --yes always exists. */
  options?: Step['options'];
  run(ctx: Context, flags: Flags): Promise<void>;
};

/** Each prompt throws CancelledError on Ctrl-C or Esc. */
export type Prompts = {
  confirm(message: string, initial: boolean): Promise<boolean>;
  /** The cursor starts on `initial`, else on the first option. */
  select<T extends string>(message: string, options: Array<{ value: T; label: string; hint?: string }>, initial?: T): Promise<T>;
  /** At least one. */
  multiselect<T extends string>(message: string, options: Array<{ value: T; label: string; hint?: string }>): Promise<T[]>;
  /** An empty answer is `fallback`. */
  text(message: string, fallback: string): Promise<string>;
  /** Hidden input. */
  password(message: string): Promise<string>;
};

/** Secrets one step passes to a later one in the same run: memory only, never written to disk or state. */
export type Handoff = {
  /** The password of the Supabase project this run created; use it only when `ref` is the saved project. */
  dbPassword?: { ref: string; value: string };
};

export type Context = {
  root: string;
  os: NodeJS.Platform;
  /** False for `portfolio <step>`: nothing may wait for an answer. */
  interactive: boolean;
  ui: Prompts;
  log(line: string, level?: Level): void;
  /** A spinner while `run` waits. `run` must not ask anything or hand the terminal to another program. */
  task<T>(message: string, run: () => Promise<T>, options?: TaskOptions): Promise<T>;
  handoff: Handoff;
  /** This process's environment: where a step without a terminal reads what it would ask for. */
  env: Readonly<Record<string, string | undefined>>;
  sleep(ms: number): Promise<void>;
  github: Github;
  supabase: Supabase;
  /** Supabase with an access token, for what only the Management API does. */
  supabaseApi(accessToken: string): Supabase;
  vercel: Vercel;
  /** For public lists and provider model lists. */
  fetch: typeof fetch;
  corpusDb(url: string, serviceRoleKey: string): CorpusDb;
  /** git in the clone; `interactive` gives it the terminal, and then nothing is captured. */
  git(args: string[], opts?: { interactive?: boolean; env?: Record<string, string>; timeoutMs?: number }): Promise<CliResult>;
  probe: Probe;
  /** True when a program of this name is on PATH. */
  has(command: string): boolean;
  /** Runs an install command and returns its exit code. */
  install(command: string): Promise<number>;
  /** This Node on a script of the clone, captured. */
  node(args: string[]): Promise<CliResult>;
  /** The docker CLI, captured. */
  docker(args: string[]): Promise<CliResult>;
  /** True when something on this machine answers on the port. */
  portInUse(port: number): Promise<boolean>;
  /** Who listens on these ports, from lsof; not for Windows. */
  listeners(ports: number[]): Promise<Listener[]>;
  start(spec: ProcessSpec): Running;
  /** Until released, a stop signal goes to `handler` and no longer ends this process. */
  onSignal(handler: (signal: NodeJS.Signals) => void): () => void;
  /** Ends this process as `signal` would have. */
  raise(signal: NodeJS.Signals): void;
  /** The evals package, loaded when first needed. */
  loadEvals(): Promise<EvalsEntry>;
  triggerHook(url: string | null): Promise<void>;
};

/** The command line is wrong or incomplete (exit 2). */
export class UsageError extends Error {}
export class MissingFlagError extends UsageError {
  constructor(flag: string, why: string) {
    super(`missing ${flag}: ${why}`);
  }
}
/** The step did not finish; the message says what is left (exit 1). */
export class IncompleteError extends Error {}
export class CancelledError extends Error {}

/** --yes, or the user's answer. Without a terminal and without --yes it stops, naming the flag. */
export async function confirmed(ctx: Context, flags: Flags, question: string, initial: boolean): Promise<boolean> {
  if (flags['yes'] === true) return true;
  if (!ctx.interactive) throw new MissingFlagError('--yes', `needed to confirm "${question}"`);
  return ctx.ui.confirm(question, initial);
}
