import { describe, expect, it } from 'vitest';
import { CHAT_DEV_PATH, chatDevProxy, parseChatDevTarget } from './chatDevProxy';

describe('parseChatDevTarget', () => {
  it.each([
    ['http://127.0.0.1', 'http://127.0.0.1'],
    ['http://127.0.0.1:54321', 'http://127.0.0.1:54321'],
    ['http://localhost:54321/', 'http://localhost:54321'],
    ['http://[::1]:54321', 'http://[::1]:54321'],
  ])('accepts %s', (raw, origin) => {
    expect(parseChatDevTarget(raw)).toBe(origin);
  });

  it.each([
    ['https://127.0.0.1:54321'],
    ['http://example.com'],
    ['http://127.0.0.1.evil.com'],
    ['http://localhost.evil.com:54321'],
    ['http://0.0.0.0:54321'],
    ['http://user:pw@127.0.0.1:54321'],
    ['http://127.0.0.1:54321/functions/v1/chat'],
    ['http://127.0.0.1:54321?x=1'],
    ['http://127.0.0.1:54321#x'],
    ['http://127.0.0.1:80'],
    ['http://LOCALHOST:54321'],
    ['127.0.0.1:54321'],
    ['not a url'],
  ])('rejects %s with a clear error', (raw) => {
    expect(() => parseChatDevTarget(raw)).toThrow(/CHAT_DEV_PROXY_TARGET must be a loopback http origin/);
  });
});

describe('chatDevProxy', () => {
  it('is inactive when the variable is unset or empty', () => {
    expect(chatDevProxy(undefined)).toBeUndefined();
    expect(chatDevProxy('')).toBeUndefined();
  });

  it('throws at startup for a non-loopback target', () => {
    expect(() => chatDevProxy('https://abc.supabase.co')).toThrow(/loopback/);
  });

  const entries = chatDevProxy('http://127.0.0.1:54321')!;
  const [[key, opts]] = Object.entries(entries) as [[string, NonNullable<(typeof entries)[string]>]];

  it('matches /__chat-dev (with or without a query) and nothing else', () => {
    const re = new RegExp(key);
    expect(re.test(CHAT_DEV_PATH)).toBe(true);
    expect(re.test(`${CHAT_DEV_PATH}?forceFunctionRegion=x`)).toBe(true);
    expect(re.test(`${CHAT_DEV_PATH}/extra`)).toBe(false);
    expect(re.test(`${CHAT_DEV_PATH}x`)).toBe(false);
    expect(re.test('/')).toBe(false);
  });

  it('targets the origin and rewrites the path, preserving the query string', () => {
    expect(opts.target).toBe('http://127.0.0.1:54321');
    const rewrite = opts.rewrite as (p: string) => string;
    expect(rewrite('/__chat-dev')).toBe('/functions/v1/chat');
    expect(rewrite('/__chat-dev?a=1&b=2')).toBe('/functions/v1/chat?a=1&b=2');
  });

  it('injects cf-connecting-ip (lower-case, so it overwrites a client value) and asks for no compression', () => {
    expect(opts.headers).toMatchObject({ 'cf-connecting-ip': '127.0.0.1', 'accept-encoding': 'identity' });
  });
});
