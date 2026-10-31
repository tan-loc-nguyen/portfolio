import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatEnabled, chatEndpoint, functionUrl } from './config';

afterEach(() => vi.unstubAllEnvs());

describe('functionUrl', () => {
  it('joins the base and the function name with exactly one slash', () => {
    for (const base of ['https://abc.supabase.co/functions/v1', 'https://abc.supabase.co/functions/v1/', 'https://abc.supabase.co/functions/v1///', ' https://abc.supabase.co/functions/v1 ']) {
      expect(functionUrl('chat', base)).toBe('https://abc.supabase.co/functions/v1/chat');
    }
    expect(functionUrl('/chat', 'https://abc.supabase.co/functions/v1/')).toBe('https://abc.supabase.co/functions/v1/chat');
    expect(functionUrl('chat', '/functions/v1')).toBe('/functions/v1/chat');
  });

  it('appends the region as forceFunctionRegion to every call', () => {
    expect(functionUrl('chat', 'https://x.example/functions/v1', 'eu-west-2')).toBe('https://x.example/functions/v1/chat?forceFunctionRegion=eu-west-2');
    expect(functionUrl('other', 'https://x.example/functions/v1/', 'us-east-1')).toBe('https://x.example/functions/v1/other?forceFunctionRegion=us-east-1');
  });

  it('treats an empty region as unset and rejects anything that is not a simple slug', () => {
    expect(functionUrl('chat', 'https://x.example/f', '')).toBe('https://x.example/f/chat');
    expect(functionUrl('chat', 'https://x.example/f', undefined)).toBe('https://x.example/f/chat');
    for (const bad of ['EU-West', 'eu west', 'eu_west', 'a&b=c', 'eu-west-2?x=1', '../x']) {
      expect(() => functionUrl('chat', 'https://x.example/f', bad)).toThrow(/VITE_FUNCTIONS_REGION/);
    }
  });

  it('is undefined without a base', () => {
    expect(functionUrl('chat', undefined)).toBeUndefined();
    expect(functionUrl('chat', '')).toBeUndefined();
    expect(functionUrl('chat', '  ')).toBeUndefined();
  });
});

describe('chatEndpoint / chatEnabled read the build env', () => {
  it('is disabled without VITE_FUNCTIONS_URL (also when it is empty)', () => {
    vi.stubEnv('VITE_FUNCTIONS_URL', '');
    vi.stubEnv('VITE_FUNCTIONS_REGION', '');
    expect(chatEndpoint()).toBeUndefined();
    expect(chatEnabled()).toBe(false);
  });

  it('builds ${base}/chat with the optional region', () => {
    vi.stubEnv('VITE_FUNCTIONS_URL', 'https://abc.supabase.co/functions/v1');
    vi.stubEnv('VITE_FUNCTIONS_REGION', '');
    expect(chatEndpoint()).toBe('https://abc.supabase.co/functions/v1/chat');
    vi.stubEnv('VITE_FUNCTIONS_REGION', 'eu-west-2');
    expect(chatEndpoint()).toBe('https://abc.supabase.co/functions/v1/chat?forceFunctionRegion=eu-west-2');
    expect(chatEnabled()).toBe(true);
  });
});
