// Test doubles: a context whose prompts, git and installer are scripted, so no test reaches a terminal, a repo or an account.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliResult, Runner } from '@portfolio/platform-tools/run';
import { fakeRunner, type FakeCall } from '@portfolio/platform-tools/fakes';
import { createGithub } from '@portfolio/platform-tools/github';
import { createSupabase } from '@portfolio/platform-tools/supabase';
import { createVercel } from '@portfolio/platform-tools/vercel';
import type { OpenRouterModel } from './prices';
import type { Context, Prompts } from './step';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf8');
export const FIXTURE_LIST = (JSON.parse(fixture('openrouter-models.json')) as { data: OpenRouterModel[] }).data;
export const MODEL_YAML = fixture('model.yaml');
export const SUPABASE_TOML = readFileSync(join(import.meta.dirname, '../../platform/src/__fixtures__/supabase/config.toml'), 'utf8');

/** Answers every request from `reply` (a value becomes a JSON reply); `calls` records what was sent. */
export function fakeFetch(reply: (url: string) => unknown) {
  const calls: Array<{ url: string; headers: Record<string, string>; init: RequestInit }> = [];
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), headers: { ...(init.headers as Record<string, string> | undefined) }, init });
    const value = reply(String(url));
    return value instanceof Response ? value : Response.json(value);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const dirs: string[] = [];
export const removeTempRoots = () => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export function tempRoot(prefix = 'portfolio-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Answers the prompts in order; a prompt that was not expected fails the test. */
export function fakePrompts(answers: Array<boolean | string | string[]> = []) {
  const asked: Array<{ kind: keyof Prompts; message: string; initial?: boolean; picked?: string; values?: string[]; labels?: string[] }> = [];
  const next = (kind: keyof Prompts, message: string) => {
    if (answers.length === 0) throw new Error(`unexpected ${kind} prompt: ${message}`);
    return answers.shift();
  };
  const ui: Prompts = {
    async confirm(message, initial) {
      asked.push({ kind: 'confirm', message, initial });
      return next('confirm', message) as boolean;
    },
    async select<T extends string>(message: string, options: Array<{ value: T; label: string }>, initial?: T) {
      asked.push({ kind: 'select', ...(initial !== undefined && { picked: initial }), message, values: options.map((o) => o.value), labels: options.map((o) => o.label) });
      return next('select', message) as T;
    },
    async multiselect<T extends string>(message: string, options: Array<{ value: T; label: string }>) {
      asked.push({ kind: 'multiselect', message, values: options.map((o) => o.value), labels: options.map((o) => o.label) });
      return next('multiselect', message) as T[];
    },
    async text(message, fallback) {
      asked.push({ kind: 'text', message });
      return (next('text', message) as string) || fallback;
    },
    async password(message) {
      asked.push({ kind: 'password', message });
      return next('password', message) as string;
    },
  };
  return { ui, asked };
}

export const ok: CliResult = { stdout: '', stderr: '', code: 0 };
export const failed = (stderr: string, code = 1): CliResult => ({ stdout: '', stderr, code });

export const HEAD_COMMIT = 'a'.repeat(40);

/** Remotes that really change, so a test can see what the clone is left with. A reply can be added while a test runs. */
export function fakeGit(remotes: Record<string, string> = {}, replies: Record<string, CliResult> = {}) {
  const calls: Array<{ line: string; opts: Parameters<Context['git']>[1] }> = [];
  const git: Context['git'] = async (args, opts) => {
    const line = args.join(' ');
    calls.push({ line, opts });
    if (replies[line]) return replies[line];
    const [command, sub, first = '', second = ''] = args;
    // a clone on main at the top of its repo, with no private files and no ssh command of its own
    if (command === 'check-ignore' || command === 'ls-files' || command === '--no-replace-objects' || command === 'branch') return ok;
    if (command === 'rev-parse') return sub === '--show-prefix' ? ok : { ...ok, stdout: `${HEAD_COMMIT}\n` };
    if (command === 'symbolic-ref') return { ...ok, stdout: 'main\n' };
    if (command === 'config') return failed('', 1);
    if (command === 'remote' && sub === 'get-url') {
      const name = args.at(-1) ?? '';
      return remotes[name] === undefined ? failed(`error: No such remote '${name}'`, 2) : { ...ok, stdout: `${remotes[name]}\n` };
    }
    if (command === 'remote' && sub === 'rename' && remotes[first] !== undefined && remotes[second] === undefined) {
      remotes[second] = remotes[first];
      delete remotes[first];
      return ok;
    }
    if (command === 'remote' && sub === 'add' && remotes[first] === undefined) {
      remotes[first] = second;
      return ok;
    }
    if (command === 'push') return ok;
    // main on GitHub holds what the clone has
    if (command === 'ls-remote') return { ...ok, stdout: `${HEAD_COMMIT}\trefs/heads/main\n` };
    if (command === 'cat-file' || command === 'diff' || command === 'merge-base') return ok;
    throw new Error(`unexpected git ${line}`);
  };
  /** The calls that change something. */
  const changes = () => calls.map((c) => c.line).filter((line) => !/^(check-ignore|ls-files|--no-replace-objects log|symbolic-ref|rev-parse|config|remote get-url|ls-remote|cat-file|diff|merge-base) /.test(line));
  return { git, remotes, calls, changes };
}

export type FakeOptions = Partial<Omit<Context, 'github' | 'supabase' | 'supabaseApi' | 'vercel' | 'log' | 'task' | 'ui'>> & { answers?: Array<boolean | string | string[]>; script?: FakeCall[]; run?: Runner; fetch?: typeof fetch };

const unexpected = (what: string) => () => {
  throw new Error(`unexpected ${what}`);
};

export function fakeContext(options: FakeOptions = {}) {
  const { answers, script, run: given, fetch: givenFetch, ...overrides } = options;
  // no test reaches the network
  const fetch =
    givenFetch ??
    (async () => {
      throw new Error('unexpected request');
    });
  const prompts = fakePrompts(answers);
  const lines: string[] = [];
  /** The level given with each line that has one. */
  const levels: Array<[string, string]> = [];
  /** What a spinner would have said. */
  const tasks: string[] = [];
  const runner = fakeRunner(script ?? []);
  const run = given ?? runner;
  const git = fakeGit();
  const ctx: Context = {
    root: overrides.root ?? tempRoot(),
    os: 'darwin',
    interactive: true,
    git: git.git,
    probe: () => 'v26.13.0',
    has: () => true,
    handoff: {},
    env: {},
    sleep: async () => {},
    install: async (command) => {
      throw new Error(`unexpected install: ${command}`);
    },
    fetch,
    corpusDb: () => {
      throw new Error('unexpected database');
    },
    // no test builds content, reaches Docker, opens a port, starts a server or loads the evals unless it says so
    node: async (args) => unexpected(`node ${args.join(' ')}`)(),
    docker: async (args) => unexpected(`docker ${args.join(' ')}`)(),
    portInUse: async (port) => unexpected(`port probe ${port}`)(),
    listeners: async (ports) => unexpected(`lsof ${ports.join(' ')}`)(),
    start: (spec) => unexpected(`process ${spec.label}`)(),
    onSignal: () => () => {},
    raise: (signal) => unexpected(`raise ${signal}`)(),
    loadEvals: async () => unexpected('evals')(),
    triggerHook: async () => unexpected('deploy hook')(),
    ...overrides,
    ui: prompts.ui,
    log: (line, level) => {
      lines.push(line);
      if (level) levels.push([level, line]);
    },
    task: (message, run) => {
      tasks.push(message);
      return run();
    },
    github: createGithub(run, {
      originUrl: async () => {
        const result = await ctx.git(['remote', 'get-url', 'origin']);
        return result.code === 0 ? result.stdout.trim() : null;
      },
    }),
    supabase: createSupabase({ run, fetch }),
    supabaseApi: (accessToken) => createSupabase({ run, fetch, accessToken }),
    vercel: createVercel({ run }),
  };
  return { ctx, lines, levels, tasks, output: () => lines.join('\n'), asked: prompts.asked, runner };
}
