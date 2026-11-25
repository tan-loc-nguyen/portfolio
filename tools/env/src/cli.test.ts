import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeRepo, template } from './testkit.ts';

const CLI = resolve(import.meta.dirname, 'cli.ts');
const run = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

describe('cli', () => {
  const root = fakeRepo({
    '.env.example': template('ANTHROPIC_API_KEY=\nIP_HASH_SALT=\nALLOWED_ORIGINS=http://localhost:5173\n'),
    '.env.local': 'ANTHROPIC_API_KEY=sk-PRINT-ME-NOT\nIP_HASH_SALT=salt-0123456789abcdef\nALLOWED_ORIGINS=http://localhost:5173\nVITE_CHAT_ENDPOINT=x\n',
    'src/a.ts': "process.env['ANTHROPIC_API_KEY']; process.env['IP_HASH_SALT']; process.env['ALLOWED_ORIGINS'];",
  });

  it('sync writes the file and prints names only', () => {
    const out = run(['sync', '--root', root]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('ANTHROPIC_API_KEY, IP_HASH_SALT, ALLOWED_ORIGINS');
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

  it('local sync warns never to upload the local file', () => {
    expect(run(['sync', '--root', root]).stdout).toContain('never upload it as secrets');
  });

  it.each([[['sync', '--target', 'prod']], [['sync', '--print', 'function', '--target', 'prod']]])('env:sync --target prod is gone with a helpful message (%j)', (args) => {
    const prodRoot = fakeRepo({ '.env.prod.local': 'ANTHROPIC_API_KEY=sk-PROD-NOPE\nIP_HASH_SALT=prod-salt-0123456789abcd\nALLOWED_ORIGINS=https://site.example\n' });
    const out = run([...args, '--root', prodRoot]);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain('--target is gone');
    expect(out.stderr).toContain('npm run portfolio -- secrets');
    expect(out.stderr).toContain('Delete .env.prod.local and supabase/functions/.env.prod');
    expect(out.stdout + out.stderr).not.toContain('sk-PROD-NOPE');
    expect(existsSync(join(prodRoot, 'supabase'))).toBe(false);
  });

  it('prints usage for an unknown command', () => {
    expect(run(['nope']).status).toBe(2);
  });
});
