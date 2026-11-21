// Unit tests for the harness's child-process helpers (no Supabase needed; runs in plain `pnpm test`).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inFlight, killGroup, runCommand, scrubbedEnv } from './proc.ts';

const LEAKY = {
  SUPABASE_ACCESS_TOKEN: 'sbp_x',
  SUPABASE_URL: 'https://prod.example',
  SUPABASE_SERVICE_ROLE_KEY: 'k',
  SUPABASE_INTEGRATION: '1',
  DATABASE_URL: 'postgres://prod',
  ANTHROPIC_API_KEY: 'sk-ant-real',
  ANTHROPIC_BASE_URL: 'https://x',
  PGPASSWORD: 'p',
  PGHOST: 'h',
  POSTGRES_PASSWORD: 'p',
};

describe('scrubbedEnv', () => {
  it('drops SUPABASE_*, DATABASE_URL, ANTHROPIC_*, PG* and POSTGRES_* and keeps the rest', () => {
    const base = { ...LEAKY, PATH: '/bin', HOME: '/home/x', LANG: 'C' };
    const env = scrubbedEnv(base);
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/x', LANG: 'C' });
    expect(base.SUPABASE_URL).toBe('https://prod.example'); // the input is not modified
  });

  it('skips undefined values', () => {
    expect(scrubbedEnv({ A: undefined, B: 'b' })).toEqual({ B: 'b' });
  });
});

describe('killGroup', () => {
  const platform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.restoreAllMocks();
  });

  it.each([
    ['win32', 'the child itself (Windows has no process groups)', 1, 0],
    ['linux', 'the whole group', 0, 1],
  ])('on %s kills %s', (os, _what, direct, group) => {
    Object.defineProperty(process, 'platform', { value: os });
    const processKill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const kill = vi.fn();
    killGroup({ pid: 4242, kill } as never, 'SIGKILL');
    expect(kill).toHaveBeenCalledTimes(direct);
    expect(processKill).toHaveBeenCalledTimes(group);
    if (group > 0) expect(processKill).toHaveBeenCalledWith(-4242, 'SIGKILL');
  });
});

describe('runCommand', () => {
  const saved: Record<string, string | undefined> = {};
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('never hands the inherited secrets to a child', async () => {
    for (const [key, value] of Object.entries(LEAKY)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    const script = 'console.log(JSON.stringify(Object.keys(process.env).filter((k) => /^(SUPABASE_|ANTHROPIC_|PG|POSTGRES_|DATABASE_URL)/.test(k))))';
    const result = await runCommand(process.execPath, ['-e', script], { cwd: process.cwd() });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([]);
  });

  it('kills a command that outlives its timeout and rejects without echoing its arguments', async () => {
    await expect(runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 60000) /* secret-arg */'], { cwd: process.cwd(), timeoutMs: 300 })).rejects.toThrow(/timed out after/);
    await expect(runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 60000) /* secret-arg */'], { cwd: process.cwd(), timeoutMs: 300 })).rejects.not.toThrow(/secret-arg/);
    expect(inFlight.size).toBe(0);
  });
});
