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

  it('sync --print function prints path and names (and says the local file is never uploaded), never a value', () => {
    const out = run(['sync', '--print', 'function', '--root', root]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('supabase/functions/.env (in-sync)');
    expect(out.stdout).toContain('NEVER upload it as secrets');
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

  it('local sync warns never to upload the local file; prod sync refuses local-looking values and prints the upload command', () => {
    const local = run(['sync', '--root', root]);
    expect(local.stdout).toContain('never upload it as secrets');
    const prodRoot = fakeRepo({
      '.env.example': template({ 'function-runtime': FN_VARS }),
      '.env.prod.local': 'SECRET_KEY=sk-PROD-NOPE\nSALT=prod-salt-0123456789abcd\nORIGINS_LIST=https://site.example\n',
    });
    const ok = run(['sync', '--target', 'prod', '--root', prodRoot]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('--env-file supabase/functions/.env.prod');
    expect(ok.stdout + ok.stderr).not.toContain('sk-PROD-NOPE');
    const print = run(['sync', '--print', 'function', '--target', 'prod', '--root', prodRoot]);
    expect(print.stdout).toContain('supabase/functions/.env.prod (in-sync)');
    expect(run(['sync', '--target', 'staging', '--root', prodRoot]).status).toBe(2);
  });

  it('prints usage for an unknown command', () => {
    expect(run(['nope']).status).toBe(2);
  });
});
