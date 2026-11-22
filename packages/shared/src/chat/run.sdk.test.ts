// What the chat relies on from the REAL SDK over a fake `fetch`: which failures prove nothing was billed, and one request per turn.
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDoc } from '../corpus/schema';
import { CHAT_CONFIG } from './config';
import { anthropicProvider } from './providers/anthropic';
import { runChatTurn } from './run';
import type { TurnResult } from './run';

const docs: CorpusDoc[] = [
  {
    slug: 'profile',
    type: 'profile',
    title: 'Profile',
    url: null,
    frontmatter: { type: 'profile', title: 'Profile', name: 'Alex', tagline: 't', email: 'a@example.com', links: { github: 'https://github.com/a', linkedin: 'https://linkedin.com/in/a' }, example_questions: ['q'] },
    body: 'Body.',
  },
];

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const startFrame = frame('message_start', { type: 'message_start', message: { type: 'message', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 3 } } });
const deltaFrame = frame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } });
const errorFrame = frame('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
const pingFrame = frame('ping', { type: 'ping' });

/** A 200 event stream that sends `frames`, then closes, or fails when `cut`. */
function sse(frames: string[], cut = false): Response {
  const queue = frames.map((f) => new TextEncoder().encode(f));
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next !== undefined) controller.enqueue(next);
      else if (cut) controller.error(new TypeError('terminated'));
      else controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function turn(respond: () => Response): Promise<{ result: TurnResult; requests: number }> {
  let requests = 0;
  const client = new Anthropic({
    apiKey: 'test-key',
    maxRetries: 0,
    logLevel: 'off',
    baseURL: 'http://127.0.0.1:1',
    fetch: async () => {
      requests++;
      return respond();
    },
  });
  const gen = runChatTurn({ provider: anthropicProvider(client), docs, history: [], question: 'q', cfg: CHAT_CONFIG, today: '2026-11-17' });
  let step = await gen.next();
  while (!step.done) step = await gen.next();
  return { result: step.value, requests };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the real Anthropic SDK', () => {
  it.each([529, 429, 401])('HTTP %i: refused before the stream, one request (no retry)', async (status) => {
    const { result, requests } = await turn(() => new Response(JSON.stringify({ type: 'error', error: { type: 'x', message: 'x' } }), { status }));
    expect(result).toMatchObject({ complete: false, rejectedBeforeStream: true, usage: null });
    expect(requests).toBe(1);
  });

  it.each([
    ['an error event first', [errorFrame]],
    ['a ping, then an error event', [pingFrame, errorFrame]],
  ])('HTTP 200 and %s: it might be billed, so it is NOT a refusal', async (_name, frames) => {
    const { result, requests } = await turn(() => sse(frames));
    expect(result).toMatchObject({ complete: false, rejectedBeforeStream: false, usageFinal: false });
    expect(requests).toBe(1);
  });

  it.each([
    ['the connection is cut', true],
    ['the stream closes early', false],
  ])('message_delta is read, then %s: the usage is final', async (_name, cut) => {
    const { result } = await turn(() => sse([startFrame, deltaFrame], cut));
    expect(result).toMatchObject({ complete: false, usageFinal: true, usage: { input_tokens: 10, output_tokens: 9 }, rejectedBeforeStream: false });
  });

  it('an error event after message_delta keeps the final usage', async () => {
    const { result } = await turn(() => sse([startFrame, deltaFrame, errorFrame]));
    expect(result).toMatchObject({ complete: false, usageFinal: true });
  });
});
