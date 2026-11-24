// The safeguards of the one model call: one possibly-billed request, and a body that is never left open.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_CONFIG } from '../config';
import { callModel } from './modelCall';
import type { ModelCall } from './modelCall';
import { claude, frames, input, sse } from './testkit';
import type { ProviderPart, TurnInput } from './types';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => vi.unstubAllGlobals());

const turn: TurnInput = { ...input('openai'), config: { ...CHAT_CONFIG, provider: 'anthropic' } };
const opening = frames(
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Alex.' } },
);

/** A body that sends `text`, then stays open. Like no real `fetch`, it ignores the signal: only a cancel ends it. */
function openBody(text: string) {
  const body = { cancelled: false };
  const provider = claude(async () => sse(text, { hang: true, onCancel: () => (body.cancelled = true) }));
  return { body, provider };
}

async function readUntilText(parts: AsyncIterator<ProviderPart>): Promise<void> {
  for (;;) {
    const step = await parts.next();
    if (step.done === true) throw new Error('ended before any text');
    if (step.value.type === 'text') return;
  }
}

describe('an open body is cancelled, though the signal never aborts', () => {
  it('when a bad frame ends the turn mid-stream', async () => {
    const { body, provider } = openBody(`${opening}event: content_block_delta\ndata: {not json\n\n`);
    const signal = new AbortController().signal;
    await expect(async () => {
      for await (const part of provider.stream(turn, signal)) void part;
    }).rejects.toMatchObject({ name: 'UnreadableFrame' });
    expect(signal.aborted).toBe(false);
    await vi.waitFor(() => expect(body.cancelled).toBe(true));
  });

  it('when the reader stops early', async () => {
    const { body, provider } = openBody(opening);
    const parts = provider.stream(turn, new AbortController().signal)[Symbol.asyncIterator]();
    await readUntilText(parts);
    await parts.return?.();
    await vi.waitFor(() => expect(body.cancelled).toBe(true));
  });
});

describe('abort', () => {
  it('ends a pending read and cancels the body, even when the transport ignores the signal', async () => {
    const { body, provider } = openBody(opening);
    const controller = new AbortController();
    const parts = provider.stream(turn, controller.signal)[Symbol.asyncIterator]();
    await readUntilText(parts);
    const pending = parts.next().then(
      () => 'ended',
      () => 'ended',
    );
    controller.abort();
    const waited = new Promise((resolve) => setTimeout(() => resolve('still reading'), 500));
    expect(await Promise.race([pending, waited])).toBe('ended');
    await vi.waitFor(() => expect(body.cancelled).toBe(true));
  });
});

describe('one possibly-billed attempt', () => {
  it('a model that calls fetch twice is refused the second time: one request reaches the transport', async () => {
    const send = vi.fn(async () => new Response(''));
    const createModel: ModelCall['createModel'] = (_id, fetch) => ({
      async doStream() {
        await fetch('http://127.0.0.1:1');
        await fetch('http://127.0.0.1:1');
        return { stream: new ReadableStream({ start: (c) => c.close() }) };
      },
    });
    const call = callModel({ modelId: 'm', createModel, options: { prompt: [] }, send, signal: new AbortController().signal }, async function* () {});
    await expect(call.next()).rejects.toMatchObject({ message: 'model call failed', status: undefined });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
