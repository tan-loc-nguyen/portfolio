// Helpers shared by the chat client tests: byte streams, SSE framing, a seeded PRNG and a fake fetch response.
import type { ChatEvent } from '@portfolio/shared';

export const enc = new TextEncoder();

export function bytes(chunk: string | Uint8Array): Uint8Array {
  return typeof chunk === 'string' ? enc.encode(chunk) : chunk;
}

/** A stream that emits the given chunks and then closes. */
export function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const chunk of chunks) c.enqueue(bytes(chunk));
      c.close();
    },
  });
}

/** A stream the test feeds by hand. `error` after `close` is ignored. */
export function controlledStream() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  let finished = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctl = c;
    },
    cancel() {
      finished = true;
    },
  });
  return {
    stream,
    push(chunk: string | Uint8Array) {
      if (!finished) ctl.enqueue(bytes(chunk));
    },
    close() {
      if (finished) return;
      finished = true;
      ctl.close();
    },
    error(err: unknown) {
      if (finished) return;
      finished = true;
      ctl.error(err);
    },
    get finished() {
      return finished;
    },
  };
}

export function frame(event: ChatEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export const PING = ': ping\n\n';

export async function collect<T>(gen: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of gen) out.push(item);
  return out;
}

/** Cuts `data` into pieces at the given sorted offsets. */
export function splitAt(data: Uint8Array, offsets: number[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  let from = 0;
  for (const at of [...offsets, data.length]) {
    out.push(data.subarray(from, at));
    from = at;
  }
  return out;
}

/** mulberry32: a tiny deterministic PRNG so "random" chunkings are reproducible. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random chunk sizes between 1 and `max` bytes. */
export function randomChunks(data: Uint8Array, rand: () => number, max: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < data.length; ) {
    const size = 1 + Math.floor(rand() * max);
    out.push(data.subarray(i, i + size));
    i += size;
  }
  return out;
}

/** A fake streaming response; aborting the request signal errors the body like a real fetch does. */
export function liveResponse(init: RequestInit | undefined, status = 200) {
  const ctl = controlledStream();
  init?.signal?.addEventListener('abort', () => ctl.error(new DOMException('The operation was aborted.', 'AbortError')));
  const response = new Response(ctl.stream, { status, headers: { 'content-type': 'text/event-stream' } });
  return { ctl, response };
}
