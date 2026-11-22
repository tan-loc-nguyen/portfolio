// Runtime-neutral (Node and Deno): no `node:` imports, SDK is a type-only import.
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
  // `beta`: the request carries beta-only `fallbacks`/`betas`
  client: Pick<Anthropic, 'beta'>;
  docs: CorpusDoc[];
  history: StoredTurn[];
  question: string;
  cfg: ChatConfig;
  /** UTC date `YYYY-MM-DD`; becomes prompt text. */
  today: string;
  /** Aborting ends the model call; the turn comes back incomplete. */
  signal?: AbortSignal;
};

/** `StreamResult` plus price; `costUsd` is real only when usage is final and no fallback was seen. */
export type TurnResult = StreamResult & {
  /** null when no usage was seen. */
  costUsd: number | null;
  /** True only when the API refused before any stream event and the status proves nothing was billed: release is safe. */
  rejectedBeforeStream: boolean;
};

/** "Refused, not billed" statuses (see `rejectedBeforeStream`). */
function isRefusalStatus(status: unknown): boolean {
  if (typeof status !== 'number' || !Number.isInteger(status)) return false;
  if (status === 503 || status === 529) return true;
  return status >= 400 && status <= 499 && status !== 408 && status !== 409;
}

const ABORTED = 'chat turn aborted';

/** Log `kind`: HTTP status, else a plain-identifier class name; a label only, unlike `isRefusalStatus`. */
function errorKind(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const { status, name } = err as { status?: unknown; name?: unknown };
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) return `http_${status}`;
    if (typeof name === 'string' && /^[\w.:-]{1,64}$/.test(name)) return name;
  }
  return 'unknown';
}

/**
 * One chat turn (D12, D18, D32): yields `translateStream` events plus `costUsd`; never emits `done` or touches the database.
 * Ends incomplete (never throws) on timeout, abort or SDK failure; logs only identifiers (a message could echo the prompt).
 * An unbuildable request (`today`) throws before any call.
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
      // best effort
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

  // idle clock runs only while a read is pending; reads race our abort; ends by throwing so the answer is incomplete
  async function* guarded(): AsyncGenerator<RawEvent> {
    let it: AsyncIterator<RawEvent> | undefined;
    try {
      stream = client.beta.messages.stream(request, { signal: controller.signal });
      it = stream[Symbol.asyncIterator]();
      for (;;) {
        if (reason !== null) throw new Error(ABORTED);
        idleTimer = setTimeout(() => end('idle'), LIMITS.modelIdleTimeoutMs);
        const read = it.next();
        read.catch(() => undefined); // a losing read may reject later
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
    // already-aborted signal: never call the model, empty source ends the turn incomplete
    const source = reason === 'caller' ? (async function* (): AsyncGenerator<RawEvent> {})() : guarded();
    const result = yield* translateStream(source, docs);
    return { ...result, costUsd: result.usage === null ? null : costUsd(cfg.prices, result.usage), rejectedBeforeStream };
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
