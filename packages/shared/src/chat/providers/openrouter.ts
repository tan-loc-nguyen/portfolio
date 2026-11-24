// OpenRouter's Chat Completions through the OpenAI client, citing with markers; its reported cost settles the turn (spec 7.7). Runtime-neutral.
import type { ChatProvider, ProviderPart } from './types.ts';
import { count, isRecord, markerProvider, usageFromTotals } from './markerAdapter.ts';
import type { Wire } from './markerAdapter.ts';
import type { ModelFactory } from './modelCall.ts';

/** What the turn cost in USD, or undefined when that is not certain: then the configured prices apply. Never too low. */
export function openrouterCostUsd(usage: Record<string, unknown>): number | undefined {
  const cost = count(usage.cost);
  if (cost === undefined) return undefined;
  // zero is also what an unfilled field looks like; a free model's configured prices give zero anyway
  if (usage.is_byok === false) return cost > 0 ? cost : undefined;
  if (usage.is_byok !== true) return undefined; // unknown whether `cost` is the whole charge
  // on the owner's own provider key `cost` is only OpenRouter's fee; the provider bills the upstream cost
  const upstream = count(isRecord(usage.cost_details) ? usage.cost_details.upstream_inference_cost : undefined);
  return upstream !== undefined && upstream > 0 ? cost + upstream : undefined;
}

function openrouterWire(): Wire {
  // read from the wire, where nothing is rewritten or dropped
  let finish: string | null = null;
  let failed = false;
  return {
    read(event) {
      if (!isRecord(event)) return [];
      const errored = event.error != null;
      if (errored) failed = true;
      const choice: unknown = Array.isArray(event.choices) ? event.choices[0] : undefined;
      if (isRecord(choice) && typeof choice.finish_reason === 'string') {
        finish = choice.finish_reason;
        if (finish === 'error') failed = true;
      }
      // said here: the client drops an `error` that comes beside `choices`, which is how a mid-stream one comes
      const parts: ProviderPart[] = errored ? [{ type: 'error' }] : [];
      const raw = event.usage;
      if (!isRecord(raw)) return parts;
      const details = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : {};
      const usage = usageFromTotals(raw.prompt_tokens, raw.completion_tokens, details.cached_tokens, details.cache_write_tokens);
      if (usage === null) return parts;
      // the whole bill comes with or after the finish reason
      const final = finish !== null && !failed;
      const cost = final ? openrouterCostUsd(raw) : undefined;
      return [...parts, { type: 'usage', usage, final, ...(cost !== undefined && { reportedCostUsd: cost }) }];
    },
    end: () => (finish === null || failed ? null : { finished: finish === 'stop' || finish === 'tool_calls' }),
  };
}

/** `createModel` must give an OpenAI-client Chat Completions model on OpenRouter's base URL, using the fetch it is given. */
export const openrouterProvider = (createModel: ModelFactory, baseFetch: typeof globalThis.fetch = (url, init) => fetch(url, init)): ChatProvider =>
  markerProvider('openrouter', openrouterWire, createModel, baseFetch);
