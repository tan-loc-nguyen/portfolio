import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, handleServeError, handleUnhandledRejection, logShutdown, resolveWaitUntil, shutdownKind } from './app.ts';
import { EnvError } from './env.ts';

afterEach(() => vi.restoreAllMocks());

const req = () => new Request('https://x.test/functions/v1/chat', { method: 'POST' });

describe('createApp (lazy, once per isolate)', () => {
  it('does not build anything at creation time', () => {
    const build = vi.fn();
    createApp({ getEnv: () => undefined, build });
    expect(build).not.toHaveBeenCalled();
  });
  it('builds on the first request and reuses the handler', async () => {
    const handler = vi.fn(async () => new Response('ok'));
    const build = vi.fn(() => handler);
    const app = createApp({ getEnv: () => undefined, build });
    await app(req());
    await app(req());
    expect(build).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(2);
  });
  it('passes getEnv and waitUntil to the builder', async () => {
    const build = vi.fn(() => async () => new Response('ok'));
    const getEnv = () => 'v';
    const waitUntil = () => {};
    await createApp({ getEnv, waitUntil, build })(req());
    expect(build).toHaveBeenCalledWith(getEnv, waitUntil);
  });
  it('an invalid environment gives a generic 503 and a log naming only the variable; the next request retries', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let fail = true;
    const build = vi.fn(() => {
      if (fail) throw new EnvError('IP_HASH_SALT', 'must be set and at least 16 characters');
      return async () => new Response('ok');
    });
    const app = createApp({ getEnv: () => undefined, build });
    const res = await app(req());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'server_misconfigured' });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(JSON.parse(log.mock.calls[0]?.[0] as string)).toEqual({ event: 'chat.startup_error', step: 'env', kind: 'IP_HASH_SALT' });
    fail = false;
    expect(await (await app(req())).text()).toBe('ok');
  });
  it('an unexpected construction error is logged by class name only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const app = createApp({
      getEnv: () => undefined,
      build: () => {
        throw new TypeError('secret sk-ant-123 in message');
      },
    });
    expect((await app(req())).status).toBe(503);
    const line = log.mock.calls[0]?.[0] as string;
    expect(line).not.toContain('sk-ant');
    expect(JSON.parse(line).kind).toBe('TypeError');
  });
  it('with the real builder, a missing environment is a 503 (no crash)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect((await createApp({ getEnv: () => undefined })(req())).status).toBe(503);
  });
  it('with the real builder and a valid environment the handler answers (disallowed origin -> 403)', async () => {
    const env: Record<string, string> = { SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEYS: '{"default":"k"}', ANTHROPIC_API_KEY: 'sk-ant-x', OPENAI_API_KEY: 'sk-x', OPENROUTER_API_KEY: 'sk-or-x', IP_HASH_SALT: 'x'.repeat(20), ALLOWED_ORIGINS: 'https://tan.dev' };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await createApp({ getEnv: (n) => env[n] })(new Request('https://x.test/', { method: 'POST', headers: { origin: 'https://evil.example' } }));
    expect(res.status).toBe(403);
  });
});

describe('resolveWaitUntil', () => {
  it('is undefined without EdgeRuntime or without a function', () => {
    expect(resolveWaitUntil({})).toBeUndefined();
    expect(resolveWaitUntil(null)).toBeUndefined();
    expect(resolveWaitUntil({ EdgeRuntime: {} })).toBeUndefined();
    expect(resolveWaitUntil({ EdgeRuntime: { waitUntil: 'x' } })).toBeUndefined();
  });
  it('delegates to EdgeRuntime.waitUntil with the right receiver', () => {
    const seen: unknown[] = [];
    const runtime = {
      waitUntil(this: unknown, p: Promise<unknown>) {
        seen.push(this, p);
      },
    };
    const wait = resolveWaitUntil({ EdgeRuntime: runtime });
    const p = Promise.resolve(1);
    wait?.(p);
    expect(seen).toEqual([runtime, p]);
  });
});

describe('shutdown logging', () => {
  it('shutdownKind accepts identifier reasons only', () => {
    expect(shutdownKind({ detail: { reason: 'WallClockTime' } })).toBe('WallClockTime');
    expect(shutdownKind({ detail: { reason: 'free text reason' } })).toBe('unknown');
    expect(shutdownKind({ detail: {} })).toBe('unknown');
    expect(shutdownKind(null)).toBe('unknown');
    expect(shutdownKind({ detail: { reason: 'x'.repeat(65) } })).toBe('unknown');
  });
  it('logShutdown writes one chat.shutdown line via log()', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    logShutdown({ detail: { reason: 'CPUTime' } });
    expect(spy.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([{ event: 'chat.shutdown', kind: 'CPUTime' }]);
  });
});

describe('serve error and unhandled rejection handlers', () => {
  it('handleServeError answers a generic 500 and logs the class name only (no message, no stack, no console.error)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = handleServeError(new RangeError('boom with sk-ant-secret and 203.0.113.7'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(log.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([{ event: 'chat.model_error', step: 'serve', kind: 'RangeError' }]);
    expect(error).not.toHaveBeenCalled();
  });
  it('handleServeError tolerates a non-error value', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(handleServeError('just a string').status).toBe(500);
  });
  it('handleUnhandledRejection prevents the default and logs the reason class', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const preventDefault = vi.fn();
    handleUnhandledRejection({ preventDefault, reason: new TypeError('secret text') });
    handleUnhandledRejection({ preventDefault, reason: 'free text reason' });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([
      { event: 'chat.model_error', step: 'unhandled_rejection', kind: 'TypeError' },
      { event: 'chat.model_error', step: 'unhandled_rejection', kind: 'unknown' },
    ]);
  });
});
