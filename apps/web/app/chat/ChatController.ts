// Framework-free chat client: owns the request, the 15 s timeout, the session id and the sessionStorage mirror.
// `useChat` is a thin useSyncExternalStore wrapper around this class. Everything with a side effect (fetch, storage,
// uuid) is injectable; timers are the global ones, so tests use fake timers.
import { ChatEventSchema, LIMITS, type ServerNotice } from '@portfolio/shared';
import { CARD_KINDS } from './cardLogic';
import { chatReducer, initialState, type ChatAction, type ChatState, type TurnCard, type UiMessage } from './chatReducer';
import { SseFrameTooLargeError, parseSse } from './sse';

/** A retry sends the question again and the server counts it again (one of the 12 slots, one of the hourly slots). UI copy: say so. */
export const RETRY_COUNTS_AS_MESSAGE = true;

export const STORAGE_KEYS = { session: 'portfolio.chat.session', messages: 'portfolio.chat.messages', cards: 'portfolio.chat.cards', closed: 'portfolio.chat.closed' } as const;

// The mirror is display only (D30): keep it small so it can never hit the quota on its own.
const MAX_STORED_MESSAGES = 40;
const MAX_STORED_CHARS = 200_000;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export type ChatSnapshot = Pick<
  ChatState,
  'messages' | 'status' | 'lastNotice' | 'handoff' | 'handoffReason' | 'nudge' | 'unavailableRetryable' | 'lastQuestion' | 'cards'
> & { sessionId: string };

export type ChatControllerOptions = {
  /** Public URL of the chat function, Missing = every send is `unavailable`. */
  endpoint?: string | undefined;
  fetch?: typeof fetch;
  /** `undefined` = `window.sessionStorage` when it is usable; `null` = none (memory only). */
  storage?: StorageLike | null;
  randomUUID?: () => string;
};

type Run = { ac: AbortController; timer: ReturnType<typeof setTimeout> | undefined };

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null; // access itself can throw (blocked site data)
  }
}

function defaultRandomUUID(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  // crypto.randomUUID needs a secure context; fall back to getRandomValues (v4 layout).
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function isStoredMessage(x: unknown): x is UiMessage {
  if (typeof x !== 'object' || x === null) return false;
  const m = x as Record<string, unknown>;
  return (
    typeof m.id === 'string' &&
    (m.role === 'user' || m.role === 'assistant') &&
    typeof m.text === 'string' &&
    typeof m.complete === 'boolean' &&
    Array.isArray(m.citations) &&
    m.citations.every((c) => {
      const p = ChatEventSchema.safeParse(c);
      return p.success && p.data.type === 'citation';
    })
  );
}

function loadMessages(storage: StorageLike | null): UiMessage[] {
  try {
    const raw = storage?.getItem(STORAGE_KEYS.messages);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isStoredMessage).slice(-MAX_STORED_MESSAGES) : [];
  } catch {
    return [];
  }
}

function isStoredCard(x: unknown): x is TurnCard {
  if (typeof x !== 'object' || x === null) return false;
  const c = x as Record<string, unknown>;
  return (
    typeof c.turnId === 'string' &&
    typeof c.userId === 'string' &&
    typeof c.question === 'string' &&
    (typeof c.afterId === 'string' || c.afterId === null) &&
    CARD_KINDS.includes(c.kind as TurnCard['kind'])
  );
}

/** Valid cards only, one per turn, each under a message that was restored (null = top of an empty conversation, only next to a stored messages key). */
function loadCards(storage: StorageLike | null, messages: UiMessage[]): TurnCard[] {
  try {
    const raw = storage?.getItem(STORAGE_KEYS.cards);
    if (!raw || !storage?.getItem(STORAGE_KEYS.messages)) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = new Set(messages.map((m) => m.id));
    const turns = new Set<string>();
    const cards: TurnCard[] = [];
    for (const x of parsed) {
      if (!isStoredCard(x) || turns.has(x.turnId) || (x.afterId !== null && !ids.has(x.afterId))) continue;
      turns.add(x.turnId);
      cards.push({ turnId: x.turnId, userId: x.userId, afterId: x.afterId, question: x.question, kind: x.kind });
    }
    return cards;
  } catch {
    return [];
  }
}

/** Only the session limit lasts (the session id is kept for the tab); a spend cap may lift, the next send finds out. */
function loadClosed(storage: StorageLike | null): ServerNotice | null {
  try {
    return storage?.getItem(STORAGE_KEYS.closed) === 'session_limit' ? 'session_limit' : null;
  } catch {
    return null;
  }
}

function retryableStatus(status: number): boolean {
  // 5xx and gateway throttling may pass; 400/403/405/413/415 are bugs or misconfiguration, a retry cannot fix them.
  return status >= 500 || status === 408 || status === 429;
}

export class ChatController {
  private readonly endpoint: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly storage: StorageLike | null;
  private readonly newId: () => string;
  private readonly sessionId: string;
  private state: ChatState;
  private snapshot: ChatSnapshot;
  private readonly listeners = new Set<() => void>();
  /** The in-flight request. Set synchronously by send(): it is the double-submit guard (Review Focus 1). */
  private current: Run | null = null;

  constructor(options: ChatControllerOptions = {}) {
    this.endpoint = options.endpoint || undefined;
    this.fetchFn = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.newId = options.randomUUID ?? defaultRandomUUID;
    this.sessionId = this.loadSessionId();
    const messages = loadMessages(this.storage);
    this.state = initialState(messages, loadClosed(this.storage), loadCards(this.storage, messages));
    this.snapshot = this.toSnapshot();
  }

  getSnapshot = (): ChatSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  send = (raw: string): void => {
    if (this.current || this.state.status !== 'idle') return; // streaming or closed
    const text = raw.trim();
    if (!text) return;
    if ([...text].length > LIMITS.maxMessageChars) {
      this.dispatch({ type: 'blocked', kind: 'too_long' });
      return;
    }
    const run: Run = { ac: new AbortController(), timer: undefined };
    this.current = run; // synchronous, before anything async
    this.dispatch({ type: 'sent', text, userId: this.newId(), assistantId: this.newId() });
    this.arm(run);
    void this.stream(run, text);
  };

  /** User-initiated only. Replaces the failed exchange and sends the question again (it costs a message slot). */
  retry = (): void => {
    const { status, unavailableRetryable, lastQuestion } = this.state;
    if (this.current || status !== 'idle' || !unavailableRetryable || !lastQuestion) return;
    this.dispatch({ type: 'retry_reset' });
    this.send(lastQuestion);
  };

  /** Aborts the in-flight request (panel closed, unmount). A no-op when nothing is in flight. */
  cancel = (): void => {
    const run = this.current;
    if (!run) return;
    run.ac.abort();
    this.endRun(run, { type: 'cancelled' });
  };

  private async stream(run: Run, question: string): Promise<void> {
    try {
      if (!this.endpoint) return this.endRun(run, { type: 'failed', retryable: false });
      const res = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: this.sessionId, message: question }),
        signal: run.ac.signal,
        credentials: 'omit',
        cache: 'no-store',
      });
      if (this.current !== run) return void res.body?.cancel().catch(() => {});
      this.arm(run); // the response headers are bytes too
      if (!res.ok || !res.body) {
        void res.body?.cancel().catch(() => {}); // never read or show a response body
        return this.endRun(run, { type: 'failed', retryable: !res.ok ? retryableStatus(res.status) : true });
      }
      if (!res.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
        void res.body.cancel().catch(() => {}); // a wrong URL answering 200 HTML is a permanent fault: no Retry
        return this.endRun(run, { type: 'failed', retryable: false });
      }
      for await (const event of parseSse(res.body, { signal: run.ac.signal, onChunk: () => this.arm(run), onInvalid: (reason) => console.warn(`chat: skipped an invalid stream frame (${reason})`) })) {
        if (this.current !== run) return;
        this.dispatch({ type: 'event', event });
        if (event.type === 'done') return this.finish(run); // later frames are ignored; leaving the loop releases the connection
      }
      this.endRun(run, { type: 'failed', retryable: true }); // ended (or timed out, or was cut) without `done`
    } catch (err) {
      this.endRun(run, { type: 'failed', retryable: !(err instanceof SseFrameTooLargeError) });
    }
  }

  /** (Re)starts the 15 s silence timer: called on request start and on every chunk, pings included (D32). */
  private arm(run: Run): void {
    if (this.current !== run) return;
    clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      if (this.current !== run) return;
      run.ac.abort();
      this.endRun(run, { type: 'failed', retryable: true });
    }, LIMITS.clientTimeoutMs);
  }

  private finish(run: Run): void {
    clearTimeout(run.timer);
    if (this.current === run) this.current = null;
  }

  /** Ends a run with an outcome, once: a run that was already ended (cancel, timeout) is ignored. */
  private endRun(run: Run, action: ChatAction): void {
    if (this.current !== run) return;
    this.finish(run);
    this.dispatch(action);
  }

  private dispatch(action: ChatAction): void {
    const prev = this.state;
    const next = chatReducer(prev, action);
    if (next === prev) return;
    this.state = next;
    if (prev.turnOpen && !next.turnOpen) {
      this.persist(next.messages, next.cards);
      if (next.status === 'closed' && next.lastNotice === 'session_limit') this.persistClosed();
    }
    this.snapshot = this.toSnapshot();
    for (const l of this.listeners) l();
  }

  private toSnapshot(): ChatSnapshot {
    const { messages, status, lastNotice, handoff, handoffReason, nudge, unavailableRetryable, lastQuestion, cards } = this.state;
    return { messages, status, lastNotice, handoff, handoffReason, nudge, unavailableRetryable, lastQuestion, cards, sessionId: this.sessionId };
  }

  private loadSessionId(): string {
    try {
      const stored = this.storage?.getItem(STORAGE_KEYS.session);
      if (stored && UUID_V4.test(stored)) return stored;
    } catch {
      /* storage blocked: memory only */
    }
    const id = this.newId();
    try {
      this.storage?.setItem(STORAGE_KEYS.session, id);
    } catch {
      /* quota or blocked: the id still lives in this controller */
    }
    return id;
  }

  private persistClosed(): void {
    try {
      this.storage?.setItem(STORAGE_KEYS.closed, 'session_limit');
    } catch {
      /* the mirror is optional */
    }
  }

  /** Display-only copy for reloads (D30). Written when a turn ends, never per token; the cards go with the messages they sit under. */
  private persist(messages: UiMessage[], cards: TurnCard[]): void {
    try {
      let kept = messages.slice(-MAX_STORED_MESSAGES);
      let json = JSON.stringify(kept);
      while (json.length > MAX_STORED_CHARS && kept.length > 1) {
        kept = kept.slice(1);
        json = JSON.stringify(kept);
      }
      this.storage?.setItem(STORAGE_KEYS.messages, json);
      const ids = new Set(kept.map((m) => m.id));
      const own = cards.filter((c) => c.afterId === null || ids.has(c.afterId)).map(({ turnId, userId, afterId, question, kind }) => ({ turnId, userId, afterId, question, kind }));
      this.storage?.setItem(STORAGE_KEYS.cards, JSON.stringify(own));
    } catch {
      /* the mirror is optional */
    }
  }
}
