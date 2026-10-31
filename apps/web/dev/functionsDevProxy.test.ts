import { describe, expect, it } from 'vitest';
import { assertLoopbackHost, FUNCTIONS_DEV_PREFIX, functionsDevProxy, parseLocalApiUrl } from './functionsDevProxy';

describe('parseLocalApiUrl', () => {
  it.each([
    ['http://127.0.0.1', 'http://127.0.0.1'],
    ['http://127.0.0.1:54321', 'http://127.0.0.1:54321'],
    ['http://localhost:54321/', 'http://localhost:54321'],
    ['http://[::1]:54321', 'http://[::1]:54321'],
  ])('accepts %s', (raw, origin) => {
    expect(parseLocalApiUrl(raw)).toBe(origin);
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
    expect(() => parseLocalApiUrl(raw)).toThrow(/LOCAL_API_URL must be a loopback http origin/);
  });
});

describe('functionsDevProxy', () => {
  it('is inactive when the variable is unset or empty', () => {
    expect(functionsDevProxy(undefined)).toBeUndefined();
    expect(functionsDevProxy('')).toBeUndefined();
  });

  it('throws at startup for a non-loopback target', () => {
    expect(() => functionsDevProxy('https://abc.supabase.co')).toThrow(/loopback/);
  });

  const entries = functionsDevProxy('http://127.0.0.1:54321')!;

  it('proxies the whole /functions/v1/ prefix (every function) and nothing else', () => {
    expect(Object.keys(entries)).toEqual([FUNCTIONS_DEV_PREFIX]);
    expect(FUNCTIONS_DEV_PREFIX).toBe('/functions/v1/');
  });

  const opts = entries[FUNCTIONS_DEV_PREFIX]!;

  it('targets the local API origin and forwards the path and query unchanged (no rewrite)', () => {
    expect(opts.target).toBe('http://127.0.0.1:54321');
    expect(opts.rewrite).toBeUndefined();
  });

  it('injects cf-connecting-ip (lower-case, so it overwrites a client value) and asks for no compression', () => {
    expect(opts.headers).toMatchObject({ 'cf-connecting-ip': '127.0.0.1', 'accept-encoding': 'identity' });
  });
});

describe('assertLoopbackHost (the proxy must not be reachable from the network)', () => {
  it.each([[undefined], [false], ['127.0.0.1'], ['localhost'], ['::1'], ['[::1]']])('accepts %s', (host) => {
    expect(() => assertLoopbackHost(host)).not.toThrow();
  });

  it.each([[true], ['0.0.0.0'], ['::'], ['192.168.1.20'], ['my-laptop.local'], ['127.0.0.1.evil.com'], ['']])('refuses %j with a clear message', (host) => {
    expect(() => assertLoopbackHost(host)).toThrow(/non-loopback host.*Remove --host/);
  });
});
