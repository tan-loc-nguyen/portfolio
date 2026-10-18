// The wiring behind index.ts, with no Deno globals so Vitest covers it: environment -> deps -> handler, built lazily and once
// per isolate. A missing or invalid variable therefore never crashes the worker at load time (the platform reports that as
// WORKER_ERROR and retries in a loop); the first request gets a generic 503 and the log names the variable.
import { log } from '@portfolio/shared/chat';
import { buildDeps } from './deps.ts';
import { EnvError, readChatEnv } from './env.ts';
import type { GetEnv } from './env.ts';
import { createHandler } from './handler.ts';
import type { Deps } from './handler.ts';
import { errorKind } from './util.ts';

type Handler = (req: Request) => Promise<Response>;

export type AppOptions = {
  getEnv: GetEnv;
  waitUntil?: Deps['waitUntil'];
  /** Test seam: replaces the real deps/handler construction. */
  build?: (getEnv: GetEnv, waitUntil?: Deps['waitUntil']) => Handler;
};

function buildHandler(getEnv: GetEnv, waitUntil?: Deps['waitUntil']): Handler {
  return createHandler(buildDeps(readChatEnv(getEnv), waitUntil));
}

/**
 * The `Deno.serve` handler. The real handler is built on the first request that finds a valid environment and then reused;
 * a failure is NOT cached (the environment cannot change inside an isolate, but a retry is cheap and keeps the code simple).
 * The 503 body is generic and carries no CORS headers: this is a deployment problem, not something a browser should read.
 */
export function createApp(options: AppOptions): Handler {
  const build = options.build ?? buildHandler;
  let handler: Handler | undefined;
  return async (req) => {
    if (!handler) {
      try {
        handler = build(options.getEnv, options.waitUntil);
      } catch (err) {
        log('chat.startup_error', { step: 'env', kind: err instanceof EnvError ? err.variable : errorKind(err) });
        return new Response(JSON.stringify({ error: 'server_misconfigured' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
    }
    return handler(req);
  };
}

/** `EdgeRuntime.waitUntil` when the runtime has it (the hosted and local Edge runtime do), else undefined. */
export function resolveWaitUntil(scope: unknown): Deps['waitUntil'] | undefined {
  const runtime = (scope as { EdgeRuntime?: { waitUntil?: unknown } } | null)?.EdgeRuntime;
  const waitUntil = runtime?.waitUntil;
  if (typeof waitUntil !== 'function') return undefined;
  return (promise) => {
    (waitUntil as (p: Promise<unknown>) => void).call(runtime, promise);
  };
}

/** The `beforeunload` reason (e.g. `WallClockTime`, `CPUTime`, `Memory`, `EarlyDrop`) when it is an identifier, else `unknown`. */
export function shutdownKind(event: unknown): string {
  const reason = (event as { detail?: { reason?: unknown } } | null)?.detail?.reason;
  return typeof reason === 'string' && /^[\w.:-]{1,64}$/.test(reason) ? reason : 'unknown';
}

/** Logs a worker shutdown through `log()` (docs: `beforeunload` fires when the function is about to be shut down). */
export function logShutdown(event: unknown): void {
  log('chat.shutdown', { kind: shutdownKind(event) });
}

/** `Deno.serve` `onError`: a generic 500 and one log line (error class name only: no message, no stack, never `console`). */
export function handleServeError(err: unknown): Response {
  log('chat.model_error', { step: 'serve', kind: errorKind(err) });
  return new Response(JSON.stringify({ error: 'internal_error' }), {
    status: 500,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/** `unhandledrejection`: keep the worker alive (a stray rejection must not cut a stream) and log the rejection's class name. */
export function handleUnhandledRejection(event: { preventDefault(): void; reason?: unknown }): void {
  event.preventDefault();
  log('chat.model_error', { step: 'unhandled_rejection', kind: errorKind(event.reason) });
}
