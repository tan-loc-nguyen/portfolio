// The chat endpoint's request handler (D12, D16, D18, D32). Runtime-neutral: no Deno globals; everything environment
// specific (database, Anthropic client, clock, secrets) is injected through `Deps` (wired in deps.ts / index.ts, Task 6.3).
//
// Task 6.1 owns: CORS and origin, method, body validation, client identity (hashed IP), message checks and admission
// (`beginTurn`), and the SSE response. Task 6.2 owns what happens after admission, behind the `runAdmittedTurn` seam below.
import type Anthropic from '@anthropic-ai/sdk';
import { LIMITS, log } from '@portfolio/shared/chat';
import type { ChatEvent, CorpusDoc, ServerNotice, StoredTurn } from '@portfolio/shared/chat';
import { clientIp, hashIp, isAllowedOrigin, isBlank, parseChatRequest } from './request.ts';
import { createSseWriter } from './sse.ts';

export type BeginTurnResult =
  | { allowed: true; visitorMessages: number; nudge: boolean; versionId: string; history: StoredTurn[] }
  | { allowed: false; notice: 'session_limit' | 'rate_limited' | 'busy' | 'not_ready' };

/** Everything the function needs from the database. The real adapter (deps.ts, Task 6.3) passes LIMITS to the SQL functions. */
export interface ChatDb {
  beginTurn(session: string, ipHash: string): Promise<BeginTurnResult>;
  docs(versionId: string): Promise<CorpusDoc[]>;
  saveTurn(session: string, turn: StoredTurn & { versionId: string; complete: boolean }): Promise<void>;
  reserve(amount: number, cap: number): Promise<string | null>;
  settle(id: string, usd: number): Promise<void>;
  release(id: string): Promise<void>;
  logUnanswered(session: string, question: string, versionId: string): Promise<boolean>;
  finish(session: string): Promise<void>;
}

export type Deps = {
  db: ChatDb;
  /** `beta`, because the chat core streams through `client.beta.messages.stream` (see `runChatTurn`). */
  anthropic: Pick<Anthropic, 'beta'>;
  now: () => Date;
  env: { IP_HASH_SALT: string; ALLOWED_ORIGINS: string[]; PREVIEW_ORIGIN_PATTERN: RegExp };
};

/**
 * Memoises `docs(versionId)`. Corpus versions are immutable once released, so an entry never goes stale. The promise is
 * cached (concurrent callers share one fetch); a failed fetch is dropped so the next request retries. Every other method
 * is passed through explicitly (not spread), so it also works for a class instance. Callers must not mutate the result.
 */
export function withDocsCache(db: ChatDb): ChatDb {
  const cache = new Map<string, Promise<CorpusDoc[]>>();
  return {
    beginTurn: (session, ipHash) => db.beginTurn(session, ipHash),
    docs(versionId) {
      let pending = cache.get(versionId);
      if (!pending) {
        pending = db.docs(versionId);
        cache.set(versionId, pending);
        pending.catch(() => cache.delete(versionId));
      }
      return pending;
    },
    saveTurn: (session, turn) => db.saveTurn(session, turn),
    reserve: (amount, cap) => db.reserve(amount, cap),
    settle: (id, usd) => db.settle(id, usd),
    release: (id) => db.release(id),
    logUnanswered: (session, question, versionId) => db.logUnanswered(session, question, versionId),
    finish: (session) => db.finish(session),
  };
}

/**
 * What an admitted request hands to the turn runner (the Task 6.2 seam). The message is already trimmed and within
 * LIMITS.maxMessageChars, the session is admitted and holds the in-flight lock (6.2 must call `db.finish(sessionId)`
 * on every path), and `history` is exactly what the database returned (the client cannot inject turns).
 */
export type AdmittedTurn = {
  sessionId: string;
  /** Trimmed visitor message, 1..LIMITS.maxMessageChars code points, not yet PII-redacted. */
  message: string;
  /** The site's UTC date, `YYYY-MM-DD`, from `deps.now()`; the `today` argument of `runChatTurn`. */
  today: string;
  versionId: string;
  history: StoredTurn[];
  /** True on the 6th visitor message only (D32): send notice `nudge` after the answer. */
  nudge: boolean;
  visitorMessages: number;
  /** The database with `docs()` memoised per version, shared by all requests of this handler. */
  db: ChatDb;
  anthropic: Pick<Anthropic, 'beta'>;
  now: () => Date;
  /** Aborts when the visitor disconnects (request signal or the response stream being cancelled): pass it to `runChatTurn`. */
  signal: AbortSignal;
  /** Writes one SSE event (no-op once the visitor is gone). The runner must send exactly one `done` at the end. */
  send(event: ChatEvent): void;
};

export type TurnRunner = (ctx: AdmittedTurn) => Promise<void>;

/**
 * SEAM FOR TASK 6.2. Replace this body with the real flow (reserve spend, `runChatTurn`, persistence, notices, `done`).
 * The 6.1 stub never fabricates an answer: it tells the visitor the assistant is unavailable (retryable) and does not
 * touch the model, the spend ledger or the history, and releases the in-flight lock first. The heartbeat is already running when the runner is called; the
 * handler closes the stream after the runner returns, and if the runner returns or throws without sending `done` the
 * handler sends `unavailable` + `done` itself.
 */
export const runAdmittedTurn: TurnRunner = async (ctx) => {
  await releaseLock(ctx.db, ctx.sessionId);
  ctx.send({ type: 'notice', kind: 'unavailable' });
  ctx.send({ type: 'done', complete: false, retryable: true, visitorMessages: ctx.visitorMessages });
};

/** Releases the session's in-flight lock (`finish` is idempotent). A failure is logged by step only: it must never block the answer. */
async function releaseLock(db: ChatDb, sessionId: string): Promise<void> {
  try {
    await db.finish(sessionId);
  } catch (err) {
    log('chat.db_error', { step: 'finish', kind: errorKind(err) });
  }
}

// What a browser needs for a JSON POST from the site. With verify_jwt = false the web app sends plain fetch with
// `content-type` only; the Supabase client headers are tolerated so switching to `functions.invoke` cannot break CORS.
const ALLOW_METHODS = 'POST, OPTIONS';
const ALLOW_HEADERS = 'content-type, authorization, apikey, x-client-info';
const PREFLIGHT_MAX_AGE_SECONDS = '86400';

function errorKind(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && /^[\w.:-]{1,64}$/.test(name) ? name : 'unknown';
}

export function createHandler(deps: Deps, runTurn: TurnRunner = runAdmittedTurn): (req: Request) => Promise<Response> {
  if (!deps.env.IP_HASH_SALT) throw new Error('IP_HASH_SALT must be set: an unsalted IP hash can be reversed');
  const db = withDocsCache(deps.db);

  function corsHeaders(origin: string): Record<string, string> {
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }

  function plain(status: number, error: string, headers: Record<string, string>): Response {
    return new Response(JSON.stringify({ error }), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
  }

  async function processTurn(
    sessionId: string,
    message: string,
    ip: string,
    signal: AbortSignal,
    send: (event: ChatEvent) => void,
    turnDb: ChatDb,
    state: { admitted: boolean; visitorMessages: number },
  ): Promise<void> {
    const finishWith = (notice: ServerNotice, retryable: boolean, visitorMessages = 0) => {
      send({ type: 'notice', kind: notice });
      send({ type: 'done', complete: false, retryable, visitorMessages });
      return;
    };
    const reject = (notice: ServerNotice, visitorMessages = 0) => {
      log('chat.rejected', { notice });
      return finishWith(notice, false, visitorMessages);
    };

    if (isBlank(message)) return reject('empty');
    const trimmed = message.trim();
    if ([...trimmed].length > LIMITS.maxMessageChars) return reject('too_long');

    let admission: BeginTurnResult;
    try {
      const ipHash = await hashIp(ip, deps.env.IP_HASH_SALT);
      admission = await db.beginTurn(sessionId, ipHash);
    } catch (err) {
      log('chat.db_error', { step: 'begin_turn', kind: errorKind(err) });
      return finishWith('unavailable', true);
    }
    if (!admission.allowed) return reject(admission.notice, admission.notice === 'session_limit' ? LIMITS.sessionMax : 0);

    state.admitted = true;
    state.visitorMessages = admission.visitorMessages;
    log('chat.admitted', { versionId: admission.versionId });
    await runTurn({
      sessionId,
      message: trimmed,
      today: deps.now().toISOString().slice(0, 10),
      versionId: admission.versionId,
      history: admission.history,
      nudge: admission.nudge,
      visitorMessages: admission.visitorMessages,
      db: turnDb,
      anthropic: deps.anthropic,
      now: deps.now,
      signal,
      send,
    });
  }

  return async function handle(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    if (!isAllowedOrigin(origin, deps.env)) {
      log('chat.rejected', { kind: 'bad_origin' });
      return plain(403, 'forbidden', { Vary: 'Origin' }); // no Access-Control-Allow-Origin: the browser must not read it
    }
    const cors = corsHeaders(origin as string);

    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Methods': ALLOW_METHODS,
          'Access-Control-Allow-Headers': ALLOW_HEADERS,
          'Access-Control-Max-Age': PREFLIGHT_MAX_AGE_SECONDS,
        },
      });
    }
    if (req.method !== 'POST') {
      log('chat.rejected', { kind: 'bad_method' });
      return plain(405, 'method_not_allowed', { ...cors, Allow: ALLOW_METHODS });
    }

    const ip = clientIp(req);
    if (ip === null) {
      log('chat.rejected', { kind: 'no_client_ip' });
      return plain(400, 'bad_request', cors);
    }
    const parsed = await parseChatRequest(req);
    if (!parsed.ok) {
      log('chat.rejected', { kind: parsed.reason });
      return plain(parsed.status, parsed.status === 413 ? 'payload_too_large' : parsed.status === 415 ? 'unsupported_media_type' : 'bad_request', cors);
    }

    // From here on every outcome is an SSE stream that ends with `done`.
    const abort = new AbortController();
    if (req.signal.aborted) abort.abort();
    else req.signal.addEventListener('abort', () => abort.abort(), { once: true });
    const sse = createSseWriter({ onCancel: () => abort.abort() });
    sse.startHeartbeat(LIMITS.heartbeatMs);

    // `done` is always the last event: once it has been written, later events are dropped. It counts as sent only if
    // the write succeeded, so an invalid `done` still gets the fallback below.
    let doneSent = false;
    const send = (event: ChatEvent) => {
      if (doneSent) return;
      sse.send(event);
      if (event.type === 'done') doneSent = true;
    };

    // Tracks whether the turn already released the in-flight lock, so the fallback below never calls `finish` twice.
    let finishCalled = false;
    const turnDb: ChatDb = {
      ...db,
      finish: (session) => {
        finishCalled = true;
        return db.finish(session);
      },
    };
    const state = { admitted: false, visitorMessages: 0 };

    void processTurn(parsed.sessionId, parsed.message, ip, abort.signal, send, turnDb, state)
      .catch((err: unknown) => {
        log('chat.model_error', { step: 'turn', kind: errorKind(err) });
      })
      .then(async () => {
        if (!doneSent) {
          // The runner returned or threw without ending the stream: release the lock it may still hold, then tell the visitor.
          if (state.admitted && !finishCalled) await releaseLock(turnDb, parsed.sessionId);
          try {
            send({ type: 'notice', kind: 'unavailable' });
            send({ type: 'done', complete: false, retryable: true, visitorMessages: state.visitorMessages });
          } catch (err) {
            log('chat.model_error', { step: 'fallback', kind: errorKind(err) });
          }
        }
      })
      .finally(() => sse.close());

    return new Response(sse.stream, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  };
}
