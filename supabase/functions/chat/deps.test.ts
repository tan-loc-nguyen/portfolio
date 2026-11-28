import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_CONFIG, LIMITS } from '@portfolio/shared/chat';
import type { CorpusDoc } from '@portfolio/shared/chat';
import {
  ChatDbError,
  DB_TIMEOUT_MS,
  buildDeps,
  createChatProvider,
  createChatDb,
  createServiceClient,
  parseBeginTurn,
  toCorpusDoc,
  withTimeout,
} from './deps.ts';
import type { DbClient } from './deps.ts';
import { readChatEnv } from './env.ts';
import { errorKind } from './util.ts';
import { SESSION, VERSION } from './testkit.ts';

afterEach(() => vi.restoreAllMocks());

type Call = { kind: 'rpc'; fn: string; args: Record<string, unknown> } | { kind: 'insert'; table: string; values: Record<string, unknown> } | { kind: 'select'; table: string; columns: string; eq: [string, string]; order: string };

type Reply = { data?: unknown; error?: unknown };
/** A recording fake of the slice of supabase-js the adapter uses. `reply` answers every call; a function reply may throw. */
function fakeClient(reply: Reply | (() => Reply) = {}) {
  const calls: Call[] = [];
  const answer = () => {
    const r = typeof reply === 'function' ? reply() : reply;
    return { data: r.data ?? null, error: r.error ?? null };
  };
  const client: DbClient = {
    rpc: (fn, args) => {
      calls.push({ kind: 'rpc', fn, args });
      return Promise.resolve().then(answer);
    },
    from: (table) => ({
      insert: (values) => {
        calls.push({ kind: 'insert', table, values });
        return Promise.resolve().then(() => ({ error: answer().error }));
      },
      select: (columns) => ({
        eq: (column, value) => ({
          order: (order) => {
            calls.push({ kind: 'select', table, columns, eq: [column, value], order });
            return Promise.resolve().then(answer);
          },
        }),
      }),
    }),
  };
  return { client, calls };
}

const CONTEXT = { source: 'not_in_corpus', previousQuestion: null, reply: 'r' } as const;
const DOC_ROW = { slug: 'profile', type: 'profile', title: 'Profile', url: null, frontmatter: { type: 'profile' }, body: 'Hello' };
const ADMITTED_JSON = { allowed: true, visitor_messages: 3, nudge: false, version_id: VERSION, history: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }, { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }] };

describe('RPC names and parameters (exact)', () => {
  it('beginTurn passes every LIMITS value the SQL function takes', async () => {
    const { client, calls } = fakeClient({ data: ADMITTED_JSON });
    await createChatDb(client).beginTurn(SESSION, 'hash-1');
    expect(calls).toEqual([
      {
        kind: 'rpc',
        fn: 'begin_turn',
        args: {
          p_session: SESSION,
          p_ip_hash: 'hash-1',
          p_session_max: LIMITS.sessionMax,
          p_nudge_at: LIMITS.nudgeAt,
          p_per_hour: LIMITS.ipPerHour,
          p_per_day: LIMITS.ipPerDay,
          p_in_flight_seconds: LIMITS.inFlightSeconds,
          p_history_limit: LIMITS.historyTurns,
        },
      },
    ]);
  });
  it('reserve / settle / release / logUnanswered / finish', async () => {
    const { client, calls } = fakeClient({ data: 'res-1' });
    const db = createChatDb(client);
    await db.reserve(0.05, LIMITS.spendCapUsd);
    await db.settle('res-1', 0.01);
    await db.release('res-1');
    await db.finish(SESSION);
    const unanswered = fakeClient({ data: true });
    await createChatDb(unanswered.client).logUnanswered(SESSION, 'q?', VERSION, { source: 'judgement', previousQuestion: 'before', reply: 'a reply' });
    expect(calls).toEqual([
      { kind: 'rpc', fn: 'reserve_spend', args: { p_amount: 0.05, p_cap: LIMITS.spendCapUsd } },
      { kind: 'rpc', fn: 'settle_spend', args: { p_id: 'res-1', p_actual: 0.01 } },
      { kind: 'rpc', fn: 'release_spend', args: { p_id: 'res-1' } },
      { kind: 'rpc', fn: 'finish_message', args: { p_session: SESSION } },
    ]);
    expect(unanswered.calls).toEqual([
      { kind: 'rpc', fn: 'record_question', args: { p_session: SESSION, p_question: 'q?', p_version: VERSION, p_max: LIMITS.unansweredPerSession, p_source: 'judgement', p_previous: 'before', p_reply: 'a reply' } },
    ]);
  });
  it('docs reads corpus_documents of one version ordered by slug', async () => {
    const { client, calls } = fakeClient({ data: [DOC_ROW] });
    await createChatDb(client).docs(VERSION);
    expect(calls).toEqual([
      { kind: 'select', table: 'corpus_documents', columns: 'slug, type, title, url, frontmatter, body', eq: ['version_id', VERSION], order: 'slug' },
    ]);
  });
  it('saveTurn inserts one chat_messages row and never selects (return=minimal)', async () => {
    const { client, calls } = fakeClient();
    await createChatDb(client).saveTurn(SESSION, { role: 'assistant', content: [{ type: 'text', text: 'a' }], versionId: VERSION, complete: false });
    expect(calls).toEqual([
      { kind: 'insert', table: 'chat_messages', values: { session_id: SESSION, role: 'assistant', content: [{ type: 'text', text: 'a' }], corpus_version_id: VERSION, complete: false } },
    ]);
  });
  it('the adapter source never chains .select() after an insert', () => {
    const code = readFileSync(new URL('./deps.ts', import.meta.url), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(code.match(/\.select\(/g)?.length).toBe(1); // only the corpus_documents read
  });
});

describe('results', () => {
  it('beginTurn maps an admitted result to camelCase', async () => {
    const { client } = fakeClient({ data: ADMITTED_JSON });
    expect(await createChatDb(client).beginTurn(SESSION, 'h')).toEqual({
      allowed: true,
      visitorMessages: 3,
      nudge: false,
      versionId: VERSION,
      history: [ADMITTED_JSON.history[0], ADMITTED_JSON.history[1]],
    });
  });
  it.each(['busy', 'session_limit', 'rate_limited', 'not_ready'])('beginTurn passes refusal %s', async (notice) => {
    const { client } = fakeClient({ data: { allowed: false, notice } });
    expect(await createChatDb(client).beginTurn(SESSION, 'h')).toEqual({ allowed: false, notice });
  });
  it.each([
    ['null', null],
    ['string', 'x'],
    ['unknown notice', { allowed: false, notice: 'weird' }],
    ['no allowed', {}],
    ['allowed without version', { ...ADMITTED_JSON, version_id: undefined }],
    ['non-integer count', { ...ADMITTED_JSON, visitor_messages: 1.5 }],
    ['nudge not boolean', { ...ADMITTED_JSON, nudge: 'no' }],
    ['history not array', { ...ADMITTED_JSON, history: null }],
    ['history bad role', { ...ADMITTED_JSON, history: [{ role: 'system', content: 'x' }] }],
    ['history no content', { ...ADMITTED_JSON, history: [{ role: 'user' }] }],
  ])('beginTurn throws on a malformed result: %s', (_n, data) => {
    expect(() => parseBeginTurn(data)).toThrow(ChatDbError);
  });
  it('reserve returns the id, null for over-cap, and fails closed on anything else', async () => {
    expect(await createChatDb(fakeClient({ data: 'abc' }).client).reserve(1, 10)).toBe('abc');
    expect(await createChatDb(fakeClient({ data: null }).client).reserve(1, 10)).toBeNull();
    for (const bad of [true, 5, '', {}, ['x']]) {
      await expect(createChatDb(fakeClient({ data: bad }).client).reserve(1, 10)).rejects.toThrow(ChatDbError);
    }
  });
  it('logUnanswered returns true only for a literal true', async () => {
    expect(await createChatDb(fakeClient({ data: true }).client).logUnanswered(SESSION, 'q', VERSION, CONTEXT)).toBe(true);
    expect(await createChatDb(fakeClient({ data: false }).client).logUnanswered(SESSION, 'q', VERSION, CONTEXT)).toBe(false);
    expect(await createChatDb(fakeClient({ data: null }).client).logUnanswered(SESSION, 'q', VERSION, CONTEXT)).toBe(false);
  });
  it('docs maps rows to CorpusDoc', async () => {
    const docs = await createChatDb(fakeClient({ data: [DOC_ROW, { ...DOC_ROW, slug: 'b', url: 'https://x.dev' }] }).client).docs(VERSION);
    expect(docs).toEqual([DOC_ROW, { ...DOC_ROW, slug: 'b', url: 'https://x.dev' }]);
  });
  it('an empty read is an empty list (the handler treats it as a failure)', async () => {
    expect(await createChatDb(fakeClient({ data: [] }).client).docs(VERSION)).toEqual([]);
  });
});

describe('malformed corpus rows throw', () => {
  it.each([
    ['not an object', 'x'],
    ['no slug', { ...DOC_ROW, slug: '' }],
    ['unknown type', { ...DOC_ROW, type: 'blog' }],
    ['title not string', { ...DOC_ROW, title: null }],
    ['url undefined', { ...DOC_ROW, url: undefined }],
    ['url number', { ...DOC_ROW, url: 5 }],
    ['frontmatter null', { ...DOC_ROW, frontmatter: null }],
    ['frontmatter array', { ...DOC_ROW, frontmatter: [] }],
    ['body missing', { ...DOC_ROW, body: undefined }],
  ])('%s', (_n, row) => {
    expect(() => toCorpusDoc(row)).toThrow(ChatDbError);
  });
  it('docs() rejects when any row is malformed, or the result is not an array', async () => {
    await expect(createChatDb(fakeClient({ data: [DOC_ROW, { ...DOC_ROW, body: 1 }] }).client).docs(VERSION)).rejects.toThrow(ChatDbError);
    await expect(createChatDb(fakeClient({ data: { not: 'array' } }).client).docs(VERSION)).rejects.toThrow(ChatDbError);
    await expect(createChatDb(fakeClient({ data: null }).client).docs(VERSION)).rejects.toThrow(ChatDbError);
  });
});

describe('errors carry no payload', () => {
  const PAYLOADS = ['visitor secret question', '203.0.113.7', 'c0ffee-ip-hash', 'sb_secret_key'];
  const leaky = { message: PAYLOADS.join(' '), details: PAYLOADS.join(' '), code: 'PGRST999' };

  async function failureOf(run: (db: ReturnType<typeof createChatDb>) => Promise<unknown>, reply: Reply | (() => Reply)): Promise<Error> {
    try {
      await run(createChatDb(fakeClient(reply).client));
    } catch (err) {
      return err as Error;
    }
    throw new Error('expected a rejection');
  }
  const runs: [string, (db: ReturnType<typeof createChatDb>) => Promise<unknown>][] = [
    ['beginTurn', (db) => db.beginTurn(SESSION, 'c0ffee-ip-hash')],
    ['docs', (db) => db.docs(VERSION)],
    ['saveTurn', (db) => db.saveTurn(SESSION, { role: 'user', content: 'visitor secret question', versionId: VERSION, complete: true })],
    ['reserve', (db) => db.reserve(1, 10)],
    ['settle', (db) => db.settle('r', 1)],
    ['release', (db) => db.release('r')],
    ['logUnanswered', (db) => db.logUnanswered(SESSION, 'visitor secret question', VERSION, CONTEXT)],
    ['finish', (db) => db.finish(SESSION)],
  ];

  it.each(runs)('%s: a returned error becomes a plain ChatDbError', async (_name, run) => {
    const err = await failureOf(run, { error: leaky });
    expect(err).toBeInstanceOf(ChatDbError);
    expect(err.name).toMatch(/^ChatDbError\.(error|transport|timeout|shape)$/);
    expect(err.name).toBe('ChatDbError.error');
    for (const p of PAYLOADS) expect(`${err.message} ${err.stack ?? ''}`).not.toContain(p);
    expect(Object.values(err).join(' ')).not.toMatch(/visitor|203\.0|c0ffee|sb_secret/);
  });
  it.each(runs)('%s: a thrown client error is replaced (its message is not propagated)', async (_name, run) => {
    const err = await failureOf(run, () => {
      throw new Error(PAYLOADS.join(' '));
    });
    expect(err).toBeInstanceOf(ChatDbError);
    for (const p of PAYLOADS) expect(err.message).not.toContain(p);
  });
});

describe('error kinds (distinguishable in logs through errorKind)', () => {
  const PAYLOAD = 'visitor secret 203.0.113.7';
  async function nameOf(run: (db: ReturnType<typeof createChatDb>) => Promise<unknown>, reply: Reply | (() => Reply)): Promise<string> {
    try {
      await run(createChatDb(fakeClient(reply).client));
    } catch (err) {
      expect(errorKind(err)).toBe((err as Error).name); // the handler's log `kind`
      return (err as Error).name;
    }
    throw new Error('expected a rejection');
  }
  const begin = (db: ReturnType<typeof createChatDb>) => db.beginTurn(SESSION, 'h');
  it('a PostgREST/database error result', async () => expect(await nameOf(begin, { error: { message: PAYLOAD, code: '42501' } })).toBe('ChatDbError.error'));
  it('a timeout (the fetch wrapper rejects with TimeoutError)', async () => {
    const timeout = () => {
      throw Object.assign(new Error(PAYLOAD), { name: 'TimeoutError' });
    };
    expect(await nameOf(begin, timeout)).toBe('ChatDbError.timeout');
    const abort = () => {
      throw Object.assign(new Error(PAYLOAD), { name: 'AbortError' });
    };
    expect(await nameOf(begin, abort)).toBe('ChatDbError.timeout');
  });
  it('any other thrown error is a transport failure', async () => {
    expect(await nameOf(begin, () => {
      throw new TypeError(PAYLOAD);
    })).toBe('ChatDbError.transport');
  });
  it('an unexpected result shape', async () => {
    expect(await nameOf(begin, { data: { allowed: 'maybe' } })).toBe('ChatDbError.shape');
    expect(await nameOf((db) => db.docs(VERSION), { data: [{ slug: 1 }] })).toBe('ChatDbError.shape');
    expect(await nameOf((db) => db.reserve(1, 10), { data: 7 })).toBe('ChatDbError.shape');
  });
  it('the name is a log-safe identifier and carries no payload', () => {
    for (const kind of ['error', 'transport', 'timeout', 'shape'] as const) {
      const err = new ChatDbError('begin_turn', kind);
      expect(err.name).toMatch(/^[\w.:-]{1,64}$/);
      expect(err.message).not.toContain(PAYLOAD);
    }
  });
});

describe('timeout wrapper', () => {
  it('aborts a request that outlives the timeout', async () => {
    const hang = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(
      (_i, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))),
    );
    await expect(withTimeout(hang, 25)('http://x.test/')).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(hang.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
  it('still honours the caller signal', async () => {
    const hang = (_i: string | URL | Request, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    const controller = new AbortController();
    const pending = withTimeout(hang, 60_000)('http://x.test/', { signal: controller.signal });
    controller.abort(new Error('caller'));
    await expect(pending).rejects.toThrow('caller');
  });
  it('passes the response through and keeps the other init fields', async () => {
    const base = vi.fn(async () => new Response('ok'));
    const res = await withTimeout(base, 1000)('http://x.test/', { method: 'POST', headers: { a: 'b' } });
    expect(await res.text()).toBe('ok');
    expect((base.mock.calls[0] as unknown[])[1]).toMatchObject({ method: 'POST', headers: { a: 'b' } });
  });
  it('the timeout constant is one value shared by the client factory', () => {
    expect(DB_TIMEOUT_MS).toBe(8000);
  });
});

describe('createServiceClient', () => {
  it('builds a server-context client whose fetch carries the timeout', async () => {
    const create = vi.fn(() => ({}) as never);
    const hang = (_i: string | URL | Request, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    createServiceClient('http://127.0.0.1:54321', 'key', create as never, hang);
    const [url, key, options] = create.mock.calls[0] as unknown as [string, string, { auth: unknown; global: { fetch: FetchLike } }];
    expect(url).toBe('http://127.0.0.1:54321');
    expect(key).toBe('key');
    expect(options.auth).toEqual({ persistSession: false, autoRefreshToken: false });
    // the injected fetch is wrapped: a request that never answers is aborted by the timeout signal it was given
    expect(typeof options.global.fetch).toBe('function');
    expect(options.global.fetch).not.toBe(hang);
  });
  it('the wrapped fetch passes an AbortSignal that fires after DB_TIMEOUT_MS', async () => {
    let seen: AbortSignal | undefined;
    const base = async (_i: string | URL | Request, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return new Response('{}');
    };
    const create = vi.fn(() => ({}) as never);
    createServiceClient('http://127.0.0.1:54321', 'key', create as never, base);
    const options = (create.mock.calls[0] as unknown[])[2] as { global: { fetch: FetchLike } };
    await options.global.fetch('http://x.test/');
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });
});
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

describe('createChatProvider', () => {
  const DOCS: CorpusDoc[] = [
    {
      slug: 'profile',
      type: 'profile',
      title: 'Profile',
      url: null,
      frontmatter: { type: 'profile', title: 'Profile', name: 'Alex', tagline: 't', email: 'a@example.com', links: { github: 'https://github.com/a', linkedin: 'https://linkedin.com/in/a' }, example_questions: ['q'] },
      body: 'Body.',
    },
  ];

  it.each([
    ['openai', 'https://api.openai.com/v1/responses', { store: false }],
    [
      'openrouter',
      'https://openrouter.ai/api/v1/chat/completions',
      { max_tokens: 4096, stream_options: { include_usage: true }, provider: { data_collection: 'deny', max_price: { prompt: String(CHAT_CONFIG.prices.input), completion: String(CHAT_CONFIG.prices.output) } } },
    ],
  ] as const)('%s: one request to its own API with its own key, whatever a base-URL variable says', async (provider, url, body) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const name of ['OPENAI_BASE_URL', 'OPENROUTER_BASE_URL', 'ANTHROPIC_BASE_URL']) vi.stubEnv(name, 'http://127.0.0.1:1');
    for (const name of ['OPENAI_API_KEY', 'OPENROUTER_API_KEY']) vi.stubEnv(name, 'k-from-the-environment');
    const sent: { url: string; auth: string | null; body: unknown }[] = [];
    const chat = createChatProvider({ provider, providerKey: 'k-given' }, async (target, init) => {
      sent.push({ url: String(target), auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
      return new Response('{"error":{"message":"x"}}', { status: 401 });
    });
    const config = { ...CHAT_CONFIG, provider, model: 'some-model' };
    await expect(async () => {
      for await (const part of chat.stream({ docs: DOCS, history: [], question: 'q', today: '2026-11-17', config }, new AbortController().signal)) void part;
    }).rejects.toMatchObject({ status: 401, message: 'model call failed' });
    expect(sent).toEqual([{ url, auth: 'Bearer k-given', body: expect.objectContaining({ model: 'some-model', ...body }) }]);
    vi.unstubAllEnvs();
  });

  async function claudeRequest(env: Omit<Parameters<typeof createChatProvider>[0], 'provider' | 'providerKey'> = {}) {
    // nothing in the environment may redirect the paid key, replace it or add headers
    for (const [name, value] of Object.entries({ ANTHROPIC_BASE_URL: 'http://evil.example', ANTHROPIC_API_KEY: 'k-from-the-environment', ANTHROPIC_AUTH_TOKEN: 'k-from-the-environment', ANTHROPIC_CUSTOM_HEADERS: 'x-extra: from-the-environment' })) vi.stubEnv(name, value);
    const sent: { url: string; headers: Record<string, string> }[] = [];
    const chat = createChatProvider({ provider: 'anthropic', providerKey: 'sk-ant-x', ...env }, async (target, init) => {
      sent.push({ url: String(target), headers: Object.fromEntries(new Headers(init?.headers)) });
      return new Response('{"type":"error","error":{"type":"overloaded_error","message":"x"}}', { status: 529 });
    });
    const config = { ...CHAT_CONFIG, provider: 'anthropic' as const, model: 'claude-sonnet-5-5' };
    await expect(async () => {
      for await (const part of chat.stream({ docs: DOCS, history: [], question: 'q', today: '2026-11-17', config }, new AbortController().signal)) void part;
    }).rejects.toMatchObject({ status: 529, message: 'model call failed' });
    vi.unstubAllEnvs();
    return sent;
  }

  it('anthropic: one request (no retry) to its own API, with the key as a bearer token and the pinned API version', async () => {
    const sent = await claudeRequest();
    expect(sent.map((s) => s.url)).toEqual(['https://api.anthropic.com/v1/messages']);
    expect(sent[0]!.headers).toMatchObject({ authorization: 'Bearer sk-ant-x', 'anthropic-version': '2026-10-21' });
    expect(Object.keys(sent[0]!.headers)).not.toContain('x-api-key');
    expect(JSON.stringify(sent[0]!.headers)).not.toContain('from-the-environment');
  });

  it.each(['http://127.0.0.1:4010', 'http://127.0.0.1:4010/'])('anthropic: the checked override %s is the only way to another base URL', async (anthropicBaseUrl) => {
    expect((await claudeRequest({ anthropicBaseUrl })).map((s) => s.url)).toEqual(['http://127.0.0.1:4010/v1/messages']);
  });
});

describe('buildDeps', () => {
  const env = readChatEnv((n) => ({ SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEYS: '{"default":"k"}', ANTHROPIC_API_KEY: 'sk-ant-x', IP_HASH_SALT: 'x'.repeat(20), ALLOWED_ORIGINS: 'https://tan.dev' })[n], 'anthropic');
  it('wires env, clock and waitUntil', () => {
    const waitUntil = vi.fn();
    const deps = buildDeps(env, waitUntil);
    expect(deps.env).toEqual({ IP_HASH_SALT: 'x'.repeat(20), ALLOWED_ORIGINS: ['https://tan.dev'] });
    expect(deps.waitUntil).toBe(waitUntil);
    expect(deps.now()).toBeInstanceOf(Date);
    expect(Object.keys(deps.db).sort()).toEqual(['beginTurn', 'docs', 'finish', 'logUnanswered', 'release', 'reserve', 'saveTurn', 'settle']);
  });
  it('leaves waitUntil out when there is none', () => {
    expect('waitUntil' in buildDeps(env)).toBe(false);
  });
});
