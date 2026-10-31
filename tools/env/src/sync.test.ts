import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { describeFunctionEnv, formatEnvLine, FUNCTION_ENV_PATH, SyncError, syncFunctionEnv } from './sync.ts';
import { FN_VARS, fakeRepo, template } from './testkit.ts';

const TEMPLATE = template({
  'function-runtime': FN_VARS,
  'web-build': '# WEB_ONLY (optional, public): w.\n# WEB_ONLY=1\n',
  'ops-tools': '# OPS_SECRET (optional, secret): o.\n# OPS_SECRET=x\n',
});
const GOOD_LOCAL = ['SECRET_KEY=sk-FUNCTION-SECRET', 'SALT=salt-value-0123456789', 'ORIGINS_LIST=http://localhost:5173', 'WEB_ONLY=web', 'OPS_SECRET=sk-OPS-SECRET', 'UNKNOWN=zzz'].join('\n');
const repo = (local: string | null = GOOD_LOCAL) => fakeRepo({ '.env.example': TEMPLATE, ...(local !== null && { '.env.local': local }) });
const read = (root: string) => readFileSync(join(root, FUNCTION_ENV_PATH), 'utf8');

describe('syncFunctionEnv', () => {
  it('writes ONLY the function-runtime variables (least privilege)', () => {
    const root = repo();
    const result = syncFunctionEnv(root);
    expect(result).toEqual({ path: 'supabase/functions/.env', names: ['SECRET_KEY', 'SALT', 'ORIGINS_LIST'] });
    expect(Object.keys(parseEnv(read(root))).sort()).toEqual(['ORIGINS_LIST', 'SALT', 'SECRET_KEY']);
    expect(read(root)).not.toContain('OPS_SECRET');
    expect(read(root)).not.toContain('sk-OPS-SECRET');
    expect(read(root)).not.toContain('WEB_ONLY');
    expect(read(root)).not.toContain('UNKNOWN');
  });

  it('round-trips the values through an env parser', () => {
    const root = repo();
    syncFunctionEnv(root);
    expect(parseEnv(read(root))).toMatchObject({ SECRET_KEY: 'sk-FUNCTION-SECRET', SALT: 'salt-value-0123456789', ORIGINS_LIST: 'http://localhost:5173' });
  });

  it('skips blank optional variables and includes set ones', () => {
    const root = repo(`${GOOD_LOCAL}\nPATTERN=\n`);
    expect(syncFunctionEnv(root).names).not.toContain('PATTERN');
    const root2 = repo(`${GOOD_LOCAL}\nPATTERN=^x$\n`);
    expect(syncFunctionEnv(root2).names).toContain('PATTERN');
  });

  it('fails with a clear message listing the missing REQUIRED names, writes nothing and never prints a value', () => {
    const root = repo('SECRET_KEY=sk-FUNCTION-SECRET\nSALT=\nOPS_SECRET=sk-OPS-SECRET\n');
    let message = '';
    try {
      syncFunctionEnv(root);
    } catch (error) {
      expect(error).toBeInstanceOf(SyncError);
      message = (error as Error).message;
    }
    expect(message).toContain('SALT, ORIGINS_LIST');
    expect(message).not.toContain('SECRET_KEY');
    expect(message).not.toContain('sk-');
    expect(existsSync(join(root, FUNCTION_ENV_PATH))).toBe(false);
  });

  it('fails when .env.local does not exist', () => {
    expect(() => syncFunctionEnv(repo(null))).toThrow(/\.env\.local not found/);
  });

  it('creates the file with mode 0600, and keeps it 0600 on a re-run', () => {
    const root = repo();
    syncFunctionEnv(root);
    expect(statSync(join(root, FUNCTION_ENV_PATH)).mode & 0o777).toBe(0o600);
    chmodSync(join(root, FUNCTION_ENV_PATH), 0o644);
    syncFunctionEnv(root);
    expect(statSync(join(root, FUNCTION_ENV_PATH)).mode & 0o777).toBe(0o600);
  });

  it('refuses to overwrite a symlink, and leaves its target alone', () => {
    const root = repo();
    mkdirSync(join(root, 'supabase/functions'), { recursive: true });
    const target = join(root, 'victim.txt');
    writeFileSync(target, 'precious');
    symlinkSync(target, join(root, FUNCTION_ENV_PATH));
    expect(() => syncFunctionEnv(root)).toThrow(/symlink/);
    expect(readFileSync(target, 'utf8')).toBe('precious');
    expect(lstatSync(join(root, FUNCTION_ENV_PATH)).isSymbolicLink()).toBe(true);
  });

  it('refuses a dangling symlink too', () => {
    const root = repo();
    mkdirSync(join(root, 'supabase/functions'), { recursive: true });
    symlinkSync(join(root, 'nowhere'), join(root, FUNCTION_ENV_PATH));
    expect(() => syncFunctionEnv(root)).toThrow(/symlink/);
    expect(existsSync(join(root, 'nowhere'))).toBe(false);
  });

  it('refuses a malformed template', () => {
    const root = fakeRepo({ '.env.example': 'nope', '.env.local': GOOD_LOCAL });
    expect(() => syncFunctionEnv(root)).toThrow(/malformed/);
  });
});

describe('formatEnvLine', () => {
  it('single-quotes plain values so # and spaces survive', () => {
    expect(formatEnvLine('A', 'x # y $Z \\.')).toBe("A='x # y $Z \\.'");
  });
  it('double-quotes (escaping) a value that holds a single quote, and rejects line breaks', () => {
    expect(formatEnvLine('A', `it's "q" $x \\`)).toBe('A="it\'s \\"q\\" \\$x \\\\"');
    expect(() => formatEnvLine('A', 'a\nb')).toThrow(SyncError);
  });
});

describe('describeFunctionEnv (--print function)', () => {
  it('shows the path and names, and whether the file is in sync, without a value', () => {
    const root = repo();
    expect(describeFunctionEnv(root)).toEqual({ path: FUNCTION_ENV_PATH, names: ['SECRET_KEY', 'SALT', 'ORIGINS_LIST'], status: 'missing' });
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
    expect(() => describeFunctionEnv(repo('SALT=x\n'))).toThrow(/missing required function variables in \.env\.local: SECRET_KEY, ORIGINS_LIST/);
  });
});
