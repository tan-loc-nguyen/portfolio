import type { ProxyOptions } from 'vite';

/**
 * DEV-ONLY same-origin proxy for local real-AI runs. The chat Edge Function rejects requests without `cf-connecting-ip`
 * (production's gateway adds it; a browser cannot send it). With `CHAT_DEV_PROXY_TARGET` set (a plain process variable,
 * never `VITE_`-prefixed, so it cannot reach the bundle), `vite dev` forwards `/__chat-dev` to the local function and adds
 * the header. This module is only imported by vite.config.ts; nothing under app/ references it.
 */
export const CHAT_DEV_PATH = '/__chat-dev';
const FUNCTION_PATH = '/functions/v1/chat';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Returns the target origin (no trailing slash); throws a clear error for anything that is not a loopback http origin. */
export function parseChatDevTarget(raw: string): string {
  const fail = (): never => {
    throw new Error(
      `CHAT_DEV_PROXY_TARGET must be a loopback http origin (http://127.0.0.1[:port], http://localhost[:port] or http://[::1][:port]), without path, query or credentials.`,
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
 * The Vite `server.proxy` entry, or undefined when the variable is unset or empty. The regex key matches `/__chat-dev`
 * with an optional query string only. Vite's dev server does no compression and http-proxy does not buffer, so SSE
 * streams through; `accept-encoding: identity` keeps the upstream from compressing either.
 */
export function chatDevProxy(target: string | undefined): Record<string, ProxyOptions> | undefined {
  if (!target) return undefined;
  const origin = parseChatDevTarget(target);
  return {
    [`^${CHAT_DEV_PATH}(?:\\?.*)?$`]: {
      target: origin,
      changeOrigin: true, // sets Host to the target's; the browser's Origin header is forwarded untouched
      rewrite: (path) => {
        const q = path.indexOf('?');
        return FUNCTION_PATH + (q === -1 ? '' : path.slice(q));
      },
      headers: { 'cf-connecting-ip': '127.0.0.1', 'accept-encoding': 'identity' },
    },
  };
}
