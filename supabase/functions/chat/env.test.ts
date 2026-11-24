import { describe, expect, it } from 'vitest';
import type { Provider } from '@portfolio/shared/chat';
import { EnvError, parseAllowedOrigins, parseSalt, readChatEnv, resolveServiceKey } from './env.ts';
import type { GetEnv } from './env.ts';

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
    ['http for a public host', 'http://tan.dev'],
    ['http for a lookalike of localhost', 'http://localhost.evil.com'],
    ['http for a private LAN address', 'http://192.168.1.5:5173'],
    ['http origin among https ones', 'https://tan.dev,http://example.com'],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseAllowedOrigins(raw)).toThrow(EnvError);
  });
  it('allows http only for loopback hosts', () => {
    expect(parseAllowedOrigins('http://localhost,http://localhost:5173,http://127.0.0.1:8080,http://[::1]:5173,https://localhost:3000')).toEqual([
      'http://localhost',
      'http://localhost:5173',
      'http://127.0.0.1:8080',
      'http://[::1]:5173',
      'https://localhost:3000',
    ]);
  });
  it('names the variable and never echoes the value', () => {
    const msg = messageOf(() => parseAllowedOrigins('https://secret-looking-host.example/path'));
    expect(msg).toContain('ALLOWED_ORIGINS');
    expect(msg).not.toContain('secret-looking-host');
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
  // whatever model.yaml says, unless a test names another provider
  const read = (get: GetEnv, provider: Provider = 'anthropic') => readChatEnv(get, provider);
  it('reads and validates everything', () => {
    const cfg = read(getter(goodEnv));
    expect(cfg).toMatchObject({
      supabaseUrl: 'http://127.0.0.1:54321',
      serviceKey: 'sb_secret_test_key',
      provider: 'anthropic',
      providerKey: 'sk-ant-test',
      ipHashSalt: SALT,
      allowedOrigins: ['https://tan.dev', 'http://localhost:5173'],
    });
  });
  it.each([
    ['anthropic', 'ANTHROPIC_API_KEY'],
    ['openai', 'OPENAI_API_KEY'],
    ['openrouter', 'OPENROUTER_API_KEY'],
  ] as const)('env.ts requires the key of the configured provider: %s needs %s', (provider, name) => {
    const all = { ...goodEnv, ANTHROPIC_API_KEY: 'k-anthropic', OPENAI_API_KEY: 'k-openai', OPENROUTER_API_KEY: 'k-openrouter' };
    expect(read(getter(all), provider)).toMatchObject({ provider, providerKey: all[name] });
    // the other providers' keys are no substitute, and the error names only the missing variable
    const msg = messageOf(() => read(getter({ ...all, [name]: '  ' }), provider));
    expect(msg).toContain(name);
    expect(msg).not.toContain('k-');
  });
  it('the ANTHROPIC_BASE_URL rules apply to the anthropic provider only', () => {
    const env = { ...goodEnv, OPENAI_API_KEY: 'k-openai', ANTHROPIC_BASE_URL: 'http://evil.example' };
    expect(() => read(getter(env), 'openai')).not.toThrow();
    expect(() => read(getter(env), 'anthropic')).toThrow(/ANTHROPIC_BASE_URL/);
  });
  it('env.ts ignores PREVIEW_ORIGIN_PATTERN', () => {
    expect(read(getter({ ...goodEnv, PREVIEW_ORIGIN_PATTERN: '.*' }))).toEqual(read(getter(goodEnv)));
    expect(read(getter(goodEnv))).not.toHaveProperty('previewOriginPattern');
  });
  it.each(['SUPABASE_URL', 'ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS'])('fails when %s is missing, naming it', (name) => {
    const env = { ...goodEnv, [name]: undefined };
    expect(messageOf(() => read(getter(env)))).toContain(name);
  });
  it('rejects a SUPABASE_URL that is not http(s)', () => {
    expect(() => read(getter({ ...goodEnv, SUPABASE_URL: 'nope' }))).toThrow(EnvError);
  });
  it.each(['http://127.0.0.1:18999', 'http://127.0.0.1', 'http://localhost:9', 'http://localhost/', 'http://[::1]:8080', 'http://[::1]/'])(
    'accepts the loopback ANTHROPIC_BASE_URL %s (tests and local smoke only)',
    (url) => {
      expect(() => read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url }))).not.toThrow();
    },
  );
  it.each([
    'https://api.anthropic.com',
    'http://evil.example',
    'http://127.0.0.1.evil.com',
    'http://localhost.evil.com:80',
    'http://user:pw@127.0.0.1:1',
    'http://127.0.0.1:1/v1',
    'http://127.0.0.1:1/?x=1',
    'http://127.0.0.1:1#x',
    'https://127.0.0.1:1', // https loopback is not a form we need
    'http://0.0.0.0:1',
    'http://10.0.0.5:1',
    'http://[::2]:1',
    'http://127.0.0.2:1',
    'ftp://127.0.0.1',
    '127.0.0.1:1',
    ' ',
    'not a url',
  ])('refuses ANTHROPIC_BASE_URL %j with or without SB_REGION (no dependency on a platform marker)', (url) => {
    expect(() => read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url }))).toThrow(/ANTHROPIC_BASE_URL/);
    expect(() => read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url, SB_REGION: 'eu-west-1' }))).toThrow(/ANTHROPIC_BASE_URL/);
  });
  it('treats an EMPTY ANTHROPIC_BASE_URL as unset (also on the hosted platform)', () => {
    expect(() => read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: '' }))).not.toThrow();
    expect(() => read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: '', SB_REGION: 'eu-west-1' }))).not.toThrow();
  });
  it('refuses even a loopback ANTHROPIC_BASE_URL on the hosted platform (SB_REGION present)', () => {
    expect(() => read(getter({ ...goodEnv, SB_REGION: 'eu-west-1', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' }))).toThrow(/ANTHROPIC_BASE_URL/);
  });
  it('hands on the checked override, and nothing when it is unset or the provider is not anthropic', () => {
    const url = 'http://127.0.0.1:18999';
    expect(read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url })).anthropicBaseUrl).toBe(url);
    for (const unset of [undefined, '']) expect(read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: unset }))).not.toHaveProperty('anthropicBaseUrl');
    expect(read(getter({ ...goodEnv, OPENAI_API_KEY: 'k-openai', ANTHROPIC_BASE_URL: url }), 'openai')).not.toHaveProperty('anthropicBaseUrl');
  });
  it('never echoes the base url value', () => {
    expect(messageOf(() => read(getter({ ...goodEnv, ANTHROPIC_BASE_URL: 'http://evil-marker.example' })))).not.toContain('evil-marker');
  });
  it('error objects carry the variable name', () => {
    try {
      read(getter({ ...goodEnv, IP_HASH_SALT: 'short' }));
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      expect((err as EnvError).variable).toBe('IP_HASH_SALT');
      return;
    }
    throw new Error('expected a throw');
  });
});
