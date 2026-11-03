import { describe, expect, it } from 'vitest';
import { assertFunctionsUrl } from './functionsUrlGuard';

describe('assertFunctionsUrl', () => {
  it.each([[{ CI: 'true' }], [{ VERCEL: '1' }]])('%j: an https URL passes', (platform) => {
    expect(() => assertFunctionsUrl(platform, 'https://abc.supabase.co/functions/v1')).not.toThrow();
  });

  it.each([[undefined], [''], ['   '], ['/functions/v1'], ['http://abc.supabase.co/functions/v1'], ['abc.supabase.co/functions/v1'], ['ftp://x'], ['https://']])('a CI build rejects %j', (url) => {
    expect(() => assertFunctionsUrl({ CI: 'true' }, url)).toThrow(/VITE_FUNCTIONS_URL must be an absolute https URL/);
    expect(() => assertFunctionsUrl({ VERCEL: '1' }, url)).toThrow(/VITE_FUNCTIONS_URL/);
  });

  it('never prints the value it rejects', () => {
    expect(() => assertFunctionsUrl({ CI: 'true' }, 'http://secret-host.example')).not.toThrow(/secret-host/);
  });

  it.each([[{}], [{ CI: '', VERCEL: '' }], [{ CI: 'false', VERCEL: '0' }]])('%j: a local build accepts anything, including nothing or a relative path', (platform) => {
    for (const url of [undefined, '', '/functions/v1', 'http://127.0.0.1:54321/functions/v1']) expect(() => assertFunctionsUrl(platform, url)).not.toThrow();
  });
});
