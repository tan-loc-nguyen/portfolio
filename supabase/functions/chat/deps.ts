// The real dependencies of the chat handler (Task 6.3): `ChatDb` over supabase-js (service role, PostgREST) against the
// Phase 2 SQL functions, and the Anthropic client. Runtime-neutral apart from the npm imports (mapped in deno.json), so the
// adapter is unit-tested under Vitest with a fake client.
//
// Rules for this file:
// - Every database call goes through `createServiceClient`, whose fetch has ONE timeout (`DB_TIMEOUT_MS`). A hung call
//   surfaces as a thrown error, which the handler treats like any other database failure (`unavailable`, lock released).
// - Errors are plain `ChatDbError`s that carry the step name only: never a message, a payload, an IP or an IP hash.
// - `saveTurn` is an INSERT without `.select()` (return=minimal): the service role has INSERT only on chat_messages.
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import { LIMITS, isDocType } from '@portfolio/shared/chat';
import type { CorpusDoc, ServerNotice, StoredTurn } from '@portfolio/shared/chat';
import type { ChatEnv } from './env.ts';
import type { BeginTurnResult, ChatDb, Deps } from './handler.ts';

/** Upper bound for ONE database round trip (PostgREST call). A turn makes about ten of them; the lock and spend sweeps cover the rest. */
export const DB_TIMEOUT_MS = 8000;
/**
 * Anthropic connection timeout (the SDK aborts a request that has not produced its response within this time). The turn's own
 * deadline (`modelTotalTimeoutMs`, with its idle timeout) lives in `runChatTurn`; this one only guards the connect/headers phase
 * and is never longer than the whole-turn limit.
 */
export const MODEL_REQUEST_TIMEOUT_MS = LIMITS.modelTotalTimeoutMs;

/** What went wrong, coarse enough to be safe to log: a database error result, a client-side timeout, another transport failure, an unexpected result shape. */
export type ChatDbErrorKind = 'error' | 'timeout' | 'transport' | 'shape';

/**
 * Carries the step and a kind, never a message or payload. `name` is `ChatDbError.<kind>`, which the handler's logs already
 * print (`errorKind(err)`), so a timeout, a PostgREST error and a shape error can be told apart without touching the handler.
 */
export class ChatDbError extends Error {
  readonly step: string;
  readonly kind: ChatDbErrorKind;
  constructor(step: string, kind: ChatDbErrorKind = 'shape') {
    super(`chat db: ${step} failed`);
    this.name = `ChatDbError.${kind}`;
    this.step = step;
    this.kind = kind;
  }
}

/** A rejected client call: a TimeoutError/AbortError is our own fetch timeout (DB_TIMEOUT_MS); anything else is transport. */
function rejectionKind(err: unknown): ChatDbErrorKind {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'transport';
}

/** The slice of the supabase-js client the adapter uses (so tests can fake it). */
export interface DbClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
  from(table: string): {
    insert(values: Record<string, unknown>): PromiseLike<{ error: unknown }>;
    select(columns: string): {
      eq(column: string, value: string): { order(column: string): PromiseLike<{ data: unknown; error: unknown }> };
    };
  };
}

type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Wraps `fetch` so that every request is aborted after `ms` (combined with any signal the caller already passed). */
export function withTimeout(base: FetchFn, ms: number): FetchFn {
  return (input, init) => {
    const timeout = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return base(input, { ...init, signal });
  };
}

/** A supabase-js client for a server context: no session, no token refresh, and the timeout on every request. */
export function createServiceClient(
  url: string,
  serviceKey: string,
  create: typeof createClient = createClient,
  baseFetch: FetchFn = (input, init) => fetch(input, init),
): DbClient {
  return create(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: withTimeout(baseFetch, DB_TIMEOUT_MS) },
  }) as unknown as DbClient;
}

/**
 * The Anthropic client. `maxRetries: 0` is load-bearing: the spend rules (settle at the reservation unless the call provably
 * never reached the billing stage) assume that one `stream()` call is one possibly-billed attempt; a hidden SDK retry would be
 * a second one. `logLevel: 'off'` keeps the SDK from writing to the console (all logging goes through `log()`). No `baseURL` is passed: the SDK honours `ANTHROPIC_BASE_URL` itself, which only tests set (env.ts accepts only a
 * loopback value, and none on the hosted platform).
 */
export function createAnthropicClient(apiKey: string, create: (opts: ConstructorParameters<typeof Anthropic>[0]) => Pick<Anthropic, 'beta'> = (o) => new Anthropic(o)): Pick<Anthropic, 'beta'> {
  return create({ apiKey, maxRetries: 0, timeout: MODEL_REQUEST_TIMEOUT_MS, logLevel: 'off' });
}

const REFUSALS: readonly ServerNotice[] = ['session_limit', 'rate_limited', 'busy', 'not_ready'];
type Refusal = Extract<BeginTurnResult, { allowed: false }>['notice'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Maps the jsonb `begin_turn` returns; anything unexpected throws (the handler answers `unavailable`). */
export function parseBeginTurn(data: unknown): BeginTurnResult {
  if (!isRecord(data)) throw new ChatDbError('begin_turn_shape');
  if (data['allowed'] === false) {
    const notice = data['notice'];
    if (typeof notice !== 'string' || !REFUSALS.includes(notice as ServerNotice)) throw new ChatDbError('begin_turn_shape');
    return { allowed: false, notice: notice as Refusal };
  }
  const { visitor_messages: visitorMessages, nudge, version_id: versionId, history } = data;
  if (
    data['allowed'] !== true ||
    typeof visitorMessages !== 'number' ||
    !Number.isInteger(visitorMessages) ||
    visitorMessages < 0 ||
    typeof nudge !== 'boolean' ||
    typeof versionId !== 'string' ||
    versionId === '' ||
    !Array.isArray(history)
  ) {
    throw new ChatDbError('begin_turn_shape');
  }
  const turns: StoredTurn[] = history.map((turn: unknown) => {
    if (!isRecord(turn) || (turn['role'] !== 'user' && turn['role'] !== 'assistant') || turn['content'] === undefined || turn['content'] === null) {
      throw new ChatDbError('begin_turn_shape');
    }
    return { role: turn['role'], content: turn['content'] };
  });
  return { allowed: true, visitorMessages, nudge, versionId, history: turns };
}

/** Validates one `corpus_documents` row; a malformed row throws (the corpus is only ever replaced as a whole). */
export function toCorpusDoc(row: unknown): CorpusDoc {
  if (!isRecord(row)) throw new ChatDbError('docs_shape');
  const { slug, type, title, url, frontmatter, body } = row;
  if (
    typeof slug !== 'string' ||
    slug === '' ||
    !isDocType(type) ||
    typeof title !== 'string' ||
    !(typeof url === 'string' || url === null) ||
    !isRecord(frontmatter) ||
    typeof body !== 'string'
  ) {
    throw new ChatDbError('docs_shape');
  }
  // The frontmatter was validated against the per-type zod schema when the version was imported (and the rows are immutable
  // since); here only its shape is checked, and the cast mirrors what the importer stored.
  return { slug, type, title, url, frontmatter: frontmatter as CorpusDoc['frontmatter'], body };
}

/** The real `ChatDb`. `limits` defaults to the shared LIMITS; the SQL functions never hard-code their own. */
export function createChatDb(client: DbClient, limits: typeof LIMITS = LIMITS): ChatDb {
  async function rpc(step: string, fn: string, args: Record<string, unknown>): Promise<unknown> {
    let result: { data: unknown; error: unknown };
    try {
      result = await client.rpc(fn, args);
    } catch (err) {
      throw new ChatDbError(step, rejectionKind(err)); // a rejected call (never include its message)
    }
    if (result.error) throw new ChatDbError(step, 'error');
    return result.data;
  }

  return {
    async beginTurn(session, ipHash) {
      const data = await rpc('begin_turn', 'begin_turn', {
        p_session: session,
        p_ip_hash: ipHash,
        p_session_max: limits.sessionMax,
        p_nudge_at: limits.nudgeAt,
        p_per_hour: limits.ipPerHour,
        p_per_day: limits.ipPerDay,
        p_in_flight_seconds: limits.inFlightSeconds,
        p_history_limit: limits.historyTurns,
      });
      return parseBeginTurn(data);
    },

    async docs(versionId) {
      let result: { data: unknown; error: unknown };
      try {
        result = await client.from('corpus_documents').select('slug, type, title, url, frontmatter, body').eq('version_id', versionId).order('slug');
      } catch (err) {
        throw new ChatDbError('docs', rejectionKind(err));
      }
      if (result.error) throw new ChatDbError('docs', 'error');
      if (!Array.isArray(result.data)) throw new ChatDbError('docs_shape');
      return result.data.map(toCorpusDoc);
    },

    async saveTurn(session, turn) {
      let result: { error: unknown };
      try {
        // No `.select()`: the request asks for return=minimal. The service role may INSERT but not SELECT chat_messages.
        result = await client.from('chat_messages').insert({
          session_id: session,
          role: turn.role,
          content: turn.content,
          corpus_version_id: turn.versionId,
          complete: turn.complete,
        });
      } catch (err) {
        throw new ChatDbError('save_turn', rejectionKind(err));
      }
      if (result.error) throw new ChatDbError('save_turn', 'error');
    },

    async reserve(amount, cap) {
      const data = await rpc('reserve', 'reserve_spend', { p_amount: amount, p_cap: cap });
      if (data === null) return null; // over the cap
      if (typeof data === 'string' && data !== '') return data;
      throw new ChatDbError('reserve_shape'); // anything else fails closed
    },

    async settle(id, usd) {
      await rpc('settle', 'settle_spend', { p_id: id, p_actual: usd });
    },

    async release(id) {
      await rpc('release', 'release_spend', { p_id: id });
    },

    async logUnanswered(session, question, versionId) {
      const data = await rpc('log_unanswered', 'log_unanswered', {
        p_session: session,
        p_question: question,
        p_version: versionId,
        p_max: limits.unansweredPerSession,
      });
      return data === true;
    },

    async finish(session) {
      await rpc('finish', 'finish_message', { p_session: session });
    },
  };
}

/** Everything the handler needs, built from validated environment. Created once per isolate by app.ts. */
export function buildDeps(env: ChatEnv, waitUntil?: Deps['waitUntil']): Deps {
  const deps: Deps = {
    db: createChatDb(createServiceClient(env.supabaseUrl, env.serviceKey)),
    anthropic: createAnthropicClient(env.anthropicApiKey),
    now: () => new Date(),
    env: { IP_HASH_SALT: env.ipHashSalt, ALLOWED_ORIGINS: env.allowedOrigins, PREVIEW_ORIGIN_PATTERN: env.previewOriginPattern },
  };
  if (waitUntil) deps.waitUntil = waitUntil;
  return deps;
}
