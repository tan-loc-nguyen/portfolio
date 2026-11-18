import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@portfolio/shared';
import { LIMITS } from '@portfolio/shared';
import { PING, enc, frame, liveResponse, randomChunks, seeded } from '../../test-support/chat-kit';
import { ChatController, STORAGE_KEYS, type StorageLike } from './ChatController';
import type { UiMessage } from './chatReducer';

const ENDPOINT = 'https://fn.example/functions/v1/chat';
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../e2e/fixtures/${name}.sse`, import.meta.url)));
const done = (complete = true, retryable = false, visitorMessages = 1): ChatEvent => ({ type: 'done', complete, retryable, visitorMessages });
const text = (t: string): ChatEvent => ({ type: 'text', text: t });

let uuidCounter = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`;

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const storage: StorageLike & { map: Map<string, string>; sets: number } = {
    map,
    sets: 0,
    getItem: (k) => map.get(k) ?? null,
    setItem(k, v) {
      storage.sets++;
      map.set(k, v);
    },
  };
  return storage;
}

const throwingStorage: StorageLike = {
  getItem() {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem() {
    throw new DOMException('quota', 'QuotaExceededError');
  },
};

type Live = ReturnType<typeof liveResponse>;

function setup(options: { storage?: StorageLike | null; endpoint?: string | undefined } = {}) {
  const lives: Live[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    const live = liveResponse(init);
    lives.push(live);
    return live.response;
  });
  const storage = options.storage === undefined ? memoryStorage() : options.storage;
  const chat = new ChatController({
    endpoint: 'endpoint' in options ? options.endpoint : ENDPOINT,
    fetch: fetchFn as unknown as typeof fetch,
    storage,
    randomUUID: uuid,
  });
  return { chat, fetchFn, calls, lives, storage };
}

/** Lets pending promise chains (fetch, stream reads) run; fake timers do not advance. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

async function feed(live: Live, ...chunks: (string | ChatEvent | Uint8Array)[]) {
  for (const c of chunks) {
    live.ctl.push(typeof c === 'string' || c instanceof Uint8Array ? c : frame(c));
    await settle();
  }
}

beforeEach(() => {
  uuidCounter = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('send: request shape', () => {
  it('POSTs {sessionId, message} as JSON with the safe fetch options and starts streaming', async () => {
    const { chat, fetchFn, calls } = setup();
    chat.send('  What did Alex do?  ');
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({ sessionId: chat.getSnapshot().sessionId, message: 'What did Alex do?' });
    expect(chat.getSnapshot().status).toBe('streaming');
    expect(chat.getSnapshot().messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'What did Alex do?'],
      ['assistant', ''],
    ]);
  });

  it('ignores empty and whitespace-only messages without any notice', async () => {
    const { chat, fetchFn } = setup();
    chat.send('');
    chat.send('   \n\t ');
    await settle();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: null, messages: [] });
  });
});

describe('send: double submit (Review Focus 1)', () => {
  it('two rapid sends in the same tick make exactly one fetch', async () => {
    const { chat, fetchFn } = setup();
    chat.send('one');
    chat.send('two');
    chat.send('three');
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(chat.getSnapshot().messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['one']);
  });

  it('a send while streaming is ignored, also after some text arrived', async () => {
    const { chat, fetchFn, lives } = setup();
    chat.send('one');
    await settle();
    await feed(lives[0]!, text('partial'));
    chat.send('two');
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(chat.getSnapshot().messages.at(-1)?.text).toBe('partial');
  });

  it('a send is accepted again once the turn is done', async () => {
    const { chat, fetchFn, lives } = setup();
    chat.send('one');
    await settle();
    await feed(lives[0]!, text('a'), done());
    expect(chat.getSnapshot().status).toBe('idle');
    chat.send('two');
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('send: message length (code points, like the server)', () => {
  it('blocks one code point over the limit locally with a too_long notice and no request', async () => {
    const { chat, fetchFn } = setup();
    chat.send('x'.repeat(LIMITS.maxMessageChars + 1));
    await settle();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(chat.getSnapshot()).toMatchObject({ lastNotice: 'too_long', status: 'idle', messages: [] });
  });

  it('allows exactly the limit in code points', async () => {
    const { chat, fetchFn } = setup();
    chat.send('x'.repeat(LIMITS.maxMessageChars));
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('counts an emoji as one code point: the limit in emoji passes, one more is blocked', async () => {
    const a = setup();
    a.chat.send('😀'.repeat(LIMITS.maxMessageChars));
    await settle();
    expect(a.fetchFn).toHaveBeenCalledTimes(1);
    const b = setup();
    b.chat.send('😀'.repeat(LIMITS.maxMessageChars + 1));
    await settle();
    expect(b.fetchFn).not.toHaveBeenCalled();
    expect(b.chat.getSnapshot().lastNotice).toBe('too_long');
  });

  it('counts the trimmed text, so surrounding whitespace does not push a message at the limit over', async () => {
    const { chat, fetchFn } = setup();
    chat.send(`  ${'y'.repeat(LIMITS.maxMessageChars)}  \n`);
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('a later valid send clears the local notice', async () => {
    const { chat } = setup();
    chat.send('x'.repeat(LIMITS.maxMessageChars + 1));
    chat.send('fine');
    await settle();
    expect(chat.getSnapshot().lastNotice).toBeNull();
  });
});

describe('streaming the recorded transcripts', () => {
  it('cited-answer: text, four citations, done', async () => {
    const { chat, lives } = setup();
    chat.send('What was Alex role at Acme?');
    await settle();
    const bytes = fixture('cited-answer');
    for (const chunk of randomChunks(bytes, seeded(7), 120)) {
      lives[0]!.ctl.push(chunk);
      await settle();
    }
    const snap = chat.getSnapshot();
    expect(snap.status).toBe('idle');
    const answer = snap.messages.at(-1)!;
    expect(answer.complete).toBe(true);
    expect(answer.citations.map((c) => c.n)).toEqual([1, 2, 3, 4]);
    expect(answer.text.startsWith('Alex worked as a Senior Software Engineer at Acme.')).toBe(true);
    expect(snap.handoff).toBe(false);
  });

  it('handoff: sets the flag and the reason', async () => {
    const { chat, lives } = setup();
    chat.send('Did Alex work at Google?');
    await settle();
    await feed(lives[0]!, fixture('handoff'));
    expect(chat.getSnapshot()).toMatchObject({ handoff: true, handoffReason: 'not_in_corpus', status: 'idle' });
    expect(chat.getSnapshot().messages.at(-1)?.complete).toBe(true);
  });

  it('session-limit: closes the chat and a later send makes no request', async () => {
    const { chat, lives, fetchFn } = setup();
    chat.send('one more');
    await settle();
    await feed(lives[0]!, fixture('session-limit'));
    expect(chat.getSnapshot()).toMatchObject({ status: 'closed', lastNotice: 'session_limit' });
    expect(chat.getSnapshot().messages.map((m) => m.role)).toEqual(['user']);
    chat.send('please');
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('spend_cap also closes; rate_limited and busy do not', async () => {
    for (const [kind, status] of [['spend_cap', 'closed'], ['rate_limited', 'idle'], ['busy', 'idle']] as const) {
      const { chat, lives } = setup();
      chat.send('q');
      await settle();
      await feed(lives[0]!, { type: 'notice', kind }, done(false));
      expect(chat.getSnapshot()).toMatchObject({ status, lastNotice: kind });
    }
  });

  it('done complete=false after partial text keeps the partial answer, incomplete', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('part'), { type: 'notice', kind: 'unavailable' }, done(false, true));
    const snap = chat.getSnapshot();
    expect(snap.messages.at(-1)).toMatchObject({ text: 'part', complete: false });
    expect(snap).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
  });

  it('nudge sets the flag', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), { type: 'notice', kind: 'nudge' }, done());
    expect(chat.getSnapshot().nudge).toBe(true);
  });

  it('frames after done are ignored and the connection is released without waiting for the server to close', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), done(), text('late'), { type: 'notice', kind: 'session_limit' });
    const snap = chat.getSnapshot();
    expect(snap.messages.at(-1)).toMatchObject({ text: 'a', complete: true });
    expect(snap).toMatchObject({ status: 'idle', lastNotice: null });
    expect(lives[0]!.ctl.finished).toBe(true);
  });

  it('skips invalid frames but still completes on done', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, 'data: {oops\n\n', 'data: {"type":"mystery"}\n\n', text('ok'), done());
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'ok', complete: true });
  });

  it('logs a skipped frame without its content', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, 'data: {"type":"mystery","secret":"hunter2"}\n\n', 'data: {oops hunter2\n\n', text('ok'), done());
    expect(warn.mock.calls.map((c) => c.join(' '))).toEqual(['chat: skipped an invalid stream frame (schema)', 'chat: skipped an invalid stream frame (json)']);
    warn.mockRestore();
  });

  it('a done frame with an extra field still completes the answer (server one deploy ahead)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('ok'), 'data: {"type":"done","complete":true,"retryable":false,"visitorMessages":1,"newField":"x"}\n\n');
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: null });
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'ok', complete: true });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('client timeout (D32): 15 s without any bytes', () => {
  it('silence for 15 s marks the answer incomplete, notices unavailable (retryable) and aborts the request', async () => {
    const { chat, lives, calls } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('part'));
    await vi.advanceTimersByTimeAsync(LIMITS.clientTimeoutMs - 1);
    expect(chat.getSnapshot().status).toBe('streaming');
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    const snap = chat.getSnapshot();
    expect(snap.status).toBe('idle');
    expect(snap.messages.at(-1)).toMatchObject({ text: 'part', complete: false });
    expect(snap).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: true });
    expect((calls[0]!.init.signal as AbortSignal).aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pings every 5 s for 40 s keep the connection alive; the answer then completes', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(LIMITS.heartbeatMs);
      lives[0]!.ctl.push(PING);
      await settle();
      expect(chat.getSnapshot().status).toBe('streaming');
    }
    await feed(lives[0]!, text('late answer'), done());
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'late answer', complete: true });
    expect(chat.getSnapshot().lastNotice).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a ping that arrives in the same chunk as nothing else still resets the timer (comment-only bytes)', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await vi.advanceTimersByTimeAsync(14_000);
    await feed(lives[0]!, PING);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(chat.getSnapshot().status).toBe('streaming');
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(chat.getSnapshot().lastNotice).toBe('unavailable');
  });

  it('counts from the request: no response at all for 15 s is a timeout too', async () => {
    const { chat, fetchFn, calls } = setup();
    fetchFn.mockImplementationOnce((_url, init) => {
      calls.push({ url: '', init: init! });
      return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    });
    chat.send('q');
    await vi.advanceTimersByTimeAsync(LIMITS.clientTimeoutMs);
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the response headers count as bytes: 10 s to get them, then 10 s of silence is not yet a timeout', async () => {
    const { chat, fetchFn, lives } = setup();
    let release!: () => void;
    fetchFn.mockImplementationOnce(async (_u, init) => {
      await new Promise<void>((r) => (release = r));
      const live = liveResponse(init);
      lives.push(live);
      return live.response;
    });
    chat.send('q');
    await vi.advanceTimersByTimeAsync(10_000);
    release();
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chat.getSnapshot().status).toBe('streaming');
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(chat.getSnapshot().lastNotice).toBe('unavailable');
  });

  it('still times out when the fetch implementation ignores the abort signal', async () => {
    const { chat, fetchFn } = setup();
    const ctl = new ReadableStream<Uint8Array>({});
    fetchFn.mockResolvedValueOnce(new Response(ctl, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    chat.send('q');
    await settle();
    await vi.advanceTimersByTimeAsync(LIMITS.clientTimeoutMs);
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
  });
});

describe('failures become `unavailable`', () => {
  it('a network failure (TypeError) is retryable and leaks nothing', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockRejectedValueOnce(new TypeError('Failed to fetch https://secret.internal/x'));
    chat.send('q');
    await settle();
    const snap = chat.getSnapshot();
    expect(snap).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
    expect(JSON.stringify(snap)).not.toContain('secret.internal');
    expect(snap.messages.map((m) => m.role)).toEqual(['user']);
  });

  it('a synchronous throw from fetch is handled the same way', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockImplementationOnce(() => {
      throw new TypeError('bad');
    });
    chat.send('q');
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
  });

  it.each([400, 403, 404, 405, 413, 415])('HTTP %i is not retryable', async (status) => {
    const { chat, fetchFn } = setup();
    fetchFn.mockResolvedValueOnce(new Response('{"error":"forbidden","detail":"LEAKED-BODY"}', { status }));
    chat.send('q');
    await settle();
    const snap = chat.getSnapshot();
    expect(snap).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: false });
    expect(JSON.stringify(snap)).not.toContain('LEAKED-BODY');
  });

  it.each([408, 429, 500, 502, 503, 504])('HTTP %i is retryable', async (status) => {
    const { chat, fetchFn } = setup();
    fetchFn.mockResolvedValueOnce(new Response('oops LEAKED-BODY', { status }));
    chat.send('q');
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: true });
    expect(JSON.stringify(chat.getSnapshot())).not.toContain('LEAKED-BODY');
  });

  it('a 200 that is not an event stream (a wrong URL answering HTML) is unavailable and not retryable', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockResolvedValueOnce(new Response('<html>LEAKED-BODY</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    chat.send('q');
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: false });
    expect(JSON.stringify(chat.getSnapshot())).not.toContain('LEAKED-BODY');
  });

  it('a 200 with no body is unavailable (retryable)', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockResolvedValueOnce(new Response(null, { status: 200 }));
    chat.send('q');
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ lastNotice: 'unavailable', unavailableRetryable: true });
  });

  it('a stream that ends without done is incomplete + unavailable (retryable), partial text kept', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('half an ans'));
    lives[0]!.ctl.close();
    await settle();
    const snap = chat.getSnapshot();
    expect(snap.messages.at(-1)).toMatchObject({ text: 'half an ans', complete: false });
    expect(snap).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a connection that errors mid-stream is the same', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('half'));
    lives[0]!.ctl.error(new TypeError('network error'));
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: true });
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'half', complete: false });
  });

  it('an oversize frame aborts the stream: unavailable, not retryable, connection cancelled', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, 'data: ' + 'x'.repeat(70_000));
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: false });
    expect(lives[0]!.ctl.finished).toBe(true);
  });

  it('a missing endpoint is unavailable (not retryable) without any request', async () => {
    const { chat, fetchFn } = setup({ endpoint: undefined });
    chat.send('q');
    await settle();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: 'unavailable', unavailableRetryable: false });
  });
});

describe('retry() (user-initiated only; each retry costs a message slot)', () => {
  it('after a retryable failure resends the last question once, replacing the failed exchange', async () => {
    const { chat, lives, calls, fetchFn } = setup();
    chat.send('first');
    await settle();
    await feed(lives[0]!, text('a1'), done());
    chat.send('second');
    await settle();
    await feed(lives[1]!, text('part'));
    lives[1]!.ctl.close();
    await settle();
    expect(chat.getSnapshot().unavailableRetryable).toBe(true);

    chat.retry();
    chat.retry();
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(JSON.parse(calls[2]!.init.body as string).message).toBe('second');
    expect(JSON.parse(calls[2]!.init.body as string).sessionId).toBe(chat.getSnapshot().sessionId);
    expect(chat.getSnapshot().messages.map((m) => m.text)).toEqual(['first', 'a1', 'second', '']);
    expect(chat.getSnapshot()).toMatchObject({ status: 'streaming', lastNotice: null, unavailableRetryable: false });
    await feed(lives[2]!, text('good'), done());
    expect(chat.getSnapshot().messages.map((m) => m.text)).toEqual(['first', 'a1', 'second', 'good']);
  });

  it('never retries by itself, however long we wait', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockRejectedValueOnce(new TypeError('down'));
    chat.send('q');
    await settle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(chat.getSnapshot().unavailableRetryable).toBe(true);
  });

  it('is ignored when the last failure is not retryable, when idle with nothing to retry, while streaming and when closed', async () => {
    const a = setup();
    a.fetchFn.mockResolvedValueOnce(new Response('', { status: 403 }));
    a.chat.send('q');
    await settle();
    a.chat.retry();
    await settle();
    expect(a.fetchFn).toHaveBeenCalledTimes(1);

    const b = setup();
    b.chat.retry();
    await settle();
    expect(b.fetchFn).not.toHaveBeenCalled();

    const c = setup();
    c.chat.send('q');
    await settle();
    c.chat.retry();
    await settle();
    expect(c.fetchFn).toHaveBeenCalledTimes(1);

    const d = setup();
    d.chat.send('q');
    await settle();
    await feed(d.lives[0]!, { type: 'notice', kind: 'session_limit' }, done(false));
    d.chat.retry();
    await settle();
    expect(d.fetchFn).toHaveBeenCalledTimes(1);
  });

  it('a retry that fails again can be retried again (each one user-initiated)', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockRejectedValueOnce(new TypeError('down')).mockRejectedValueOnce(new TypeError('down'));
    chat.send('q');
    await settle();
    chat.retry();
    await settle();
    expect(chat.getSnapshot().unavailableRetryable).toBe(true);
    chat.retry();
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(chat.getSnapshot().messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });
});

describe('cancel()', () => {
  it('aborts the request, leaves no streaming status, no timers, keeps the partial answer incomplete', async () => {
    const { chat, lives, calls } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('partial'));
    chat.cancel();
    expect(chat.getSnapshot().status).toBe('idle');
    expect((calls[0]!.init.signal as AbortSignal).aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await settle();
    const snap = chat.getSnapshot();
    expect(snap.messages.at(-1)).toMatchObject({ text: 'partial', complete: false });
    expect(snap).toMatchObject({ status: 'idle', lastNotice: null, unavailableRetryable: false });
  });

  it('cancelling before any response also settles', async () => {
    const { chat, fetchFn } = setup();
    fetchFn.mockImplementationOnce((_u, init) => new Promise((_, rej) => init!.signal!.addEventListener('abort', () => rej(new DOMException('a', 'AbortError')))));
    chat.send('q');
    await settle();
    chat.cancel();
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'idle', lastNotice: null });
    expect(chat.getSnapshot().messages.map((m) => m.role)).toEqual(['user']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is a no-op when nothing is in flight', async () => {
    const { chat } = setup();
    const before = chat.getSnapshot();
    chat.cancel();
    expect(chat.getSnapshot()).toBe(before);
  });

  it('data that arrives after cancel does not touch a new turn', async () => {
    const { chat, lives } = setup();
    chat.send('one');
    await settle();
    chat.cancel();
    chat.send('two');
    await settle();
    lives[0]!.ctl.push(frame(text('STALE')));
    await settle();
    await feed(lives[1]!, text('fresh'), done());
    expect(chat.getSnapshot().messages.map((m) => m.text)).toEqual(['one', 'two', 'fresh']);
    expect(chat.getSnapshot().status).toBe('idle');
  });

  it('a cancelled run that errors late does not overwrite the new turn state', async () => {
    const { chat, lives } = setup();
    chat.send('one');
    await settle();
    chat.cancel();
    chat.send('two');
    await settle();
    lives[0]!.ctl.error(new TypeError('late'));
    await settle();
    expect(chat.getSnapshot()).toMatchObject({ status: 'streaming', lastNotice: null });
  });

  it('while closed it stays closed', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, { type: 'notice', kind: 'spend_cap' });
    chat.cancel();
    expect(chat.getSnapshot().status).toBe('closed');
  });
});

describe('session id', () => {
  it('is a v4 uuid, stored in sessionStorage and reused by a later controller (reload)', () => {
    const storage = memoryStorage();
    const a = new ChatController({ endpoint: ENDPOINT, storage, randomUUID: uuid });
    const id = a.getSnapshot().sessionId;
    expect(id).toBe('00000000-0000-4000-8000-000000000001');
    expect(storage.map.get(STORAGE_KEYS.session)).toBe(id);
    const b = new ChatController({ endpoint: ENDPOINT, storage, randomUUID: uuid });
    expect(b.getSnapshot().sessionId).toBe(id);
  });

  it('regenerates when the stored value is not a v4 uuid', () => {
    for (const bad of ['', 'abc', '00000000-0000-1000-8000-000000000001', '00000000-0000-4000-8000-00000000000G']) {
      const storage = memoryStorage({ [STORAGE_KEYS.session]: bad });
      const chat = new ChatController({ endpoint: ENDPOINT, storage, randomUUID: () => '11111111-1111-4111-8111-111111111111' });
      expect(chat.getSnapshot().sessionId).toBe('11111111-1111-4111-8111-111111111111');
      expect(storage.map.get(STORAGE_KEYS.session)).toBe('11111111-1111-4111-8111-111111111111');
    }
  });

  it('works when storage throws on every call (in-memory fallback, stable within the controller)', async () => {
    const { chat, calls } = setup({ storage: throwingStorage });
    const id = chat.getSnapshot().sessionId;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    chat.send('q');
    await settle();
    expect(JSON.parse(calls[0]!.init.body as string).sessionId).toBe(id);
    expect(chat.getSnapshot().sessionId).toBe(id);
  });

  it('works with no storage at all', () => {
    const chat = new ChatController({ endpoint: ENDPOINT, storage: null, randomUUID: uuid });
    expect(chat.getSnapshot().sessionId).toBeTruthy();
  });
});

describe('messages mirror (display only)', () => {
  const saved = (storage: ReturnType<typeof memoryStorage>) => JSON.parse(storage.map.get(STORAGE_KEYS.messages)!) as UiMessage[];

  it('is written when a turn ends, not on every token', async () => {
    const { chat, lives, storage } = setup();
    const base = (storage as ReturnType<typeof memoryStorage>).sets; // the session id write
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), text('b'), text('c'));
    expect((storage as ReturnType<typeof memoryStorage>).sets).toBe(base);
    await feed(lives[0]!, done());
    const store = storage as ReturnType<typeof memoryStorage>;
    expect(store.sets).toBe(base + 2); // the messages and the cards, together
    expect(saved(store).map((m) => m.text)).toEqual(['q', 'abc']);
  });

  it('restores on construction, with the last question, and keeps the conversation after a reload', () => {
    const storage = memoryStorage({
      [STORAGE_KEYS.messages]: JSON.stringify([
        { id: '1', role: 'user', text: 'hi', citations: [], complete: true },
        { id: '2', role: 'assistant', text: 'hello', citations: [{ type: 'citation', n: 1, slug: 's', anchor: null, citedText: 'c' }], complete: true },
      ]),
    });
    const chat = new ChatController({ endpoint: ENDPOINT, storage, randomUUID: uuid });
    expect(chat.getSnapshot().messages).toHaveLength(2);
    expect(chat.getSnapshot().messages[1]!.citations[0]!.n).toBe(1);
    expect(chat.getSnapshot().lastQuestion).toBe('hi');
    expect(chat.getSnapshot().status).toBe('idle');
  });

  it('a session_limit survives a reload: closed, with its notice and a card, and send stays refused', async () => {
    const { chat, lives, storage, fetchFn } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), { type: 'notice', kind: 'session_limit' }, done(true, false, 12));
    expect(chat.getSnapshot().status).toBe('closed');
    const reloaded = new ChatController({ endpoint: ENDPOINT, fetch: fetchFn as unknown as typeof fetch, storage, randomUUID: uuid });
    const snap = reloaded.getSnapshot();
    expect(snap).toMatchObject({ status: 'closed', lastNotice: 'session_limit', lastQuestion: 'q' });
    expect(snap.cards).toMatchObject([{ afterId: snap.messages.at(-1)!.id, question: 'q' }]);
    reloaded.send('again');
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('a spend cap is not remembered across a reload (it may lift), and a bad stored value is ignored', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, { type: 'notice', kind: 'spend_cap' }, done(false));
    expect(chat.getSnapshot().status).toBe('closed');
    expect(new ChatController({ endpoint: ENDPOINT, storage, randomUUID: uuid }).getSnapshot().status).toBe('idle');
    const bad = memoryStorage({ [STORAGE_KEYS.closed]: 'anything' });
    expect(new ChatController({ endpoint: ENDPOINT, storage: bad, randomUUID: uuid }).getSnapshot().status).toBe('idle');
  });

  it('drops invalid stored shapes (bad JSON, non-array, wrong fields) and keeps the valid entries', () => {
    const good = { id: 'g', role: 'user', text: 'ok', citations: [], complete: true };
    const cases: [string, number][] = [
      ['{not json', 0],
      ['{"a":1}', 0],
      ['"str"', 0],
      [JSON.stringify([good, { ...good, role: 'system' }, { ...good, text: 5 }, { ...good, citations: 'x' }, { ...good, complete: 'yes' }, { ...good, id: 7 }, null, 4, { ...good, citations: [{ type: 'citation', n: 'x' }] }]), 1],
    ];
    for (const [raw, kept] of cases) {
      const chat = new ChatController({ endpoint: ENDPOINT, storage: memoryStorage({ [STORAGE_KEYS.messages]: raw }), randomUUID: uuid });
      expect(chat.getSnapshot().messages).toHaveLength(kept);
    }
  });

  it('restored text stays a plain string, whatever it contains', () => {
    const evil = '<img src=x onerror=alert(1)> [x](javascript:alert(1))';
    const storage = memoryStorage({ [STORAGE_KEYS.messages]: JSON.stringify([{ id: '1', role: 'assistant', text: evil, citations: [], complete: true }]) });
    const chat = new ChatController({ endpoint: ENDPOINT, storage, randomUUID: uuid });
    expect(chat.getSnapshot().messages[0]!.text).toBe(evil);
  });

  it('caps what it stores (last 40 messages)', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', text: `t${i}`, citations: [], complete: true }));
    const storage = memoryStorage({ [STORAGE_KEYS.messages]: JSON.stringify(many) });
    const { chat, lives } = (() => {
      const lives: Live[] = [];
      const fetchFn = vi.fn(async (_u: unknown, init?: RequestInit) => {
        const l = liveResponse(init);
        lives.push(l);
        return l.response;
      });
      return { chat: new ChatController({ endpoint: ENDPOINT, fetch: fetchFn as unknown as typeof fetch, storage, randomUUID: uuid }), lives };
    })();
    chat.send('new');
    await settle();
    await feed(lives[0]!, text('a'), done());
    const stored = saved(storage);
    expect(stored.length).toBeLessThanOrEqual(40);
    expect(stored.at(-1)!.text).toBe('a');
  });

  it('a storage that throws never breaks sending', async () => {
    const { chat, lives } = setup({ storage: throwingStorage });
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), done());
    expect(chat.getSnapshot().messages.at(-1)).toMatchObject({ text: 'a', complete: true });
  });

  it('does not store an unfinished stream, and stores the partial answer once cancelled', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('part'));
    expect((storage as ReturnType<typeof memoryStorage>).map.has(STORAGE_KEYS.messages)).toBe(false);
    chat.cancel();
    expect(saved(storage as ReturnType<typeof memoryStorage>).at(-1)).toMatchObject({ text: 'part', complete: false });
  });
});

describe('cards mirror (the hand-off cards come back after a reload)', () => {
  const handoff = (): ChatEvent => ({ type: 'handoff', reason: 'not_in_corpus' });
  const storedCards = (storage: unknown) => JSON.parse((storage as ReturnType<typeof memoryStorage>).map.get(STORAGE_KEYS.cards)!) as unknown[];
  const reload = (storage: StorageLike | null) => new ChatController({ endpoint: ENDPOINT, storage, randomUUID: uuid });
  const msgs = [
    { id: 'u1', role: 'user', text: 'q1', citations: [], complete: true },
    { id: 'a1', role: 'assistant', text: 'x1', citations: [], complete: true },
  ];
  const card = (over: Record<string, unknown> = {}) => ({ turnId: 'a1', userId: 'u1', afterId: 'a1', question: 'q1', kind: 'handoff', ...over });
  const withStored = (cards: unknown, messages: unknown = msgs) =>
    memoryStorage({ [STORAGE_KEYS.messages]: JSON.stringify(messages), [STORAGE_KEYS.cards]: typeof cards === 'string' ? cards : JSON.stringify(cards) });

  it('a turn that ends with a handoff stores the card, and a new controller restores it under the same answer', async () => {
    const { chat, lives, storage } = setup();
    chat.send('Did Alex work at Google?');
    await settle();
    await feed(lives[0]!, text('No notes.'), handoff(), done());
    const { messages } = chat.getSnapshot();
    expect(storedCards(storage)).toEqual([{ turnId: messages[1]!.id, userId: messages[0]!.id, afterId: messages[1]!.id, question: 'Did Alex work at Google?', kind: 'handoff' }]);
    const snap = reload(storage).getSnapshot();
    expect(snap.cards).toEqual([{ turnId: messages[1]!.id, userId: messages[0]!.id, afterId: messages[1]!.id, question: 'Did Alex work at Google?', kind: 'handoff' }]);
    expect(snap.status).toBe('idle');
  });

  it('a card is not written per token, only when the turn ends', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), handoff());
    expect((storage as ReturnType<typeof memoryStorage>).map.has(STORAGE_KEYS.cards)).toBe(false);
    await feed(lives[0]!, done());
    expect(storedCards(storage)).toHaveLength(1);
  });

  it('the nudge card comes back with its kind (and the nudge flag follows it)', async () => {
    const { chat, lives, storage } = setup();
    chat.send('sixth');
    await settle();
    await feed(lives[0]!, text('A.'), { type: 'notice', kind: 'nudge' }, done(true, false, 6));
    const snap = reload(storage).getSnapshot();
    expect(snap.cards).toMatchObject([{ kind: 'nudge', question: 'sixth' }]);
    expect(snap.nudge).toBe(true);
  });

  it('a failed turn keeps its notice card across a reload', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('part'));
    lives[0]!.ctl.close();
    await settle();
    expect(reload(storage).getSnapshot().cards).toMatchObject([{ kind: 'notice', question: 'q' }]);
  });

  it('a card whose message the storage cap trimmed away is not stored', async () => {
    const { chat, lives, storage } = setup();
    chat.send('first');
    await settle();
    await feed(lives[0]!, text('No notes.'), handoff(), done());
    expect(storedCards(storage)).toHaveLength(1);
    chat.send('second');
    await settle();
    await feed(lives[1]!, ...Array.from({ length: 5 }, () => text('x'.repeat(50_000))), done());
    expect(storedCards(storage)).toEqual([]);
  });

  it('a card whose message was trimmed away is dropped, and so is one without any stored messages', () => {
    const trimmed = [{ id: 'z', role: 'assistant', text: 'later', citations: [], complete: true }];
    expect(reload(withStored([card()], trimmed)).getSnapshot().cards).toEqual([]);
    const noMessages = memoryStorage({ [STORAGE_KEYS.cards]: JSON.stringify([card({ afterId: null })]) });
    expect(reload(noMessages).getSnapshot().cards).toEqual([]);
  });

  it('afterId null survives (a rate-limited first turn leaves a card at the top of an empty conversation)', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, { type: 'notice', kind: 'rate_limited' }, done(false));
    expect(chat.getSnapshot().messages).toEqual([]);
    expect(storedCards(storage)).toMatchObject([{ afterId: null, kind: 'notice' }]);
    expect(reload(storage).getSnapshot().cards).toMatchObject([{ afterId: null, question: 'q' }]);
  });

  it('bad stored cards never throw: corrupt JSON, a non-array, unknown kinds and wrong fields restore nothing, valid ones stay, one card per turn', () => {
    for (const raw of ['{not json', '{"a":1}', '"str"', 'null', '7']) expect(reload(withStored(raw)).getSnapshot().cards, raw).toEqual([]);
    const bad = [card({ kind: 'banner' }), card({ turnId: 7 }), card({ userId: null }), card({ question: 1 }), card({ afterId: 5 }), card({ afterId: undefined }), card({ kind: undefined }), null, 4, 'x', [], card({ afterId: 'gone' })];
    expect(reload(withStored(bad)).getSnapshot().cards).toEqual([]);
    const mixed = [card({ kind: 'banner' }), card(), card({ kind: 'nudge' }), card({ turnId: 'a2', afterId: 'u1', kind: 'notice' })];
    expect(reload(withStored(mixed)).getSnapshot().cards).toEqual([card(), card({ turnId: 'a2', afterId: 'u1', kind: 'notice' })]);
  });

  it('storage that throws is ignored: nothing restored, sending still works', async () => {
    expect(reload(throwingStorage).getSnapshot().cards).toEqual([]);
    const { chat, lives } = setup({ storage: throwingStorage });
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), handoff(), done());
    expect(chat.getSnapshot().cards).toHaveLength(1);
  });

  it('a restored session_limit and a stored card under the last message give ONE card', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, text('a'), { type: 'notice', kind: 'session_limit' }, done(true, false, 12));
    const snap = reload(storage).getSnapshot();
    expect(snap).toMatchObject({ status: 'closed', lastNotice: 'session_limit' });
    expect(snap.cards).toHaveLength(1);
    expect(snap.cards[0]!.turnId).not.toBe('restored');
    const old = withStored([]); // storage from before the cards key existed
    old.map.set(STORAGE_KEYS.closed, 'session_limit');
    expect(reload(old).getSnapshot().cards).toMatchObject([{ turnId: 'restored', afterId: 'a1' }]);
  });

  it('spend_cap: the card is restored under its turn, the closed state is not', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, { type: 'notice', kind: 'spend_cap' }, done(false));
    const snap = reload(storage).getSnapshot();
    expect(snap.status).toBe('idle');
    expect(snap.lastNotice).toBeNull();
    expect(snap.cards).toHaveLength(1);
  });

  it('a retry that drops the turn leaves no stale card after the next write', async () => {
    const { chat, lives, storage } = setup();
    chat.send('q');
    await settle();
    await feed(lives[0]!, { type: 'notice', kind: 'unavailable' }, done(false, true));
    expect(storedCards(storage)).toHaveLength(1);
    chat.retry();
    await settle();
    await feed(lives[1]!, text('good'), done());
    expect(chat.getSnapshot().cards).toEqual([]);
    expect(storedCards(storage)).toEqual([]);
    expect(reload(storage).getSnapshot().cards).toEqual([]);
  });

  it('only the cards of the kept messages are written (the 40-message cap)', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', text: `t${i}`, citations: [], complete: true }));
    const storage = memoryStorage({ [STORAGE_KEYS.messages]: JSON.stringify(many), [STORAGE_KEYS.cards]: JSON.stringify([card({ turnId: 'm1', userId: 'm0', afterId: 'm1' }), card({ turnId: 'm59', userId: 'm58', afterId: 'm59' })]) });
    const { chat, lives } = setup({ storage });
    expect(chat.getSnapshot().cards.map((c) => c.turnId)).toEqual(['m59']); // m1 is past the cap
    chat.send('new');
    await settle();
    await feed(lives[0]!, text('a'), handoff(), done());
    const ids = new Set((JSON.parse(storage.map.get(STORAGE_KEYS.messages)!) as UiMessage[]).map((m) => m.id));
    for (const c of storedCards(storage) as { afterId: string | null }[]) expect(c.afterId === null || ids.has(c.afterId)).toBe(true);
  });
});

describe('store contract (useSyncExternalStore)', () => {
  it('keeps the snapshot identity until something changes and notifies subscribers', async () => {
    const { chat, lives } = setup();
    const a = chat.getSnapshot();
    expect(chat.getSnapshot()).toBe(a);
    const listener = vi.fn();
    const unsubscribe = chat.subscribe(listener);
    chat.send('q');
    expect(listener).toHaveBeenCalled();
    expect(chat.getSnapshot()).not.toBe(a);
    await settle();
    const n = listener.mock.calls.length;
    unsubscribe();
    await feed(lives[0]!, text('x'));
    expect(listener.mock.calls.length).toBe(n);
  });

  it('does not expose the internal turn flag', () => {
    const { chat } = setup();
    expect(Object.keys(chat.getSnapshot()).sort()).toEqual(
      ['cards', 'handoff', 'handoffReason', 'lastNotice', 'lastQuestion', 'messages', 'nudge', 'sessionId', 'status', 'unavailableRetryable'],
    );
  });
});

describe('no leaked timers', () => {
  it('a full normal turn leaves zero timers', async () => {
    const { chat, lives } = setup();
    chat.send('q');
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    await feed(lives[0]!, enc.encode(frame(text('a')) + frame(done())));
    expect(vi.getTimerCount()).toBe(0);
  });
});
