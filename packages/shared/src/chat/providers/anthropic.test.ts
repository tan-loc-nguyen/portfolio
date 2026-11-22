// The Claude adapter against the ChatProvider contract; what it makes of each event is also covered by stream.test.ts.
import { describe, expect, it, vi } from 'vitest';
import type { CorpusDoc } from '../../corpus/schema';
import { CHAT_CONFIG } from '../config';
import { buildMessagesRequest } from '../prompt';
import { translateStream } from '../stream';
import { anthropicMapper, anthropicProvider } from './anthropic';
import type { ProviderPart, TurnInput } from './types';

const docs = [
  {
    slug: 'profile',
    type: 'profile',
    title: 'Profile',
    url: null,
    frontmatter: { type: 'profile', title: 'Profile', name: 'Alex', tagline: 't', email: 'a@example.com', links: { github: 'https://github.com/a', linkedin: 'https://linkedin.com/in/a' }, example_questions: ['q'] },
    body: 'Body.',
  },
] satisfies CorpusDoc[];
const input: TurnInput = { docs, history: [], question: 'q', today: '2026-11-17', config: CHAT_CONFIG };

const textStart = { type: 'content_block_start', index: 0, content_block: { type: 'text' } };
const blockStop = { type: 'content_block_stop', index: 0 };

describe('anthropicMapper', () => {
  it('gives at least one part for every event, so each one resets the idle timer and counts as the stream starting', () => {
    const map = anthropicMapper();
    const quiet = [
      null,
      { type: 'brand_new_event' },
      { type: 'message_start' },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'x' } },
      blockStop,
    ];
    for (const event of quiet) expect(map(event), JSON.stringify(event)).toEqual([{ type: 'activity' }]);
  });

  it('opens and closes text blocks only', () => {
    const map = anthropicMapper();
    expect(map(textStart)).toEqual([{ type: 'text_start' }]);
    expect(map(blockStop)).toEqual([{ type: 'text_end' }]);
    expect(map(blockStop)).toEqual([{ type: 'activity' }]);
  });

  it('puts a fallback before the final usage of the same event: a cost is never taken as known without it', () => {
    const parts = anthropicMapper()({ type: 'message_delta', delta: {}, usage: { output_tokens: 5, iterations: [{ type: 'fallback_message' }] } });
    expect(parts).toEqual([{ type: 'fallback' }, { type: 'usage', usage: { input_tokens: 0, output_tokens: 5 }, final: true }]);
  });

  it.each([
    ['end_turn', true],
    ['max_tokens', false],
    [null, false],
  ])('ends only at message_stop: stop reason %s is finished %s', (reason, finished) => {
    const map = anthropicMapper();
    expect(map({ type: 'message_delta', delta: { stop_reason: reason } }).map((p) => p.type)).not.toContain('end');
    expect(map({ type: 'message_stop' })).toEqual([{ type: 'end', finished }]);
  });
});

describe('anthropicProvider', () => {
  const client = (stream: (...args: unknown[]) => unknown) => anthropicProvider({ beta: { messages: { stream } } } as never);

  it('requestText is the request as sent', () => {
    expect(client(vi.fn()).requestText(input)).toBe(JSON.stringify(buildMessagesRequest(docs, [], 'q', CHAT_CONFIG, '2026-11-17')));
  });

  it('calls nothing before the first read', () => {
    const stream = vi.fn();
    client(stream).stream(input, new AbortController().signal);
    expect(stream).not.toHaveBeenCalled();
  });

  it('throws at once for a request that cannot be built', () => {
    const stream = vi.fn();
    expect(() => client(stream).stream({ ...input, today: '2026-02-30' }, new AbortController().signal)).toThrow(/today/);
    expect(stream).not.toHaveBeenCalled();
  });

  it('passes the SDK error through as it is (its status decides whether the reservation is released)', async () => {
    const error = Object.assign(new Error('x'), { status: 529 });
    const parts = client(() => {
      throw error;
    }).stream(input, new AbortController().signal);
    await expect(parts[Symbol.asyncIterator]().next()).rejects.toBe(error);
  });
});

describe('translateStream: parts from any provider', () => {
  async function run(parts: ProviderPart[]) {
    const gen = translateStream(
      (async function* () {
        yield* parts;
      })(),
      docs,
    );
    const events = [];
    let step = await gen.next();
    for (; !step.done; step = await gen.next()) events.push(step.value);
    return { events, result: step.value };
  }

  it('a citation may arrive after its text, with no block parts at all', async () => {
    const { events, result } = await run([
      { type: 'text', text: 'Alex.' },
      { type: 'citation', docIndex: 0, citedText: 'Profile' },
      { type: 'end', finished: true },
    ]);
    expect(events.map((e) => e.type)).toEqual(['text', 'citation']);
    expect(result).toMatchObject({ complete: true, citations: 1, usage: null, usageFinal: false });
  });

  it.each([-1, 0.5, 1, Number.NaN, 'length'])('a citation with document index %s is dropped, so the safety net fires', async (docIndex) => {
    const { events } = await run([{ type: 'citation', docIndex: docIndex as number, citedText: 'x' }, { type: 'end', finished: true }]);
    expect(events).toEqual([{ type: 'handoff', reason: 'safety_net' }]);
  });

  it('only the first handoff counts', async () => {
    const { events, result } = await run([{ type: 'handoff', reason: 'judgement' }, { type: 'handoff', reason: 'contact_request' }, { type: 'end', finished: true }]);
    expect(events).toEqual([{ type: 'handoff', reason: 'judgement' }]);
    expect(result.handoff).toBe('judgement');
  });

  it('without an end part the answer is incomplete', async () => {
    const { events, result } = await run([{ type: 'text', text: 'a' }]);
    expect(events).toEqual([{ type: 'text', text: 'a' }]);
    expect(result.complete).toBe(false);
  });
});
