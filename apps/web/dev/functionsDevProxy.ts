import type { ProxyOptions } from 'vite';

// Dev-only proxy of /functions/v1/ to a loopback SUPABASE_URL (adds cf-connecting-ip); imported by vite.config.ts only.
export const FUNCTIONS_DEV_PREFIX = '/functions/v1/';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The origin of a loopback http URL (no path, query or credentials), else undefined. */
export function loopbackOrigin(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) return undefined;
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return undefined;
  // new URL normalises: require the exact origin
  if (raw !== url.origin && raw !== `${url.origin}/`) return undefined;
  return url.origin;
}

/** `server.proxy` entry for a loopback SUPABASE_URL, else undefined (unset or remote); path and query pass through unchanged. */
export function functionsDevProxy(supabaseUrl: string | undefined): Record<string, ProxyOptions> | undefined {
  const origin = supabaseUrl ? loopbackOrigin(supabaseUrl) : undefined;
  if (origin === undefined) return undefined;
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
    `SUPABASE_URL is a loopback URL but the dev server listens on a non-loopback host (--host / server.host): the functions proxy would be reachable from the network. Remove --host (or use 127.0.0.1).`,
  );
}
