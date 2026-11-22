// Real handler dependencies: `ChatDb` over supabase-js (service role, PostgREST) and the chat provider.
// Runtime-neutral apart from npm imports, so Vitest tests it with fakes.
// One timeout per DB call; errors carry the step name only (never a message, payload, IP or hash).
import { createOpenAI } from '@ai-sdk/openai';
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import { LIMITS, anthropicProvider, isDocType, openaiProvider, openrouterProvider } from '@portfolio/shared/chat';
import type { ChatProvider, CorpusDoc, ModelFactory, ServerNotice, StoredTurn } from '@portfolio/shared/chat';
import type { ChatEnv } from './env.ts';
import type { BeginTurnResult, ChatDb, Deps } from './handler.ts';

/** One DB round trip; a turn makes about ten. */
export const DB_TIMEOUT_MS = 8000;
/** Connect/headers guard only; the turn deadline lives in `runChatTurn`. */
export const MODEL_REQUEST_TIMEOUT_MS = LIMITS.modelTotalTimeoutMs;

/** Coarse enough to log: db error result, client timeout, transport failure, unexpected shape. */
type ChatDbErrorKind = 'error' | 'timeout' | 'transport' | 'shape';

/** Step and kind only; `name` is `ChatDbError.<kind>` so logs can tell failures apart. */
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

/** TimeoutError/AbortError is our own fetch timeout; anything else is transport. */
function rejectionKind(err: unknown): ChatDbErrorKind {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'transport';
}

/** The slice of supabase-js the adapter uses (fakeable). */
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

/** Aborts every request after `ms` (combined with the caller's signal). */
export function withTimeout(base: FetchFn, ms: number): FetchFn {
  return (input, init) => {
    const timeout = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return base(input, { ...init, signal });
  };
}

/** Server client: no session, no token refresh, timeout on every request. */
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

/** `maxRetries: 0` is load-bearing: one `stream()` must be one possibly-billed attempt. No baseURL: tests set ANTHROPIC_BASE_URL. */
export function createAnthropicClient(apiKey: string, create: (opts: ConstructorParameters<typeof Anthropic>[0]) => Pick<Anthropic, 'beta'> = (o) => new Anthropic(o)): Pick<Anthropic, 'beta'> {
  return create({ apiKey, maxRetries: 0, timeout: MODEL_REQUEST_TIMEOUT_MS, logLevel: 'off' });
}

// `baseURL` is always given: without it the SDK takes OPENAI_BASE_URL, which would send the paid key elsewhere
const openaiModel =
  (apiKey: string): ModelFactory =>
  (model, fetch) =>
    createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1', fetch }).responses(model);

// OpenRouter speaks Chat Completions, so the OpenAI client serves it; the adapter adds OpenRouter's own body fields
const openrouterModel =
  (apiKey: string): ModelFactory =>
  (model, fetch) =>
    createOpenAI({ apiKey, baseURL: 'https://openrouter.ai/api/v1', fetch }).chat(model);

/** Each provider gets only its own key. `fetchFn` is for tests, and only the AI SDK adapters use it. */
export function createChatProvider(
  env: Pick<ChatEnv, 'provider' | 'providerKey'>,
  anthropic: (apiKey: string) => Pick<Anthropic, 'beta'> = createAnthropicClient,
  fetchFn?: typeof globalThis.fetch,
): ChatProvider {
  switch (env.provider) {
    case 'anthropic':
      return anthropicProvider(anthropic(env.providerKey));
    case 'openai':
      return openaiProvider(openaiModel(env.providerKey), fetchFn);
    case 'openrouter':
      return openrouterProvider(openrouterModel(env.providerKey), fetchFn);
  }
}

const REFUSALS: readonly ServerNotice[] = ['session_limit', 'rate_limited', 'busy', 'not_ready'];
type Refusal = Extract<BeginTurnResult, { allowed: false }>['notice'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Maps the `begin_turn` jsonb; anything unexpected throws (handler answers `unavailable`). */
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

/** A malformed row throws (the corpus is only replaced as a whole). */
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
  // frontmatter was zod-validated at import and rows are immutable: only its shape is checked here
  return { slug, type, title, url, frontmatter: frontmatter as CorpusDoc['frontmatter'], body };
}

/** The real `ChatDb`; the SQL functions never hard-code limits. */
export function createChatDb(client: DbClient, limits: typeof LIMITS = LIMITS): ChatDb {
  async function rpc(step: string, fn: string, args: Record<string, unknown>): Promise<unknown> {
    let result: { data: unknown; error: unknown };
    try {
      result = await client.rpc(fn, args);
    } catch (err) {
      throw new ChatDbError(step, rejectionKind(err)); // never include the message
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
        // no `.select()`: the service role may INSERT but not SELECT chat_messages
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
      throw new ChatDbError('reserve_shape'); // fail closed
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

/** Built once per isolate by app.ts. */
export function buildDeps(env: ChatEnv, waitUntil?: Deps['waitUntil']): Deps {
  const deps: Deps = {
    db: createChatDb(createServiceClient(env.supabaseUrl, env.serviceKey)),
    provider: createChatProvider(env),
    now: () => new Date(),
    env: { IP_HASH_SALT: env.ipHashSalt, ALLOWED_ORIGINS: env.allowedOrigins },
  };
  if (waitUntil) deps.waitUntil = waitUntil;
  return deps;
}
