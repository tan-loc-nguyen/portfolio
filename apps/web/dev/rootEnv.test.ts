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
        CORPUS_READER_DATABASE_URL: 'postgresql://x',
        SITE_URL: 'https://x.example',
        ANTHROPIC_API_KEY: 'k',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
        IP_HASH_SALT: 's',
        VITE_FUNCTIONS_URL: 'https://x',
        LOCAL_API_URL: 'http://127.0.0.1:1', // dev only: never copied into process.env
      },
      target,
    );
    expect(applied.sort()).toEqual(['CORPUS_READER_DATABASE_URL', 'CORPUS_SOURCE', 'SITE_URL']);
    expect(Object.keys(target).sort()).toEqual(['CORPUS_READER_DATABASE_URL', 'CORPUS_SOURCE', 'SITE_URL']);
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
});

const fileWith = (content: string) => {
  const root = mkdtempSync(join(tmpdir(), 'root-env-'));
  writeFileSync(join(root, '.env.local'), content);
  return root;
};

describe('readBuildEnvFile (util.parseEnv, the parser of the ops tools and env:sync)', () => {
  it('keeps `$` in a value untouched (Vite loadEnv would expand pa$word to pa)', () => {
    const root = fileWith('CORPUS_READER_DATABASE_URL=postgresql://u:pa$word@h/db\nCORPUS_SOURCE=active\n');
    expect(readBuildEnvFile(root)['CORPUS_READER_DATABASE_URL']).toBe('postgresql://u:pa$word@h/db');
    const quoted = fileWith("CORPUS_READER_DATABASE_URL='postgresql://u:pa$$w${x}rd@h/db'\n");
    expect(readBuildEnvFile(quoted)['CORPUS_READER_DATABASE_URL']).toBe('postgresql://u:pa$$w${x}rd@h/db');
  });

  it('keeps a `#` inside a quoted value, and refuses an unquoted one instead of cutting the URL', () => {
    expect(readBuildEnvFile(fileWith("CORPUS_READER_DATABASE_URL='postgresql://u:p#ss@h/db'\n"))['CORPUS_READER_DATABASE_URL']).toBe('postgresql://u:p#ss@h/db');
    expect(() => readBuildEnvFile(fileWith('CORPUS_READER_DATABASE_URL=postgresql://u:p#ss@h/db\n'))).toThrow(/CORPUS_READER_DATABASE_URL.*unquoted '#'/);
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
      readBuildEnvFile(fileWith('CORPUS_READER_DATABASE_URL=postgresql://u:SENTINEL#x@h/db\n'));
    } catch (error) {
      expect((error as Error).message).not.toContain('SENTINEL');
      return;
    }
    throw new Error('expected a throw');
  });
});
