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

  it('has the five consumer sections, in order', () => {
    expect(parsed.sections.map((s) => s.id)).toEqual(['function-runtime', 'web-build', 'ops-tools', 'local-dev', 'ci-only']);
  });

  it('puts each variable in its consumer section', () => {
    const names = (id: string) => parsed.sections.find((s) => s.id === id)?.vars.map((v) => v.name);
    expect(names('function-runtime')).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS', 'PREVIEW_ORIGIN_PATTERN']);
    expect(names('web-build')).toEqual(['SITE_URL', 'VITE_FUNCTIONS_URL', 'VITE_FUNCTIONS_REGION', 'CORPUS_SOURCE', 'CORPUS_READER_DATABASE_URL']);
    expect(names('ops-tools')).toEqual(['ANTHROPIC_EVAL_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_DEPLOY_HOOK_URL']);
    expect(names('local-dev')).toEqual(['LOCAL_API_URL']);
    expect(names('ci-only')).toEqual([]);
  });

  it('requires (live lines) exactly the function variables the function cannot start without', () => {
    expect(parsed.vars.filter((v) => v.required).map((v) => v.name)).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS']);
  });

  it('holds no value for a secret-looking name', () => {
    for (const v of parsed.vars) if (/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE/.test(v.name)) expect(v.value.trim(), v.name).toBe('');
  });

  it('has no secret-looking VITE_ variable (they are exposed to the browser)', () => {
    for (const v of parsed.vars.filter((x) => x.name.startsWith('VITE_'))) expect(v.name).not.toMatch(/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE/);
  });

  it('lists the removed names nowhere as a variable', () => {
    const names = parsed.vars.map((v) => v.name);
    for (const old of ['VITE_CHAT_ENDPOINT', 'CHAT_DEV_PROXY_TARGET', 'CORPUS_REQUIRE_ACTIVE', 'ANTHROPIC_BASE_URL', 'SUPABASE_INTEGRATION', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF']) {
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
    expect(problems(template({ 'web-build': '# A_VAR=\n', 'ops-tools': '# A_VAR=\n' })).join('\n')).toMatch(/A_VAR appears twice/);
  });

  it('keeps the CI ONLY section to comments', () => {
    expect(problems(template({ 'ci-only': '# A_VAR=x\n' })).join('\n')).toMatch(/CI ONLY.*comments only/);
    expect(problems(template({ 'ci-only': '# GitHub Actions: A_VAR, B_VAR\n' }))).toEqual([]);
  });

  it('fails clearly on an unknown, missing or repeated section', () => {
    expect(problems('==== NOPE ====\n').join('\n')).toMatch(/unknown section 'NOPE' \(known: FUNCTION RUNTIME, WEB BUILD/);
    expect(problems('==== WEB BUILD ====\n').join('\n')).toMatch(/section 'OPS TOOLS' is missing/);
    expect(problems(`${template()}\n==== WEB BUILD ====\n`).join('\n')).toMatch(/section 'WEB BUILD' appears twice/);
  });

  it('flags a variable outside any known section', () => {
    expect(problems('A_VAR=\n').join('\n')).toMatch(/A_VAR is outside a known section/);
    expect(problems('==== NOPE ====\nA_VAR=\n').join('\n')).toMatch(/A_VAR is outside a known section/);
  });

  it('flags a secret-looking VITE_ name', () => {
    expect(problems(template({ 'web-build': '# VITE_API_KEY=\n' })).join('\n')).toMatch(/VITE_API_KEY is VITE_-prefixed/);
  });
});
