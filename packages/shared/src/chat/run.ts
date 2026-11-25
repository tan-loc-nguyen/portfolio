// Runtime-neutral (Node and Deno): no `node:` imports.
import type { CorpusDoc } from '../corpus/schema.ts';
import { LIMITS } from '../limits.ts';
import { log } from '../log.ts';
import { costUsd } from '../pricing.ts';
import type { ChatConfig } from './config.ts';
import { mayBeMaxPrice } from './providers/markerAdapter.ts';
import type { ChatProvider, ProviderPart } from './providers/types.ts';
import { translateStream } from './stream.ts';
import type { StreamResult } from './stream.ts';
import type { ChatEvent, StoredTurn } from './types.ts';

export type RunChatTurnArgs = {
  provider: ChatProvider;
  docs: CorpusDoc[];
  history: StoredTurn[];
  question: string;
  cfg: ChatConfig;
  /** UTC date `YYYY-MM-DD`; becomes prompt text. */
  today: string;
  /** Aborting ends the model call; the turn comes back incomplete. */
  signal?: AbortSignal;
};

/** `StreamResult` plus price (the provider's own, else the config prices); real only when usage is final and no fallback was seen. */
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
 * Ends incomplete (never throws) on timeout, abort or provider failure; logs only identifiers (a message could echo the prompt).
 * An unbuildable request (`today`) throws before any call.
 */
export async function* runChatTurn(args: RunChatTurnArgs): AsyncGenerator<ChatEvent, TurnResult> {
  const { provider, docs, history, question, cfg, today, signal } = args;
  const controller = new AbortController();
  // lazy by contract: nothing is called until the first read
  const parts = provider.stream({ docs, history, question, today, config: cfg }, controller.signal);
  let finished = false;
  let sawEvent = false;
  let sawText = false;
  let rejectedBeforeStream = false;
  let reason: 'caller' | 'idle' | 'total' | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const end = (why: 'caller' | 'idle' | 'total'): void => {
    if (reason !== null) return;
    reason = why;
    if (why !== 'caller') log('chat.model_error', { step: 'timeout', kind: why });
    controller.abort();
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
  async function* guarded(): AsyncGenerator<ProviderPart> {
    let it: AsyncIterator<ProviderPart> | undefined;
    try {
      it = parts[Symbol.asyncIterator]();
      for (;;) {
        if (reason !== null) throw new Error(ABORTED);
        idleTimer = setTimeout(() => end('idle'), cfg.provider === 'anthropic' || sawText ? LIMITS.modelIdleTimeoutMs : LIMITS.markerFirstTextIdleTimeoutMs);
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
        if (step.value.type === 'text') sawText = true;
        yield step.value;
      }
    } catch (err) {
      if (!sawEvent && reason === null && isRefusalStatus((err as { status?: unknown } | null)?.status)) rejectedBeforeStream = true;
      if (reason === null) {
        const hint = mayBeMaxPrice(cfg.provider, (err as { status?: unknown } | null)?.status) ? '.check_openrouter_max_price' : '';
        log('chat.model_error', { step: 'stream', kind: `${errorKind(err)}${hint}` });
      }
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
    const source = reason === 'caller' ? (async function* (): AsyncGenerator<ProviderPart> {})() : guarded();
    const result = yield* translateStream(source, docs);
    return { ...result, costUsd: result.usage === null ? null : (result.reportedCostUsd ?? costUsd(cfg.prices, result.usage)), rejectedBeforeStream };
  } finally {
    clearTimeout(totalTimer);
    disarmIdle();
    signal?.removeEventListener('abort', onCaller);
    if (!finished) controller.abort();
  }
}
