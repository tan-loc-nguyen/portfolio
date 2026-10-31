import { describe, expect, it } from 'vitest';
import { applyBuildEnv, BUILD_ENV_NAMES } from './rootEnv';

describe('applyBuildEnv', () => {
  it('copies only the allow-listed build names, never the rest of the root file', () => {
    const target: NodeJS.ProcessEnv = {};
    const applied = applyBuildEnv(
      {
        CORPUS_SOURCE: 'fixtures',
        CORPUS_READER_DATABASE_URL: 'postgresql://x',
        SITE_URL: 'https://x.example',
        ANTHROPIC_API_KEY: 'k',
        SUPABASE_SERVICE_ROLE_KEY: 'k',
        IP_HASH_SALT: 's',
        VITE_FUNCTIONS_URL: 'https://x',
        LOCAL_API_URL: 'http://127.0.0.1:1',
      },
      target,
    );
    expect(applied.sort()).toEqual(['CORPUS_READER_DATABASE_URL', 'CORPUS_SOURCE', 'SITE_URL']);
    expect(Object.keys(target).sort()).toEqual(['CORPUS_READER_DATABASE_URL', 'CORPUS_SOURCE', 'SITE_URL']);
  });

  it('never overrides a value the process already has, even an empty one', () => {
    const target: NodeJS.ProcessEnv = { CORPUS_SOURCE: 'fixtures', SITE_URL: '' };
    applyBuildEnv({ CORPUS_SOURCE: 'active', SITE_URL: 'https://x.example' }, target);
    expect(target).toEqual({ CORPUS_SOURCE: 'fixtures', SITE_URL: '' });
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
