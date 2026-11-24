// Test helpers shared by handler.test.ts (and the Task 6.2 tests). No vitest import, so it stays plain TypeScript.
import { ChatEventSchema } from '@portfolio/shared/chat';
import type { ChatEvent, CorpusDoc } from '@portfolio/shared/chat';
import { createChatProvider } from './deps.ts';
import type { BeginTurnResult, ChatDb, Deps } from './handler.ts';

export const ORIGIN = 'https://tan.dev';
export const GATEWAY_IP = '203.0.113.7';
export const SESSION = '3f2b8c1e-5d4a-4b7e-9c0d-1a2b3c4d5e6f';
export const VERSION = '11111111-1111-4111-8111-111111111111';

export const TEST_ENV: Deps['env'] = {
  IP_HASH_SALT: 'test-salt',
  ALLOWED_ORIGINS: [ORIGIN, 'http://localhost:5173'],
};

export type FakeDb = ChatDb & {
  calls: { method: string; args: unknown[] }[];
  count(method: string): number;
};

export const ADMITTED: BeginTurnResult = { allowed: true, visitorMessages: 1, nudge: false, versionId: VERSION, history: [] };

/** A recording ChatDb. Every method records its call; `overrides` replace behaviour. */
export function makeFakeDb(overrides: Partial<ChatDb> = {}, begin: BeginTurnResult | (() => BeginTurnResult) = ADMITTED): FakeDb {
  const calls: FakeDb['calls'] = [];
  const rec = <A extends unknown[], R>(method: string, fn: (...a: A) => R) => (...args: A): R => {
    calls.push({ method, args });
    return fn(...args);
  };
  const db: ChatDb = {
    beginTurn: rec('beginTurn', async () => (typeof begin === 'function' ? begin() : begin)),
    docs: rec('docs', async (): Promise<CorpusDoc[]> => testDocs()),
    saveTurn: rec('saveTurn', async () => {}),
    reserve: rec('reserve', async () => 'reservation-1'),
    settle: rec('settle', async () => {}),
    release: rec('release', async () => {}),
    logUnanswered: rec('logUnanswered', async () => true),
    finish: rec('finish', async () => {}),
    ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, rec(k, v as (...a: unknown[]) => unknown)])),
  };
  return Object.assign(db, { calls, count: (m: string) => calls.filter((c) => c.method === m).length });
}

export function chatRequest(
  body: unknown = { sessionId: SESSION, message: 'Hello' },
  opts: { origin?: string | null; ip?: string | null; method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
  const origin = opts.origin === undefined ? ORIGIN : opts.origin;
  if (origin !== null) headers['origin'] = origin;
  const ip = opts.ip === undefined ? GATEWAY_IP : opts.ip;
  if (ip !== null) headers['cf-connecting-ip'] = ip;
  const method = opts.method ?? 'POST';
  const init: RequestInit = { method, headers };
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') init.body = typeof body === 'string' ? body : JSON.stringify(body);
  if (opts.signal) init.signal = opts.signal;
  return new Request('https://proj.supabase.co/functions/v1/chat', init);
}

/** Parses raw SSE text; every `data:` frame must be a valid ChatEvent (the shared schema). */
export function parseSse(raw: string): { events: ChatEvent[]; comments: string[]; raw: string } {
  const events: ChatEvent[] = [];
  const comments: string[] = [];
  for (const frame of raw.split('\n\n').filter(Boolean)) {
    if (frame.startsWith(':')) comments.push(frame);
    else if (frame.startsWith('data: ')) events.push(ChatEventSchema.parse(JSON.parse(frame.slice(6))));
    else throw new Error(`unexpected SSE frame: ${frame}`);
  }
  return { events, comments, raw };
}

/** Reads an SSE response to the end; every `data:` frame must be a valid ChatEvent (the shared schema). */
export async function readEvents(res: Response): Promise<{ events: ChatEvent[]; comments: string[]; raw: string }> {
  return parseSse(await res.text());
}

// ---- Task 6.2: a fake model and a small corpus -------------------------------------------------------------------------

type Raw = Record<string, unknown>;

const FM_PROFILE = { type: 'profile', title: 'Profile', name: 'Alex', tagline: 'Engineer', email: 'alex@example.com', links: { github: 'https://github.com/alex', linkedin: 'https://linkedin.com/in/alex' }, example_questions: ['a', 'b', 'c'] };

/** Four documents (the recorded fixtures cite document_index 0 and 3); slugs sort in this order. */
export function testDocs(): CorpusDoc[] {
  const mk = (slug: string, body: string, frontmatter: Record<string, unknown>) =>
    ({ slug, type: frontmatter.type, title: String(frontmatter.title), url: null, frontmatter, body }) as unknown as CorpusDoc;
  return [
    mk('a-profile', 'Alex builds web products.', FM_PROFILE),
    mk('b-experience', 'Alex worked at Acme.', { type: 'experience', title: 'Acme', company: 'Acme', role: 'Engineer', start: '2023-01', end: null, anchor: 'acme', summary: 'Led the Wishlists migration' }),
    mk('c-skills', 'TypeScript and React.', { type: 'skills', title: 'Skills', groups: [{ name: 'Languages', items: ['TypeScript'] }] }),
    mk('d-how-i-work', 'Alex works in small steps.', { type: 'how-i-work', title: 'How I work' }),
  ];
}

export type Step = Raw | { wait: Promise<void> } | { throw: unknown };
const isWait = (s: Step): s is { wait: Promise<void> } => 'wait' in s;
const isThrow = (s: Step): s is { throw: unknown } => 'throw' in s;

type FakeModel = {
  /** The production Claude provider over the fake `fetch`. */
  provider: Deps['provider'];
  /** Every request the fake received: its JSON body and signal. */
  calls: { request: Record<string, unknown>; signal: AbortSignal | undefined }[];
};

const frame = (event: Raw): string => `event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`;

/**
 * A fake Messages API: replays `steps` (raw API events, a `{ wait }` stall, or a `{ throw }` failure). A `{ throw }` before
 * any event is the HTTP request itself failing: an error with a `status` is that HTTP reply, any other one is no reply at
 * all. After an event it breaks the body. Like a real `fetch`, aborting the signal fails whatever is pending.
 */
export function fakeModel(steps: Step[] | ((n: number) => Step[])): FakeModel {
  const calls: FakeModel['calls'] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const signal = init?.signal ?? undefined;
    const queue = [...(typeof steps === 'function' ? steps(calls.length) : steps)];
    calls.push({ request: JSON.parse(String(init?.body)) as Record<string, unknown>, signal });
    const gone = new Promise<never>((_, reject) => {
      const abort = () => reject(new DOMException('This operation was aborted', 'AbortError'));
      if (signal?.aborted) abort();
      signal?.addEventListener('abort', abort, { once: true });
    });
    gone.catch(() => undefined);
    const first = queue[0];
    if (first !== undefined && isThrow(first)) {
      const status = (first.throw as { status?: unknown }).status;
      if (typeof status !== 'number') throw first.throw;
      return new Response('{"type":"error","error":{"type":"api_error","message":"secret api text"}}', { status });
    }
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        let step = queue.shift();
        while (step !== undefined && isWait(step)) {
          await Promise.race([step.wait, gone]);
          step = queue.shift();
        }
        if (signal?.aborted) await gone;
        if (step === undefined) controller.close();
        else if (isThrow(step)) controller.error(step.throw);
        else controller.enqueue(new TextEncoder().encode(frame(step)));
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { provider: createChatProvider({ provider: 'anthropic', providerKey: 'test-key' }, fetch), calls };
}

type AnswerOpts = {
  text?: string[];
  /** document_index of a citation attached to the text block (none by default). */
  cite?: number;
  handoff?: string;
  stopReason?: string;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens: number };
  /** Extra fields on the final message_delta usage (e.g. `iterations`). */
  deltaUsage?: Raw;
};

/** A complete raw answer stream (message_start .. message_stop). Slice it to cut the stream short. */
export function rawAnswer(opts: AnswerOpts = {}): Raw[] {
  const text = opts.text ?? ['Alex worked at Acme.'];
  const usage = opts.usage ?? { input_tokens: 100, cache_creation_input_tokens: 2000, output_tokens: 50 };
  const events: Raw[] = [
    { type: 'message_start', message: { role: 'assistant', content: [], usage: { input_tokens: usage.input_tokens ?? 0, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0, cache_read_input_tokens: usage.cache_read_input_tokens ?? 0, output_tokens: 4 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...text.map((t) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })),
  ];
  if (opts.cite !== undefined) events.push({ type: 'content_block_delta', index: 0, delta: { type: 'citations_delta', citation: { type: 'char_location', cited_text: 'Worked as Engineer at Acme.', document_index: opts.cite } } });
  events.push({ type: 'content_block_stop', index: 0 });
  if (opts.handoff !== undefined) {
    events.push(
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'offer_handoff', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ reason: opts.handoff }) } },
      { type: 'content_block_stop', index: 1 },
    );
  }
  events.push(
    { type: 'message_delta', delta: { stop_reason: opts.stopReason ?? (opts.handoff === undefined ? 'end_turn' : 'tool_use') }, usage: { ...usage, ...opts.deltaUsage } },
    { type: 'message_stop' },
  );
  return events;
}
