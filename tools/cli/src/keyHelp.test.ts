import { describe, expect, it } from 'vitest';
import { keyHelp } from './keyHelp';

describe('keyHelp', () => {
  it('names the four permissions of the Supabase token, and no database one', () => {
    const help = keyHelp('SUPABASE_ACCESS_TOKEN')!;
    expect(help).toContain('https://supabase.com/dashboard/account/tokens');
    for (const permission of ['Project Settings: Read', 'Connection Pooling: Read', 'Edge Function Secrets: Read-write', 'Edge Functions: Read-write']) expect(help).toContain(permission);
    expect(help).not.toMatch(/Database:|Migrations:/);
  });

  it('says which scope the Vercel token needs', () => {
    expect(keyHelp('VERCEL_TOKEN')).toMatch(/vercel\.com\/account\/tokens.*team that holds your project/s);
  });

  it.each([
    ['ANTHROPIC_API_KEY', /platform\.claude\.com\/settings\/keys.*spend limit/s],
    ['OPENAI_API_KEY', /\/v1\/responses.*\/v1\/models/s],
    ['OPENROUTER_API_KEY', /Keys page/],
  ])('says how to make %s', (name, expected) => expect(keyHelp(name)).toMatch(expected));

  it('asks for a separate key for evals', () => {
    expect(keyHelp('ANTHROPIC_EVAL_API_KEY')).toMatch(/platform\.claude\.com.*separate from the live site/s);
    expect(keyHelp('ANTHROPIC_API_KEY')).not.toMatch(/separate from the live site/);
  });

  it('has nothing to add where the prompt already says it all', () => {
    expect(keyHelp('SUPABASE_DB_PASSWORD')).toBeNull();
    expect(keyHelp('IP_HASH_SALT')).toBeNull();
  });
});
