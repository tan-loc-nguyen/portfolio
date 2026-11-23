// What the OpenAI and OpenRouter adapters share (spec 7.7): the call, the markers, the hand-off and the errors.
// Runtime-neutral: the AI SDK is a type-only import, and `doStream` is called directly (it neither retries nor logs).
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Message, LanguageModelV4StreamPart, SharedV4ProviderOptions } from '@ai-sdk/provider';
import type { Usage } from '../../pricing.ts';
import { ownerName } from '../../owner.ts';
import { buildMarkerPrompt, handoffTool, orderDocs } from '../prompt.ts';
import type { CorpusDoc } from '../../corpus/schema.ts';
import { HANDOFF_TOOL_NAME, handoffReason } from './handoff.ts';
import { createMarkerParser } from './markers.ts';
import type { ChatProvider, ProviderPart, TurnInput } from './types.ts';

export type MarkerProviderName = 'openai' | 'openrouter';
type FetchFn = typeof globalThis.fetch;
/** The provider's model, built around the given fetch: only there does the adapter see the real HTTP status. */
export type ModelFactory = (modelId: string, fetch: FetchFn) => Pick<LanguageModelV4, 'doStream'>;

/** How one provider reports the end and the usage on the wire; one per stream. */
export type Wire = {
  /** The usage in one raw event, if any. */
  read(event: unknown): ProviderPart[];
  /** Null unless the provider confirmed the stream is over; `reason` is the SDK's unified finish reason. */
  end(reason: string | undefined): { finished: boolean } | null;
};

// the Responses API stores what it is sent unless told not to
export const PROVIDER_OPTIONS: Record<MarkerProviderName, SharedV4ProviderOptions> = { openai: { openai: { store: false } }, openrouter: {} };

/** Body fields the OpenAI client cannot send, added on the way out; the fingerprint hashes them too. */
export const WIRE_BODY: Record<MarkerProviderName, Record<string, unknown>> = {
  openai: {},
  // only upstreams that do not collect user data may see a visitor's question
  openrouter: { provider: { data_collection: 'deny' } },
};

/** `init` with `fields` in its JSON body; a body that cannot take them throws, so nothing is sent without them. */
export function withBody(init: RequestInit | undefined, fields: Record<string, unknown>): RequestInit | undefined {
  if (Object.keys(fields).length === 0) return init;
  if (typeof init?.body !== 'string') throw new Error('request body is not JSON text');
  return { ...init, body: JSON.stringify({ ...(JSON.parse(init.body) as Record<string, unknown>), ...fields }) };
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** App usage from totals whose input includes the cached tokens; null when it cannot be trusted (then: unknown cost). */
export function usageFromTotals(input: unknown, output: unknown, cacheRead: unknown, cacheWrite: unknown): Usage | null {
  const total = count(input);
  const out = count(output);
  const read = cacheRead == null ? 0 : count(cacheRead);
  const write = cacheWrite == null ? 0 : count(cacheWrite);
  // a request always has input, and its cached tokens are part of it
  if (total === undefined || total === 0 || out === undefined || read === undefined || write === undefined || read + write > total) return null;
  return {
    input_tokens: total - read - write,
    output_tokens: out,
    ...(cacheRead != null && { cache_read_input_tokens: read }),
    ...(cacheWrite != null && { cache_creation_input_tokens: write }),
  };
}

/** The call as sent. The fingerprint hashes it too, so editing the marker instructions makes a past eval stale. */
export function markerCallOptions(provider: MarkerProviderName, { docs, history, question, today, config }: TurnInput): LanguageModelV4CallOptions {
  const { system, messages } = buildMarkerPrompt(docs, history, question, today);
  const tool = handoffTool(ownerName(docs));
  return {
    prompt: [
      { role: 'system', content: system },
      ...messages.map((m): LanguageModelV4Message => ({ role: m.role, content: m.texts.map((text) => ({ type: 'text' as const, text })) })),
    ],
    tools: [{ type: 'function', name: tool.name, description: tool.description!, inputSchema: tool.input_schema as Record<string, unknown> }],
    maxOutputTokens: config.maxTokens,
    providerOptions: PROVIDER_OPTIONS[provider],
  };
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const HARD_BREAK = /[\n。！？]/;
const SENTENCE_MARK = /[.!?]/;
// first in a new message item, these still belong to the sentence before (inside one item '.NET' may start a sentence)
const TRAILING = /[.!?,;:)]/;
const CLOSER = /["'”’)\]}*_]/;

/**
 * Model text to parts. A text span is one sentence plus the markers that follow it, so a marker never marks an earlier
 * sentence as cited. A citation waits for text in its span: one with nothing to support is dropped.
 */
function markedText(docs: CorpusDoc[]) {
  const ordered = orderDocs(docs);
  const indexOf = new Map(ordered.map((doc, index) => [doc.slug, index]));
  const parser = createMarkerParser([...indexOf.keys()]);
  let out: ProviderPart[] = [];
  let text = '';
  let open = false;
  let hasWords = false;
  let waiting: number[] = [];
  // 'ended': after a sentence mark; 'over': the next visible character starts a new sentence; 'item': so does a new item's
  let sentence: 'in' | 'ended' | 'over' | 'item' = 'in';

  const flush = (): void => {
    if (text !== '') out.push({ type: 'text', text });
    text = '';
    if (!hasWords) return;
    for (const docIndex of waiting) {
      const doc = ordered[docIndex]!;
      out.push({ type: 'citation', docIndex, citedText: doc.title.trim() || doc.slug });
    }
    waiting = [];
  };
  const close = (): void => {
    flush();
    if (open) out.push({ type: 'text_end' });
    open = false;
    hasWords = false;
    sentence = 'in';
  };
  const write = (c: string): void => {
    if (hasWords && /\S/.test(c) && (sentence === 'over' || (sentence === 'item' && !TRAILING.test(c)))) close();
    if (!open) out.push({ type: 'text_start' });
    open = true;
    text += c;
    hasWords ||= LETTER_OR_DIGIT.test(c);
    if (HARD_BREAK.test(c)) sentence = 'over';
    else if (SENTENCE_MARK.test(c)) sentence = 'ended';
    else if (sentence === 'ended') sentence = /\s/.test(c) ? 'over' : CLOSER.test(c) ? 'ended' : 'in';
    else if (!/\s/.test(c)) sentence = 'in';
  };
  const take = (): ProviderPart[] => {
    const parts = out;
    out = [];
    return parts;
  };

  return {
    /** A new message item: its first words start a new span. The parser goes on, so a marker split across items stays one. */
    itemEnd(): void {
      if (sentence !== 'over') sentence = 'item';
    },
    push(delta: string): ProviderPart[] {
      // one character at a time keeps each marker at its place in the text
      for (const c of delta) {
        const read = parser.push(c);
        for (const t of read.text) write(t);
        for (const slug of read.cited) {
          waiting.push(indexOf.get(slug)!);
          flush();
        }
      }
      flush();
      return take();
    },
    end(): ProviderPart[] {
      for (const c of parser.end().text) write(c);
      close();
      waiting = [];
      return take();
    },
  };
}

/** A failed call, rebuilt: the SDK's errors hold the request (corpus, history, question), so nothing of theirs is kept. */
class ModelCallError extends Error {
  /** Set only when the HTTP request itself was refused: the SDK invents statuses for errors inside a 200 stream. */
  readonly status: number | undefined;
  constructor(cause: unknown, httpStatus: number | undefined) {
    super('model call failed');
    const name = isRecord(cause) || cause instanceof Error ? (cause as { name?: unknown }).name : undefined;
    this.name = typeof name === 'string' && /^[\w.:-]{1,64}$/.test(name) ? name : 'ModelCallError';
    this.status = httpStatus;
  }
}

export function markerProvider(name: MarkerProviderName, newWire: () => Wire, createModel: ModelFactory, baseFetch: FetchFn): ChatProvider {
  return {
    requestText: (input) => JSON.stringify({ ...markerCallOptions(name, input), body: WIRE_BODY[name] }),
    stream(input, signal) {
      const options = markerCallOptions(name, input);
      return (async function* () {
        let requests = 0;
        let refusedStatus: number | undefined;
        const watched: FetchFn = async (url, init) => {
          // one possibly-billed attempt per turn
          if (++requests > 1) throw new Error('second request');
          const response = await baseFetch(url, withBody(init, WIRE_BODY[name]));
          if (!response.ok) refusedStatus = response.status;
          return response;
        };
        let reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart> | undefined;
        const cancel = (): void => {
          void reader?.cancel().catch(() => undefined);
        };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          const wire = newWire();
          const marked = markedText(input.docs);
          let reason: string | undefined;
          let started = false;
          reader = (await createModel(input.config.model, watched).doStream({ ...options, abortSignal: signal, includeRawChunks: true })).stream.getReader();
          for (;;) {
            const { done, value: part } = await reader.read();
            if (done) break;
            if (part.type === 'raw') {
              // one per wire event, whatever it is
              started = true;
              const parts = wire.read(part.rawValue);
              if (parts.length > 0) yield* parts;
              else yield { type: 'activity' };
            } else if (part.type === 'text-delta') {
              yield* marked.push(part.delta);
            } else if (part.type === 'text-end') {
              marked.itemEnd();
            } else if (part.type === 'tool-call') {
              const handoff = part.toolName === HANDOFF_TOOL_NAME ? handoffReason(part.input) : null;
              if (handoff !== null) yield { type: 'handoff', reason: handoff };
            } else if (part.type === 'error') {
              yield { type: 'error' };
            } else if (part.type === 'finish' && started) {
              reason = part.finishReason.unified;
            }
          }
          yield* marked.end();
          const ended = wire.end(reason);
          if (ended !== null) yield { type: 'end', finished: ended.finished };
        } catch (error) {
          throw new ModelCallError(error, refusedStatus);
        } finally {
          signal.removeEventListener('abort', cancel);
          cancel();
        }
      })();
    },
  };
}
