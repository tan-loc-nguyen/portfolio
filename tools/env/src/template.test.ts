import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTemplate } from './template.ts';
import { template } from './testkit.ts';

const REAL = readFileSync(resolve(import.meta.dirname, '../../../.env.example'), 'utf8');

describe('the committed .env.example', () => {
  const parsed = parseTemplate(REAL);

  it('is well formed', () => {
    expect(parsed.problems).toEqual([]);
  });

  it('has the four consumer sections, in order', () => {
    expect(parsed.sections.map((s) => s.id)).toEqual(['function-runtime', 'web-build', 'ci-cd', 'local-only']);
  });

  it('puts each variable in its consumer section', () => {
    const names = (id: string) => parsed.sections.find((s) => s.id === id)?.vars.map((v) => v.name);
    expect(names('function-runtime')).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS', 'PREVIEW_ORIGIN_PATTERN']);
    expect(names('web-build')).toEqual(['SITE_URL', 'VITE_FUNCTIONS_URL', 'VITE_FUNCTIONS_REGION', 'CORPUS_SOURCE', 'SUPABASE_PUBLISHABLE_KEY']);
    expect(names('ci-cd')).toEqual(['ANTHROPIC_EVAL_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_DEPLOY_HOOK_URL']);
    expect(names('local-only')).toEqual(['LOCAL_API_URL']);
  });

  it('requires (live lines) exactly the function variables the function cannot start without', () => {
    expect(parsed.vars.filter((v) => v.required).map((v) => v.name)).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS']);
  });

  it('holds no value for a secret-looking name', () => {
    for (const v of parsed.vars) if (/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE|HOOK|DATABASE_URL/.test(v.name)) expect(v.value.trim(), v.name).toBe('');
  });

  it('has no secret-looking VITE_ variable (they are exposed to the browser)', () => {
    for (const v of parsed.vars.filter((x) => x.name.startsWith('VITE_'))) expect(v.name).not.toMatch(/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE|HOOK|DATABASE_URL/);
  });

  it('lists the removed names nowhere as a variable', () => {
    const names = parsed.vars.map((v) => v.name);
    for (const old of ['VITE_CHAT_ENDPOINT', 'CHAT_DEV_PROXY_TARGET', 'CORPUS_REQUIRE_ACTIVE', 'ANTHROPIC_BASE_URL', 'SUPABASE_INTEGRATION', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF', 'CORPUS_READER_DATABASE_URL']) {
      expect(names).not.toContain(old);
    }
  });
});

describe('parseTemplate problems', () => {
  const problems = (text: string) => parseTemplate(text).problems;

  it('accepts a minimal valid template, with blank assignments', () => {
    expect(problems(template({ 'function-runtime': 'A_VAR=\n# B_VAR=\nC_VAR=1\n' }))).toEqual([]);
  });

  it('marks live lines required and commented lines optional', () => {
    const vars = parseTemplate(template({ 'function-runtime': 'A_VAR=\n# B_VAR=\n#C_VAR=x\n' })).vars;
    expect(vars.map((v) => [v.name, v.required])).toEqual([['A_VAR', true], ['B_VAR', false], ['C_VAR', false]]);
  });

  it('flags a duplicate name, also across sections', () => {
    expect(problems(template({ 'web-build': '# A_VAR=\n# A_VAR=2\n' })).join('\n')).toMatch(/A_VAR appears twice/);
    expect(problems(template({ 'web-build': '# A_VAR=\n', 'ci-cd': '# A_VAR=\n' })).join('\n')).toMatch(/A_VAR appears twice/);
  });

  it('reads names only from outside the header blocks (a comment inside one is never a variable)', () => {
    const text = template().replace('# comment', '# comment\n# NOT_A_VAR=x');
    expect(parseTemplate(text).vars).toEqual([]);
  });

  const RULE = '# ==========================================';
  const block = (title: string) => `${RULE}\n# ${title}\n# comment\n${RULE}\n`;

  it('fails clearly on an unknown, missing or repeated section, or an unterminated block', () => {
    expect(problems(block('NOPE')).join('\n')).toMatch(/unknown section 'NOPE' \(known: FUNCTION RUNTIME, WEB BUILD, CI\/CD, LOCAL ONLY\)/);
    expect(problems(block('WEB BUILD')).join('\n')).toMatch(/section 'CI\/CD' is missing/);
    expect(problems(`${template()}\n${block('WEB BUILD')}`).join('\n')).toMatch(/section 'WEB BUILD' appears twice/);
    expect(problems(`${RULE}\n# WEB BUILD\n`).join('\n')).toMatch(/unterminated/);
  });

  it('flags a variable outside any known section', () => {
    expect(problems('A_VAR=\n').join('\n')).toMatch(/A_VAR is outside a known section/);
    expect(problems(`${block('NOPE')}A_VAR=\n`).join('\n')).toMatch(/A_VAR is outside a known section/);
  });

  it('flags a secret-looking VITE_ name', () => {
    expect(problems(template({ 'web-build': '# VITE_API_KEY=\n' })).join('\n')).toMatch(/VITE_API_KEY is VITE_-prefixed/);
  });
});
