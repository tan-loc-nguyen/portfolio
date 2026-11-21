// Test doubles for the CLI wrappers (also used by tools/cli and tools/corpus).
import { redact, type CliTool, type RunOptions, type Runner } from './run';

export type FakeCall = { tool: CliTool; args: string[]; stdout?: string; stderr?: string; code?: number };

/** Answers the scripted calls in order and fails on any other call; `calls` records what was run. */
export function fakeRunner(script: FakeCall[]): Runner & { calls: Array<{ tool: CliTool; args: string[]; opts: RunOptions | undefined }>; done(): void } {
  const calls: Array<{ tool: CliTool; args: string[]; opts: RunOptions | undefined }> = [];
  const run = (async (tool, args, opts) => {
    const next = script[calls.length];
    calls.push({ tool, args, opts });
    if (next === undefined || next.tool !== tool || JSON.stringify(next.args) !== JSON.stringify(args)) {
      throw new Error(`unexpected call #${calls.length}: ${tool} ${args.join(' ')}\nexpected: ${next ? `${next.tool} ${next.args.join(' ')}` : 'no more calls'}`);
    }
    const secrets = [...(opts?.secrets ?? []), ...(opts?.input ? [opts.input.trim()] : [])];
    return { stdout: redact(next.stdout ?? '', secrets), stderr: redact(next.stderr ?? '', secrets), code: next.code ?? 0 };
  }) as Runner;
  return Object.assign(run, {
    calls,
    done() {
      if (calls.length !== script.length) throw new Error(`${script.length - calls.length} scripted call(s) never ran; next: ${script[calls.length]?.args.join(' ')}`);
    },
  });
}
