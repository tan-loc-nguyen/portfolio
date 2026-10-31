import type { ProxyOptions } from 'vite';

// Dev-only proxy of /functions/v1/ to the local API (adds cf-connecting-ip); imported by vite.config.ts only.
export const FUNCTIONS_DEV_PREFIX = '/functions/v1/';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The loopback http origin, or throws. */
export function parseLocalApiUrl(raw: string): string {
  const fail = (): never => {
    throw new Error(
      `LOCAL_API_URL must be a loopback http origin (http://127.0.0.1[:port], http://localhost[:port] or http://[::1][:port]), without path, query or credentials.`,
    );
  };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail();
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) return fail();
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return fail();
  // new URL normalises: require the exact origin
  if (raw !== url.origin && raw !== `${url.origin}/`) return fail();
  return url.origin;
}

/** `server.proxy` entry, or undefined when unset; path and query pass through unchanged. */
export function functionsDevProxy(localApiUrl: string | undefined): Record<string, ProxyOptions> | undefined {
  if (!localApiUrl) return undefined;
  const origin = parseLocalApiUrl(localApiUrl);
  return {
    [FUNCTIONS_DEV_PREFIX]: {
      target: origin,
      changeOrigin: true,
      headers: { 'cf-connecting-ip': '127.0.0.1', 'accept-encoding': 'identity' },
    },
  };
}

const LOOPBACK_BIND = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** The proxy must not be reachable from the network (`--host`). */
export function assertLoopbackHost(host: string | boolean | undefined): void {
  if (host === undefined || host === false || (typeof host === 'string' && LOOPBACK_BIND.has(host))) return;
  throw new Error(
    `LOCAL_API_URL is set but the dev server listens on a non-loopback host (--host / server.host): the functions proxy would be reachable from the network. Remove --host (or use 127.0.0.1), or unset LOCAL_API_URL.`,
  );
}
