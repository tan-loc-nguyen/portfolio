import type { ProxyOptions } from 'vite';

/**
 * DEV-ONLY same-origin proxy for local real-AI runs. The Edge Functions reject requests without `cf-connecting-ip`
 * (production's gateway adds it; a browser cannot send it). With `LOCAL_API_URL` set (a plain variable, never
 * `VITE_`-prefixed, so it cannot reach the bundle), `vite dev` forwards the whole `/functions/v1/` prefix (every function,
 * not just chat) to the local Supabase API and overwrites that header. vite.config.ts also points the client's functions
 * base at the same-origin prefix, so the owner sets ONE local variable. This module is only imported by vite.config.ts;
 * nothing under app/ references it, and it is never active in `build` or `preview`.
 */
export const FUNCTIONS_DEV_PREFIX = '/functions/v1/';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Returns the target origin (no trailing slash); throws a clear error for anything that is not a loopback http origin. */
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
  // `new URL` normalises (drops a default port, lower-cases the host, trims a path-less hash): require the input to be the origin itself.
  if (raw !== url.origin && raw !== `${url.origin}/`) return fail();
  return url.origin;
}

/**
 * The Vite `server.proxy` entry, or undefined when the variable is unset or empty. The key is a plain prefix, so the path
 * (including the query string) is forwarded unchanged to `<origin>/functions/v1/...`. Vite's dev server does no compression
 * and http-proxy does not buffer, so SSE streams through; `accept-encoding: identity` keeps the upstream from compressing either.
 */
export function functionsDevProxy(localApiUrl: string | undefined): Record<string, ProxyOptions> | undefined {
  if (!localApiUrl) return undefined;
  const origin = parseLocalApiUrl(localApiUrl);
  return {
    [FUNCTIONS_DEV_PREFIX]: {
      target: origin,
      changeOrigin: true, // sets Host to the target's; the browser's Origin header is forwarded untouched
      headers: { 'cf-connecting-ip': '127.0.0.1', 'accept-encoding': 'identity' },
    },
  };
}
