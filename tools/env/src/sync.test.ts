import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { describeFunctionEnv, formatEnvLine, FUNCTION_ENV_PATH, SyncError, syncFunctionEnv, TARGETS } from './sync.ts';
import { canSymlink, fakeRepo } from './testkit.ts';

const GOOD_LOCAL = [
  'ANTHROPIC_API_KEY=sk-FUNCTION-SECRET', 'IP_HASH_SALT=salt-value-0123456789', 'ALLOWED_ORIGINS=http://localhost:5173',
  'SUPABASE_URL=http://127.0.0.1:54321', 'SUPABASE_SERVICE_ROLE_KEY=sk-SERVICE-SECRET', 'ANTHROPIC_EVAL_API_KEY=sk-OPS-SECRET', 'OPENAI_EVAL_API_KEY=sk-OPS-SECRET', 'OPENROUTER_EVAL_API_KEY=sk-OPS-SECRET', 'SITE_URL=https://web.example', 'UNKNOWN=zzz',
].join('\n');
const repo = (local: string | null = GOOD_LOCAL) => fakeRepo(local !== null ? { '.env.local': local } : { 'README.md': '' });
const read = (root: string) => readFileSync(join(root, FUNCTION_ENV_PATH), 'utf8');

describe('syncFunctionEnv', () => {
  it('writes ONLY the function secrets, never SUPABASE_* or the rest (least privilege)', () => {
    const root = repo();
    const result = syncFunctionEnv(root);
    expect(result).toEqual({ path: 'supabase/functions/.env', names: ['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS'] });
    expect(Object.keys(parseEnv(read(root))).sort()).toEqual(['ALLOWED_ORIGINS', 'ANTHROPIC_API_KEY', 'IP_HASH_SALT']);
    expect(read(root)).not.toContain('SUPABASE');
    expect(read(root)).not.toContain('sk-SERVICE-SECRET');
    expect(read(root)).not.toContain('sk-OPS-SECRET');
    expect(read(root)).not.toContain('SITE_URL');
    expect(read(root)).not.toContain('UNKNOWN');
  });

  it('round-trips the values through an env parser', () => {
    const root = repo();
    syncFunctionEnv(root);
    expect(parseEnv(read(root))).toMatchObject({ ANTHROPIC_API_KEY: 'sk-FUNCTION-SECRET', IP_HASH_SALT: 'salt-value-0123456789', ALLOWED_ORIGINS: 'http://localhost:5173' });
  });

  it('never writes PREVIEW_ORIGIN_PATTERN, even when .env.local still has it', () => {
    const root = repo(`${GOOD_LOCAL}\nPREVIEW_ORIGIN_PATTERN=^x$\n`);
    expect(syncFunctionEnv(root).names).not.toContain('PREVIEW_ORIGIN_PATTERN');
    expect(read(root)).not.toContain('PREVIEW_ORIGIN_PATTERN');
  });

  it('fails with a clear message listing the missing REQUIRED names, writes nothing and never prints a value', () => {
    const root = repo('ANTHROPIC_API_KEY=sk-FUNCTION-SECRET\nIP_HASH_SALT=\nANTHROPIC_EVAL_API_KEY=sk-OPS-SECRET\n');
    let message = '';
    try {
      syncFunctionEnv(root);
    } catch (error) {
      expect(error).toBeInstanceOf(SyncError);
      message = (error as Error).message;
    }
    expect(message).toContain('IP_HASH_SALT, ALLOWED_ORIGINS');
    expect(message).not.toContain('ANTHROPIC_API_KEY');
    expect(message).not.toContain('sk-');
    expect(existsSync(join(root, FUNCTION_ENV_PATH))).toBe(false);
  });

  it('fails when .env.local does not exist', () => {
    expect(() => syncFunctionEnv(repo(null))).toThrow(/\.env\.local not found/);
  });

  // Windows has no POSIX file modes
  it.skipIf(process.platform === 'win32')('creates the file with mode 0600, and keeps it 0600 on a re-run', () => {
    const root = repo();
    syncFunctionEnv(root);
    expect(statSync(join(root, FUNCTION_ENV_PATH)).mode & 0o777).toBe(0o600);
    chmodSync(join(root, FUNCTION_ENV_PATH), 0o644);
    syncFunctionEnv(root);
    expect(statSync(join(root, FUNCTION_ENV_PATH)).mode & 0o777).toBe(0o600);
  });

  it.skipIf(!canSymlink)('refuses to overwrite a symlink, and leaves its target alone', () => {
    const root = repo();
    mkdirSync(join(root, 'supabase/functions'), { recursive: true });
    const target = join(root, 'victim.txt');
    writeFileSync(target, 'precious');
    symlinkSync(target, join(root, FUNCTION_ENV_PATH));
    expect(() => syncFunctionEnv(root)).toThrow(/symlink/);
    expect(readFileSync(target, 'utf8')).toBe('precious');
    expect(lstatSync(join(root, FUNCTION_ENV_PATH)).isSymbolicLink()).toBe(true);
  });

  it.skipIf(!canSymlink)('refuses a dangling symlink too', () => {
    const root = repo();
    mkdirSync(join(root, 'supabase/functions'), { recursive: true });
    symlinkSync(join(root, 'nowhere'), join(root, FUNCTION_ENV_PATH));
    expect(() => syncFunctionEnv(root)).toThrow(/symlink/);
    expect(existsSync(join(root, 'nowhere'))).toBe(false);
  });
});

describe('the provider key follows the chat provider of content/assistant/model.yaml', () => {
  const KEYS = 'ANTHROPIC_API_KEY=sk-A\nOPENAI_API_KEY=sk-O\nOPENROUTER_API_KEY=sk-R\n';
  const withProvider = (provider: string, local: string) =>
    fakeRepo({ '.env.local': local, 'content/assistant/model.yaml': `# c\nchat:\n  provider: ${provider} # note\n  model: m\njudge:\n  provider: anthropic\n` });
  const rest = 'IP_HASH_SALT=salt-value-0123456789\nALLOWED_ORIGINS=http://localhost:5173\n';

  it.each([
    ['anthropic', 'ANTHROPIC_API_KEY'],
    ['openai', 'OPENAI_API_KEY'],
    ['openrouter', 'OPENROUTER_API_KEY'],
  ])('%s: only %s is written, and it is required', (provider, name) => {
    const root = withProvider(provider, KEYS + rest);
    expect(syncFunctionEnv(root).names).toEqual([name, 'IP_HASH_SALT', 'ALLOWED_ORIGINS']);
    expect(Object.keys(parseEnv(read(root))).sort()).toEqual([name, 'ALLOWED_ORIGINS', 'IP_HASH_SALT'].sort());
    expect(() => syncFunctionEnv(withProvider(provider, rest))).toThrow(`missing required function variable in .env.local: ${name}`);
  });

  it('an unknown or unreadable provider is refused, never guessed', () => {
    for (const root of [withProvider('mistral', KEYS + rest), fakeRepo({ '.env.local': KEYS + rest, 'content/assistant/model.yaml': 'chat: [' })]) {
      expect(() => syncFunctionEnv(root)).toThrow(/model\.yaml/);
      expect(existsSync(join(root, FUNCTION_ENV_PATH))).toBe(false);
    }
  });

  it('prod refuses the provider key that equals the local one', () => {
    const root = fakeRepo({
      '.env.local': 'OPENAI_API_KEY=sk-SAME\n',
      '.env.prod.local': `OPENAI_API_KEY=sk-SAME\n${rest.replace('http://localhost:5173', 'https://site.example')}`,
      'content/assistant/model.yaml': 'chat:\n  provider: openai\n',
    });
    expect(() => syncFunctionEnv(root, 'prod')).toThrow(/OPENAI_API_KEY is the same as the local one/);
  });
});

describe('formatEnvLine', () => {
  it('single-quotes plain values so # and spaces survive', () => {
    expect(formatEnvLine('A', 'x # y $Z \\.')).toBe("A='x # y $Z \\.'");
  });
  it('routes a value ending in a backslash to the escaping path (single quotes would read it as an escaped quote)', () => {
    expect(formatEnvLine('A', 'abc\\')).toBe('A="abc\\\\"');
  });
  it('double-quotes (escaping) a value that holds a single quote, and rejects line breaks', () => {
    expect(formatEnvLine('A', `it's "q" $x \\`)).toBe('A="it\'s \\"q\\" \\$x \\\\"');
    expect(() => formatEnvLine('A', 'a\nb')).toThrow(SyncError);
  });
});

describe('describeFunctionEnv (--print function)', () => {
  it('shows the path and names, and whether the file is in sync, without a value', () => {
    const root = repo();
    expect(describeFunctionEnv(root)).toEqual({ path: FUNCTION_ENV_PATH, names: ['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS'], status: 'missing' });
    syncFunctionEnv(root);
    expect(describeFunctionEnv(root).status).toBe('in-sync');
    writeFileSync(join(root, '.env.local'), GOOD_LOCAL.replace('sk-FUNCTION-SECRET', 'changed'));
    const after = describeFunctionEnv(root);
    expect(after.status).toBe('out-of-date');
    expect(JSON.stringify(after)).not.toContain('changed');
  });

  it('does not write anything', () => {
    const root = repo();
    describeFunctionEnv(root);
    expect(existsSync(join(root, FUNCTION_ENV_PATH))).toBe(false);
  });

  it('fails like sync on missing required variables', () => {
    expect(() => describeFunctionEnv(repo('IP_HASH_SALT=x\n'))).toThrow(/missing required function variables in \.env\.local: ANTHROPIC_API_KEY, ALLOWED_ORIGINS/);
  });
});

describe('syncFunctionEnv --target prod (separate source, separate output)', () => {
  const prodRepo = (prod: string | null, local: string | null = 'ANTHROPIC_API_KEY=sk-LOCAL\nIP_HASH_SALT=local-salt-0123456789\nALLOWED_ORIGINS=http://localhost:5173\n') =>
    fakeRepo({ ...(prod !== null && { '.env.prod.local': prod }), ...(local !== null && { '.env.local': local }), 'README.md': '' });
  const GOOD = 'ANTHROPIC_API_KEY=sk-PROD\nIP_HASH_SALT=prod-salt-0123456789\nALLOWED_ORIGINS=https://site.example,https://www.site.example\n';
  const messageOf = (fn: () => unknown): string => {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(SyncError);
      return (error as Error).message;
    }
    throw new Error('expected a throw');
  };

  it('reads .env.prod.local and writes supabase/functions/.env.prod (0600), never touching the local file', () => {
    const root = prodRepo(GOOD);
    expect(TARGETS.prod).toEqual({ source: '.env.prod.local', out: 'supabase/functions/.env.prod' });
    expect(syncFunctionEnv(root, 'prod')).toEqual({ path: 'supabase/functions/.env.prod', names: ['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS'] });
    const file = join(root, 'supabase/functions/.env.prod');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600); // Windows has no POSIX file modes
    expect(parseEnv(readFileSync(file, 'utf8'))).toMatchObject({ ANTHROPIC_API_KEY: 'sk-PROD', ALLOWED_ORIGINS: 'https://site.example,https://www.site.example' });
    expect(readFileSync(file, 'utf8')).not.toContain('sk-LOCAL');
    expect(existsSync(join(root, FUNCTION_ENV_PATH))).toBe(false);
  });

  it('the local target never reads .env.prod.local', () => {
    const root = prodRepo(GOOD);
    syncFunctionEnv(root, 'local');
    expect(readFileSync(join(root, FUNCTION_ENV_PATH), 'utf8')).toContain('sk-LOCAL');
    expect(existsSync(join(root, 'supabase/functions/.env.prod'))).toBe(false);
  });

  it.each([
    ['http://localhost:5173'], ['https://site.example,http://site2.example'], ['https://localhost'], ['https://127.0.0.1:8443'], ['https://[::1]'],
    ['HTTP://site.example'], ['https://site.example, http://127.0.0.1:5173'],
  ])('refuses ALLOWED_ORIGINS=%s, names the variable, writes nothing', (origins) => {
    const root = prodRepo(`ANTHROPIC_API_KEY=sk-PROD-SENTINEL\nIP_HASH_SALT=prod-salt-0123456789\nALLOWED_ORIGINS=${origins}\n`);
    const message = messageOf(() => syncFunctionEnv(root, 'prod'));
    expect(message).toContain('ALLOWED_ORIGINS');
    expect(message).not.toContain('sentinel');
    expect(message).not.toContain('sk-PROD-SENTINEL');
    expect(existsSync(join(root, 'supabase/functions/.env.prod'))).toBe(false);
  });

  it('refuses an IP_HASH_SALT equal to the local one, without printing it', () => {
    const root = prodRepo('ANTHROPIC_API_KEY=sk-PROD\nIP_HASH_SALT=local-salt-0123456789\nALLOWED_ORIGINS=https://site.example\n');
    const message = messageOf(() => syncFunctionEnv(root, 'prod'));
    expect(message).toContain('IP_HASH_SALT');
    expect(message).not.toContain('local-salt-0123456789');
    expect(existsSync(join(root, 'supabase/functions/.env.prod'))).toBe(false);
  });

  it('accepts the same salt check only when the local file exists (nothing to compare otherwise)', () => {
    const root = prodRepo('ANTHROPIC_API_KEY=sk-PROD\nIP_HASH_SALT=local-salt-0123456789\nALLOWED_ORIGINS=https://site.example\n', null);
    expect(() => syncFunctionEnv(root, 'prod')).not.toThrow();
  });

  it.each([['ANTHROPIC_BASE_URL=http://127.0.0.1:9'], ['ANTHROPIC_BASE_URL=']])('refuses a prod file with %s present', (line) => {
    const root = prodRepo(`${GOOD}${line}\n`);
    const message = messageOf(() => syncFunctionEnv(root, 'prod'));
    expect(message).toContain('ANTHROPIC_BASE_URL');
    expect(message).not.toContain('127.0.0.1');
  });

  it('refuses an ANTHROPIC_API_KEY equal to the local one, without printing it', () => {
    const root = prodRepo('ANTHROPIC_API_KEY=sk-LOCAL\nIP_HASH_SALT=prod-salt-0123456789\nALLOWED_ORIGINS=https://site.example\n');
    const message = messageOf(() => syncFunctionEnv(root, 'prod'));
    expect(message).toContain('ANTHROPIC_API_KEY');
    expect(message).not.toContain('sk-LOCAL');
  });

  it('lists every problem at once', () => {
    const root = prodRepo('ANTHROPIC_API_KEY=k\nIP_HASH_SALT=local-salt-0123456789\nALLOWED_ORIGINS=http://localhost:5173\nANTHROPIC_BASE_URL=x\n');
    const message = messageOf(() => syncFunctionEnv(root, 'prod'));
    for (const name of ['ALLOWED_ORIGINS', 'IP_HASH_SALT', 'ANTHROPIC_BASE_URL']) expect(message).toContain(name);
  });

  it('fails with a clear message when .env.prod.local is missing, or a required name is', () => {
    expect(messageOf(() => syncFunctionEnv(prodRepo(null), 'prod'))).toMatch(/\.env\.prod\.local not found/);
    expect(messageOf(() => syncFunctionEnv(prodRepo('ALLOWED_ORIGINS=https://site.example\n'), 'prod'))).toMatch(/missing required function variables in \.env\.prod\.local: ANTHROPIC_API_KEY, IP_HASH_SALT/);
  });

  it.skipIf(!canSymlink)('refuses a symlink at the prod output', () => {
    const root = prodRepo(GOOD);
    mkdirSync(join(root, 'supabase/functions'), { recursive: true });
    writeFileSync(join(root, 'victim'), 'precious');
    symlinkSync(join(root, 'victim'), join(root, 'supabase/functions/.env.prod'));
    expect(messageOf(() => syncFunctionEnv(root, 'prod'))).toContain('supabase/functions/.env.prod is a symlink');
    expect(readFileSync(join(root, 'victim'), 'utf8')).toBe('precious');
  });

  it('--print function --target prod describes the prod file only (names, no values, no write)', () => {
    const root = prodRepo(GOOD);
    expect(describeFunctionEnv(root, 'prod')).toEqual({ path: 'supabase/functions/.env.prod', names: ['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS'], status: 'missing' });
    syncFunctionEnv(root, 'prod');
    expect(describeFunctionEnv(root, 'prod').status).toBe('in-sync');
    expect(existsSync(join(root, FUNCTION_ENV_PATH))).toBe(false);
  });

  it('leaves no temp file behind when the rename fails (the target is a directory)', () => {
    const root = prodRepo(GOOD);
    mkdirSync(join(root, 'supabase/functions/.env.prod'), { recursive: true });
    expect(() => syncFunctionEnv(root, 'prod')).toThrow();
    expect(readdirSync(join(root, 'supabase/functions')).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });
});
