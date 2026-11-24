// The one way a chat model is called, whatever the provider: the real HTTP status, an error that holds nothing, abort, cleanup.
// Runtime-neutral: the AI SDK is a type-only import, and `doStream` is called directly (it neither retries nor logs).
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import type { ProviderPart } from './types.ts';

export type FetchFn = typeof globalThis.fetch;
/** The provider's model, built around the given fetch: only there is the real HTTP status seen. */
export type ModelFactory = (modelId: string, fetch: FetchFn) => Pick<LanguageModelV4, 'doStream'>;

/** A failed call, rebuilt: the SDK's errors hold the request (corpus, history, question), so nothing of theirs is kept. */
class ModelCallError extends Error {
  /** Set only when the HTTP request itself was refused: the SDK invents statuses for errors inside a 200 stream. */
  readonly status: number | undefined;
  constructor(cause: unknown, httpStatus: number | undefined) {
    super('model call failed');
    const name = typeof cause === 'object' && cause !== null ? (cause as { name?: unknown }).name : undefined;
    this.name = typeof name === 'string' && /^[\w.:-]{1,64}$/.test(name) ? name : 'ModelCallError';
    this.status = httpStatus;
  }
}

/** `send`, remembering the status of a real non-2xx reply: the only status the app may believe. */
export function watchedFetch(send: FetchFn): { fetch: FetchFn; refusedStatus: () => number | undefined } {
  let refused: number | undefined;
  return {
    fetch: async (url, init) => {
      const response = await send(url, init);
      if (!response.ok) refused = response.status;
      return response;
    },
    refusedStatus: () => refused,
  };
}

async function* readAll<T>(reader: ReadableStreamDefaultReader<T>): AsyncGenerator<T> {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

export type ModelCall = {
  modelId: string;
  createModel: ModelFactory;
  options: LanguageModelV4CallOptions;
  /** The transport of the one request. */
  send: FetchFn;
  signal: AbortSignal;
};

/**
 * One possibly-billed attempt through `doStream`, with raw chunks. `read` turns the SDK's stream into parts; whatever is
 * thrown, by the SDK or by `read`, leaves as a `ModelCallError`. Nothing is called before the first read.
 */
export async function* callModel(call: ModelCall, read: (stream: AsyncIterable<LanguageModelV4StreamPart>) => AsyncIterable<ProviderPart>): AsyncGenerator<ProviderPart> {
  let requests = 0;
  const watched = watchedFetch(async (url, init) => {
    if (++requests > 1) throw new Error('second request');
    return call.send(url, init);
  });
  let reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart> | undefined;
  const cancel = (): void => {
    void reader?.cancel().catch(() => undefined);
  };
  call.signal.addEventListener('abort', cancel, { once: true });
  try {
    const { stream } = await call.createModel(call.modelId, watched.fetch).doStream({ ...call.options, abortSignal: call.signal, includeRawChunks: true });
    reader = stream.getReader();
    yield* read(readAll(reader));
  } catch (error) {
    throw new ModelCallError(error, watched.refusedStatus());
  } finally {
    call.signal.removeEventListener('abort', cancel);
    cancel();
  }
}
