import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyBuildEnv, assertNoTruncatedValues, BUILD_ENV_NAMES, readBuildEnvFile } from './rootEnv';

describe('applyBuildEnv', () => {
  it('copies only the allow-listed build names, never the rest of the root file', () => {
    const target: NodeJS.ProcessEnv = {};
    const applied = applyBuildEnv(
      {
        CORPUS_SOURCE: 'example',
        SUPABASE_URL: 'http://127.0.0.1:1',
        SITE_URL: 'https://x.example',
        ANTHROPIC_API_KEY: 'k',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
        IP_HASH_SALT: 's',
        VITE_OTHER: 'x',
      },
      target,
    );
    expect(applied.sort()).toEqual(['SITE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
    expect(Object.keys(target).sort()).toEqual(['SITE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
  });

  it('never overrides a value the process already has, even an empty one', () => {
    const target: NodeJS.ProcessEnv = { SUPABASE_URL: 'http://127.0.0.1:1', SITE_URL: '' };
    applyBuildEnv({ SUPABASE_URL: 'http://127.0.0.1:2', SITE_URL: 'https://x.example' }, target);
    expect(target).toEqual({ SUPABASE_URL: 'http://127.0.0.1:1', SITE_URL: '' });
  });

  it('does nothing for an empty file env', () => {
    const target: NodeJS.ProcessEnv = {};
    expect(applyBuildEnv({}, target)).toEqual([]);
    expect(target).toEqual({});
  });

  it('carries exactly the build names, and no server-only secret besides the service key', () => {
    expect([...BUILD_ENV_NAMES].sort()).toEqual(['SITE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
  });
});

const fileWith = (content: string) => {
  const root = mkdtempSync(join(tmpdir(), 'root-env-'));
  writeFileSync(join(root, '.env.local'), content);
  return root;
};

describe('readBuildEnvFile (util.parseEnv, the parser of the ops tools and env:sync)', () => {
  it('keeps `$` in a value untouched (Vite loadEnv would expand pa$word to pa)', () => {
    const root = fileWith('SUPABASE_SERVICE_ROLE_KEY=k$word\nSITE_URL=https://x.example\n');
    expect(readBuildEnvFile(root)['SUPABASE_SERVICE_ROLE_KEY']).toBe('k$word');
    const quoted = fileWith("SUPABASE_SERVICE_ROLE_KEY='k$$w${x}rd'\n");
    expect(readBuildEnvFile(quoted)['SUPABASE_SERVICE_ROLE_KEY']).toBe('k$$w${x}rd');
  });

  it('keeps a `#` inside a quoted value, and refuses an unquoted one instead of cutting the URL', () => {
    expect(readBuildEnvFile(fileWith("SUPABASE_SERVICE_ROLE_KEY='k#ss'\n"))['SUPABASE_SERVICE_ROLE_KEY']).toBe('k#ss');
    expect(() => readBuildEnvFile(fileWith('SUPABASE_SERVICE_ROLE_KEY=k#ss\n'))).toThrow(/SUPABASE_SERVICE_ROLE_KEY.*unquoted '#'/);
    expect(() => assertNoTruncatedValues('SITE_URL=https://x.example/#top\n')).toThrow(/SITE_URL/);
    expect(() => assertNoTruncatedValues('SITE_URL=https://x.example # prod\n')).not.toThrow();
    // names the web build does not read are none of its business
    expect(() => assertNoTruncatedValues('IP_HASH_SALT=a#b\n')).not.toThrow();
  });

  it('returns only the allow-listed names, and nothing when there is no file', () => {
    const root = fileWith('SITE_URL=https://x.example\nANTHROPIC_API_KEY=k\nVITE_X=1\nSUPABASE_URL=http://127.0.0.1:1\n');
    expect(readBuildEnvFile(root)).toEqual({ SITE_URL: 'https://x.example', SUPABASE_URL: 'http://127.0.0.1:1' });
    expect(readBuildEnvFile(mkdtempSync(join(tmpdir(), 'root-env-')))).toEqual({});
  });

  it('the error never contains the value', () => {
    try {
      readBuildEnvFile(fileWith('SUPABASE_SERVICE_ROLE_KEY=SENTINEL#x\n'));
    } catch (error) {
      expect((error as Error).message).not.toContain('SENTINEL');
      return;
    }
    throw new Error('expected a throw');
  });
});
