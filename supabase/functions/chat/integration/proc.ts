// TEST ONLY (Task 6.4): child processes for the integration harness. Plain Node, no workspace imports.
//
// Every child gets a SCRUBBED environment (nothing the developer's shell exports for a real project can reach the Supabase
// CLI, pnpm or the corpus tooling), runs in its own process group (Ctrl-C does not reach it, so the harness cleans up itself)
// and has a timeout, so a hung command cannot hold the rig forever.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { basename } from 'node:path';

const DROPPED = /^(SUPABASE_|ANTHROPIC_|PG|POSTGRES_)/;

/** The inherited environment minus everything that could point a child at a real project or carry a real key. */
export function scrubbedEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || DROPPED.test(key) || key === 'DATABASE_URL') continue;
    env[key] = value;
  }
  return env;
}

type RunResult = { code: number | null; stdout: string; stderr: string };

/** Children currently running, so a teardown can kill whatever is still in flight. */
export const inFlight = new Set<ChildProcess>();

export function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  // Windows has no process groups, so only the child itself can be signalled
  if (process.platform === 'win32') {
    child.kill(signal);
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

export function killInFlight(): void {
  for (const child of inFlight) killGroup(child, 'SIGKILL');
}

/**
 * Runs a command to completion. `env` defaults to the scrubbed environment; a caller that needs more passes
 * `{ ...scrubbedEnv(), EXTRA: ... }`. Rejects on timeout (the process group is killed); the message names the command only.
 */
export function runCommand(command: string, args: string[], o: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    // detached is what makes the process group; on Windows it would open a console window instead
    const child = spawn(command, args, { cwd: o.cwd, env: o.env ?? scrubbedEnv(), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    inFlight.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timeoutMs = o.timeoutMs ?? 120_000;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, 'SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.once('error', (error) => {
      clearTimeout(timer);
      inFlight.delete(child);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      inFlight.delete(child);
      if (timedOut) reject(new Error(`${basename(command)} timed out after ${Math.round(timeoutMs / 1000)}s`));
      else resolve({ code, stdout, stderr });
    });
  });
}
