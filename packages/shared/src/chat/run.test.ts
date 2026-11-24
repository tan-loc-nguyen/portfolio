import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarkdownDoc } from '../corpus/parse';
import type { CorpusDoc } from '../corpus/schema';
import { LIMITS } from '../limits';
import { costUsd } from '../pricing';
import { CHAT_CONFIG } from './config';
import { buildMessagesRequest } from './prompt';
import { anthropicMapper, anthropicParts } from './providers/anthropic';
import { claude, claudeEvents } from './providers/testkit';
import { runChatTurn } from './run';
import type { ChatProvider, ProviderPart } from './providers/types';
import type { TurnResult } from './run';
import { translateStream } from './stream';
import type { StoredTurn } from './types';

type Raw = Record<string, unknown>;
type Client = ChatProvider;
type Args = Parameters<typeof runChatTurn>[0];

const FIXTURES = join(import.meta.dirname, '../../../../data/example/corpus');
const docs: CorpusDoc[] = readdirSync(FIXTURES)
  .filter((f) => f.endsWith('.md'))
  .map((f) => parseMarkdownDoc(f, readFileSync(join(FIXTURES, f), 'utf8')));
const recorded = (name: string): Raw[] => JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', `${name}.json`), 'utf8')) as Raw[];

const TODAY = '2026-11-17';
const history: StoredTurn[] = [
  { role: 'user', content: 'Hi' },
  { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
];
const QUESTION = 'What was the role at Acme?';
// the Claude cases, whatever model.yaml picks
const CLAUDE = { ...CHAT_CONFIG, provider: 'anthropic' as const };

// --- a fake API: events, an optional delay before each; aborting the request's signal fails the body, as with a real fetch ---
type Opts = { signal?: AbortSignal | null | undefined };
type Reply = Response | Promise<Response>;

async function* paced(events: unknown[], opts: Opts, delayMs: number, throwAfter: unknown): AsyncGenerator<unknown> {
  for (const e of events) {
    if (delayMs > 0) {
      let pending: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        pending = setTimeout(resolve, delayMs);
        opts.signal?.addEventListener('abort', () => (clearTimeout(pending), resolve()), { once: true });
      });
    }
    if (opts.signal?.aborted === true) return;
    yield e;
  }
  if (throwAfter !== undefined) throw throwAfter;
}

function scripted(events: unknown[], opts: Opts, delayMs = 0, throwAfter?: unknown): Response {
  return claudeEvents(paced(events, opts, delayMs, throwAfter), opts.signal);
}

/** A connection that never delivers anything and ignores abort: runChatTurn must not rely on the transport to end it. */
const stalled = (): Reply => new Promise<Response>(() => undefined);

const refused = (status: number, message = 'x'): Response => new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }), { status });

type Call = { request: Record<string, unknown>; options: Opts };
/** The real Claude adapter over a fake `fetch`. */
function fakeClient(make: (opts: Opts) => Reply): { client: Client; calls: Call[] } {
  const calls: Call[] = [];
  const client = claude(async (_url, init) => {
    const options = { signal: init?.signal };
    calls.push({ request: JSON.parse(String(init?.body)) as Record<string, unknown>, options });
    return make(options);
  });
  return { client, calls };
}

/** A provider that yields `parts`, then throws: for what `runChatTurn` does with an error a real adapter never builds. */
const providerThat = (parts: ProviderPart[], error: unknown): ChatProvider => ({
  requestText: () => '',
  async *stream() {
    yield* parts;
    throw error;
  },
});

const baseArgs = (client: Client, extra: Partial<Args> = {}): Args => ({ provider: client, docs, history, question: QUESTION, cfg: CLAUDE, today: TODAY, ...extra });

async function drain(gen: AsyncGenerator<unknown, TurnResult>): Promise<{ events: unknown[]; result: TurnResult }> {
  const events: unknown[] = [];
  let step = await gen.next();
  while (!step.done) {
    events.push(step.value);
    step = await gen.next();
  }
  return { events, result: step.value };
}

async function direct(events: Raw[]) {
  const out: unknown[] = [];
  const gen = translateStream(
    anthropicParts(
      (async function* () {
        for (const e of events) yield e;
      })(),
    ),
    docs,
  );
  let step = await gen.next();
  while (!step.done) {
    out.push(step.value);
    step = await gen.next();
  }
  return { events: out, result: step.value };
}

const start = { type: 'message_start', message: { type: 'message', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 3 } } };
const textStart = { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } };
const piece = (text: string) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const finish = [
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: 'message_stop' },
];

let logs: string[];
beforeEach(() => {
  vi.useFakeTimers();
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('runChatTurn: pass-through', () => {
  it.each(['cited-answer', 'handoff'])('passes the %s fixture through translateStream and prices the usage', async (name) => {
    const events = recorded(name);
    const { client } = fakeClient((o) => scripted(events, o));
    const got = await drain(runChatTurn(baseArgs(client)));
    const want = await direct(events);
    expect(got.events).toEqual(want.events);
    expect(got.result).toEqual({ ...want.result, costUsd: costUsd(CHAT_CONFIG.prices, want.result.usage!), rejectedBeforeStream: false });
    expect(got.result.complete).toBe(true);
    expect(got.result.usageFinal).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('propagates citations, handoff, usageFinal and fallbackSeen', async () => {
    const cited = await drain(runChatTurn(baseArgs(fakeClient((o) => scripted(recorded('cited-answer'), o)).client)));
    expect(cited.result.citations).toBeGreaterThan(0);
    const handoff = await drain(runChatTurn(baseArgs(fakeClient((o) => scripted(recorded('handoff'), o)).client)));
    expect(handoff.result.handoff).not.toBeNull();
    const fb = [start, { type: 'content_block_start', index: 0, content_block: { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-sonnet-5-5' } } }, ...finish];
    const fell = await drain(runChatTurn(baseArgs(fakeClient((o) => scripted(fb, o)).client)));
    expect(fell.result.fallbackSeen).toBe(true);
  });

  it('reports usageFinal false and costUsd as stated when the stream dies before message_delta', async () => {
    const { client } = fakeClient((o) => scripted([start, textStart, piece('Hi')], o, 0, new Error('boom')));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.complete).toBe(false);
    expect(result.usageFinal).toBe(false);
    expect(result.usage).toEqual({ input_tokens: 10, output_tokens: 3 });
    expect(result.costUsd).toBe(costUsd(CHAT_CONFIG.prices, { input_tokens: 10, output_tokens: 3 }));
    expect(result.assistantContent).toEqual([{ type: 'text', text: 'Hi' }]);
  });

  it('gives costUsd null when no usage was seen', async () => {
    const { client } = fakeClient((o) => scripted([], o));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.usage).toBeNull();
    expect(result.costUsd).toBeNull();
    expect(result.complete).toBe(false);
  });

  it('sends the request buildMessagesRequest(...) builds, once, with an AbortSignal', async () => {
    const { client, calls } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    await drain(runChatTurn(baseArgs(client)));
    expect(calls).toHaveLength(1);
    const expected = buildMessagesRequest(docs, history, QUESTION, CLAUDE, TODAY);
    const blocks = (messages: unknown) => (messages as { role: string; content: object[] }[]).flatMap((m) => m.content.map((c) => ({ role: m.role, ...c })));
    expect(blocks(calls[0]!.request['messages'])).toEqual(blocks(expected.messages));
    expect(calls[0]!.request).toMatchObject({ model: expected.model, max_tokens: expected.max_tokens, stream: true, tools: expected.tools, output_config: expected.output_config });
    expect(calls[0]!.options.signal).toBeInstanceOf(AbortSignal);
  });

  it('does not emit a done event', async () => {
    const { client } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    const { events } = await drain(runChatTurn(baseArgs(client)));
    expect(events.some((e) => (e as { type: string }).type === 'done' || (e as { type: string }).type === 'notice')).toBe(false);
  });
});

describe('runChatTurn: timeouts (D32)', () => {
  it('aborts a model that sends nothing for the idle timeout', async () => {
    const { client, calls } = fakeClient(() => stalled());
    let settled = false;
    const p = drain(runChatTurn(baseArgs(client))).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(LIMITS.modelIdleTimeoutMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { result } = await p;
    expect(result.complete).toBe(false);
    expect(calls[0]!.options.signal?.aborted).toBe(true);
    expect(logs.map((l) => JSON.parse(l))).toEqual([{ event: 'chat.model_error', step: 'timeout', kind: 'idle' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not abort a long answer that keeps streaming (one event every 10 s for 60 s)', async () => {
    const events = [start, textStart, piece('a'), ...finish]; // 6 events, 10 s before each: the idle gap is 10 s, the turn takes 60 s
    const { client, calls } = fakeClient((o) => scripted(events, o, 10_000));
    const p = drain(runChatTurn(baseArgs(client)));
    await vi.advanceTimersByTimeAsync(60_000);
    const { result } = await p;
    expect(result.complete).toBe(true);
    expect(calls[0]!.options.signal?.aborted).toBe(false);
    expect(logs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a turn that is still streaming past the total timeout, keeping the partial text', async () => {
    const events = [start, textStart, ...Array.from({ length: 100 }, (_, i) => piece(`p${i} `))];
    const { client, calls } = fakeClient((o) => scripted(events, o, 10_000));
    let settled = false;
    const p = drain(runChatTurn(baseArgs(client))).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(LIMITS.modelTotalTimeoutMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { result } = await p;
    expect(result.complete).toBe(false);
    expect(calls[0]!.options.signal?.aborted).toBe(true);
    const text = (result.assistantContent[0] as { text: string }).text;
    expect(text.startsWith('p0 p1 ')).toBe(true);
    expect(logs.map((l) => JSON.parse(l))).toEqual([{ event: 'chat.model_error', step: 'timeout', kind: 'total' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not count time spent waiting for a slow consumer as model idle time', async () => {
    const events = [start, textStart, piece('a'), piece('b'), ...finish];
    const { client } = fakeClient((o) => scripted(events, o));
    const gen = runChatTurn(baseArgs(client));
    const first = await gen.next(); // the first text event
    expect(first.done).toBe(false);
    await vi.advanceTimersByTimeAsync(LIMITS.modelIdleTimeoutMs + 5_000); // consumer stalls, model is not being waited on
    const { result } = await drain(gen);
    expect(result.complete).toBe(true);
  });
});

describe('runChatTurn: caller abort and failures', () => {
  it('aborts the model call promptly when the caller signal aborts mid-stream', async () => {
    const events = [start, textStart, piece('a'), piece('b'), piece('c'), ...finish];
    const ac = new AbortController();
    const { client, calls } = fakeClient((o) => scripted(events, o, 1_000));
    const p = drain(runChatTurn(baseArgs(client, { signal: ac.signal })));
    await vi.advanceTimersByTimeAsync(2_500);
    ac.abort();
    const { result } = await p;
    expect(result.complete).toBe(false);
    expect(calls[0]!.options.signal?.aborted).toBe(true);
    expect(logs).toEqual([]); // the handler logs chat.client_abort, not this function
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts even if the transport ignores abort (a stalled read)', async () => {
    const ac = new AbortController();
    const { client } = fakeClient(() => stalled());
    const p = drain(runChatTurn(baseArgs(client, { signal: ac.signal })));
    await vi.advanceTimersByTimeAsync(1_000);
    ac.abort();
    const { result } = await p;
    expect(result.complete).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not call the model when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const { client, calls } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    const { result } = await drain(runChatTurn(baseArgs(client, { signal: ac.signal })));
    expect(calls).toHaveLength(0);
    expect(result.complete).toBe(false);
    expect(result.usage).toBeNull();
  });

  it('turns an immediate API error (HTTP 529) into complete:false and logs only allowlisted fields', async () => {
    const { client } = fakeClient(() => refused(529, 'sk-ant-SECRET and the visitor asked: ' + QUESTION));
    const { events, result } = await drain(runChatTurn(baseArgs(client)));
    expect(events).toEqual([]);
    expect(result.complete).toBe(false);
    expect(result.usage).toBeNull();
    expect(result.costUsd).toBeNull();
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]!)).toEqual({ event: 'chat.model_error', step: 'stream', kind: 'http_529' });
    expect(logs[0]).not.toContain('SECRET');
    expect(logs[0]).not.toContain(QUESTION);
  });

  it('logs a mid-stream error with a safe kind and keeps the partial text', async () => {
    const err = Object.assign(new Error('connection reset: ' + QUESTION), { name: 'APIConnectionError' });
    const { client } = fakeClient((o) => scripted([start, textStart, piece('Part')], o, 0, err));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.complete).toBe(false);
    expect(result.assistantContent).toEqual([{ type: 'text', text: 'Part' }]);
    expect(logs.map((l) => JSON.parse(l))).toEqual([{ event: 'chat.model_error', step: 'stream', kind: 'APIConnectionError' }]);
  });

  it('falls back to kind "unknown" when the error carries nothing that passes the identifier rule', async () => {
    const client = providerThat([{ type: 'activity' }], { name: 'has spaces and a visitor message' });
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.complete).toBe(false);
    expect(logs.map((l) => JSON.parse(l))).toEqual([{ event: 'chat.model_error', step: 'stream', kind: 'unknown' }]);
  });
});

describe('runChatTurn: rejectedBeforeStream (the request was refused before any billing)', () => {
  const replying = (status: number) => fakeClient(() => refused(status)).client;
  const withStatus = (status: number) => Object.assign(new Error('api error'), { status });

  it.each([400, 401, 403, 404, 413, 422, 429, 503, 529])('HTTP %i before any event -> rejectedBeforeStream true', async (status) => {
    const { result } = await drain(runChatTurn(baseArgs(replying(status))));
    expect(result.complete).toBe(false);
    expect(result.rejectedBeforeStream).toBe(true);
  });

  it.each([408, 409, 500, 502, 504])('HTTP %i (it might have been billed) -> false', async (status) => {
    const { result } = await drain(runChatTurn(baseArgs(replying(status))));
    expect(result.rejectedBeforeStream).toBe(false);
  });

  it('a status-less error (connection error, timeout) -> false', async () => {
    const { client } = fakeClient(() => {
      throw Object.assign(new Error('reset'), { name: 'APIConnectionError' });
    });
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.rejectedBeforeStream).toBe(false);
  });

  it.each([0, 1.5, -1, 99, 600, Number.NaN])('a non-HTTP or non-integer status (%s) -> false', async (status) => {
    const { result } = await drain(runChatTurn(baseArgs(providerThat([], withStatus(status)))));
    expect(result.rejectedBeforeStream).toBe(false);
  });

  it('a status thrown on the first read (the stream object exists, the first next() rejects) -> true', async () => {
    const client = providerThat([], withStatus(529));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.rejectedBeforeStream).toBe(true);
  });

  it('an error AFTER an event was seen is never "before the stream", whatever its status', async () => {
    const client = providerThat([{ type: 'activity' }, { type: 'text', text: 'Part' }], withStatus(529));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result.complete).toBe(false);
    expect(result.rejectedBeforeStream).toBe(false);
  });

  it('a caller abort, an idle timeout and an already-aborted signal are false', async () => {
    const ac = new AbortController();
    ac.abort();
    const { client } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    expect((await drain(runChatTurn(baseArgs(client, { signal: ac.signal })))).result.rejectedBeforeStream).toBe(false);
    const stalledRun = drain(runChatTurn(baseArgs(fakeClient(() => stalled()).client)));
    await vi.advanceTimersByTimeAsync(LIMITS.modelIdleTimeoutMs + 100);
    expect((await stalledRun).result.rejectedBeforeStream).toBe(false);
  });

  it('a finished answer is false', async () => {
    const { client } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    expect((await drain(runChatTurn(baseArgs(client)))).result.rejectedBeforeStream).toBe(false);
  });
});

describe('runChatTurn: how a broken stream ends (the usage the ledger settles on)', () => {
  const finalDelta = { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } };
  const stopText = { type: 'content_block_stop', index: 0 };
  const fallback = { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } } };
  const final = { input_tokens: 10, output_tokens: 9 };

  it.each([
    ['a thrown error', new Error('connection reset')],
    ['a clean close', undefined],
  ])('final usage, then %s before message_stop: incomplete, but the usage is final and priced', async (_name, err) => {
    const { client } = fakeClient((o) => scripted([start, textStart, piece('Hi'), stopText, finalDelta], o, 0, err));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result).toMatchObject({ complete: false, usageFinal: true, usage: final, costUsd: costUsd(CHAT_CONFIG.prices, final), rejectedBeforeStream: false });
  });

  it.each([
    ['a clean close before message_delta', [start, textStart, piece('Hi'), stopText]],
    ['a message_delta without output_tokens', [start, textStart, piece('Hi'), stopText, { ...finalDelta, usage: { output_tokens: null } }, { type: 'message_stop' }]],
  ])('%s: the usage is not final', async (_name, events) => {
    const { client } = fakeClient((o) => scripted(events, o));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result).toMatchObject({ usageFinal: false, usage: { input_tokens: 10, output_tokens: 3 }, rejectedBeforeStream: false });
  });

  it('an in-band error part does not end reading: later text and the final usage still count, the answer is incomplete', async () => {
    const events = [start, textStart, piece('a'), { type: 'error', error: { type: 'overloaded_error' } }, piece('b'), ...finish];
    // the Claude adapter itself throws on an error event: this is the translator's rule, on the parts of the mapper
    const client: ChatProvider = { requestText: () => '', stream: () => anthropicParts(paced(events, {}, 0, undefined)) };
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result).toMatchObject({ complete: false, usageFinal: true, usage: final, assistantContent: [{ type: 'text', text: 'ab' }] });
  });

  it('a fallback block is remembered even when the stream dies after the final usage', async () => {
    const { client } = fakeClient((o) => scripted([start, fallback, finalDelta], o, 0, new Error('cut')));
    const { result } = await drain(runChatTurn(baseArgs(client)));
    expect(result).toMatchObject({ complete: false, usageFinal: true, fallbackSeen: true });
  });

  it.each([
    ['message_start', start],
    ['a thinking block', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }],
    ['an event of an unknown type', { type: 'brand_new_event' }],
    ['an in-band error event', { type: 'error' }],
  ])('%s alone proves the stream started: a later 529 is not "before the stream"', async (_name, event) => {
    const client = providerThat(anthropicMapper()(event), Object.assign(new Error('x'), { status: 529 }));
    const { events, result } = await drain(runChatTurn(baseArgs(client)));
    expect(events).toEqual([]);
    expect(result.rejectedBeforeStream).toBe(false);
  });
});

describe('runChatTurn: the idle timer counts every event, not only the ones the visitor sees', () => {
  const think = { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } };
  const gap = LIMITS.modelIdleTimeoutMs - 5_000;

  it.each([
    ['thinking deltas', think],
    ['events of an unknown type', { type: 'brand_new_event' }],
    ['unreadable events', null],
  ])('%s keep a silent answer alive', async (_name, quiet) => {
    const thinking = { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } };
    async function* stream() {
      yield start;
      yield thinking;
      for (let i = 0; i < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve, gap)); // 75 s with nothing to show, under the total timeout
        yield quiet;
      }
      yield* [{ type: 'content_block_stop', index: 0 }, textStart, piece('a'), ...finish];
    }
    const { client, calls } = fakeClient((o) => claudeEvents(stream(), o.signal));
    const p = drain(runChatTurn(baseArgs(client)));
    await vi.advanceTimersByTimeAsync(gap * 3);
    const { result } = await p;
    expect(result.complete).toBe(true);
    expect(calls[0]!.options.signal?.aborted).toBe(false);
    expect(logs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the idle clock restarts at each event and fires one idle timeout after the last one', async () => {
    async function* forever() {
      yield start;
      await new Promise((resolve) => setTimeout(resolve, gap));
      yield think;
      await new Promise<never>(() => undefined);
    }
    const { client } = fakeClient((o) => claudeEvents(forever(), o.signal));
    let settled = false;
    const p = drain(runChatTurn(baseArgs(client))).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(gap + LIMITS.modelIdleTimeoutMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await p).result).toMatchObject({ complete: false, usageFinal: false, rejectedBeforeStream: false });
    expect(logs.map((l) => JSON.parse(l))).toEqual([{ event: 'chat.model_error', step: 'timeout', kind: 'idle' }]);
  });
});

describe('runChatTurn: idle time before the first text', () => {
  /** A provider that sends each part after its own wait, in ms. */
  const paced = (steps: [number, ProviderPart][]): ChatProvider => ({
    requestText: () => '',
    async *stream() {
      for (const [wait, part] of steps) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        yield part;
      }
    },
  });
  const done: [number, ProviderPart] = [0, { type: 'end', finished: true }];
  const text: ProviderPart = { type: 'text', text: 'a' };

  async function turnOf(provider: 'anthropic' | 'openai' | 'openrouter', steps: [number, ProviderPart][], ms: number) {
    vi.useFakeTimers();
    const run = drain(runChatTurn({ ...baseArgs({} as Client), provider: paced(steps), cfg: { ...CHAT_CONFIG, provider } }));
    await vi.advanceTimersByTimeAsync(ms);
    return (await run).result;
  }

  it.each(['openai', 'openrouter'] as const)('%s may think silently for longer than the idle timeout before its first text', async (provider) => {
    const silent = LIMITS.markerFirstTextIdleTimeoutMs - 1;
    expect(await turnOf(provider, [[silent, text], done], silent + 10)).toMatchObject({ complete: true });
  });

  it.each(['openai', 'openrouter'] as const)('%s is still cut when the silence before the first text passes its own limit, activity resetting it', async (provider) => {
    const steps: [number, ProviderPart][] = [[1000, { type: 'activity' }], [LIMITS.markerFirstTextIdleTimeoutMs + 1, text], done];
    expect(await turnOf(provider, steps, 1000 + LIMITS.markerFirstTextIdleTimeoutMs + 10)).toMatchObject({ complete: false, assistantContent: [] });
  });

  it.each(['openai', 'openrouter'] as const)('%s gets the usual idle timeout once text has started', async (provider) => {
    const steps: [number, ProviderPart][] = [[10, text], [LIMITS.modelIdleTimeoutMs + 1, text], done];
    expect(await turnOf(provider, steps, LIMITS.modelIdleTimeoutMs + 100)).toMatchObject({ complete: false, assistantContent: [{ type: 'text', text: 'a' }] });
  });

  it('Claude’s timing is unchanged: the usual idle timeout, before the first text too', async () => {
    expect(await turnOf('anthropic', [[LIMITS.modelIdleTimeoutMs + 1, text], done], LIMITS.modelIdleTimeoutMs + 10)).toMatchObject({ complete: false, assistantContent: [] });
    vi.useRealTimers();
    expect(await turnOf('anthropic', [[LIMITS.modelIdleTimeoutMs - 1, text], done], LIMITS.modelIdleTimeoutMs + 10)).toMatchObject({ complete: true });
  });

  it('the longer wait stays inside the total turn limit', async () => {
    expect(LIMITS.markerFirstTextIdleTimeoutMs).toBeGreaterThan(LIMITS.modelIdleTimeoutMs);
    expect(LIMITS.markerFirstTextIdleTimeoutMs).toBeLessThan(LIMITS.modelTotalTimeoutMs);
    const wait = LIMITS.markerFirstTextIdleTimeoutMs - 1000;
    const steps: [number, ProviderPart][] = [[wait, { type: 'activity' }], [wait, text], done];
    expect(await turnOf('openai', steps, LIMITS.modelTotalTimeoutMs + 10)).toMatchObject({ complete: false, assistantContent: [] });
  });
});

describe('runChatTurn: cleanup', () => {
  it('aborts the stream and clears the timers when the consumer stops iterating early', async () => {
    const { client, calls } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    const gen = runChatTurn(baseArgs(client));
    const first = await gen.next();
    expect(first.done).toBe(false);
    expect(vi.getTimerCount()).toBeGreaterThan(0); // the total timer is armed while the turn is live
    const ended = await gen.return({} as TurnResult);
    expect(ended.done).toBe(true);
    expect(calls[0]!.options.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('removes its listener from the caller signal', async () => {
    const ac = new AbortController();
    const remove = vi.spyOn(ac.signal, 'removeEventListener');
    const { client } = fakeClient((o) => scripted(recorded('cited-answer'), o));
    await drain(runChatTurn(baseArgs(client, { signal: ac.signal })));
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('never throws to the consumer, whatever the stream does', async () => {
    const { client } = fakeClient((o) => scripted([start, 42, null, 'x'], o, 0, 'a string was thrown'));
    await expect(drain(runChatTurn(baseArgs(client)))).resolves.toMatchObject({ result: { complete: false } });
  });
});
