// Server-Sent Events writer (D12, D32). Runtime-neutral: web streams and TextEncoder only.
import { ChatEventSchema } from '@portfolio/shared/chat';
import type { ChatEvent } from '@portfolio/shared/chat';

export type SseWriter = {
  /** The response body. */
  stream: ReadableStream<Uint8Array>;
  /** Writes `data: <json>\n\n`. The event is validated against the shared schema first (a bad event throws). No-op after close. */
  send(event: ChatEvent): void;
  /** Writes a `: ping` comment every `ms` until close (D32: keeps proxies and the client's 15 s silence timer happy). */
  startHeartbeat(ms: number): void;
  /** Ends the stream and stops the heartbeat. Idempotent. */
  close(): void;
  isClosed(): boolean;
};

// Chunks the stream may queue before the consumer is considered stalled (heartbeats are skipped, events are not).
const QUEUE_CHUNKS = 64;

/** `onCancel` runs once when the READER cancels (the visitor disconnected); a normal `close()` does not run it. */
export function createSseWriter(opts: { onCancel?: () => void } = {}): SseWriter {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stopHeartbeat = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };

  const stream = new ReadableStream<Uint8Array>(
    {
      start(c) {
        controller = c;
      },
      cancel() {
        if (closed) return;
        closed = true;
        stopHeartbeat();
        opts.onCancel?.();
      },
    },
    new CountQueuingStrategy({ highWaterMark: QUEUE_CHUNKS }),
  );

  return {
    stream,
    send(event) {
      if (closed) return;
      const valid = ChatEventSchema.parse(event);
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(valid)}\n\n`));
    },
    startHeartbeat(ms) {
      if (closed || timer !== undefined) return;
      timer = setInterval(() => {
        // A consumer that stopped reading must not accumulate pings.
        if (closed || (controller.desiredSize ?? 0) <= 0) return;
        controller.enqueue(encoder.encode(': ping\n\n'));
      }, ms);
    },
    close() {
      if (closed) return;
      closed = true;
      stopHeartbeat();
      try {
        controller.close();
      } catch {
        // already closed or errored by the runtime
      }
    },
    isClosed: () => closed,
  };
}
