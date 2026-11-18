import { describe, expect, it } from 'vitest';
import { assertFunctionsUrl, functionsBaseUrl } from './functionsUrlGuard';

describe('assertFunctionsUrl', () => {
  it.each([[{ CI: 'true' }], [{ VERCEL: '1' }]])('%j: an https URL passes', (platform) => {
    expect(() => assertFunctionsUrl(platform, 'https://abc.supabase.co')).not.toThrow();
  });

  it.each([[undefined], [''], ['   '], ['/functions/v1'], ['http://abc.supabase.co'], ['abc.supabase.co'], ['ftp://x'], ['https://']])('a CI build rejects %j', (url) => {
    expect(() => assertFunctionsUrl({ CI: 'true' }, url)).toThrow(/SUPABASE_URL must be an absolute https URL/);
    expect(() => assertFunctionsUrl({ VERCEL: '1' }, url)).toThrow(/SUPABASE_URL/);
  });

  it('never prints the value it rejects', () => {
    expect(() => assertFunctionsUrl({ CI: 'true' }, 'http://secret-host.example')).not.toThrow(/secret-host/);
  });

  it.each([[{}], [{ CI: '', VERCEL: '' }], [{ CI: 'false', VERCEL: '0' }]])('%j: a local build accepts anything, including nothing or a relative path', (platform) => {
    for (const url of [undefined, '', '/functions/v1', 'http://127.0.0.1:54321']) expect(() => assertFunctionsUrl(platform, url)).not.toThrow();
  });
});

describe('functionsBaseUrl', () => {
  it.each([
    ['https://abc.supabase.co', 'https://abc.supabase.co/functions/v1'],
    ['https://abc.supabase.co/', 'https://abc.supabase.co/functions/v1'],
    [' https://abc.supabase.co/// ', 'https://abc.supabase.co/functions/v1'],
    ['http://127.0.0.1:54321', 'http://127.0.0.1:54321/functions/v1'],
  ])('derives the base from %j', (raw, base) => {
    expect(functionsBaseUrl(raw)).toBe(base);
  });

  it.each([[undefined], [''], ['  '], ['abc.supabase.co'], ['/functions/v1'], ['ftp://x.example'], ['not a url'], ['https://user:pw@abc.supabase.co'], ['https://abc.supabase.co?x=1'], ['https://abc.supabase.co/#frag']])('is undefined for %j (no chat)', (raw) => {
    expect(functionsBaseUrl(raw)).toBeUndefined();
  });
});
