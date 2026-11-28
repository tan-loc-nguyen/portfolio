// Everything the app observes from a Claude turn, over a fake `fetch`. The golden files were written by the direct Anthropic
// SDK before it was replaced: a difference here is a behaviour change, so never refresh them to make a change pass.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHAT_CONFIG, LIMITS, buildMessagesRequest, costUsd, runChatTurn } from '@portfolio/shared/chat';
import type { ChatConfig, ChatEvent, ChatProvider, CorpusDoc, ProviderPart, StoredTurn, TurnResult } from '@portfolio/shared/chat';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { markCitations } from '../../../evals/src/answer.ts';
import { parseMarkdownDoc } from '../../../packages/shared/src/corpus/parse.ts';
import { createChatProvider } from './deps.ts';
import { createHandler } from './handler.ts';
import { ceilUsd, reservationUsd } from './spend.ts';
import { ADMITTED, SESSION, TEST_ENV, chatRequest, makeFakeDb, parseSse } from './testkit.ts';

/** The one line that differs between the old and the new path: the production provider over a fake `fetch`. */
const claude = (fetch: typeof globalThis.fetch): ChatProvider => createChatProvider({ provider: 'anthropic', providerKey: 'test-key' }, fetch);

const ROOT = new URL('../../../', import.meta.url);
const FIXTURES = new URL('packages/shared/src/chat/__fixtures__/', ROOT);
const CORPUS = new URL('data/example/corpus/', ROOT);
const docs: CorpusDoc[] = readdirSync(CORPUS)
  .filter((f) => f.endsWith('.md'))
  .sort()
  .map((f) => parseMarkdownDoc(f, readFileSync(new URL(f, CORPUS), 'utf8')));

const TODAY = '2026-11-27';
// pinned, so the golden files do not follow model.yaml
const PINNED: ChatConfig = { provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low', maxTokens: 4096, prices: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } };
const QUESTION = 'What did Alex do? marker-7731';
const HISTORY: StoredTurn[] = [
  { role: 'user', content: [{ type: 'text', text: 'Where does Alex work now?' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Alex works at Acme as a Senior Software Engineer.' }] },
];

// ---- the fake wire ------------------------------------------------------------------------------------------------------

type Wire =
  | { status: number }
  | { network: true }
  /** A 200 event stream: one body chunk per item, then a clean close, a broken body or silence. */
  | { chunks: (string | Uint8Array)[]; then?: 'close' | 'cut' | 'hang' };

type Seen = { requests: number; signalAborted: boolean; cancelled: boolean };

function fakeWire(wire: Wire): { fetch: typeof globalThis.fetch; seen: Seen } {
  const seen: Seen = { requests: 0, signalAborted: false, cancelled: false };
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    seen.requests++;
    const signal = init?.signal ?? undefined;
    signal?.addEventListener('abort', () => (seen.signalAborted = true), { once: true });
    if ('network' in wire) throw new TypeError('fetch failed');
    if ('status' in wire) return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'echo marker-7731' } }), { status: wire.status, headers: { 'content-type': 'application/json' } });
    const queue = wire.chunks.map((c) => (typeof c === 'string' ? new TextEncoder().encode(c) : c));
    const then = wire.then ?? 'close';
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // like a real fetch: the body fails when the request's signal aborts
        signal?.addEventListener('abort', () => controller.error(new DOMException('This operation was aborted', 'AbortError')), { once: true });
      },
      pull(controller) {
        const next = queue.shift();
        if (next !== undefined) controller.enqueue(next);
        else if (then === 'cut') controller.error(new TypeError('terminated'));
        else if (then === 'close') controller.close();
        else return new Promise<void>(() => {});
        return undefined;
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, seen };
}

type Event = { type: string } & Record<string, unknown>;
const frame = (e: Event) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
const one = (events: Event[], then?: 'close' | 'cut' | 'hang'): Wire => ({ chunks: events.length > 0 ? [events.map(frame).join('')] : [], ...(then && { then }) });
const each = (events: Event[], then?: 'close' | 'cut' | 'hang'): Wire => ({ chunks: events.map(frame), ...(then && { then }) });

const recordedText = (n: number) => readFileSync(new URL(`claude-recorded-${n}.sse`, FIXTURES), 'utf8');
const framesOf = (text: string) => text.split('\n\n').filter((f) => f.trim() !== '').map((f) => `${f}\n\n`);
const inPieces = (text: string, size: number): Uint8Array[] => {
  const bytes = new TextEncoder().encode(text);
  return Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.slice(i * size, (i + 1) * size));
};
const jsonFixture = (name: string) => JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), 'utf8')) as Event[];

const usage = { input_tokens: 40, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 };
const start: Event = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, stop_sequence: null, usage } };
const open = (index: number, content_block: Record<string, unknown> = { type: 'text', text: '' }): Event => ({ type: 'content_block_start', index, content_block });
const delta = (index: number, d: Record<string, unknown>): Event => ({ type: 'content_block_delta', index, delta: d });
const text = (index: number, t: string) => delta(index, { type: 'text_delta', text: t });
const cite = (index: number) =>
  delta(index, { type: 'citations_delta', citation: { type: 'char_location', cited_text: 'Worked as Senior Software Engineer at Acme.\n', document_index: 0, document_title: 'experience-acme', start_char_index: 0, end_char_index: 44 } });
const stop = (index: number): Event => ({ type: 'content_block_stop', index });
const md = (over: Record<string, unknown> = {}, reason: string | null = 'end_turn'): Event => ({ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 50, ...over } });
const ms: Event = { type: 'message_stop' };
const err: Event = { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded marker-7731' } };
const ping: Event = { type: 'ping' };
const tool = (json: string, i = 1) => [open(i, { type: 'tool_use', id: `toolu_${i}`, name: 'offer_handoff', input: {} }), delta(i, { type: 'input_json_delta', partial_json: json }), stop(i)];
const body = [start, open(0), cite(0), text(0, 'Alex was a Senior Software Engineer at Acme.'), stop(0)];
const midCite = [start, open(0), cite(0), text(0, 'Alex was a Senior')];
const rawFrames = (...chunks: string[]): Wire => ({ chunks });

// ---- what a turn produces ----------------------------------------------------------------------------------------------

async function viaRunChatTurn(wire: Wire, history: StoredTurn[]) {
  const fake = fakeWire(wire);
  const parts: ProviderPart[] = [];
  const inner = claude(fake.fetch);
  const tapped: ChatProvider = {
    requestText: (i) => inner.requestText(i),
    stream(input, signal) {
      const source = inner.stream(input, signal);
      return (async function* () {
        for await (const part of source) {
          parts.push(part);
          yield part;
        }
      })();
    },
  };
  const gen = runChatTurn({ provider: tapped, docs, history, question: QUESTION, cfg: PINNED, today: TODAY });
  const events: ChatEvent[] = [];
  let step = await gen.next();
  while (!step.done) {
    events.push(step.value);
    step = await gen.next();
  }
  const result: TurnResult = step.value;
  return { requests: fake.seen.requests, parts, events, result, judge: markCitations(parts, docs.length) };
}

/** The ledger in words, so the golden files do not follow the prices or the prompt of model.yaml. */
async function viaHandler(wire: Wire, history: StoredTurn[], lastUsage: Extract<ProviderPart, { type: 'usage' }> | undefined) {
  const fake = fakeWire(wire);
  const db = makeFakeDb({ docs: async () => docs }, { ...(ADMITTED as Extract<typeof ADMITTED, { allowed: true }>), history });
  const handler = createHandler({ db, provider: claude(fake.fetch), now: () => new Date(`${TODAY}T10:00:00.000Z`), env: TEST_ENV });
  const response = await handler(chatRequest({ sessionId: SESSION, message: QUESTION }));
  const { events } = parseSse(await response.text());
  const reservation = reservationUsd(CHAT_CONFIG.prices, JSON.stringify(buildMessagesRequest(docs, history, QUESTION, CHAT_CONFIG, TODAY)), LIMITS.maxTokens);
  const ledger = db.calls.flatMap((c): string[] => {
    if (c.method === 'reserve') return [c.args[0] === reservation ? 'reserve' : `reserve ${String(c.args[0])} instead of ${reservation}`];
    if (c.method === 'release') return ['release'];
    if (c.method !== 'settle') return [];
    const amount = c.args[1] as number;
    if (amount === reservation) return ['settle at the reservation'];
    return [lastUsage !== undefined && amount === ceilUsd(costUsd(CHAT_CONFIG.prices, lastUsage.usage)) ? 'settle at the computed cost' : `settle ${amount}`];
  });
  return {
    requests: fake.seen.requests,
    events,
    ledger,
    saved: db.calls.filter((c) => c.method === 'saveTurn').map((c) => c.args[1]),
    // in the shape the golden files were written in: the sure gaps, without the context saved with them since (turn.test.ts covers that)
    unanswered: db.calls.filter((c) => c.method === 'logUnanswered' && (c.args[3] as { source: string }).source === 'not_in_corpus').map((c) => c.args.slice(0, 3)),
  };
}

async function outcome(wire: Wire, history: StoredTurn[] = []) {
  const turn = await viaRunChatTurn(wire, history);
  const handler = await viaHandler(wire, history, turn.parts.findLast((p) => p.type === 'usage'));
  return { turn, handler };
}

// ---- the scenarios -----------------------------------------------------------------------------------------------------

const scenarios: Record<string, [Wire, StoredTurn[]?]> = {
  ...Object.fromEntries(
    [1, 2, 3].flatMap((n) => {
      const history = n === 3 ? [] : HISTORY;
      return [
        [`real recording ${n}, one chunk`, [{ chunks: [recordedText(n)] }, history]],
        [`real recording ${n}, a chunk per event`, [{ chunks: framesOf(recordedText(n)) }, history]],
        [`real recording ${n}, 7-byte chunks`, [{ chunks: inPieces(recordedText(n), 7) }, history]],
      ];
    }),
  ),
  'fixture cited-answer': [each(jsonFixture('cited-answer'))],
  'fixture handoff': [each(jsonFixture('handoff'))],

  ...Object.fromEntries([400, 401, 402, 403, 408, 409, 413, 429, 500, 502, 503, 529].map((status) => [`HTTP ${status}`, [{ status }]])),
  'a network failure': [{ network: true }],
  '200 opening with an error event': [one([err])],
  '200, ping then an error event': [one([ping, err])],
  '200, pings then an error event, split': [each([ping, ping, err])],
  '200, message_start then an error event': [one([start, err])],
  '200, empty stream, closed': [one([])],
  '200, cut before any frame': [one([], 'cut')],
  '200, ping then cut': [each([ping], 'cut')],
  '200, message_start then cut': [each([start], 'cut')],

  'message_delta then a clean close': [one([...body, md()])],
  'message_delta then a cut, one chunk': [one([...body, md()], 'cut')],
  'message_delta then a cut, split': [each([...body, md()], 'cut')],
  'message_delta then an error event': [one([...body, md(), err])],
  'a clean close before message_delta': [one(body)],
  'a cut before message_delta, one chunk': [one(body, 'cut')],
  'a cut before message_delta, split': [each(body, 'cut')],
  'a cut inside a cited block, one chunk': [one(midCite, 'cut')],
  'a cut inside a cited block, split': [each(midCite, 'cut')],
  'a clean close inside a cited block': [one(midCite)],
  'an error event inside a cited block': [one([...midCite, err])],
  'events after an error event': [one([...midCite, err, text(0, ' late'), stop(0), md(), ms])],

  'message_stop with no message_delta': [one([...body, ms])],
  'stop reason max_tokens': [one([...body, md({}, 'max_tokens'), ms])],
  'stop reason refusal': [one([start, md({}, 'refusal'), ms])],
  'stop reason pause_turn': [one([...body, md({}, 'pause_turn'), ms])],
  'stop reason unknown': [one([...body, md({}, 'some_new_reason'), ms])],
  'tool call': [one([...body, ...tool('{"reason":"judgement"}'), md({}, 'tool_use'), ms])],
  'tool call not_in_corpus': [one([...body, ...tool('{"reason":"not_in_corpus"}'), md({}, 'tool_use'), ms])],
  'tool call with truncated JSON': [one([...body, ...tool('{"reason":"judg'), md({}, 'tool_use'), ms])],
  'tool call with a bad reason': [one([...body, ...tool('{"reason":"safety_net"}'), md({}, 'tool_use'), ms])],
  'tool input over 2048': [one([...body, ...tool(`{"reason":"judgement","x":"${'y'.repeat(3000)}"}`), md({}, 'tool_use'), ms])],
  'two tool calls': [one([...body, ...tool('{"reason":"judgement"}'), ...tool('{"reason":"contact_request"}', 2), md({}, 'tool_use'), ms])],
  'the safety net: no citation, no tool': [one([start, open(0), text(0, 'Hi.'), stop(0), md(), ms])],
  'two citations on one block and a repeat': [one([start, open(0), cite(0), cite(0), text(0, 'A.'), stop(0), open(1), text(1, ' B.'), cite(1), stop(1), md(), ms])],

  'a fallback block': [one([start, open(0, { type: 'fallback', from: { model: 'claude-sonnet-5-5' }, to: { model: 'claude-sonnet-5' } }), stop(0), open(1), text(1, 'Hi.'), stop(1), md(), ms])],
  'a fallback block then a cut': [each([start, open(0, { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } })], 'cut')],
  'iterations: fallback_message': [one([...body, md({ iterations: [{ type: 'fallback_message', model: 'claude-sonnet-5', input_tokens: 40, output_tokens: 50 }] }), ms])],
  'iterations: two entries': [one([...body, md({ iterations: [{ type: 'message', input_tokens: 1, output_tokens: 1 }, { type: 'message', input_tokens: 1, output_tokens: 1 }] }), ms])],
  'iterations: an unknown type': [one([...body, md({ iterations: [{ type: 'brand_new_iteration', input_tokens: 40, output_tokens: 50 }] }), ms])],
  'an unknown event mid-stream': [one([start, { type: 'brand_new_event', x: 1 }, ...body.slice(1), md(), ms])],
  'an unknown delta type': [one([start, open(0), delta(0, { type: 'brand_new_delta' }), text(0, 'Hi.'), stop(0), md(), ms])],
  'an unknown block type': [one([start, open(0, { type: 'brand_new_block' }), stop(0), open(1), text(1, 'Hi.'), stop(1), md(), ms])],
  'a new citation location type': [one([start, open(0), delta(0, { type: 'citations_delta', citation: { type: 'brand_new_location', cited_text: 'x', document_index: 1 } }), text(0, 'Hi.'), stop(0), md(), ms])],
  'thinking then text, with pings': [
    each([ping, start, ping, open(0, { type: 'thinking', thinking: '', signature: '' }), delta(0, { type: 'thinking_delta', thinking: 'x' }), ping, delta(0, { type: 'signature_delta', signature: 's' }), stop(0), ping, open(1), text(1, 'Hi.'), stop(1), md(), ms, ping]),
  ],
  'an unreadable frame mid-stream': [rawFrames(body.map(frame).join(''), 'event: content_block_delta\ndata: {not json marker-7731\n\n', [md(), ms].map(frame).join(''))],
  'an unreadable first frame': [rawFrames('event: message_start\ndata: {not json\n\n', [...body.slice(1), md(), ms].map(frame).join(''))],
  'cut after message_stop, one chunk': [one([...body, md(), ms], 'cut')],
  'an error event after message_stop': [one([...body, md(), ms, err])],
  'events after message_stop': [one([...body, md(), ms, text(0, 'late')])],
};

let logSpy: MockInstance<typeof console.log>;
let others: MockInstance[];
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  others = (['error', 'warn', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectQuietLogs() {
  for (const spy of others) expect(spy).not.toHaveBeenCalled();
  expect(logSpy.mock.calls.map((c) => String(c[0])).join('\n')).not.toMatch(/marker-7731|test-key|Wishlists/);
}

// one scenario per line, so a diff names the scenario
const lined = (all: Record<string, unknown>) => `{\n${Object.entries(all).map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`).join(',\n')}\n}\n`;

describe('Claude conformance: named scenarios', () => {
  it('matches the golden outcomes', async () => {
    const all: Record<string, unknown> = {};
    for (const [name, [wire, history]] of Object.entries(scenarios)) all[name] = await outcome(wire, history);
    await expect(lined(all)).toMatchFileSnapshot(fileURLToPath(new URL('claude-golden.json', FIXTURES)));
    expectQuietLogs();
  }, 60_000);
});

describe('Claude conformance: the real recordings damaged at every event boundary', () => {
  const errorFrame = frame(err);

  it('matches the golden outcomes, the same in one chunk and a chunk per event', async () => {
    const lines: string[] = [];
    for (const n of [1, 2, 3]) {
      const frames = framesOf(recordedText(n));
      const history = n === 3 ? [] : HISTORY;
      for (let k = 0; k <= frames.length; k++) {
        for (const mode of ['cut', 'close', 'error'] as const) {
          const head = frames.slice(0, k).concat(mode === 'error' ? [errorFrame] : []);
          const then = mode === 'cut' ? 'cut' : 'close';
          const split = await outcome({ chunks: head, then }, history);
          const joined = await outcome({ chunks: head.length > 0 ? [head.join('')] : [], then }, history);
          const key = `recording ${n}, ${String(k).padStart(2, '0')} events then ${mode}`;
          expect(JSON.stringify(joined), key).toBe(JSON.stringify(split));
          const { result, requests } = split.turn;
          const hash = createHash('sha256').update(JSON.stringify(split)).digest('hex').slice(0, 20);
          lines.push(`${key}: requests ${requests}, complete ${result.complete}, final ${result.usageFinal}, citations ${result.citations}, handoff ${result.handoff}, ${split.handler.ledger.join(' + ')} #${hash}`);
        }
      }
    }
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot(fileURLToPath(new URL('claude-golden-damaged.txt', FIXTURES)));
    expectQuietLogs();
  }, 180_000);
});

// ---- abort: the connection is closed and the turn settles -------------------------------------------------------------

describe('Claude conformance: abort', () => {
  const partial = [start, open(0), cite(0), text(0, 'Alex')];

  async function turnWith(wire: Wire, when: (gen: AsyncGenerator<ChatEvent, TurnResult>, abort: AbortController, seen: Seen) => Promise<TurnResult>) {
    const fake = fakeWire(wire);
    const abort = new AbortController();
    const gen = runChatTurn({ provider: claude(fake.fetch), docs, history: [], question: QUESTION, cfg: PINNED, today: TODAY, signal: abort.signal });
    const result = await when(gen, abort, fake.seen);
    return { result, seen: fake.seen };
  }
  const finish = async (gen: AsyncGenerator<ChatEvent, TurnResult>, first?: Promise<IteratorResult<ChatEvent, TurnResult>>) => {
    let step = await (first ?? gen.next());
    while (!step.done) step = await gen.next();
    return step.value;
  };
  const closed = (seen: Seen) => vi.waitFor(() => expect(seen.signalAborted || seen.cancelled).toBe(true));

  it('an already aborted signal: no request', async () => {
    const { result, seen } = await turnWith(one(partial, 'hang'), async (gen, abort) => {
      abort.abort();
      return finish(gen);
    });
    expect(seen.requests).toBe(0);
    expect(result).toEqual({ usage: null, usageFinal: false, fallbackSeen: false, assistantContent: [], handoff: null, citations: 0, complete: false, costUsd: null, rejectedBeforeStream: false });
  });

  it('mid-stream: the connection closes and the partial answer is kept, not final', async () => {
    const { result, seen } = await turnWith(one(partial, 'hang'), async (gen, abort) => {
      const first = await gen.next();
      expect(first.value).toMatchObject({ type: 'citation' });
      expect((await gen.next()).value).toEqual({ type: 'text', text: 'Alex' });
      const pending = gen.next();
      abort.abort();
      return finish(gen, pending);
    });
    await closed(seen);
    expect(seen.requests).toBe(1);
    expect(result).toEqual({ usage: { input_tokens: 40, output_tokens: 3, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 }, usageFinal: false, fallbackSeen: false, assistantContent: [{ type: 'text', text: 'Alex' }], handoff: null, citations: 1, complete: false, costUsd: expect.any(Number), rejectedBeforeStream: false });
  });

  it('after the headers, before any event: the connection closes, and it is not a refusal', async () => {
    const { result, seen } = await turnWith(one([], 'hang'), async (gen, abort, seen) => {
      const pending = gen.next();
      await vi.waitFor(() => expect(seen.requests).toBe(1));
      abort.abort();
      return finish(gen, pending);
    });
    await closed(seen);
    expect(result).toMatchObject({ complete: false, rejectedBeforeStream: false, usage: null, usageFinal: false });
  });

  it('a consumer that stops early closes the connection', async () => {
    const { seen } = await turnWith(one(partial, 'hang'), async (gen) => {
      await gen.next();
      return (await gen.return({} as TurnResult)).value as TurnResult;
    });
    await closed(seen);
    expect(seen.requests).toBe(1);
  });

  async function handlerTurn(o: { wire: Wire; abortAt: 'reserve' | 'first text' }) {
    const fake = fakeWire(o.wire);
    const request = new AbortController();
    const db = makeFakeDb({
      docs: async () => docs,
      ...(o.abortAt === 'reserve' && {
        reserve: async () => {
          request.abort();
          return 'reservation-1';
        },
      }),
    });
    const handler = createHandler({ db, provider: claude(fake.fetch), now: () => new Date(`${TODAY}T10:00:00.000Z`), env: TEST_ENV });
    const response = await handler(chatRequest({ sessionId: SESSION, message: QUESTION }, { signal: request.signal }));
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (o.abortAt === 'first text' && value.includes('"type":"text"')) request.abort();
    }
    await vi.waitFor(() => expect(db.count('finish')).toBe(1));
    return { db, seen: fake.seen };
  }

  it('through the handler, mid-stream: settled at the reservation, the partial turn stored', async () => {
    const { db, seen } = await handlerTurn({ wire: one(partial, 'hang'), abortAt: 'first text' });
    await closed(seen);
    const reserved = db.calls.find((c) => c.method === 'reserve')!.args[0];
    expect(db.calls.filter((c) => c.method === 'settle').map((c) => c.args[1])).toEqual([reserved]);
    expect(db.count('release')).toBe(0);
    expect(db.calls.filter((c) => c.method === 'saveTurn').map((c) => c.args[1])).toMatchObject([{ role: 'user', complete: true }, { role: 'assistant', content: [{ type: 'text', text: 'Alex' }], complete: false }]);
  });

  it('through the handler, before the model is called: no request, released', async () => {
    const { db, seen } = await handlerTurn({ wire: one(partial, 'hang'), abortAt: 'reserve' });
    expect(seen.requests).toBe(0);
    expect(db.count('release')).toBe(1);
    expect(db.count('settle')).toBe(0);
  });
});

// ---- where the new path differs from the old SDK; everything else is in the golden files ------------------------------

describe('Claude conformance: accepted differences from the direct SDK', () => {
  const ledgerOf = async (wire: Wire) => {
    const { turn, handler } = await outcome(wire);
    expect(turn.result.rejectedBeforeStream).toBe(false); // none of these ever releases the reservation
    return { complete: turn.result.complete, text: turn.result.assistantContent, ledger: handler.ledger.join(' + ') };
  };
  const answered = [{ type: 'text', text: 'Alex was a Senior Software Engineer at Acme.' }];
  const whole = { complete: true, text: answered, ledger: 'reserve + settle at the computed cost' };
  const failed = { complete: false, text: [], ledger: 'reserve + settle at the reservation' };
  const starting = (message: Record<string, unknown>): Event => ({ type: 'message_start', message: { ...(start['message'] as object), ...message } });

  // the one real loss: the SDK checks the first event against its schema before it hands anything over
  it.each<[string, Event[]]>([
    ['an unknown event type before message_start', [{ type: 'brand_new_event' }, ...body, md(), ms]],
    ['a service_tier that became an object', [starting({ usage: { ...usage, service_tier: { name: 'x' } } }), ...body.slice(1), md(), ms]],
    ['null input_tokens', [starting({ usage: { ...usage, input_tokens: null } }), ...body.slice(1), md(), ms]],
    ['a new block type in message_start', [starting({ content: [{ type: 'brand_new' }] }), ...body.slice(1), md(), ms]],
  ])('a first event outside the SDK schema (%s) fails the turn and settles the reservation (the old SDK answered)', async (_name, events) => {
    expect(await ledgerOf(one(events))).toEqual(failed);
    expectQuietLogs();
  });

  it('the same changes after the first event do not matter', async () => {
    expect(await ledgerOf(one([start, { type: 'brand_new_event' }, ...body.slice(1), md(), ms]))).toEqual(whole);
  });

  // not in the experiment's table: the SDK drops the event name, so an unreadable ping is just an unreadable frame
  it('an unreadable ping fails the turn (the old SDK skipped it unparsed)', async () => {
    const wire = rawFrames(body.map(frame).join(''), 'event: ping\ndata: {not json\n\n', [md(), ms].map(frame).join(''));
    expect(await ledgerOf(wire)).toEqual({ complete: false, text: answered, ledger: 'reserve + settle at the reservation' });
  });

  // the API sends neither of the next two
  it('a frame with no event name is read (the old SDK dropped it)', async () => {
    const wire = rawFrames([start, open(0)].map(frame).join(''), `data: ${JSON.stringify(text(0, 'unnamed'))}\n\n`, [stop(0), md(), ms].map(frame).join(''));
    expect(await ledgerOf(wire)).toEqual({ ...whole, text: [{ type: 'text', text: 'unnamed' }] });
  });

  it('a repeated message_start is read past and changes no usage (the old SDK failed the turn)', async () => {
    const repeated = one([start, start, ...body.slice(1), md(), ms]);
    expect(await ledgerOf(repeated)).toEqual(whole);
    expect((await viaRunChatTurn(repeated, [])).result.usage).toEqual({ ...usage, output_tokens: 50 });
  });

  it('a second message under another id ends the reading there (the old SDK failed the turn): incomplete, settled', async () => {
    expect(await ledgerOf(one([start, starting({ id: 'msg_2' }), ...body.slice(1), md(), ms]))).toEqual(failed);
  });

  // not in the experiment's table: the old SDK also parsed the events itself and failed the turn on what it could not use.
  // Now only the app's mapper reads them, so the answer completes, as on the other providers. The API sends neither.
  it.each(['not json', '{"reason":"judgement"}}', '"x'])('a tool input that cannot be parsed (%s) drops the hand-off only', async (json) => {
    expect(await ledgerOf(one([...body, ...tool(json), md({}, 'tool_use'), ms]))).toEqual(whole);
  });

  it('a delta before any content block is ignored', async () => {
    expect(await ledgerOf(one([start, text(0, 'stray'), ...body.slice(1), md(), ms]))).toEqual(whole);
  });

  it('a cut after message_stop is always complete (the old SDK depended on timing)', async () => {
    expect(await ledgerOf(each([...body, md(), ms], 'cut'))).toEqual(whole);
  });

  // `chat.model_error` kinds only: the old SDK's class names (APIError, AnthropicError) are gone
  it.each<[string, Wire, string[]]>([
    ['HTTP 529', { status: 529 }, ['http_529']],
    ['an error event', one([start, err]), ['StreamErrorEvent']],
    ['an unreadable frame', rawFrames(frame(start), 'event: x\ndata: {bad marker-7731\n\n'), ['UnreadableFrame']],
    ['a broken body', one([start], 'cut'), ['TypeError']],
    ['no connection', { network: true }, ['TypeError']],
    ['a first event outside the schema', one([{ type: 'brand_new_event' }]), ['Error']],
  ])('logs %s by a safe kind', async (_name, wire, kinds) => {
    await viaRunChatTurn(wire, []);
    expect(logSpy.mock.calls.map((c) => (JSON.parse(String(c[0])) as { kind: string }).kind)).toEqual(kinds);
    expectQuietLogs();
  });
});

// ---- the AI SDK hands over every later message_start, whose output_tokens is only a placeholder -------------------------

describe('Claude conformance: nothing after the final usage or the end of the message lowers the bill or changes the answer', () => {
  /** What the handler shows, stores and settles, in USD. */
  async function billed(wire: Wire) {
    const db = makeFakeDb({ docs: async () => docs });
    const handler = createHandler({ db, provider: claude(fakeWire(wire).fetch), now: () => new Date(`${TODAY}T10:00:00.000Z`), env: TEST_ENV });
    const { events } = parseSse(await (await handler(chatRequest({ sessionId: SESSION, message: QUESTION }))).text());
    expect(db.count('release')).toBe(0);
    return { events, saved: db.calls.filter((c) => c.method === 'saveTurn').map((c) => c.args[1]), settled: db.calls.filter((c) => c.method === 'settle').map((c) => c.args[1]) };
  }
  const OUTPUT = 900; // far from the placeholder's 3, and far under the reservation
  const finalUsage = { ...usage, output_tokens: OUTPUT };
  const finalCost = ceilUsd(costUsd(CHAT_CONFIG.prices, finalUsage));
  const answer = [...body, md({ output_tokens: OUTPUT })];
  const again = (id: string): Event => ({ type: 'message_start', message: { ...(start['message'] as object), id } });

  it.each([
    ['the same id', 'msg_1', true],
    ['another id', 'msg_2', false], // the SDK stops reading there, so the end is never seen
  ])('a message_start repeated after message_delta (%s) keeps the final output tokens, and they are settled', async (_name, id, complete) => {
    const wire = one([...answer, again(id), ms]);
    const { result } = await viaRunChatTurn(wire, []);
    expect(result).toMatchObject({ complete, usageFinal: true, usage: finalUsage });
    expect((await billed(wire)).settled).toEqual([finalCost]);
    expectQuietLogs();
  });

  const clean = one([...answer, ms]);
  const second = (id: string): Event[] => [again(id), open(0), cite(0), text(0, ' EXTRA'), stop(0), ...tool('{"reason":"contact_request"}'), md({ output_tokens: 1 }, 'max_tokens'), ms];

  it.each<[string, Event[]]>([
    ['a second message under the same id', second('msg_1')],
    ['a second message under another id', second('msg_2')],
    ['a lower message_delta', [md({ output_tokens: 1, input_tokens: 1, cache_read_input_tokens: 0 }, 'max_tokens')]],
    ['a fallback block', [open(5, { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } })]],
  ])('after message_stop, %s adds nothing to the events, the stored turn or the cost', async (_name, extra) => {
    const wire = one([...answer, ms, ...extra]);
    const want = (await viaRunChatTurn(clean, [])).result;
    expect((await viaRunChatTurn(wire, [])).result).toEqual(want);
    const got = await billed(wire);
    expect(got).toEqual(await billed(clean));
    expect(got.settled).toEqual([finalCost]);
    expectQuietLogs();
  });
});
