// What every adapter must do alike: the translator, the judge marking, the spend ledger and the logs rely on it.
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_CONFIG } from '../config';
import { runChatTurn } from '../run';
import { translateStream } from '../stream';
import { anthropicProvider } from './anthropic';
import { DOCS, adapters, fakeFetch, fixture, frames, input, partsOf, runTurn, sse } from './testkit';
import type { ChatProvider, ProviderPart, TurnInput } from './types';

type Name = 'anthropic' | 'openai' | 'openrouter';
const NAMES: Name[] = ['anthropic', 'openai', 'openrouter'];
const MARKER = ['openai', 'openrouter'] as const;

const claude = (fetch: typeof globalThis.fetch): ChatProvider => anthropicProvider(new Anthropic({ apiKey: 'test-key', baseURL: 'http://127.0.0.1:1', maxRetries: 0, logLevel: 'off', fetch }));
const make = (name: Name, fetch: typeof globalThis.fetch): ChatProvider => (name === 'anthropic' ? claude(fetch) : adapters[name](fetch));
const turnOf = (name: Name): TurnInput => (name === 'anthropic' ? { ...input('openai'), config: { ...CHAT_CONFIG, provider: 'anthropic' } } : input(name));

const named = (events: { type: string }[]) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

const claudeStream = (blocks: object[]) =>
  named([{ type: 'message_start', message: { type: 'message', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } } as { type: string }, ...(blocks as { type: string }[]), { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } } as { type: string }, { type: 'message_stop' }]);
const claudeCited = claudeStream([
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'citations_delta', citation: { type: 'char_location', cited_text: 'x', document_index: 1 } } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Alex.' } },
  { type: 'content_block_stop', index: 0 },
]);
const claudeTool = (json: string) =>
  claudeStream([
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'offer_handoff', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: json } },
    { type: 'content_block_stop', index: 0 },
  ]);

/** A whole answer with one tool call whose arguments are `json`, in each provider's wire format. */
function toolStream(name: Name, json: string): string {
  if (name === 'anthropic') return claudeTool(json);
  if (name === 'openrouter') {
    return frames(
      { id: 'g', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 'offer_handoff', arguments: json } }] }, finish_reason: null }] },
      { id: 'g', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    );
  }
  const item = { id: 'fc_1', type: 'function_call', call_id: 'c', name: 'offer_handoff' };
  return frames(
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
    { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed', arguments: json } },
    { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 9 } } },
  );
}

/** A whole text answer in a marker provider's wire format, one delta per piece. */
function textStream(name: (typeof MARKER)[number], pieces: string[]): string {
  if (name === 'openrouter') return frames(...pieces.map((content) => ({ id: 'g', choices: [{ index: 0, delta: { content }, finish_reason: null }] })), { id: 'g', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  return frames(
    { type: 'response.output_item.added', output_index: 0, item: { id: 'msg_1', type: 'message' } },
    ...pieces.map((delta) => ({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta })),
    { type: 'response.output_item.done', output_index: 0, item: { id: 'msg_1', type: 'message' } },
    { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 9 } } },
  );
}

/** Each text span, with whether a citation arrived inside it; throws for a citation or a text outside any span. */
function spans(parts: ProviderPart[]): { text: string; cited: number[] }[] {
  const out: { text: string; cited: number[] }[] = [];
  let open: { text: string; cited: number[] } | null = null;
  for (const part of parts) {
    if (part.type === 'text_start') {
      expect(open).toBeNull();
      open = { text: '', cited: [] };
    } else if (part.type === 'text_end') {
      expect(open).not.toBeNull();
      out.push(open!);
      open = null;
    } else if (part.type === 'text') {
      expect(open, 'text outside a span').not.toBeNull();
      open!.text += part.text;
    } else if (part.type === 'citation') {
      expect(open, 'a citation outside a span').not.toBeNull();
      open!.cited.push(part.docIndex);
    }
  }
  expect(open).toBeNull();
  return out;
}

async function* each(parts: ProviderPart[]) {
  yield* parts;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(NAMES)('%s adapter conformance', (name) => {
  const cited = () => (name === 'anthropic' ? claudeCited : fixture(`${name}-cited.sse`));

  it('every citation falls between its text_start and text_end', async () => {
    const all = spans(await partsOf(make(name, fakeFetch(() => sse(cited())).fetch), turnOf(name)));
    expect(all.some((s) => s.cited.length > 0)).toBe(true);
    for (const span of all.filter((s) => s.cited.length > 0)) expect(span.text).toMatch(/[\p{L}\p{N}]/u);
  });

  it.each(['not_in_corpus', 'judgement', 'contact_request'])('maps the tool call to the %s hand-off', async (reason) => {
    const parts = await partsOf(make(name, fakeFetch(() => sse(toolStream(name, JSON.stringify({ reason })))).fetch), turnOf(name));
    expect(parts.filter((p) => p.type === 'handoff')).toEqual([{ type: 'handoff', reason }]);
  });

  it.each([
    ['safety_net, which only the server may say', '{"reason":"safety_net"}'],
    ['an unknown reason', '{"reason":"anything"}'],
    ['no reason', '{}'],
    ['a non-object', '"judgement"'],
    ['broken JSON', '{"reason":"judgement"'],
    ['input over the size cap', JSON.stringify({ reason: 'judgement', pad: 'x'.repeat(2048) })],
  ])('drops a hand-off with %s', async (_name, json) => {
    const parts = await partsOf(make(name, fakeFetch(() => sse(toolStream(name, json))).fetch), turnOf(name));
    expect(parts.map((p) => p.type)).not.toContain('handoff');
  });

  it.each([400, 401, 402, 429, 503, 529])('HTTP %i: refused before the stream, one request, released', async (status) => {
    const fake = fakeFetch(() => new Response(JSON.stringify({ error: { type: 'x', code: 'x', message: 'x' } }), { status }));
    const { result } = await runTurn(make(name, fake.fetch), turnOf(name));
    expect(result).toMatchObject({ complete: false, rejectedBeforeStream: true, usage: null });
    expect(fake.sent).toHaveLength(1);
  });

  it('HTTP 500 might be billed: not a refusal, and not retried', async () => {
    const fake = fakeFetch(() => new Response('{"error":{"message":"x"}}', { status: 500 }));
    expect((await runTurn(make(name, fake.fetch), turnOf(name))).result.rejectedBeforeStream).toBe(false);
    expect(fake.sent).toHaveLength(1);
  });
});

// each of these makes the AI SDK (or the app, if it trusted it) invent a status for a call that was accepted
const inBand: Record<(typeof MARKER)[number], [string, string][]> = {
  openai: [
    ['a rate limit error first', frames({ type: 'error', sequence_number: 0, error: { type: 'requests', code: 'rate_limit_exceeded', message: 'slow down' } })],
    ['an overload after response.created', frames({ type: 'response.created', response: { id: 'r', created_at: 1, model: 'm' } }, { type: 'error', sequence_number: 1, code: 'server_overloaded', message: 'busy' })],
    ['an authentication error', frames({ type: 'error', sequence_number: 0, code: '401', message: 'no' })],
    ['response.failed', frames({ type: 'response.failed', sequence_number: 1, response: { error: { code: 'invalid_prompt', message: 'no' } } })],
    ['an error after text', frames({ type: 'response.output_item.added', output_index: 0, item: { id: 'm', type: 'message' } }, { type: 'response.output_text.delta', item_id: 'm', output_index: 0, delta: 'Alex.' }, { type: 'error', sequence_number: 3, code: 'rate_limit_exceeded', message: 'no' })],
    ['a chunk that is not JSON', 'data: {nope\n\n'],
  ],
  openrouter: [
    ['a 429 error first', frames({ error: { code: 429, message: 'slow down' } })],
    ['a keep-alive, then a 503 error', `: OPENROUTER PROCESSING\n\n${frames({ error: { code: 503, message: 'busy' } })}`],
    ['an error after text', frames({ id: 'g', choices: [{ index: 0, delta: { content: 'Alex.' }, finish_reason: null }] }, { error: { code: 402, message: 'no credit' } })],
    ['the documented mid-stream chunk, an error beside choices', frames({ id: 'g', error: { code: 429, message: 'slow down' }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] })],
    ['a first chunk that is not a tool call', frames({ id: 'g', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: {} }] }, finish_reason: null }] })],
    ['a chunk that is not JSON', 'data: {nope\n\n'],
  ],
};

describe.each(MARKER)('%s: a failure inside a 200 stream', (name) => {
  it.each(inBand[name])('%s is never a refusal: the reservation is settled', async (_label, stream) => {
    for (const cut of [false, true]) {
      const fake = fakeFetch(() => sse(stream, { cut }));
      const { result } = await runTurn(adapters[name](fake.fetch), input(name));
      expect(result, `cut ${cut}`).toMatchObject({ complete: false, rejectedBeforeStream: false, usageFinal: false });
      expect(fake.sent).toHaveLength(1);
    }
  });

  it('a thrown error carries no status, no cause and nothing from the request or the reply', async () => {
    for (const [respond, status] of [
      [() => sse(frames({ type: 'error', sequence_number: 0, code: 'rate_limit_exceeded', message: 'echo marker-7731' })), undefined],
      [() => new Response('{"error":{"message":"echo marker-7731 Corpus body"}}', { status: 429 }), 429],
      [() => sse('', { cut: true }), undefined],
    ] as const) {
      let thrown: unknown;
      let parts: ProviderPart[] = [];
      try {
        parts = await partsOf(adapters[name](fakeFetch(respond).fetch), input(name));
      } catch (error) {
        thrown = error;
      }
      if (thrown === undefined) {
        // OpenRouter reports these inside the stream: the part carries nothing either
        expect(JSON.stringify(parts)).not.toMatch(/marker-7731|Corpus body/);
        continue;
      }
      expect((thrown as { status?: unknown }).status).toBe(status);
      expect((thrown as Error).message).toBe('model call failed');
      expect((thrown as Error).cause).toBeUndefined();
      expect(`${(thrown as Error).stack ?? ''} ${JSON.stringify(thrown)}`).not.toMatch(/marker-7731|Corpus body/);
    }
  });

  it('logs nothing from the request or the reply, whatever fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const failures = [() => new Response('{"error":{"message":"echo marker-7731 Corpus body"}}', { status: 429 }), ...inBand[name].map(([, s]) => () => sse(s)), () => new Response(null, { status: 200 })];
    for (const respond of failures) await runTurn(adapters[name](fakeFetch(respond).fetch), input(name));
    for (const spy of [error, warn, info]) expect(spy).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toMatch(/marker-7731|Corpus body|test-key/);
  });

  it('a network failure is one attempt with no status', async () => {
    let requests = 0;
    const adapter = adapters[name](async () => {
      requests++;
      throw new TypeError('fetch failed', { cause: new Error('ECONNRESET') });
    });
    expect((await runTurn(adapter, input(name))).result).toMatchObject({ complete: false, rejectedBeforeStream: false });
    expect(requests).toBe(1);
  });

  it('aborting ends the call and cancels the response body', async () => {
    let cancelled = false;
    const first = name === 'openai' ? textStream(name, ['Alex']).split('data: {"type":"response.output_item.done"')[0]! : textStream(name, ['Alex']).split('\n\n')[0] + '\n\n';
    const controller = new AbortController();
    const adapter = adapters[name](fakeFetch(() => sse(first, { hang: true, onCancel: () => (cancelled = true) })).fetch);
    const it = adapter.stream(input(name), controller.signal)[Symbol.asyncIterator]();
    expect((await it.next()).done).toBe(false);
    controller.abort();
    await it.return?.();
    await vi.waitFor(() => expect(cancelled).toBe(true));
  });

  it('aborting before any output ends the call: its signal reaches fetch, and nothing is released', async () => {
    let signal: AbortSignal | undefined;
    // like a real fetch: the body fails when the request's signal aborts
    const adapter = adapters[name](async (_url, init) => {
      signal = init?.signal ?? undefined;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(': keep-alive\n\n'));
          signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
        },
      });
      return new Response(body, { status: 200 });
    });
    const caller = new AbortController();
    const turn = input(name);
    const gen = runChatTurn({ provider: adapter, docs: turn.docs, history: [], question: turn.question, cfg: turn.config, today: turn.today, signal: caller.signal });
    const first = gen.next();
    await vi.waitFor(() => expect(signal).toBeDefined());
    caller.abort();
    let step = await first;
    while (!step.done) step = await gen.next();
    expect(step.value).toMatchObject({ complete: false, rejectedBeforeStream: false, usageFinal: false });
    expect(signal!.aborted).toBe(true);
  });

  it('a marker cites only the sentence it follows, however the text is split', async () => {
    const text = 'Alex ships often. Alex works at Acme.[[experience-acme]] Version 3.5 of Node.js shipped. [[profile]]\n- A list line[[profile]]\n- Another\n[[experience-acme]]';
    const expected = [
      { text: 'Alex ships often. ', cited: [] },
      { text: 'Alex works at Acme. ', cited: [0] },
      { text: 'Version 3.5 of Node.js shipped. \n', cited: [1] },
      { text: '- A list line\n', cited: [1] },
      { text: '- Another\n', cited: [0] },
    ];
    for (const pieces of [[text], [...text], text.match(/.{1,7}/gsu)!]) {
      const parts = await partsOf(adapters[name](fakeFetch(() => sse(textStream(name, pieces))).fetch), input(name));
      expect(spans(parts)).toEqual(expected);
    }
  });

  it('a sentence that starts with punctuation, like .NET, is still its own sentence', async () => {
    const parts = await partsOf(adapters[name](fakeFetch(() => sse(textStream(name, ['Alex ships often. .NET is used.[[profile]]']))).fetch), input(name));
    expect(spans(parts)).toEqual([
      { text: 'Alex ships often. ', cited: [] },
      { text: '.NET is used.', cited: [1] },
    ]);
  });

  it('a marker before any text waits for it, and one with no text to cite is dropped', async () => {
    const run = async (text: string) => partsOf(adapters[name](fakeFetch(() => sse(textStream(name, [...text]))).fetch), input(name));
    expect(spans(await run('[[profile]] Alex. Next.'))).toEqual([
      { text: ' Alex. ', cited: [1] },
      { text: 'Next.', cited: [] },
    ]);
    for (const text of ['[[profile]][[experience-acme]]', ' - [[profile]]\n']) {
      const parts = await run(text);
      expect(parts.map((p) => p.type), text).not.toContain('citation');
      const events = [];
      for await (const event of translateStream(each(parts), DOCS)) events.push(event);
      expect(events.at(-1), text).toEqual({ type: 'handoff', reason: 'safety_net' });
    }
  });

  it('keeps an emoji whole', async () => {
    const parts = await partsOf(adapters[name](fakeFetch(() => sse(textStream(name, ['Alex 🎉 ships.[[profile]]']))).fetch), input(name));
    expect(parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))).toEqual(['Alex 🎉 ships.']);
  });
});
