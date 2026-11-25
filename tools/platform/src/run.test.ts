import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CliError, CliTimeoutError, redact, resolveTool, runJson, runOk, runProcess, tail, ToolMissingError } from './run';
import { fakeRunner } from './fakes';

const SECRET = 'sb_secret_VERYSECRET123';
const node = (script: string, opts: Parameters<typeof runProcess>[2] = {}) => runProcess(process.execPath, ['-e', script], opts);

describe('redaction', () => {
  it('redacts a secret echoed in stderr and stdout', async () => {
    const script = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.error('bad value '+s);console.log(s)})";
    const result = await node(script, { input: SECRET });
    expect(result.stderr).toBe('bad value ***\n');
    expect(result.stdout).toBe('***\n');
  });

  it('redacts a listed secret the child gets from elsewhere', async () => {
    const result = await node(`console.error(${JSON.stringify(`token ${SECRET} refused`)})`, { secrets: [SECRET] });
    expect(result.stderr).toBe('token *** refused\n');
  });

  it('redacts a secret inside a thrown error', async () => {
    const run = fakeRunner([{ tool: 'gh', args: ['api', `x/${SECRET}`], stderr: `failed for ${SECRET}`, code: 1 }]);
    const error = await runOk(run, 'gh', ['api', `x/${SECRET}`], { secrets: [SECRET] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect((error as Error).message).toContain('failed for ***');
    expect((error as Error).message).not.toContain(SECRET);
  });

  it('redacts the longest secret first and ignores empty ones', () => {
    expect(redact('abcdef abc', ['abc', 'abcdef', ''])).toBe('*** ***');
  });

  it('redacts the trimmed and the JSON-escaped forms of a secret', () => {
    const secret = 'pa"ss\\word-FAKE ';
    expect(redact(`a ${secret.trim()}\n b {"value":${JSON.stringify(secret)}} c ${JSON.stringify(secret.trim())}`, [secret])).toBe('a ***\n b {"value":"***"} c "***"');
  });

  it('a failed command shows stderr and the CLI error it printed as JSON on stdout', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['orgs', 'list'], stderr: 'a new version is available', stdout: '{"_tag":"Error","error":{"message":"Access token not provided"}}', code: 1 }]);
    await expect(runOk(run, 'supabase', ['orgs', 'list'])).rejects.toThrow(/a new version is available[\s\S]*Access token not provided/);
  });

  it('a failed command never dumps non-error stdout next to stderr', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['orgs', 'list'], stderr: 'boom', stdout: '[{"api_key":"revealed"}]', code: 1 }]);
    const error = await runOk(run, 'supabase', ['orgs', 'list']).catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain('revealed');
  });

  it('redacts a secret in a spawn failure', async () => {
    const error = await runProcess(`/nonexistent/${SECRET}`, [], { secrets: [SECRET] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliError);
    expect(String((error as Error).message)).not.toContain(SECRET);
  });
});

// the runner cannot redact a secret this call did not send, and a cut through one leaves a tail nothing later matches
describe('a long error output is cut without leaving half a value', () => {
  const OTHER = 'sk-SENTINEL-head-SENTINEL-middle pa ss-SENTINEL-tail';
  const failing = (stderr: string) => runOk(fakeRunner([{ tool: 'gh', args: ['api', 'x'], stderr, code: 1 }]), 'gh', ['api', 'x']).catch((e: unknown) => (e as Error).message);

  it.each([5, 12, 20, 30, 40, 48])('drops the whole line the cut falls in (%i characters of it kept by a plain slice)', async (kept) => {
    const rest = `\nthe real reason\n${'z'.repeat(1900)}`;
    const padding = 'y '.repeat(Math.ceil((2000 - rest.length - kept) / 2)).slice(0, 2000 - rest.length - kept);
    const message = await failing(`${'x'.repeat(100)} ${OTHER}${padding}${rest}`);
    expect(message).toContain('the real reason');
    expect(message).not.toMatch(/SENTINEL|ss-/);
  });

  it('on one long line, drops the token the cut falls in', () => {
    const cut = tail(`${'x '.repeat(50)}sk-SENTINELSENTINELSENTINEL ${'z '.repeat(995)}end`);
    expect(cut).not.toContain('SENTINEL');
    expect(cut.endsWith('end')).toBe(true);
    expect(tail(`SENTINEL${'z'.repeat(3000)}`)).not.toContain('zzz');
  });

  it('leaves a short output as it is', () => {
    expect(tail('boom\nbang')).toBe('boom\nbang');
  });
});

describe('resolveTool', () => {
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), 'tool root '));
    for (const [name, bin] of [['supabase', 'dist/supabase.js'], ['vercel', 'dist/vc.js']] as const) {
      mkdirSync(join(dir, 'node_modules', name, 'dist'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, bin: { [name]: bin } }));
    }
    return dir;
  };

  it('runs the package JS entry with node on every OS, never a .cmd shim (Windows cannot spawn one without a shell)', () => {
    const dir = root();
    for (const tool of ['vercel', 'supabase'] as const) {
      const { command, prefix } = resolveTool(tool, dir);
      expect(command).toBe(process.execPath);
      expect(prefix).toHaveLength(1);
      expect(prefix[0]).toMatch(/\.js$/);
      expect(prefix[0]).not.toMatch(/\.cmd$/);
    }
  });

  it('gh comes from PATH', () => {
    expect(resolveTool('gh', root())).toEqual({ command: 'gh', prefix: [] });
  });

  it('finds the installed supabase package from the workspace root', () => {
    expect(resolveTool('supabase').prefix[0]).toMatch(/node_modules[/\\]supabase[/\\]dist[/\\]supabase\.js$/);
  });

  // a forker has no pnpm on PATH after setup, so the command named is the npm one
  it('a missing package names the install command, as its own kind of error', () => {
    const resolve = () => resolveTool('vercel', mkdtempSync(join(tmpdir(), 'empty-')));
    expect(resolve).toThrow(/vercel is not installed.*npm run setup/);
    expect(resolve).toThrow(ToolMissingError);
    expect(resolve).toThrow(CliError);
  });
});

describe('runProcess', () => {
  it('handles a cwd with spaces', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'a cwd with spaces '));
    const result = await node('console.log(process.cwd())', { cwd });
    expect(realpathSync(result.stdout.trim())).toBe(realpathSync(cwd));
  });

  it('passes extra env to the child', async () => {
    const result = await node('console.log(process.env.VERCEL_ORG_ID)', { env: { VERCEL_ORG_ID: 'team_x' } });
    expect(result.stdout).toBe('team_x\n');
  });

  it('a child that never reads its stdin does not crash the caller', async () => {
    const result = await node('process.exit(3)', { input: 'x'.repeat(200_000) });
    expect(result.code).toBe(3);
  });
});

describe('runProcess with timeoutMs', () => {
  const HANG = 'setInterval(() => {}, 1000)';
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = async (pid: number) => {
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((done) => setTimeout(done, 50));
    return !alive(pid);
  };
  const pidFile = () => join(mkdtempSync(join(tmpdir(), 'pid-')), 'pid');
  const writePid = (file: string, pid: string) => `require('fs').writeFileSync(${JSON.stringify(file)}, String(${pid}));`;

  it('kills a child that does not finish, and says it timed out', async () => {
    const file = pidFile();
    const error = await node(`${writePid(file, 'process.pid')} ${HANG}`, { timeoutMs: 1500 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CliTimeoutError);
    expect(error).toBeInstanceOf(CliError);
    expect(String(error)).toMatch(/timed out after 1\.5 s/);
    expect(await gone(Number(readFileSync(file, 'utf8')))).toBe(true);
  }, 15_000);

  it('redacts the timeout error like any other', async () => {
    const error = await runProcess(process.execPath, ['-e', HANG], { timeoutMs: 200, secrets: [SECRET] }, `tool ${SECRET}`).catch((e: unknown) => e);
    expect(String(error)).toContain('tool ***');
    expect(String(error)).not.toContain(SECRET);
  });

  // the supabase package's launcher is exactly this: a node parent that starts the real binary on its own pipes
  it.skipIf(process.platform === 'win32')('does not wait for a grandchild holding the pipes, and the launcher passes the signal on', async () => {
    const file = pidFile();
    const launcher = `const child = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HANG)}], { stdio: 'inherit' }); ${writePid(file, 'child.pid')}
      process.on('SIGTERM', () => { child.kill('SIGTERM'); process.exit(1); });`;
    const started = Date.now();
    await expect(node(launcher, { timeoutMs: 1500 })).rejects.toThrow(CliTimeoutError);
    expect(Date.now() - started).toBeLessThan(8000);
    expect(await gone(Number(readFileSync(file, 'utf8')))).toBe(true);
  }, 15_000);

  it.skipIf(process.platform === 'win32')('forces out a child that ignores the first signal', async () => {
    const file = pidFile();
    await expect(node(`process.on('SIGTERM', () => {}); ${writePid(file, 'process.pid')} ${HANG}`, { timeoutMs: 1500 })).rejects.toThrow(CliTimeoutError);
    expect(await gone(Number(readFileSync(file, 'utf8')))).toBe(true);
  }, 15_000);

  it('leaves a child that finishes in time alone', async () => {
    expect(await node('console.log(1)', { timeoutMs: 10_000 })).toMatchObject({ stdout: '1\n', code: 0 });
  });
});

describe('runJson', () => {
  it('parses stdout', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['orgs', 'list'], stdout: '[{"id":"a"}]' }]);
    expect(await runJson(run, 'supabase', ['orgs', 'list'])).toEqual([{ id: 'a' }]);
  });

  it('bad JSON names the command and never echoes the output', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['projects', 'api-keys'], stdout: `not json ${SECRET}` }]);
    const error = await runJson(run, 'supabase', ['projects', 'api-keys']).catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/supabase projects api-keys did not return JSON/);
    expect((error as Error).message).not.toContain(SECRET);
  });
});
