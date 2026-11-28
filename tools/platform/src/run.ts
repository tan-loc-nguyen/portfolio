// Runs gh, supabase and vercel. No shell ever, secrets travel on stdin where the CLI allows it, and every secret is
// redacted from what comes back (output and error messages).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SETUP_COMMAND } from './commands';

export type CliTool = 'gh' | 'supabase' | 'vercel';

export type RunOptions = {
  /** Written to the child's stdin, then closed; redacted like a secret. */
  input?: string;
  /** Values replaced with *** in the output and in every error message. */
  secrets?: string[];
  cwd?: string;
  /** Added on top of this process's environment; `undefined` takes a variable out. */
  env?: Record<string, string | undefined>;
  /** The child takes the terminal (logins): nothing is captured, so only for commands that handle no secret of ours. */
  interactive?: boolean;
  /** After this long the child is killed and the call fails with CliTimeoutError. */
  timeoutMs?: number;
};

/** For a login check: a logged-out CLI may sit waiting for a login of its own. */
export const LOGIN_CHECK_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 2000;

export type CliResult = { stdout: string; stderr: string; code: number };
export type Runner = (tool: CliTool, args: string[], opts?: RunOptions) => Promise<CliResult>;

export class CliError extends Error {
  override readonly name = 'CliError';
}

export class CliTimeoutError extends CliError {}

/** A project CLI that is not in node_modules. */
export class ToolMissingError extends CliError {}

export function redact(text: string, secrets: readonly string[]): string {
  // a CLI or an API may echo a value trimmed, or escaped inside JSON
  const forms = secrets.flatMap((s) => [s, s.trim()]).flatMap((s) => [s, JSON.stringify(s).slice(1, -1)]);
  // longest first, so a secret that contains another is replaced whole
  return [...new Set(forms)]
    .filter((s) => s !== '')
    .sort((a, b) => b.length - a.length)
    .reduce((out, secret) => out.replaceAll(secret, '***'), text);
}

/**
 * The end of a long output, from a whole line on (on a single line, a whole word on): a cut through a secret this call
 * did not send would leave a tail that no later redaction matches.
 */
export function tail(text: string, max = 2000): string {
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const line = cut.indexOf('\n');
  const from = line >= 0 ? line : cut.search(/\s/);
  return `[...] ${from < 0 ? '' : cut.slice(from + 1)}`;
}

const secretsOf = (opts: RunOptions): string[] => [...(opts.secrets ?? []), ...(opts.input ? [opts.input.trim()] : [])];

/** The workspace root: the directory with pnpm-workspace.yaml above this file. */
export function workspaceRoot(): string {
  for (let dir = import.meta.dirname; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (dirname(dir) === dir) return resolve(import.meta.dirname, '../../..');
  }
}

// The pinned CLIs ship a JS launcher, run with node: Node refuses to spawn a Windows .cmd shim without a shell (CVE-2024-27980).
export function resolveTool(tool: CliTool, root: string = workspaceRoot()): { command: string; prefix: string[] } {
  // gh is the user's own install; on Windows it is gh.exe, which spawn finds on PATH
  if (tool === 'gh') return { command: 'gh', prefix: [] };
  const dir = join(root, 'node_modules', tool);
  const manifest = join(dir, 'package.json');
  if (!existsSync(manifest)) throw new ToolMissingError(`${tool} is not installed in ${root}: run \`${SETUP_COMMAND}\``);
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8')) as { bin: string | Record<string, string> };
  const script = typeof bin === 'string' ? bin : bin[tool];
  if (script === undefined) throw new CliError(`the ${tool} package has no ${tool} entry point`);
  return { command: process.execPath, prefix: [join(dir, script)] };
}

const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

// a group of its own does not get the terminal's Ctrl+C, and a CLI left running could still finish a write
function forwardSignals(kill: (signal: NodeJS.Signals) => void): () => void {
  const release = () => FORWARDED.forEach((signal) => process.off(signal, forward));
  const forward = (signal: NodeJS.Signals) => {
    release();
    kill(signal);
    // listening took away the default, which is to exit: raise it again unless someone else is listening
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  FORWARDED.forEach((signal) => process.on(signal, forward));
  return release;
}

export function runProcess(command: string, args: string[], opts: RunOptions = {}, label = command): Promise<CliResult> {
  const secrets = secretsOf(opts);
  return new Promise((resolvePromise, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let release = () => {};
    let forcing = false;
    const fail = (error: unknown) => {
      clearTimeout(timer);
      release();
      const code = (error as { code?: string }).code;
      const why = code === 'ENOENT' ? 'not found (is it installed?)' : error instanceof Error ? error.message : String(error);
      reject(new CliError(redact(`could not run ${label}: ${why}`, secrets)));
    };
    // vercel's launcher cannot pass a signal to its native binary, so on POSIX a timed call gets a group that is killed whole
    const ownGroup = opts.timeoutMs !== undefined && !opts.interactive && process.platform !== 'win32';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: opts.interactive ? 'inherit' : 'pipe', windowsHide: true, detached: ownGroup });
    } catch (error) {
      fail(error);
      return;
    }
    const kill = (signal: NodeJS.Signals) => {
      if (!ownGroup || child.pid === undefined) return void child.kill(signal);
      try {
        process.kill(-child.pid, signal);
      } catch {
        // nothing of the group is left
      }
    };
    let timedOut = false;
    // after a timeout the group has had its SIGTERM: a stop signal then ends this process before the forced kill, so it is forced now
    if (ownGroup) release = forwardSignals((signal) => kill(timedOut ? 'SIGKILL' : signal));
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', fail);
    // a child that exits without reading its input closes the pipe: that is its exit code's business, not a crash
    child.stdin?.on('error', () => {});
    child.stdin?.end(opts.input ?? '');
    const { timeoutMs } = opts;
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        // SIGTERM first, so a CLI can clean up
        kill('SIGTERM');
        // the forwarder stays until then: a stop signal in between must still reach what is left of the group
        forcing = ownGroup;
        const force = setTimeout(() => {
          kill('SIGKILL');
          release();
        }, KILL_GRACE_MS);
        // a group's leader can exit while the rest ignores SIGTERM, so there this process stays for the forced kill
        if (!ownGroup) {
          force.unref();
          child.on('exit', () => clearTimeout(force));
        }
        // a grandchild can hold the pipes open, so neither the result nor this process waits for them
        child.stdout?.destroy();
        child.stderr?.destroy();
        reject(new CliTimeoutError(redact(`${label} timed out after ${timeoutMs / 1000} s`, secrets)));
      }, timeoutMs);
    }
    child.on('close', (code) => {
      clearTimeout(timer);
      if (!forcing) release();
      const text = (chunks: Buffer[]) => redact(Buffer.concat(chunks).toString('utf8'), secrets);
      resolvePromise({ stdout: text(out), stderr: text(err), code: code ?? 1 });
    });
  });
}

export const runCli: Runner = async (tool, args, opts = {}) => {
  const { command, prefix } = resolveTool(tool);
  return runProcess(command, [...prefix, ...args], { cwd: workspaceRoot(), ...opts }, tool);
};

/** The command without its flags' values, for messages: `supabase projects create`. */
const describe = (tool: CliTool, args: string[]) => {
  const flag = args.findIndex((a) => a.startsWith('-'));
  return [tool, ...args.slice(0, flag < 0 ? args.length : flag)].join(' ');
};

function jsonErrorMessage(stdout: string): string | null {
  try {
    const message = (JSON.parse(stdout) as { error?: { message?: unknown } }).error?.message;
    return typeof message === 'string' ? message : null;
  } catch {
    return null;
  }
}

/** Like the runner, but a non-zero exit throws with what the CLI reported. */
export async function runOk(run: Runner, tool: CliTool, args: string[], opts: RunOptions = {}): Promise<CliResult> {
  const result = await run(tool, args, opts);
  if (result.code === 0) return result;
  // Supabase's JSON mode prints its error on stdout; other stdout is left out when there is a stderr (it may hold keys)
  const stderr = result.stderr.trim();
  const reported = jsonErrorMessage(result.stdout) ?? (stderr === '' ? result.stdout.trim() : '');
  // redacted before the cut, which could otherwise split what the redaction looks for
  const detail = tail(redact([stderr, reported].filter(Boolean).join('\n'), secretsOf(opts)));
  throw new CliError(redact(`${describe(tool, args)} failed (exit ${result.code}): ${detail}`, secretsOf(opts)));
}

export async function runJson<T>(run: Runner, tool: CliTool, args: string[], opts: RunOptions = {}): Promise<T> {
  const { stdout } = await runOk(run, tool, args, opts);
  try {
    return JSON.parse(stdout) as T;
  } catch {
    // the output is never echoed: it may hold keys
    throw new CliError(redact(`${describe(tool, args)} did not return JSON`, secretsOf(opts)));
  }
}
