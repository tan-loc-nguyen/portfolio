import { chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLocal, checkTemplate, runCheck } from './check.ts';
import { fakeRepo, template } from './testkit.ts';

const VARS = '# A_VAR (optional, public): a.\n# A_VAR=1\n# B_VAR (optional, secret): b.\n# B_VAR=placeholder\n';
const repo = (files: Record<string, string> = {}) =>
  fakeRepo({ '.env.example': template({ 'web-build': VARS }), 'src/a.ts': "export const a = process.env['A_VAR'] ?? process.env.B_VAR;", ...files });

describe('checkTemplate', () => {
  it('passes when the template and the code agree', () => {
    expect(checkTemplate(repo()).errors).toEqual([]);
  });

  it('is clean for the real repo (what `pnpm test` runs)', () => {
    expect(checkTemplate(resolve(import.meta.dirname, '../../..')).errors).toEqual([]);
  });

  it.each([
    ["process.env.NEW_VAR", 'NEW_VAR'],
    ["process.env['NEW_VAR']", 'NEW_VAR'],
    ["import.meta.env.NEW_VAR", 'NEW_VAR'],
    ["Deno.env.get('NEW_VAR')", 'NEW_VAR'],
    ["getEnv('NEW_VAR')", 'NEW_VAR'],
    ["nonEmpty(getEnv, 'NEW_VAR')", 'NEW_VAR'],
    ["env['NEW_VAR']", 'NEW_VAR'],
  ])('fails on a name that code reads (%s) but the template lacks', (code, name) => {
    const { errors } = checkTemplate(repo({ 'src/new.ts': `const x = ${code};` }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`${name} is read in src/new.ts`);
  });

  it('allows platform-provided names, test knobs and removed names that code only checks', () => {
    const code = ['SB_REGION', 'SUPABASE_SECRET_KEYS', 'CI', 'VERCEL', 'NODE_ENV', 'UI_SHOWCASE', 'ANTHROPIC_BASE_URL', 'CORPUS_REQUIRE_ACTIVE']
      .map((n) => `process.env['${n}'];`)
      .join('\n');
    expect(checkTemplate(repo({ 'src/platform.ts': code })).errors).toEqual([]);
    expect(checkTemplate(repo({ 'src/vite.ts': 'import.meta.env.DEV; import.meta.env.PROD;' })).errors).toEqual([]);
  });

  it('fails on a template variable no code uses', () => {
    const { errors } = checkTemplate(repo({ 'src/a.ts': "process.env['A_VAR'];" }));
    expect(errors).toEqual(['B_VAR is in .env.example but no code uses it (remove it)']);
  });

  it('does not count tests, e2e or tools/env as usage or as readers', () => {
    const files = {
      'src/a.ts': "process.env['A_VAR'];",
      'src/b.test.ts': "process.env['B_VAR']; process.env['ONLY_IN_TEST'];",
      'apps/web/e2e/x.spec.ts': "process.env['ONLY_IN_E2E'];",
      'e2e/y.ts': "process.env['ONLY_IN_E2E_DIR'];",
      'tools/env/src/z.ts': "process.env['B_VAR'];",
    };
    expect(checkTemplate(repo(files)).errors).toEqual(['B_VAR is in .env.example but no code uses it (remove it)']);
  });

  it('reports a blank assignment of the template', () => {
    const root = fakeRepo({ '.env.example': template({ 'web-build': '# A_VAR (optional, public): a.\nA_VAR=\n' }), 'src/a.ts': "process.env['A_VAR'];" });
    expect(checkTemplate(root).errors.join('\n')).toMatch(/blank assignment 'A_VAR='/);
  });
});

describe('checkLocal (names only, never values)', () => {
  it('reports every old name present in the root .env.local, without printing a value', () => {
    const secret = 'sk-ant-SHOULD-NEVER-BE-PRINTED';
    const root = repo({
      '.env.local': [
        `VITE_CHAT_ENDPOINT=${secret}`, `CHAT_DEV_PROXY_TARGET=${secret}`, `CORPUS_REQUIRE_ACTIVE=${secret}`,
        `ANTHROPIC_BASE_URL=${secret}`, `SUPABASE_INTEGRATION=${secret}`, `A_VAR=${secret}`, `STRANGE_NAME=${secret}`,
      ].join('\n'),
    });
    const { errors, warnings } = checkLocal(root);
    expect(errors).toHaveLength(5);
    for (const old of ['VITE_CHAT_ENDPOINT', 'CHAT_DEV_PROXY_TARGET', 'CORPUS_REQUIRE_ACTIVE', 'ANTHROPIC_BASE_URL', 'SUPABASE_INTEGRATION']) {
      expect(errors.join('\n')).toContain(`.env.local has ${old}`);
    }
    expect(errors.join('\n')).toContain('VITE_FUNCTIONS_URL');
    expect(errors.join('\n')).toContain('LOCAL_API_URL');
    expect(errors.join('\n')).toContain('CORPUS_SOURCE=active-required');
    expect(warnings.join('\n')).toContain('STRANGE_NAME');
    expect(warnings.join('\n')).not.toContain('A_VAR');
    expect(JSON.stringify({ errors, warnings })).not.toContain(secret);
  });

  it('is quiet for a clean root .env.local, and when there is none', () => {
    expect(checkLocal(repo({ '.env.local': 'A_VAR=1\nB_VAR=2\n' }))).toEqual({ errors: [], warnings: [] });
    expect(checkLocal(repo())).toEqual({ errors: [], warnings: [] });
  });

  it('warns (does not fail) when apps/web still has its own env files', () => {
    const { errors, warnings } = checkLocal(repo({ 'apps/web/.env.local': 'X=1\n', 'apps/web/.env.example': 'X=\n' }));
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toContain('apps/web/.env.local still exists');
    expect(warnings.join('\n')).toContain('apps/web/.env.example still exists');
  });

  it('also warns about a dangling symlink at those paths', () => {
    const root = repo();
    mkdirSync(join(root, 'apps/web'), { recursive: true });
    symlinkSync('/nonexistent-target', join(root, 'apps/web/.env.local'));
    expect(checkLocal(root).warnings.join('\n')).toContain('apps/web/.env.local still exists');
  });
});

describe('runCheck', () => {
  it('--template-only never reads .env.local', () => {
    const root = repo({ '.env.local': 'VITE_CHAT_ENDPOINT=x\n' });
    chmodSync(join(root, '.env.local'), 0o000); // unreadable: a read would throw
    expect(runCheck(root, { templateOnly: true }).errors).toEqual([]);
  });

  it('the full check fails on an old name', () => {
    const root = repo({ '.env.local': 'VITE_CHAT_ENDPOINT=x\n' });
    expect(runCheck(root, { templateOnly: false }).errors).toHaveLength(1);
  });
});
