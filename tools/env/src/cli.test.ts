import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FN_VARS, fakeRepo, template } from './testkit.ts';

const CLI = resolve(import.meta.dirname, 'cli.ts');
const run = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

describe('cli', () => {
  const root = fakeRepo({
    '.env.example': template({ 'function-runtime': FN_VARS }),
    '.env.local': 'SECRET_KEY=sk-PRINT-ME-NOT\nSALT=salt-0123456789abcdef\nORIGINS_LIST=http://localhost:5173\nVITE_CHAT_ENDPOINT=x\n',
    'src/a.ts': "process.env['SECRET_KEY']; process.env['SALT']; process.env['ORIGINS_LIST']; process.env['PATTERN'];",
  });

  it('sync writes the file and prints names only', () => {
    const out = run(['sync', '--root', root]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('SECRET_KEY, SALT, ORIGINS_LIST');
    expect(out.stdout + out.stderr).not.toContain('sk-PRINT-ME-NOT');
  });

  it('sync --print function prints path, names and the upload command, never a value', () => {
    const out = run(['sync', '--print', 'function', '--root', root]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('supabase/functions/.env (in-sync)');
    expect(out.stdout).toContain('--env-file supabase/functions/.env');
    expect(out.stdout + out.stderr).not.toContain('sk-PRINT-ME-NOT');
  });

  it('check fails on an old name in .env.local, and --template-only ignores it', () => {
    const full = run(['check', '--root', root]);
    expect(full.status).toBe(1);
    expect(full.stderr).toContain('VITE_CHAT_ENDPOINT');
    expect(full.stderr).not.toContain('=x');
    const only = run(['check', '--template-only', '--root', root]);
    expect(only.status).toBe(0);
  });

  it('prints usage for an unknown command', () => {
    expect(run(['nope']).status).toBe(2);
  });
});
