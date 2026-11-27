// `pnpm corpus` takes only the eval keys from .env.local, so a hosted database named there is never acted on.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evalKeyEnv, loadEvalKeys, main, runCorpus } from './cli';

const roots: string[] = [];
const rootWith = (envLocal?: string) => {
  const root = mkdtempSync(join(tmpdir(), 'eval-keys-'));
  roots.push(root);
  if (envLocal !== undefined) writeFileSync(join(root, '.env.local'), envLocal);
  return root;
};
afterEach(() => {
  vi.restoreAllMocks();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

const FILE = [
  '# local',
  'SUPABASE_URL=https://hosted.example',
  'SUPABASE_SERVICE_ROLE_KEY=hosted-key',
  'ANTHROPIC_EVAL_API_KEY="eval-from-file"',
  "ANTHROPIC_API_KEY='prod-from-file'",
  'OPENAI_EVAL_API_KEY=openai-eval-from-file',
  'OPENAI_API_KEY=openai-from-file',
  'OPENROUTER_EVAL_API_KEY=openrouter-eval-from-file',
  'OPENROUTER_API_KEY=openrouter-from-file',
  'IP_HASH_SALT=salt',
  'VERCEL_TOKEN=token',
  '',
].join('\n');

describe('evalKeyEnv (what `pnpm corpus` hands the evals)', () => {
  const NAMES = ['ANTHROPIC_EVAL_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_EVAL_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_EVAL_API_KEY', 'OPENROUTER_API_KEY'];
  afterEach(() => vi.unstubAllEnvs());

  it('loads into a copy: process.env is not changed, so gh, supabase, vercel and git never inherit a key from the file', () => {
    for (const name of NAMES) vi.stubEnv(name, undefined);
    vi.stubEnv('SHELL_OWN_NAME', 'kept');
    // names only, here and below: a failure must not print the real environment
    const before = Object.keys(process.env).sort();
    const env = evalKeyEnv(rootWith(FILE));
    expect(NAMES.map((name) => env[name])).toEqual(['eval-from-file', 'prod-from-file', 'openai-eval-from-file', 'openai-from-file', 'openrouter-eval-from-file', 'openrouter-from-file']);
    expect(env['SHELL_OWN_NAME']).toBe('kept');
    expect(env).not.toBe(process.env);
    expect(Object.keys(process.env).sort()).toEqual(before);
    for (const name of NAMES) expect(process.env[name]).toBeUndefined();
  });
});

describe('loadEvalKeys', () => {
  it("loads each provider's eval and chat key names and nothing else, so no database comes from the file", () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    loadEvalKeys(rootWith(FILE), env);
    expect(env).toEqual({
      PATH: '/bin',
      ANTHROPIC_EVAL_API_KEY: 'eval-from-file',
      ANTHROPIC_API_KEY: 'prod-from-file',
      OPENAI_EVAL_API_KEY: 'openai-eval-from-file',
      OPENAI_API_KEY: 'openai-from-file',
      OPENROUTER_EVAL_API_KEY: 'openrouter-eval-from-file',
      OPENROUTER_API_KEY: 'openrouter-from-file',
    });
    expect(env).not.toHaveProperty('SUPABASE_URL');
    expect(env).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
  });

  it('never overrides a name the process already has, even an empty one', () => {
    const mine = { ANTHROPIC_EVAL_API_KEY: 'mine', ANTHROPIC_API_KEY: '' };
    const env: NodeJS.ProcessEnv = { ...mine };
    loadEvalKeys(rootWith(FILE), env);
    expect(env).toMatchObject(mine);
  });

  it('adds nothing for names the file lacks, and does nothing without the file', () => {
    const env: NodeJS.ProcessEnv = {};
    loadEvalKeys(rootWith('SUPABASE_URL=https://hosted.example\n'), env);
    loadEvalKeys(rootWith(), env);
    expect(env).toEqual({});
  });

  it('prints nothing', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name));
    loadEvalKeys(rootWith(FILE), {});
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('main hands the commands the env of evalKeyEnv', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('the eval keys of .env.local, no database from it, and not process.env itself', async () => {
    for (const name of ['ANTHROPIC_EVAL_API_KEY', 'ANTHROPIC_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) vi.stubEnv(name, undefined);
    const exitCode = process.exitCode;
    const run = vi.fn<typeof runCorpus>(async () => 0);
    try {
      await main(['maintenance'], { run, root: rootWith(FILE) });
    } finally {
      process.exitCode = exitCode;
    }
    const env = run.mock.calls[0]?.[1].env as NodeJS.ProcessEnv;
    expect([env['ANTHROPIC_EVAL_API_KEY'], env['ANTHROPIC_API_KEY']]).toEqual(['eval-from-file', 'prod-from-file']);
    expect(env).not.toHaveProperty('SUPABASE_URL');
    expect(env).not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
    expect(env).not.toBe(process.env);
    expect(process.env['ANTHROPIC_EVAL_API_KEY']).toBeUndefined();
  });
});
