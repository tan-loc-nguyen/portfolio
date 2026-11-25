import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { describeFunctionEnv, formatEnvLine, FUNCTION_ENV_PATH, providerKeyName, SyncError, syncFunctionEnv } from './sync.ts';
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

describe('the production env files are gone', () => {
  it('sync reads only .env.local and writes only the local function file', () => {
    const root = fakeRepo({ '.env.local': GOOD_LOCAL, '.env.prod.local': 'ANTHROPIC_API_KEY=sk-PROD\n' });
    syncFunctionEnv(root);
    expect(read(root)).not.toContain('sk-PROD');
    expect(existsSync(join(root, 'supabase/functions/.env.prod'))).toBe(false);
  });

  it('the provider key name is exported for the CLI, which sets that function secret', () => {
    expect(providerKeyName(fakeRepo({ 'content/assistant/model.yaml': 'chat:\n  provider: openrouter\njudge:\n  provider: openai\n' }))).toBe('OPENROUTER_API_KEY');
  });

  it('leaves no temp file behind when the rename fails (the target is a directory)', () => {
    const root = fakeRepo({ '.env.local': GOOD_LOCAL });
    mkdirSync(join(root, FUNCTION_ENV_PATH), { recursive: true });
    expect(() => syncFunctionEnv(root)).toThrow();
    expect(readdirSync(join(root, 'supabase/functions')).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });
});
