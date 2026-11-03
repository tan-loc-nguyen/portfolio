// Runtime-neutral: runs on Node and on Deno, so no `node:` imports, and the SDK is a type-only import.
import type Anthropic from '@anthropic-ai/sdk';
import type { CorpusDoc } from '../corpus/schema.ts';
import { LIMITS } from '../limits.ts';
import { log } from '../log.ts';
import { costUsd } from '../pricing.ts';
import type { ChatConfig } from './config.ts';
import { buildMessagesRequest } from './prompt.ts';
import { translateStream } from './stream.ts';
import type { StreamResult } from './stream.ts';
import type { ChatEvent, StoredTurn } from './types.ts';

type RawEvent = Anthropic.Beta.Messages.BetaRawMessageStreamEvent;
type ModelStream = AsyncIterable<RawEvent> & { abort?: () => void };

export type RunChatTurnArgs = {
  // `beta`, not `messages`: the request carries the beta-only `fallbacks` / `betas` parameters (Task 4.1).
  client: Pick<Anthropic, 'beta'>;
  docs: CorpusDoc[];
  history: StoredTurn[];
  question: string;
  cfg: ChatConfig;
  /** The site's UTC date, `YYYY-MM-DD`; becomes prompt text (see `buildMessagesRequest`). */
  today: string;
  /** The client's disconnect signal: aborting it ends the model call and the turn comes back incomplete. */
  signal?: AbortSignal;
};

/**
 * `StreamResult` plus the price of the usage. Task 6.2 settles the spend at the reservation (max(actual, reserved))
 * when `usage === null || !usageFinal || fallbackSeen`; `costUsd` is only the real cost when none of those hold.
 */
export type TurnResult = StreamResult & {
  /** `costUsd(cfg.model, usage)`, or null when no usage was seen. */
  costUsd: number | null;
  /**
   * True only when the API REFUSED the request before it produced any stream event and the error's integer HTTP `status`
   * says nothing was billed: 4xx except 408 and 409 (so 400, 401, 403, 404, 413, 422, 429 ...), 503 and 529. Then the
   * model call provably cost nothing and the caller may release its spend reservation instead of settling it.
   * False for everything else, because those might have been billed: 408, 409, 500, 502, 504, any error without an HTTP
   * status (dropped connection, timeout, an SSE `error` event), any failure after the first event, a caller abort and our
   * own timeouts. When in doubt it is false.
   */
  rejectedBeforeStream: boolean;
};

/** Statuses that mean "refused, not billed" (see `TurnResult.rejectedBeforeStream`). */
function isRefusalStatus(status: unknown): boolean {
  if (typeof status !== 'number' || !Number.isInteger(status)) return false;
  if (status === 503 || status === 529) return true;
  return status >= 400 && status <= 499 && status !== 408 && status !== 409;
}

const ABORTED = 'chat turn aborted';

/** A log `kind`: the HTTP status for an API error, else the error's class name when it is a plain identifier. Only a label: every status 100-599 qualifies, unlike `isRefusalStatus` (was it billed?). */
function errorKind(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const { status, name } = err as { status?: unknown; name?: unknown };
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) return `http_${status}`;
    if (typeof name === 'string' && /^[\w.:-]{1,64}$/.test(name)) return name;
  }
  return 'unknown';
}

/**
 * One chat turn against the model (D12, D18, D32). The request is exactly `buildMessagesRequest(...)`; the raw stream goes
 * through `translateStream`, and the generator returns that result plus `costUsd`. It never emits `done` or notices
 * (the caller does) and never touches the database.
 *
 * The turn ends as incomplete (`complete: false`, partial text and usage kept) when: no stream event of any kind
 * (thinking and ping included) arrives for `LIMITS.modelIdleTimeoutMs`; the turn exceeds `LIMITS.modelTotalTimeoutMs`;
 * the caller's `signal` aborts; or the SDK fails (HTTP error, overload, dropped connection). It never throws to its
 * consumer for those. SDK failures and timeouts are logged as `chat.model_error` with an identifier-only `step`/`kind`
 * (never the message, which could echo the prompt); a caller abort is not logged here (the handler logs it).
 *
 * This function owns the AbortController handed to the SDK and its own timers, and races every read against that abort:
 * a stalled `next()` is ended even if the SDK ignored the abort. Timers are cleared and the SDK stream aborted on every
 * exit path, including a consumer that stops iterating. A request that cannot be built (`today` not a real date) is a
 * programming error and throws before any model call.
 *
 * `rejectedBeforeStream` on the result tells the caller when the API refused the request before streaming anything and
 * the HTTP status proves nothing was billed (see `TurnResult`); every other failure leaves it false (cost unknown).
 */
export async function* runChatTurn(args: RunChatTurnArgs): AsyncGenerator<ChatEvent, TurnResult> {
  const { client, docs, history, question, cfg, today, signal } = args;
  const request = buildMessagesRequest(docs, history, question, cfg, today);
  const controller = new AbortController();
  let stream: ModelStream | undefined;
  let finished = false;
  let sawEvent = false;
  let rejectedBeforeStream = false;
  let reason: 'caller' | 'idle' | 'total' | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const end = (why: 'caller' | 'idle' | 'total'): void => {
    if (reason !== null) return;
    reason = why;
    if (why !== 'caller') log('chat.model_error', { step: 'timeout', kind: why });
    controller.abort();
    try {
      stream?.abort?.();
    } catch {
      // aborting is best effort
    }
  };
  const onCaller = (): void => end('caller');
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(ABORTED), { once: true });
  });
  const totalTimer = setTimeout(() => end('total'), LIMITS.modelTotalTimeoutMs);
  const disarmIdle = (): void => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  // The model's events, with the idle clock running only while a read is pending (time spent waiting for the consumer
  // is not the model's idle time) and every read raced against our abort. Ends by throwing, so translateStream marks the
  // answer incomplete.
  async function* guarded(): AsyncGenerator<RawEvent> {
    let it: AsyncIterator<RawEvent> | undefined;
    try {
      stream = client.beta.messages.stream(request, { signal: controller.signal });
      it = stream[Symbol.asyncIterator]();
      for (;;) {
        if (reason !== null) throw new Error(ABORTED);
        idleTimer = setTimeout(() => end('idle'), LIMITS.modelIdleTimeoutMs);
        const read = it.next();
        read.catch(() => undefined); // a read that loses the race may reject later: nobody is left to hear it
        const step = await Promise.race([read, aborted]);
        disarmIdle();
        if (step === ABORTED) throw new Error(ABORTED);
        if (step.done === true) {
          finished = true;
          return;
        }
        sawEvent = true;
        yield step.value;
      }
    } catch (err) {
      if (!sawEvent && reason === null && isRefusalStatus((err as { status?: unknown } | null)?.status)) rejectedBeforeStream = true;
      if (reason === null) log('chat.model_error', { step: 'stream', kind: errorKind(err) });
      throw err;
    } finally {
      disarmIdle();
      if (!finished) {
        try {
          void it?.return?.()?.catch(() => undefined);
        } catch {
          // best effort
        }
      }
    }
  }

  try {
    if (signal?.aborted === true) {
      reason = 'caller';
    } else {
      signal?.addEventListener('abort', onCaller, { once: true });
    }
    // With an already-aborted signal the model is never called: an empty source ends the turn as incomplete.
    const source = reason === 'caller' ? (async function* (): AsyncGenerator<RawEvent> {})() : guarded();
    const result = yield* translateStream(source, docs);
    return { ...result, costUsd: result.usage === null ? null : costUsd(cfg.model, result.usage), rejectedBeforeStream };
  } finally {
    clearTimeout(totalTimer);
    disarmIdle();
    signal?.removeEventListener('abort', onCaller);
    if (!finished) {
      controller.abort();
      try {
        stream?.abort?.();
      } catch {
        // best effort
      }
    }
  }
}
