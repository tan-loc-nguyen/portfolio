import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatEnabled, chatEndpoint, functionUrl } from './config';

afterEach(() => vi.unstubAllGlobals());

describe('functionUrl', () => {
  it('joins the base and the function name with exactly one slash', () => {
    for (const base of ['https://abc.supabase.co/functions/v1', 'https://abc.supabase.co/functions/v1/', 'https://abc.supabase.co/functions/v1///', ' https://abc.supabase.co/functions/v1 ']) {
      expect(functionUrl('chat', base)).toBe('https://abc.supabase.co/functions/v1/chat');
    }
    expect(functionUrl('/chat', 'https://abc.supabase.co/functions/v1/')).toBe('https://abc.supabase.co/functions/v1/chat');
    expect(functionUrl('chat', '/functions/v1')).toBe('/functions/v1/chat');
  });

  it('is undefined without a base', () => {
    expect(functionUrl('chat', undefined)).toBeUndefined();
    expect(functionUrl('chat', '')).toBeUndefined();
    expect(functionUrl('chat', '  ')).toBeUndefined();
  });
});

describe('chatEndpoint / chatEnabled read the build constant', () => {
  it('is disabled without a functions base (empty)', () => {
    vi.stubGlobal('__FUNCTIONS_URL__', '');
    expect(chatEndpoint()).toBeUndefined();
    expect(chatEnabled()).toBe(false);
  });

  it('builds ${base}/chat', () => {
    vi.stubGlobal('__FUNCTIONS_URL__', 'https://abc.supabase.co/functions/v1');
    expect(chatEndpoint()).toBe('https://abc.supabase.co/functions/v1/chat');
    expect(chatEnabled()).toBe(true);
  });
});
