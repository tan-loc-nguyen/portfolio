// `pnpm corpus` takes only the eval keys from .env.local, so a hosted database named there is never acted on.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEvalKeys } from './cli';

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
  'IP_HASH_SALT=salt',
  'VERCEL_TOKEN=token',
  '',
].join('\n');

describe('loadEvalKeys', () => {
  it('loads the two eval key names and nothing else, so no database comes from the file', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    loadEvalKeys(rootWith(FILE), env);
    expect(env).toEqual({ PATH: '/bin', ANTHROPIC_EVAL_API_KEY: 'eval-from-file', ANTHROPIC_API_KEY: 'prod-from-file' });
  });

  it('never overrides a name the process already has, even an empty one', () => {
    const env: NodeJS.ProcessEnv = { ANTHROPIC_EVAL_API_KEY: 'mine', ANTHROPIC_API_KEY: '' };
    loadEvalKeys(rootWith(FILE), env);
    expect(env).toEqual({ ANTHROPIC_EVAL_API_KEY: 'mine', ANTHROPIC_API_KEY: '' });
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
