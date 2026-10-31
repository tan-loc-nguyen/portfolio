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

  it('requires exactly the function variables the function cannot start without', () => {
    const required = parsed.vars.filter((v) => v.required).map((v) => v.name);
    expect(required).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS']);
  });

  it('has no blank live assignment and no live secret', () => {
    for (const v of parsed.vars) {
      if (v.assignment === 'live') {
        expect(v.value?.trim(), v.name).not.toBe('');
        expect(v.secret, `${v.name}: secrets are commented out`).toBe(false);
      }
    }
    expect(REAL).not.toMatch(/^[A-Z][A-Z0-9_]*=\s*$/m);
  });

  it('has no VITE_ variable that is secret or secret-looking (they are exposed to the browser)', () => {
    for (const v of parsed.vars.filter((x) => x.name.startsWith('VITE_'))) {
      expect(v.secret, v.name).toBe(false);
      expect(v.name).not.toMatch(/KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE/);
    }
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

  it('accepts a minimal valid template', () => {
    expect(problems(template({ 'function-runtime': '# A_VAR (required, public): a.\nA_VAR=1\n' }))).toEqual([]);
  });

  it('flags a blank live assignment', () => {
    expect(problems(template({ 'web-build': '# A_VAR (optional, public): a.\nA_VAR=\n' })).join('\n')).toMatch(/blank assignment 'A_VAR='/);
    expect(problems(template({ 'web-build': '# A_VAR (optional, public): a.\nA_VAR=   \n' })).join('\n')).toMatch(/blank assignment/);
  });

  it('allows a commented-out blank optional variable', () => {
    expect(problems(template({ 'web-build': '# A_VAR (optional, public): a.\n# A_VAR=\n' }))).toEqual([]);
  });

  it('flags an assignment without a header, a header without an assignment, and duplicates', () => {
    expect(problems(template({ 'web-build': 'A_VAR=1\n' })).join('\n')).toMatch(/A_VAR is assigned without/);
    expect(problems(template({ 'web-build': '# A_VAR (optional, public): a.\n' })).join('\n')).toMatch(/A_VAR is documented but has no assignment/);
    expect(problems(template({ 'web-build': '# A_VAR (optional, public): a.\n# A_VAR=1\n', 'ops-tools': '# A_VAR (optional, public): a.\n# A_VAR=1\n' })).join('\n')).toMatch(/A_VAR is documented twice/);
    expect(problems(template({ 'web-build': '# A_VAR (optional, public): a.\n# A_VAR=1\n# A_VAR=2\n' })).join('\n')).toMatch(/A_VAR is assigned twice/);
  });

  it('keeps the ci-only section to comments', () => {
    expect(problems(template({ 'ci-only': '# A_VAR (optional, secret): a.\n# A_VAR=x\n' })).join('\n')).toMatch(/ci-only.*comments only/);
  });

  it('flags missing, unknown and repeated sections', () => {
    expect(problems('# [[section: nope]]\n').join('\n')).toMatch(/unknown section 'nope'/);
    expect(problems('# [[section: web-build]]\n').join('\n')).toMatch(/section 'ops-tools' is missing/);
    expect(problems(`${template()}\n# [[section: web-build]]\n`).join('\n')).toMatch(/appears twice/);
  });

  it('flags a variable documented outside any section', () => {
    expect(problems('# A_VAR (optional, public): a.\n').join('\n')).toMatch(/outside any section/);
  });
});
