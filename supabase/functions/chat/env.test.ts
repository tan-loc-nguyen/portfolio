import { describe, expect, it } from 'vitest';
import { isAllowedOrigin } from './request.ts';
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

describe('parsePreviewPattern', () => {
  const good = String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`;
  it('unset or empty means no preview origins (matches nothing)', () => {
    for (const raw of [undefined, '', '   ']) {
      const re = parsePreviewPattern(raw);
      expect(re.test('https://myproject-x-myteam.vercel.app')).toBe(false);
      expect(re.test('')).toBe(false);
      expect(re.test('https://tan.dev')).toBe(false);
    }
  });
  it('accepts the one canonical shape and rebuilds the matcher itself', () => {
    const re = parsePreviewPattern(good);
    expect(re.source).toBe(String.raw`^https:\/\/myproject-[a-z0-9-]+-myteam\.vercel\.app$`); // rebuilt (RegExp.source escapes the slashes)
    expect(re.flags).toBe('');
    expect(parsePreviewPattern(`  ${good}\n`).source).toBe(re.source); // surrounding whitespace (a pasted secret) is trimmed
    expect(parsePreviewPattern(String.raw`^https://my-project-1-[a-z0-9-]+-my-team\.vercel\.app$`).test('https://my-project-1-git-x-my-team.vercel.app')).toBe(true);
  });
  it('the rebuilt matcher accepts previews and rejects look-alikes', () => {
    const re = parsePreviewPattern(good);
    for (const ok of ['https://myproject-git-feature-x-myteam.vercel.app', 'https://myproject-abc123-myteam.vercel.app']) expect(re.test(ok)).toBe(true);
    for (const bad of [
      'https://evil.vercel.app',
      'https://myproject-x-evil.vercel.app',
      'https://myproject-x-myteam.vercel.app.evil.com',
      'https://myproject-x-myteam.vercel.app/',
      'https://myproject-x-myteam.vercel.app\n',
      '\nhttps://myproject-x-myteam.vercel.app',
      'http://myproject-x-myteam.vercel.app',
      'https://myproject--myteam.vercel.app', // the middle part needs at least one character
      'https://myproject-x-myteam.vercelxapp',
      'https://Myproject-x-myteam.vercel.app',
      'https://evil.com#myproject-x-myteam.vercel.app',
      'https://evil.com/.myproject-x-myteam.vercel.app',
    ]) {
      expect(re.test(bad), bad).toBe(false);
    }
  });
  it.each([
    ['match anything .*', String.raw`^https://.*\.vercel\.app$`],
    ['any vercel site (class, no literal prefix)', String.raw`^https://[a-z0-9-]+\.vercel\.app$`],
    ['no literal project prefix', String.raw`^https://[a-z0-9-]+-myteam\.vercel\.app$`],
    ['no literal team', String.raw`^https://myproject-[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$`],
    ['missing team', String.raw`^https://myproject-[a-z0-9-]+-\.vercel\.app$`],
    ['no middle part', String.raw`^https://myproject-myteam\.vercel\.app$`],
    ['middle part with a different class', String.raw`^https://myproject-[a-z0-9]+-myteam\.vercel\.app$`],
    ['middle part with .*', String.raw`^https://myproject-.*-myteam\.vercel\.app$`],
    ['alternation after', String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$|.*$`],
    ['alternation after (exact origin)', String.raw`^https://x\.vercel\.app$|.*$`],
    ['alternation to http', String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$|^http://.*$`],
    ['alternation inside the project slug', String.raw`^https://(?:a|b)-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['lookahead', String.raw`^(?=.*)https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['lookahead after the anchor', String.raw`^https://(?!evil)myproject-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['group', String.raw`^https://(myproject)-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['optional', String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$?`],
    ['no start anchor', String.raw`https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['no end anchor', String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app`],
    ['double anchor', String.raw`^^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['http only', String.raw`^http://myproject-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['uppercase', String.raw`^https://MyProject-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['extra path', String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app/x$`],
    ['unescaped dot', String.raw`^https://myproject-[a-z0-9-]+-myteam.vercel.app$`],
    ['other domain', String.raw`^https://myproject-[a-z0-9-]+-myteam\.example\.com$`],
    ['slug with a trailing hyphen', String.raw`^https://myproject--[a-z0-9-]+-myteam\.vercel\.app$`],
    ['slug with a dot', String.raw`^https://my.project-[a-z0-9-]+-myteam\.vercel\.app$`],
    ['inner newline', '^https://myproject-[a-z0-9-]+-myteam\\.vercel\\.app$\n|.*'],
    ['does not compile', String.raw`^https://(\.vercel\.app$`],
  ])('rejects %s', (_name, raw) => {
    expect(() => parsePreviewPattern(raw)).toThrow(EnvError);
  });
  it('names the variable, never the pattern', () => {
    const msg = messageOf(() => parsePreviewPattern(String.raw`^https://UNIQUE-MARKER.*\.vercel\.app$`));
    expect(msg).toContain('PREVIEW_ORIGIN_PATTERN');
    expect(msg).not.toContain('UNIQUE-MARKER');
  });
});

describe('preview pattern through isAllowedOrigin', () => {
  it('only the exact preview origins pass, nothing else on vercel.app', () => {
    const env = { ALLOWED_ORIGINS: ['https://tan.dev'], PREVIEW_ORIGIN_PATTERN: parsePreviewPattern(String.raw`^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`) };
    expect(isAllowedOrigin('https://myproject-git-feature-x-myteam.vercel.app', env)).toBe(true);
    for (const bad of ['https://evil.vercel.app', 'https://myproject-x-evil.vercel.app', 'https://myproject-x-myteam.vercel.app.evil.com', 'https://myproject-x-myteam.vercel.app/', 'https://myproject-x-myteam.vercel.app\n']) {
      expect(isAllowedOrigin(bad, env), bad).toBe(false);
    }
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
  it.each(['http://127.0.0.1:18999', 'http://127.0.0.1', 'http://localhost:9', 'http://localhost/', 'http://[::1]:8080', 'http://[::1]/'])(
    'accepts the loopback ANTHROPIC_BASE_URL %s (tests and local smoke only)',
    (url) => {
      expect(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url }))).not.toThrow();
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
    expect(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url }))).toThrow(/ANTHROPIC_BASE_URL/);
    expect(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: url, SB_REGION: 'eu-west-1' }))).toThrow(/ANTHROPIC_BASE_URL/);
  });
  it('treats an EMPTY ANTHROPIC_BASE_URL as unset (also on the hosted platform)', () => {
    expect(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: '' }))).not.toThrow();
    expect(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: '', SB_REGION: 'eu-west-1' }))).not.toThrow();
  });
  it('refuses even a loopback ANTHROPIC_BASE_URL on the hosted platform (SB_REGION present)', () => {
    expect(() => readChatEnv(getter({ ...goodEnv, SB_REGION: 'eu-west-1', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' }))).toThrow(/ANTHROPIC_BASE_URL/);
  });
  it('never echoes the base url value', () => {
    expect(messageOf(() => readChatEnv(getter({ ...goodEnv, ANTHROPIC_BASE_URL: 'http://evil-marker.example' })))).not.toContain('evil-marker');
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
