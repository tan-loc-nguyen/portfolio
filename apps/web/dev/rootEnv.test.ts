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
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
        SITE_URL: 'https://x.example',
        ANTHROPIC_API_KEY: 'k',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
        IP_HASH_SALT: 's',
        VITE_FUNCTIONS_URL: 'https://x',
        LOCAL_API_URL: 'http://127.0.0.1:1', // dev only: never copied into process.env
      },
      target,
    );
    expect(applied.sort()).toEqual(['CORPUS_SOURCE', 'SITE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_URL']);
    expect(Object.keys(target).sort()).toEqual(['CORPUS_SOURCE', 'SITE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_URL']);
  });

  it('never overrides a value the process already has, even an empty one', () => {
    const target: NodeJS.ProcessEnv = { CORPUS_SOURCE: 'example', SITE_URL: '' };
    applyBuildEnv({ CORPUS_SOURCE: 'active', SITE_URL: 'https://x.example' }, target);
    expect(target).toEqual({ CORPUS_SOURCE: 'example', SITE_URL: '' });
  });

  it('does nothing for an empty file env', () => {
    const target: NodeJS.ProcessEnv = {};
    expect(applyBuildEnv({}, target)).toEqual([]);
    expect(target).toEqual({});
  });

  it('covers the old CORPUS_REQUIRE_ACTIVE name too, so the loader can fail fast on it', () => {
    expect(BUILD_ENV_NAMES).toContain('CORPUS_REQUIRE_ACTIVE');
  });

  it('never carries a secret key name: the build reads with the publishable key only', () => {
    expect(BUILD_ENV_NAMES).toContain('SUPABASE_PUBLISHABLE_KEY');
    expect(BUILD_ENV_NAMES).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
  });
});

const fileWith = (content: string) => {
  const root = mkdtempSync(join(tmpdir(), 'root-env-'));
  writeFileSync(join(root, '.env.local'), content);
  return root;
};

describe('readBuildEnvFile (util.parseEnv, the parser of the ops tools and env:sync)', () => {
  it('keeps `$` in a value untouched (Vite loadEnv would expand pa$word to pa)', () => {
    const root = fileWith('SUPABASE_PUBLISHABLE_KEY=k$word\nCORPUS_SOURCE=active\n');
    expect(readBuildEnvFile(root)['SUPABASE_PUBLISHABLE_KEY']).toBe('k$word');
    const quoted = fileWith("SUPABASE_PUBLISHABLE_KEY='k$$w${x}rd'\n");
    expect(readBuildEnvFile(quoted)['SUPABASE_PUBLISHABLE_KEY']).toBe('k$$w${x}rd');
  });

  it('keeps a `#` inside a quoted value, and refuses an unquoted one instead of cutting the URL', () => {
    expect(readBuildEnvFile(fileWith("SUPABASE_PUBLISHABLE_KEY='k#ss'\n"))['SUPABASE_PUBLISHABLE_KEY']).toBe('k#ss');
    expect(() => readBuildEnvFile(fileWith('SUPABASE_PUBLISHABLE_KEY=k#ss\n'))).toThrow(/SUPABASE_PUBLISHABLE_KEY.*unquoted '#'/);
    expect(() => assertNoTruncatedValues('SITE_URL=https://x.example/#top\n')).toThrow(/SITE_URL/);
    expect(() => assertNoTruncatedValues('CORPUS_SOURCE=active # prod\n')).not.toThrow();
    // names the web build does not read are none of its business
    expect(() => assertNoTruncatedValues('IP_HASH_SALT=a#b\n')).not.toThrow();
  });

  it('returns only the allow-listed names, and nothing when there is no file', () => {
    const root = fileWith('CORPUS_SOURCE=example\nANTHROPIC_API_KEY=k\nVITE_X=1\nLOCAL_API_URL=http://127.0.0.1:1\n');
    expect(readBuildEnvFile(root)).toEqual({ CORPUS_SOURCE: 'example', LOCAL_API_URL: 'http://127.0.0.1:1' });
    expect(readBuildEnvFile(mkdtempSync(join(tmpdir(), 'root-env-')))).toEqual({});
  });

  it('the error never contains the value', () => {
    try {
      readBuildEnvFile(fileWith('SUPABASE_PUBLISHABLE_KEY=SENTINEL#x\n'));
    } catch (error) {
      expect((error as Error).message).not.toContain('SENTINEL');
      return;
    }
    throw new Error('expected a throw');
  });
});
