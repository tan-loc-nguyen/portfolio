// Edge Function entrypoint (D12). All logic lives in app.ts / deps.ts / handler.ts; this file only touches Deno globals.
import { log } from '@portfolio/shared/chat';
import { createApp, logShutdown, resolveWaitUntil } from './app.ts';

// Log why a worker is going away (wall clock, CPU, memory, ...) so an interrupted turn is explainable from the logs.
addEventListener('beforeunload', logShutdown);
// A stray rejected promise must not take the worker down mid-stream (docs: Background Tasks > Handling errors).
addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  log('chat.model_error', { step: 'unhandled_rejection', kind: 'unknown' });
});

Deno.serve(
  createApp({
    getEnv: (name) => Deno.env.get(name),
    waitUntil: resolveWaitUntil(globalThis),
  }),
);
