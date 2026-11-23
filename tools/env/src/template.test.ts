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

  it('is the flat list of standard names', () => {
    expect(parsed.vars.map((v) => v.name)).toEqual([
      'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ANTHROPIC_EVAL_API_KEY', 'OPENAI_EVAL_API_KEY', 'OPENROUTER_EVAL_API_KEY', 'SITE_URL',
    ]);
  });

  it('requires (live lines) the function secrets and the Supabase pair', () => {
    expect(parsed.vars.filter((v) => v.required).map((v) => v.name)).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  });

  it('holds no value for a secret-looking name', () => {
    for (const v of parsed.vars) if (/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE|HOOK|DATABASE_URL/.test(v.name)) expect(v.value.trim(), v.name).toBe('');
  });

  it('has no secret-looking VITE_ variable (they are exposed to the browser)', () => {
    for (const v of parsed.vars.filter((x) => x.name.startsWith('VITE_'))) expect(v.name).not.toMatch(/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE|HOOK|DATABASE_URL/);
  });

  it('lists the removed names nowhere as a variable', () => {
    const names = parsed.vars.map((v) => v.name);
    for (const old of [
      'VITE_CHAT_ENDPOINT', 'CHAT_DEV_PROXY_TARGET', 'CORPUS_REQUIRE_ACTIVE', 'ANTHROPIC_BASE_URL', 'SUPABASE_INTEGRATION', 'SUPABASE_ACCESS_TOKEN',
      'SUPABASE_PROJECT_REF', 'CORPUS_READER_DATABASE_URL', 'LOCAL_API_URL', 'SUPABASE_PUBLISHABLE_KEY',
      'VITE_FUNCTIONS_URL', 'VITE_FUNCTIONS_REGION', 'CORPUS_SOURCE', 'VERCEL_DEPLOY_HOOK_URL', 'PREVIEW_ORIGIN_PATTERN',
    ]) {
      expect(names).not.toContain(old);
    }
  });
});

describe('parseTemplate problems', () => {
  const problems = (text: string) => parseTemplate(text).problems;

  it('accepts a minimal valid template, with blank assignments', () => {
    expect(problems(template('A_VAR=\n# B_VAR=\nC_VAR=1\n'))).toEqual([]);
  });

  it('marks live lines required and commented lines optional', () => {
    const vars = parseTemplate(template('A_VAR=\n# B_VAR=\n#C_VAR=x\n')).vars;
    expect(vars.map((v) => [v.name, v.required])).toEqual([['A_VAR', true], ['B_VAR', false], ['C_VAR', false]]);
  });

  it('flags a duplicate name', () => {
    expect(problems(template('# A_VAR=\n# A_VAR=2\n')).join('\n')).toMatch(/A_VAR appears twice/);
  });

  it('ignores prose comments', () => {
    expect(parseTemplate(template('# Not a var: see NOTE=x here\n')).vars).toEqual([]);
  });

  it('flags a secret-looking VITE_ name', () => {
    expect(problems(template('# VITE_API_KEY=\n')).join('\n')).toMatch(/VITE_API_KEY is VITE_-prefixed/);
  });
});
