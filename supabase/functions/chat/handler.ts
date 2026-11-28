// Chat endpoint handler: CORS, validation, identity, admission, SSE; turn.ts owns the rest.
import { LIMITS, log } from '@portfolio/shared/chat';
import type { ChatEvent, ChatProvider, CorpusDoc, ServerNotice, StoredTurn } from '@portfolio/shared/chat';
import { clientIp, hashIp, isAllowedOrigin, isBlank, parseChatRequest } from './request.ts';
import { createSseWriter } from './sse.ts';
import { releaseLock, runAdmittedTurn } from './turn.ts';
import { errorKind } from './util.ts';

export { runAdmittedTurn };

export type BeginTurnResult =
  | { allowed: true; visitorMessages: number; nudge: boolean; versionId: string; history: StoredTurn[] }
  | { allowed: false; notice: 'session_limit' | 'rate_limited' | 'busy' | 'not_ready' };

/** Why a question may be one the documents cannot answer: the model said so, judged a fit, or cited nothing. */
export type GapSource = 'not_in_corpus' | 'judgement' | 'no_sources';

/** What is kept with such a question, for the owner's review. Already redacted. */
export type SavedGap = { source: GapSource; previousQuestion: string | null; reply: string };

/** Everything needed from the database; deps.ts passes LIMITS to the SQL functions. */
export interface ChatDb {
  beginTurn(session: string, ipHash: string): Promise<BeginTurnResult>;
  docs(versionId: string): Promise<CorpusDoc[]>;
  saveTurn(session: string, turn: StoredTurn & { versionId: string; complete: boolean }): Promise<void>;
  reserve(amount: number, cap: number): Promise<string | null>;
  settle(id: string, usd: number): Promise<void>;
  release(id: string): Promise<void>;
  logUnanswered(session: string, question: string, versionId: string, gap: SavedGap): Promise<boolean>;
  finish(session: string): Promise<void>;
}

export type Deps = {
  db: ChatDb;
  provider: ChatProvider;
  now: () => Date;
  /** Keeps the runtime alive until the promise settles (`EdgeRuntime.waitUntil`); never rejects; optional. */
  waitUntil?: (promise: Promise<unknown>) => void;
  env: { IP_HASH_SALT: string; ALLOWED_ORIGINS: string[] };
};

/** Memoises `docs(versionId)` (immutable once released); failed or empty fetches are dropped. */
export function withDocsCache(db: ChatDb): ChatDb {
  const cache = new Map<string, Promise<CorpusDoc[]>>();
  return {
    beginTurn: (session, ipHash) => db.beginTurn(session, ipHash),
    docs(versionId) {
      let pending = cache.get(versionId);
      if (!pending) {
        const fetched = db.docs(versionId);
        pending = fetched;
        cache.set(versionId, fetched);
        // a failure or empty corpus would otherwise stick until the instance recycles
        const evict = () => {
          if (cache.get(versionId) === fetched) cache.delete(versionId);
        };
        fetched.then((docs) => {
          if (!Array.isArray(docs) || docs.length === 0) evict();
        }, evict);
      }
      return pending;
    },
    saveTurn: (session, turn) => db.saveTurn(session, turn),
    reserve: (amount, cap) => db.reserve(amount, cap),
    settle: (id, usd) => db.settle(id, usd),
    release: (id) => db.release(id),
    logUnanswered: (session, question, versionId, gap) => db.logUnanswered(session, question, versionId, gap),
    finish: (session) => db.finish(session),
  };
}

/** What admission hands to the runner: session holds the lock (call `db.finish` on every path), `history` from the database. */
export type AdmittedTurn = {
  sessionId: string;
  /** Trimmed, 1..LIMITS.maxMessageChars code points, not yet redacted. */
  message: string;
  /** The site's UTC date `YYYY-MM-DD`, for `runChatTurn`. */
  today: string;
  versionId: string;
  history: StoredTurn[];
  /** True on the LIMITS.nudgeAt-th visitor message only: send `nudge` after the answer. */
  nudge: boolean;
  visitorMessages: number;
  /** Database with `docs()` memoised per version. */
  db: ChatDb;
  provider: ChatProvider;
  now: () => Date;
  /** Aborts on visitor disconnect; pass to `runChatTurn`. */
  signal: AbortSignal;
  /** One SSE event (no-op once the visitor is gone); the runner sends exactly one `done`, last. */
  send(event: ChatEvent): void;
};

export type TurnRunner = (ctx: AdmittedTurn) => Promise<void>;

// plain fetch sends only `content-type`; Supabase client headers tolerated so `functions.invoke` works
const ALLOW_METHODS = 'POST, OPTIONS';
const ALLOW_HEADERS = 'content-type, authorization, apikey, x-client-info';
const PREFLIGHT_MAX_AGE_SECONDS = '86400';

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
      provider: deps.provider,
      now: deps.now,
      signal,
      send,
    });
  }

  return async function handle(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    if (!isAllowedOrigin(origin, deps.env)) {
      log('chat.rejected', { kind: 'bad_origin' });
      return plain(403, 'forbidden', { Vary: 'Origin' }); // no Allow-Origin: browser must not read it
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

    // from here on every outcome is an SSE stream ending with `done`
    const abort = new AbortController();
    if (req.signal.aborted) abort.abort();
    else req.signal.addEventListener('abort', () => abort.abort(), { once: true });
    const sse = createSseWriter({ onCancel: () => abort.abort() });
    sse.startHeartbeat(LIMITS.heartbeatMs);

    // `done` is last; counts as sent only if the write succeeded, so an invalid `done` gets the fallback
    let doneSent = false;
    const send = (event: ChatEvent) => {
      if (doneSent) return;
      sse.send(event);
      if (event.type === 'done') doneSent = true;
    };

    // so the fallback never calls `finish` twice
    let finishCalled = false;
    const turnDb: ChatDb = {
      ...db,
      finish: (session) => {
        finishCalled = true;
        return db.finish(session);
      },
    };
    const state = { admitted: false, visitorMessages: 0 };

    const chain = processTurn(parsed.sessionId, parsed.message, ip, abort.signal, send, turnDb, state)
      .catch((err: unknown) => {
        log('chat.model_error', { step: 'turn', kind: errorKind(err) });
      })
      .then(async () => {
        if (!doneSent) {
          // runner ended without ending the stream: release the lock, tell the visitor
          if (state.admitted && !finishCalled) await releaseLock(turnDb, parsed.sessionId);
          try {
            send({ type: 'notice', kind: 'unavailable' });
            send({ type: 'done', complete: false, retryable: true, visitorMessages: state.visitorMessages });
          } catch (err) {
            log('chat.model_error', { step: 'fallback', kind: errorKind(err) });
          }
        }
      })
      .finally(() => sse.close())
      .catch(() => undefined); // must never reject (can kill the worker)
    // outlive a visitor who hung up; covers admission too, since `beginTurn` takes the lock
    try {
      deps.waitUntil?.(chain);
    } catch (err) {
      log('chat.model_error', { step: 'wait_until', kind: errorKind(err) });
    }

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
