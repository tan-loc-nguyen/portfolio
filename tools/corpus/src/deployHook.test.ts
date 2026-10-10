import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeployHookError, triggerDeployHook } from './deployHook';

const SECRET_URL = 'https://api.vercel.com/v1/integrations/deploy/prj_SECRETPROJECT/SECRETTOKEN';

function okResponse(status = 201): Response {
  return new Response(JSON.stringify({ job: { id: 'x', state: 'PENDING', createdAt: 1 } }), { status });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('triggerDeployHook', () => {
  it('POSTs to the hook URL with a timeout signal and no redirect following', async () => {
    const fetchFn = vi.fn(async () => okResponse());
    await triggerDeployHook(SECRET_URL, { fetch: fetchFn, warn: vi.fn() });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SECRET_URL);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads VERCEL_DEPLOY_HOOK_URL when no url is passed', async () => {
    vi.stubEnv('VERCEL_DEPLOY_HOOK_URL', SECRET_URL);
    const fetchFn = vi.fn(async () => okResponse(200));
    await triggerDeployHook(undefined, { fetch: fetchFn, warn: vi.fn() });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, ''])('warns and skips when the url is %j, without touching the network', async (url) => {
    vi.stubEnv('VERCEL_DEPLOY_HOOK_URL', '');
    const fetchFn = vi.fn();
    const warn = vi.fn();
    await triggerDeployHook(url, { fetch: fetchFn, warn });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('VERCEL_DEPLOY_HOOK_URL');
  });

  it('throws on a non-2xx status naming only the status, never the URL', async () => {
    const fetchFn = vi.fn(async () => new Response('body mentioning ' + SECRET_URL, { status: 404, statusText: 'Not Found' }));
    const error = await triggerDeployHook(SECRET_URL, { fetch: fetchFn, warn: vi.fn() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployHookError);
    const message = (error as Error).message;
    expect(message).toContain('404');
    expect(message).toContain('Not Found');
    expect(message).not.toContain('SECRET');
    expect(message).not.toContain('vercel.com');
  });

  it('treats a redirect as a failure instead of following it', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
    await expect(triggerDeployHook(SECRET_URL, { fetch: fetchFn, warn: vi.fn() })).rejects.toThrow(/302/);
  });

  it.each([
    ['http', SECRET_URL.replace('https:', 'http:')],
    ['ftp', 'ftp://example.com/hook'],
    ['not a url', 'definitely-not-a-url-SECRETTOKEN'],
  ])('rejects a %s url before any request, without echoing it', async (_name, url) => {
    const fetchFn = vi.fn();
    const error = await triggerDeployHook(url, { fetch: fetchFn, warn: vi.fn() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployHookError);
    expect(fetchFn).not.toHaveBeenCalled();
    expect((error as Error).message).toContain('https');
    expect((error as Error).message).not.toContain('SECRET');
    expect((error as Error).message).not.toContain('example.com');
  });

  it('reports a timeout without echoing the URL', async () => {
    const fetchFn = vi.fn(async () => {
      throw new DOMException('The operation was aborted due to timeout of ' + SECRET_URL, 'TimeoutError');
    });
    const error = await triggerDeployHook(SECRET_URL, { fetch: fetchFn, warn: vi.fn() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployHookError);
    expect((error as Error).message).toMatch(/timed out/);
    expect((error as Error).message).not.toContain('SECRET');
  });

  it('reports a network error without echoing the URL or the underlying message', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.vercel.com ' + SECRET_URL) });
    });
    const error = await triggerDeployHook(SECRET_URL, { fetch: fetchFn, warn: vi.fn() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployHookError);
    expect((error as Error).message).toMatch(/network error/);
    expect((error as Error).message).not.toContain('SECRET');
    expect((error as Error).message).not.toContain('ENOTFOUND');
  });
});
