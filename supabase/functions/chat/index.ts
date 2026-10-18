// Edge Function entrypoint (D12). All logic lives in app.ts / deps.ts / handler.ts; this file only touches Deno globals.
import { createApp, handleServeError, handleUnhandledRejection, logShutdown, resolveWaitUntil } from './app.ts';

// Log why a worker is going away (wall clock, CPU, memory, ...) so an interrupted turn is explainable from the logs.
addEventListener('beforeunload', logShutdown);
// A stray rejected promise must not take the worker down mid-stream (docs: Background Tasks > Handling errors).
addEventListener('unhandledrejection', handleUnhandledRejection);

Deno.serve(
  { onError: handleServeError },
  createApp({
    getEnv: (name) => Deno.env.get(name),
    waitUntil: resolveWaitUntil(globalThis),
  }),
);
