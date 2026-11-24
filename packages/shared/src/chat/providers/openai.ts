// OpenAI on the Responses API, citing with markers. Runtime-neutral: the caller builds the model.
import type { ChatProvider } from './types.ts';
import { isRecord, markerProvider, usageFromTotals } from './markerAdapter.ts';
import type { Wire } from './markerAdapter.ts';
import type { ModelFactory } from './modelCall.ts';

function openaiWire(): Wire {
  let over = false;
  return {
    // usage comes only on the terminal event; a `response.failed` one is not trusted
    read(event) {
      if (!isRecord(event) || (event.type !== 'response.completed' && event.type !== 'response.incomplete')) return [];
      over = true;
      const raw = isRecord(event.response) ? event.response.usage : undefined;
      if (!isRecord(raw)) return [];
      const details = isRecord(raw.input_tokens_details) ? raw.input_tokens_details : {};
      const usage = usageFromTotals(raw.input_tokens, raw.output_tokens, details.cached_tokens, details.cache_write_tokens);
      return usage === null ? [] : [{ type: 'usage', usage, final: true }];
    },
    // a refusal or a length cut is not a completed answer
    end: (reason) => (over ? { finished: reason === 'stop' || reason === 'tool-calls' } : null),
  };
}

/** `createModel` must give a Responses API model with no retries (`doStream` has none). */
export const openaiProvider = (createModel: ModelFactory, baseFetch: typeof globalThis.fetch = (url, init) => fetch(url, init)): ChatProvider =>
  markerProvider('openai', openaiWire, createModel, baseFetch);
