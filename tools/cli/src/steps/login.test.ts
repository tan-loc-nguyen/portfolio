import { fakeRunner, type FakeCall } from '@portfolio/platform-tools/fakes';
import { CliTimeoutError, ToolMissingError, type Runner } from '@portfolio/platform-tools/run';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError } from '../step';
import { fakeContext, removeTempRoots } from '../testkit';
import { loginStep } from './login';

afterEach(removeTempRoots);

const check = {
  gh: { tool: 'gh', args: ['auth', 'status', '--hostname', 'github.com'] },
  supabase: { tool: 'supabase', args: ['projects', 'list', '--output-format', 'json'] },
  vercel: { tool: 'vercel', args: ['whoami'] },
} satisfies Record<string, FakeCall>;
const login = {
  gh: { tool: 'gh', args: ['auth', 'login'] },
  supabase: { tool: 'supabase', args: ['login'] },
  vercel: { tool: 'vercel', args: ['login'] },
} satisfies Record<string, FakeCall>;
const out = (call: FakeCall): FakeCall => ({ ...call, code: 1 });

describe('login step', () => {
  it('asks nothing when all three logins work', async () => {
    const run = fakeRunner([check.gh, check.supabase, check.vercel]);
    const { ctx } = fakeContext({ run });
    await loginStep.run(ctx, {});
    run.done();
  });

  it('offers each login that fails, on the real terminal, and checks it again', async () => {
    const run = fakeRunner([out(check.gh), login.gh, check.gh, check.supabase, out(check.vercel), login.vercel, check.vercel]);
    const { ctx, asked } = fakeContext({ run, answers: [true, true] });
    await loginStep.run(ctx, {});
    run.done();
    expect(asked.map((a) => a.message)).toEqual([expect.stringContaining('GitHub'), expect.stringContaining('Vercel')]);
    expect(run.calls.filter((c) => c.opts?.interactive).map((c) => `${c.tool} ${c.args.join(' ')}`)).toEqual(['gh auth login', 'vercel login']);
  });

  it('starts the Supabase login on the real terminal too', async () => {
    const run = fakeRunner([check.gh, out(check.supabase), login.supabase, check.supabase, check.vercel]);
    await loginStep.run(fakeContext({ run, answers: [true] }).ctx, {});
    expect(run.calls[2]?.opts?.interactive).toBe(true);
  });

  it('is not finished when a login is declined, and still offers the others', async () => {
    const run = fakeRunner([out(check.gh), out(check.supabase), login.supabase, check.supabase, check.vercel]);
    const { ctx } = fakeContext({ run, answers: [false, true] });
    await expect(loginStep.run(ctx, {})).rejects.toThrow(/not logged in.*GitHub/i);
    run.done();
  });

  it('is not finished when the login fails or leaves you logged out', async () => {
    const run = fakeRunner([out(check.gh), out(login.gh), out(check.gh), out(check.supabase), login.supabase, out(check.supabase), check.vercel]);
    const { ctx } = fakeContext({ run, answers: [true, true] });
    await expect(loginStep.run(ctx, {})).rejects.toThrow(/GitHub, Supabase/);
    run.done();
  });

  it.each([{}, { yes: true }])('non-interactive never starts a login: it says what to run (%j)', async (flags) => {
    const run = fakeRunner([out(check.gh), out(check.supabase), out(check.vercel)]);
    const { ctx, output } = fakeContext({ run, interactive: false });
    const error = await loginStep.run(ctx, flags).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error).not.toBeInstanceOf(MissingFlagError);
    run.done();
    // supabase and vercel are not on PATH: they live in this project
    for (const command of ['gh auth login', 'npx --no -- supabase login', 'npx --no -- vercel login']) expect(output()).toContain(command);
  });

  /** gh and supabase work; the Vercel CLI is not in node_modules. */
  const withoutVercel: Runner = async (tool) => {
    if (tool === 'vercel') throw new ToolMissingError('vercel is not installed');
    return { stdout: '', stderr: '', code: 0 };
  };

  it('reports a missing Vercel CLI and what to do, instead of crashing', async () => {
    const { ctx, output } = fakeContext({ run: withoutVercel });
    await expect(loginStep.run(ctx, {})).rejects.toThrow(IncompleteError);
    expect(output()).toMatch(/Vercel CLI is not installed/);
    expect(output()).toContain('npm run setup');
    expect(output()).not.toContain('vercel login');
  });

  const hangingVercel: Runner = async (tool) => {
    if (tool === 'vercel') throw new CliTimeoutError('vercel timed out after 30 s');
    return { stdout: '', stderr: '', code: 0 };
  };

  it.each([true, false])('says it could not check a login that timed out, and what to run (interactive: %s)', async (interactive) => {
    // no prompt: a CLI that may be waiting for its own login is not started again
    const { ctx, output } = fakeContext({ run: hangingVercel, interactive });
    await expect(loginStep.run(ctx, {})).rejects.toThrow(/Vercel/);
    expect(output()).toMatch(/Vercel: could not check/);
    expect(output()).toContain('timed out after 30 s');
    expect(output()).toContain('npx --no -- vercel login');
    expect(await loginStep.detect(ctx)).toBe('partial');
  });

  it('says the same when the check after a login times out', async () => {
    let checks = 0;
    const run: Runner = async (tool, args) => {
      if (tool !== 'gh' || args[1] !== 'status') return { stdout: '', stderr: '', code: 0 };
      if (checks++ > 0) throw new CliTimeoutError('gh timed out after 30 s');
      return { stdout: '', stderr: '', code: 1 };
    };
    const { ctx, output } = fakeContext({ run, answers: [true] });
    await expect(loginStep.run(ctx, {})).rejects.toThrow(/GitHub/);
    expect(output()).toMatch(/GitHub: could not check.*gh auth login/);
  });

  it.each([
    ['done', [check.gh, check.supabase, check.vercel]],
    ['partial', [check.gh, out(check.supabase), check.vercel]],
    ['todo', [out(check.gh), out(check.supabase), out(check.vercel)]],
  ] as const)('detects %s from the three checks', async (status, script) => {
    expect(await loginStep.detect(fakeContext({ run: fakeRunner([...script]) }).ctx)).toBe(status);
  });

  it('is never done without the Vercel CLI', async () => {
    expect(await loginStep.detect(fakeContext({ run: withoutVercel }).ctx)).toBe('partial');
  });

  it('does not take a CLI that cannot run for a missing login', async () => {
    const broken: Runner = async () => Promise.reject(new Error('could not run gh: not found'));
    await expect(loginStep.detect(fakeContext({ run: broken }).ctx)).rejects.toThrow('could not run gh');
  });
});
