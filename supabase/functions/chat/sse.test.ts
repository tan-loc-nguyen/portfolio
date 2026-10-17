import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatEventSchema } from '@portfolio/shared/chat';
import { createSseWriter } from './sse.ts';

const decoder = new TextDecoder();

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out += decoder.decode(value, { stream: true });
  }
}

describe('createSseWriter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('serialises events as `data: <json>\\n\\n`, in order, each valid against ChatEventSchema', async () => {
    const w = createSseWriter();
    w.send({ type: 'text', text: 'Hi\nthere "x"' });
    w.send({ type: 'notice', kind: 'empty' });
    w.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    w.close();
    const raw = await drain(w.stream);
    const frames = raw.split('\n\n').filter(Boolean);
    expect(frames).toHaveLength(3);
    for (const f of frames) {
      expect(f.startsWith('data: ')).toBe(true);
      expect(f.slice(6)).not.toContain('\n'); // one line per event, newlines escaped by JSON
      ChatEventSchema.parse(JSON.parse(f.slice(6)));
    }
    expect(JSON.parse(frames[0]!.slice(6))).toEqual({ type: 'text', text: 'Hi\nthere "x"' });
    expect(raw.endsWith('\n\n')).toBe(true);
  });

  it('refuses an event that does not match the shared schema (a contract bug must not reach the wire)', () => {
    const w = createSseWriter();
    expect(() => w.send({ type: 'notice', kind: 'bogus' } as never)).toThrow();
    expect(() => w.send({ type: 'text', text: 'x', extra: 1 } as never)).toThrow();
  });

  it('send after close is a no-op, close is idempotent', async () => {
    const w = createSseWriter();
    w.send({ type: 'text', text: 'a' });
    w.close();
    w.send({ type: 'text', text: 'b' });
    w.close();
    expect(await drain(w.stream)).toBe('data: {"type":"text","text":"a"}\n\n');
    expect(w.isClosed()).toBe(true);
  });

  it('writes `: ping` comments on the heartbeat interval and stops them on close', async () => {
    const w = createSseWriter();
    w.startHeartbeat(5000);
    await vi.advanceTimersByTimeAsync(4999);
    w.send({ type: 'text', text: 'x' });
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(5000);
    w.close();
    await vi.advanceTimersByTimeAsync(20000);
    expect(await drain(w.stream)).toBe('data: {"type":"text","text":"x"}\n\n: ping\n\n: ping\n\n');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('startHeartbeat twice keeps a single timer; after close it starts none', () => {
    const w = createSseWriter();
    w.startHeartbeat(1000);
    w.startHeartbeat(1000);
    expect(vi.getTimerCount()).toBe(1);
    w.close();
    expect(vi.getTimerCount()).toBe(0);
    w.startHeartbeat(1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a reader that cancels closes the writer, stops the heartbeat and runs onCancel once', async () => {
    const onCancel = vi.fn();
    const w = createSseWriter({ onCancel });
    w.startHeartbeat(1000);
    const reader = w.stream.getReader();
    await reader.cancel();
    expect(w.isClosed()).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(() => w.send({ type: 'text', text: 'late' })).not.toThrow();
    w.close();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('a normal close does not run onCancel', async () => {
    const onCancel = vi.fn();
    const w = createSseWriter({ onCancel });
    w.close();
    await drain(w.stream);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('does not pile up heartbeats while the consumer is not reading, but never drops events', async () => {
    const w = createSseWriter();
    w.startHeartbeat(1000);
    await vi.advanceTimersByTimeAsync(1000 * 500); // nobody reads
    w.send({ type: 'done', complete: true, retryable: false, visitorMessages: 1 });
    w.close();
    const raw = await drain(w.stream);
    expect(raw.split(': ping\n\n').length - 1).toBeLessThanOrEqual(64);
    expect(raw.endsWith('data: {"type":"done","complete":true,"retryable":false,"visitorMessages":1}\n\n')).toBe(true);
  });
});
