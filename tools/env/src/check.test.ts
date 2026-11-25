import { chmodSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLocal, checkTemplate, listKeys, liveLookingSecretLines, runCheck } from './check.ts';
import { canSymlink, fakeRepo, template } from './testkit.ts';

const VARS = '# A_VAR=\n# B_VAR=\n';
const repo = (files: Record<string, string> = {}) =>
  fakeRepo({ '.env.example': template(VARS), 'src/a.ts': "export const a = process.env['A_VAR'] ?? process.env.B_VAR;", ...files });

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
    const code = ['SB_REGION', 'SUPABASE_SECRET_KEYS', 'CI', 'VERCEL', 'NODE_ENV', 'UI_SHOWCASE', 'ANTHROPIC_BASE_URL', 'CORPUS_REQUIRE_ACTIVE', 'LOCAL_API_URL', 'SUPABASE_PUBLISHABLE_KEY']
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

  it('accepts blank assignments in the template', () => {
    const root = fakeRepo({ '.env.example': template('A_VAR=\n# B_VAR=\n'), 'src/a.ts': "process.env['A_VAR']; process.env['B_VAR'];" });
    expect(checkTemplate(root).errors).toEqual([]);
  });
});

describe('checkLocal (names only, never values)', () => {
  it('reports every old name present in the root .env.local, without printing a value', () => {
    const secret = 'sk-ant-SHOULD-NEVER-BE-PRINTED';
    const root = repo({
      '.env.local': [
        `VITE_CHAT_ENDPOINT=${secret}`, `CHAT_DEV_PROXY_TARGET=${secret}`, `CORPUS_REQUIRE_ACTIVE=${secret}`,
        `ANTHROPIC_BASE_URL=${secret}`, `SUPABASE_INTEGRATION=${secret}`, `CORPUS_READER_DATABASE_URL=${secret}`,
        `LOCAL_API_URL=${secret}`, `SUPABASE_PUBLISHABLE_KEY=${secret}`, `VITE_FUNCTIONS_URL=${secret}`, `VITE_FUNCTIONS_REGION=${secret}`, `A_VAR=${secret}`, `STRANGE_NAME=${secret}`,
      ].join('\n'),
    });
    const { errors, warnings } = checkLocal(root);
    expect(errors).toHaveLength(10);
    for (const old of ['VITE_CHAT_ENDPOINT', 'CHAT_DEV_PROXY_TARGET', 'CORPUS_REQUIRE_ACTIVE', 'ANTHROPIC_BASE_URL', 'SUPABASE_INTEGRATION', 'CORPUS_READER_DATABASE_URL', 'LOCAL_API_URL', 'SUPABASE_PUBLISHABLE_KEY', 'VITE_FUNCTIONS_URL', 'VITE_FUNCTIONS_REGION']) {
      expect(errors.join('\n')).toContain(`.env.local has ${old}`);
    }
    expect(errors.join('\n')).toContain('use SUPABASE_URL');
    expect(errors.join('\n')).toContain('removed: the build picks the corpus from where it runs');
    expect(errors.join('\n')).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(warnings.join('\n')).toContain('STRANGE_NAME');
    expect(warnings.join('\n')).not.toContain('A_VAR');
    expect(JSON.stringify({ errors, warnings })).not.toContain(secret);
  });

  it('CORPUS_SOURCE is listed as an old name', () => {
    const { errors } = checkLocal(repo({ '.env.local': 'CORPUS_SOURCE=example\n' }));
    expect(errors).toEqual(['.env.local has CORPUS_SOURCE, which was removed: removed: the build picks the corpus from where it runs']);
  });

  it('VERCEL_DEPLOY_HOOK_URL is an old name', () => {
    const { errors } = checkLocal(repo({ '.env.local': 'VERCEL_DEPLOY_HOOK_URL=SECRET-HOOK\n' }));
    expect(errors).toEqual([expect.stringContaining('.env.local has VERCEL_DEPLOY_HOOK_URL, which was removed')]);
    expect(errors.join()).not.toContain('SECRET-HOOK');
  });

  it('PREVIEW_ORIGIN_PATTERN is an old name', () => {
    const { errors } = checkLocal(repo({ '.env.local': 'PREVIEW_ORIGIN_PATTERN=SECRET-PATTERN\n' }));
    expect(errors).toEqual(['.env.local has PREVIEW_ORIGIN_PATTERN, which was removed: delete it: preview deployments are gone (the chat accepts only ALLOWED_ORIGINS)']);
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

  it.skipIf(!canSymlink)('also warns about a dangling symlink at those paths', () => {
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

describe('checkLocal: output hygiene and browser exposure', () => {
  it('never prints a junk line: a "https://x?token=abc" line is reported only as an invalid line number', () => {
    const root = repo({ '.env.local': 'A_VAR=1\nhttps://x.example/?token=SENTINEL-SECRET\nlowercase_name=SENTINEL2\nJUST A SENTENCE SENTINEL3\n' });
    const { errors, warnings } = checkLocal(root);
    const all = JSON.stringify({ errors, warnings });
    expect(all).not.toContain('SENTINEL');
    expect(all).not.toContain('token');
    expect(warnings).toContain('.env.local: invalid line 2 (not NAME=value; its content is not shown)');
    expect(warnings.filter((w) => w.includes('invalid line'))).toHaveLength(3);
  });

  it('listKeys returns only well-formed upper-case names', () => {
    expect(listKeys('# c\n\nexport A_B=1\nC=2\nd=3\nE F=4\nG\n')).toEqual({ names: ['A_B', 'C'], invalid: [5, 6, 7] });
  });

  it('reports an unknown VITE_ name as EXPOSED to the browser, not as ignored', () => {
    const { errors, warnings } = checkLocal(repo({ '.env.local': 'VITE_SOMETHING=1\nOTHER_THING=2\n' }));
    expect(errors).toEqual([]);
    expect(warnings.find((w) => w.includes('VITE_SOMETHING'))).toMatch(/EXPOSED to the browser/);
    expect(warnings.find((w) => w.includes('VITE_SOMETHING'))).not.toMatch(/ignored/);
    expect(warnings.find((w) => w.includes('OTHER_THING'))).toMatch(/ignored/);
  });

  it.each(['VITE_API_KEY', 'VITE_SECRET_X', 'VITE_AUTH_TOKEN', 'VITE_IP_SALT', 'VITE_DB_PASSWORD', 'VITE_PRIVATE_THING'])('rejects %s in .env.local (a secret-looking name under the browser prefix)', (name) => {
    const { errors } = checkLocal(repo({ '.env.local': `${name}=SENTINEL\n` }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(name);
    expect(errors[0]).toContain('EXPOSED to the browser');
    expect(errors[0]).not.toContain('SENTINEL');
  });

  it.each(['.env.prod.local', 'supabase/functions/.env.prod'])('says to delete a leftover %s, without reading it', (rel) => {
    const root = repo({ [rel]: 'ANTHROPIC_BASE_URL=SENTINEL\nVITE_X_TOKEN=y\n' });
    chmodSync(join(root, rel), 0o000); // unreadable: a read would throw (not on Windows, which has no such mode)
    const { errors, warnings } = checkLocal(root);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([`${rel} is no longer used and may still hold production secrets: delete it (they are set with \`npm run portfolio -- secrets\`)`]);
  });
});

describe('checkTemplate: secrets and browser names', () => {
  const tpl = (vars: string) => fakeRepo({ '.env.example': template(vars), 'src/a.ts': "process.env['A_VAR']; process.env['VITE_PUBLIC'];" });

  it('rejects a secret-looking VITE_ name', () => {
    expect(checkTemplate(tpl('# VITE_API_KEY=\n# A_VAR=\n')).errors.join('\n')).toMatch(/VITE_API_KEY is VITE_-prefixed/);
  });

  it('rejects a value on a secret-looking name, by name only', () => {
    const { errors } = checkTemplate(tpl('# A_VAR=\nB_API_KEY=SENTINEL\n'));
    expect(errors.join('\n')).toMatch(/B_API_KEY must stay blank/);
    expect(errors.join('\n')).not.toContain('SENTINEL');
  });

  it.each([
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZSJ9.abcdefghij',
    'sb_secret_AbCdEfGhIjKlMnOp',
    'postgresql://app_user:Sup3rS3cret@db.example.supabase.co:5432/postgres',
  ])('flags a real-looking secret pasted into the template (%s...) by line number only', (value) => {
    const root = fakeRepo({ '.env.example': template(`# A_VAR=${value}\n`), 'src/a.ts': "process.env['A_VAR'];" });
    const { errors } = checkTemplate(root);
    const hit = errors.find((e) => e.includes('looks like a real secret'));
    expect(hit).toBeDefined();
    expect(hit).not.toContain(value.slice(0, 12));
  });

  it('accepts the obvious placeholders the real template uses', () => {
    const text = [
      'sk-ant-your-key-here', 'postgresql://app_user:your-password@127.0.0.1:54322/postgres', 'postgresql://app_user:<password>@127.0.0.1:<db port>/postgres',
      'https://api.vercel.com/v1/integrations/deploy/<id>/<token>',
    ].join('\n');
    expect(liveLookingSecretLines(text)).toEqual([]);
  });
});

describe('a plain `cp .env.example .env.local`', () => {
  const real = readFileSync(resolve(import.meta.dirname, '../../../.env.example'), 'utf8');

  it('is clean for env:check (no invalid lines, no unknown or old names) and valid for node --env-file', () => {
    const root = fakeRepo({ '.env.example': real, '.env.local': real });
    expect(checkLocal(root)).toEqual({ errors: [], warnings: [] });
    expect(Object.keys(parseEnv(real)).sort()).toEqual(['ALLOWED_ORIGINS', 'ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL']);
  });

  it('listKeys ignores rules and comments', () => {
    expect(listKeys('# ====\n# TITLE\n# ====\n==== OLD STYLE ====\nA=1\n').invalid).toEqual([]);
  });
});

describe('checkTemplate: more secret guards', () => {
  const tpl = (vars: string) => fakeRepo({ '.env.example': template(vars), 'src/a.ts': "process.env['A_VAR'];" });
  it.each(['VERCEL_DEPLOY_HOOK_URL', 'SUPABASE_SERVICE_ROLE_KEY'])('%s must stay blank', (name) => {
    expect(checkTemplate(tpl(`# A_VAR=\n${name}=x\n`)).errors.join('\n')).toMatch(new RegExp(`${name} must stay blank`));
  });
  it('flags a pasted Vercel deploy hook', () => {
    expect(liveLookingSecretLines('# https://api.vercel.com/v1/integrations/deploy/prj_AbCdEf123456/xYz9AbCdEf')).toEqual([1]);
    expect(liveLookingSecretLines('# https://api.vercel.com/v1/integrations/deploy/<id>/<token>')).toEqual([]);
  });
});
