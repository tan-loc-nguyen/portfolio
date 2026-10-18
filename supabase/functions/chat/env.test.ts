import { describe, expect, it } from 'vitest';
import { EnvError, parseAllowedOrigins, parsePreviewPattern, parseSalt, readChatEnv, resolveServiceKey } from './env.ts';

const SALT = 'a-long-enough-random-salt';
const goodEnv: Record<string, string> = {
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_test_key' }),
  ANTHROPIC_API_KEY: 'sk-ant-test',
  IP_HASH_SALT: SALT,
  ALLOWED_ORIGINS: 'https://tan.dev,http://localhost:5173',
};
const getter = (env: Record<string, string | undefined>) => (name: string) => env[name];

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('expected a throw');
}

describe('parseAllowedOrigins', () => {
  it('parses a comma list, trimming whitespace and ignoring empty entries', () => {
    expect(parseAllowedOrigins(' https://tan.dev , http://localhost:5173,, ')).toEqual(['https://tan.dev', 'http://localhost:5173']);
  });
  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['only commas', ' , '],
    ['wildcard', '*'],
    ['wildcard subdomain', 'https://*.tan.dev'],
    ['trailing slash', 'https://tan.dev/'],
    ['path', 'https://tan.dev/app'],
    ['query', 'https://tan.dev?x=1'],
    ['no scheme', 'tan.dev'],
    ['other scheme', 'ftp://tan.dev'],
    ['credentials', 'https://user:pw@tan.dev'],
    ['uppercase host (not canonical)', 'https://TAN.dev'],
    ['default port spelled out (not canonical)', 'https://tan.dev:443'],
    ['one bad entry among good ones', 'https://tan.dev,*'],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseAllowedOrigins(raw)).toThrow(EnvError);
  });
  it('names the variable and never echoes the value', () => {
    const msg = messageOf(() => parseAllowedOrigins('https://secret-looking-host.example/path'));
    expect(msg).toContain('ALLOWED_ORIGINS');
    expect(msg).not.toContain('secret-looking-host');
  });
});

describe('parsePreviewPattern', () => {
  const good = String.raw`^https://portfolio-[a-z0-9-]+-tan\.vercel\.app$`;
  it('unset or empty means no preview origins (matches nothing)', () => {
    for (const raw of [undefined, '', '   ']) {
      const re = parsePreviewPattern(raw);
      expect(re.test('https://portfolio-x-tan.vercel.app')).toBe(false);
      expect(re.test('')).toBe(false);
      expect(re.test('https://tan.dev')).toBe(false);
    }
  });
  it('compiles a valid pattern', () => {
    expect(parsePreviewPattern(good).test('https://portfolio-git-x-tan.vercel.app')).toBe(true);
  });
  it.each([
    ['no ^https://', String.raw`https://portfolio-[a-z0-9-]+\.vercel\.app$`],
    ['http only', String.raw`^http://portfolio-x\.vercel\.app$`],
    ['no $', String.raw`^https://portfolio-x\.vercel\.app`],
    ['no vercel.app', String.raw`^https://portfolio-x\.example\.com$`],
    ['unescaped dot in vercel.app', '^https://portfolio-x.vercel.app$'],
    ['does not compile', String.raw`^https://(\.vercel\.app$`],
    ['match everything', '^https://.*$'],
  ])('rejects %s', (_name, raw) => {
    expect(() => parsePreviewPattern(raw)).toThrow(EnvError);
  });
  it('does not echo the pattern in the error', () => {
    const msg = messageOf(() => parsePreviewPattern(String.raw`^https://(UNIQUE-MARKER\.vercel\.app$`));
    expect(msg).toContain('PREVIEW_ORIGIN_PATTERN');
    expect(msg).not.toContain('UNIQUE-MARKER');
  });
});

describe('parseSalt', () => {
  it('accepts 16+ characters', () => expect(parseSalt('x'.repeat(16))).toBe('x'.repeat(16)));
  it.each([undefined, '', 'x'.repeat(15)])('rejects %j', (raw) => expect(() => parseSalt(raw)).toThrow(EnvError));
  it('does not echo the value', () => {
    expect(messageOf(() => parseSalt('short-secret'))).not.toContain('short-secret');
  });
});

describe('resolveServiceKey', () => {
  it('prefers SUPABASE_SECRET_KEYS.default', () => {
    expect(resolveServiceKey(getter({ SUPABASE_SECRET_KEYS: '{"default":"new"}', SUPABASE_SERVICE_ROLE_KEY: 'legacy' }))).toBe('new');
  });
  it('falls back to the legacy variable when the dict is unset, malformed or has no usable default', () => {
    for (const dict of [undefined, '', 'not json', '[]', 'null', '"str"', '{}', '{"default":""}', '{"default":5}', '{"other":"x"}']) {
      expect(resolveServiceKey(getter({ SUPABASE_SECRET_KEYS: dict, SUPABASE_SERVICE_ROLE_KEY: 'legacy' }))).toBe('legacy');
    }
  });
  it('throws (naming both variables, no values) when neither works', () => {
    const msg = messageOf(() => resolveServiceKey(getter({ SUPABASE_SECRET_KEYS: 'sb_secret_LEAKME not json' })));
    expect(msg).toContain('SUPABASE_SECRET_KEYS');
    expect(msg).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(msg).not.toContain('LEAKME');
  });
  it('does not leak the JSON parser message (it quotes the input)', () => {
    expect(messageOf(() => resolveServiceKey(getter({ SUPABASE_SECRET_KEYS: '{sb_secret_LEAKME' })))).not.toContain('LEAKME');
  });
});

describe('readChatEnv', () => {
  it('reads and validates everything', () => {
    const cfg = readChatEnv(getter(goodEnv));
    expect(cfg).toMatchObject({
      supabaseUrl: 'http://127.0.0.1:54321',
      serviceKey: 'sb_secret_test_key',
      anthropicApiKey: 'sk-ant-test',
      ipHashSalt: SALT,
      allowedOrigins: ['https://tan.dev', 'http://localhost:5173'],
    });
    expect(cfg.previewOriginPattern.test('https://anything-x.vercel.app')).toBe(false);
  });
  it.each(['SUPABASE_URL', 'ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS'])('fails when %s is missing, naming it', (name) => {
    const env = { ...goodEnv, [name]: undefined };
    expect(messageOf(() => readChatEnv(getter(env)))).toContain(name);
  });
  it('rejects a SUPABASE_URL that is not http(s)', () => {
    expect(() => readChatEnv(getter({ ...goodEnv, SUPABASE_URL: 'nope' }))).toThrow(EnvError);
  });
  it('refuses to start when ANTHROPIC_BASE_URL is set in a hosted runtime marker', () => {
    // hosted functions define SB_REGION (docs); a base URL override there would redirect the paid API key
    expect(() => readChatEnv(getter({ ...goodEnv, SB_REGION: 'eu-west-1', ANTHROPIC_BASE_URL: 'http://evil.example' }))).toThrow(/ANTHROPIC_BASE_URL/);
    expect(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' }))).not.toThrow();
  });
  it('error objects carry the variable name', () => {
    try {
      readChatEnv(getter({ ...goodEnv, IP_HASH_SALT: 'short' }));
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      expect((err as EnvError).variable).toBe('IP_HASH_SALT');
      return;
    }
    throw new Error('expected a throw');
  });
});
