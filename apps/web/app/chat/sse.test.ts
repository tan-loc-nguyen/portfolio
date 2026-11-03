import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ChatEventSchema, type ChatEvent } from '@portfolio/shared';
import { collect, enc, frame, randomChunks, seeded, splitAt, streamOf } from '../../test-support/chat-kit';
import { MAX_FRAME_CHARS, SseFrameTooLargeError, parseSse } from './sse';

const fixture = (name: string) => readFileSync(new URL(`../../e2e/fixtures/${name}.sse`, import.meta.url));
const FIXTURES = ['cited-answer', 'handoff', 'session-limit'] as const;

// Independent oracle: the recorded transcripts are `data: <json>\n\n` frames, so splitting on the blank line and
// parsing each JSON gives the expected events without going through parseSse.
function expected(name: string): ChatEvent[] {
  return fixture(name)
    .toString('utf8')
    .split('\n\n')
    .filter(Boolean)
    .map((f) => ChatEventSchema.parse(JSON.parse(f.replace(/^data: /, ''))));
}

const text = (t: string): ChatEvent => ({ type: 'text', text: t });
const done: ChatEvent = { type: 'done', complete: true, retryable: false, visitorMessages: 1 };

describe('parseSse: basics', () => {
  it('yields one event per frame, several per chunk', async () => {
    const body = streamOf([frame(text('a')) + frame(text('b')) + frame(done)]);
    expect(await collect(parseSse(body))).toEqual([text('a'), text('b'), done]);
  });

  it('handles an event split across chunks, inside the data: prefix and inside the JSON', async () => {
    const whole = frame(text('hello world'));
    for (let at = 1; at < whole.length; at++) {
      const body = streamOf([whole.slice(0, at), whole.slice(at)]);
      expect(await collect(parseSse(body))).toEqual([text('hello world')]);
    }
  });

  it('accepts CRLF, bare CR and LF line endings, also a CR LF pair split across chunks', async () => {
    const lf = frame(text('x'));
    const crlf = lf.replaceAll('\n', '\r\n');
    const cr = lf.replaceAll('\n', '\r');
    for (const variant of [crlf, cr, lf + crlf]) {
      expect((await collect(parseSse(streamOf([variant])))).length).toBe(variant === lf + crlf ? 2 : 1);
      const bytes = enc.encode(variant);
      for (let at = 1; at < bytes.length; at++) {
        const events = await collect(parseSse(streamOf(splitAt(bytes, [at]))));
        expect(events.length).toBe(variant === lf + crlf ? 2 : 1);
      }
    }
  });

  it('does not yield comment lines (heartbeats), also when they share a chunk with an event', async () => {
    const body = streamOf([': ping\n\n', frame(text('a')) + ': ping\n\n', ': ping\n\n' + frame(done)]);
    expect(await collect(parseSse(body))).toEqual([text('a'), done]);
  });

  it('concatenates multi-line data with a newline and ignores event/id/retry fields', async () => {
    const json = JSON.stringify(text('multi'));
    const cut = json.indexOf('multi') + 2;
    const raw = `event: message\nid: 7\nretry: 100\nfoo: bar\ndata: ${json.slice(0, cut)}\ndata: ${json.slice(cut)}\n\n`;
    // Cut between tokens: the joining newline is JSON whitespace.
    const cutBetweenTokens = `event: x\nid: 1\ndata: {"type":"text",\ndata: "text":"multi"}\n\n`;
    expect(await collect(parseSse(streamOf([cutBetweenTokens])))).toEqual([text('multi')]);
    // A cut inside a string token puts a raw newline in the string: invalid JSON, skipped.
    const onInvalid = vi.fn();
    expect(await collect(parseSse(streamOf([raw]), { onInvalid }))).toEqual([]);
    expect(onInvalid).toHaveBeenCalledWith('json');
  });

  it('accepts data without a space after the colon and a data line with no colon', async () => {
    const json = JSON.stringify(text('nospace'));
    expect(await collect(parseSse(streamOf([`data:${json}\n\n`])))).toEqual([text('nospace')]);
    const onInvalid = vi.fn();
    expect(await collect(parseSse(streamOf(['data\n\n']), { onInvalid }))).toEqual([]);
    expect(onInvalid).toHaveBeenCalledTimes(1);
  });

  it('discards an incomplete final event (no blank line), as the SSE spec says', async () => {
    const body = streamOf([frame(text('a')), `data: ${JSON.stringify(done)}`]);
    expect(await collect(parseSse(body))).toEqual([text('a')]);
  });

  it('strips a leading byte order mark', async () => {
    expect(await collect(parseSse(streamOf(['﻿' + frame(text('a'))])))).toEqual([text('a')]);
  });
});

describe('parseSse: validation', () => {
  it('skips a frame with invalid JSON and keeps going, reporting it', async () => {
    const onInvalid = vi.fn();
    const body = streamOf([frame(text('a')), 'data: {not json\n\n', frame(text('b'))]);
    expect(await collect(parseSse(body, { onInvalid }))).toEqual([text('a'), text('b')]);
    expect(onInvalid.mock.calls).toEqual([['json']]);
  });

  it('skips valid JSON that fails ChatEventClientSchema (unknown type, wrong field type)', async () => {
    const onInvalid = vi.fn();
    const bad = [
      '{"type":"mystery"}',
      '{"type":"text","text":5}',
      '{"type":"notice","kind":"nope"}',
      '{"type":"citation","n":-1,"slug":"s","anchor":null,"citedText":"c"}',
      '[1,2]',
      'null',
      '"str"',
    ];
    const body = streamOf([...bad.map((b) => `data: ${b}\n\n`), frame(done)]);
    expect(await collect(parseSse(body, { onInvalid }))).toEqual([done]);
    expect(onInvalid).toHaveBeenCalledTimes(bad.length);
    expect(onInvalid.mock.calls.every((c) => c[0] === 'schema' || c[0] === 'json')).toBe(true);
  });

  it('tolerates unknown extra fields and drops them (every event type)', async () => {
    const onInvalid = vi.fn();
    const withExtra = [text('a'), { type: 'citation', n: 1, slug: 's', anchor: null, citedText: 'c' }, { type: 'handoff', reason: 'judgement' }, { type: 'notice', kind: 'busy' }, done] as const;
    const body = streamOf(withExtra.map((e) => frame({ ...e, extra: 1, nested: { a: [1] } } as unknown as ChatEvent)));
    expect(await collect(parseSse(body, { onInvalid }))).toEqual(withExtra);
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it('works without an onInvalid callback', async () => {
    expect(await collect(parseSse(streamOf(['data: nope\n\n', frame(done)])))).toEqual([done]);
  });
});

describe('parseSse: UTF-8', () => {
  const events = [text('Xin chào, tiếng Việt: ế ở ữ'), text('emoji 🙂👍🏽 and 日本語'), done];
  const bytes = enc.encode(events.map(frame).join(''));

  it('decodes every possible 2-way split, including inside multi-byte characters', async () => {
    for (let at = 1; at < bytes.length; at++) {
      expect(await collect(parseSse(streamOf(splitAt(bytes, [at]))))).toEqual(events);
    }
  });

  it('decodes 1-byte chunks', async () => {
    const ones = Array.from({ length: bytes.length }, (_, i) => bytes.subarray(i, i + 1));
    expect(await collect(parseSse(streamOf(ones)))).toEqual(events);
  });

  it('replaces invalid bytes instead of throwing', async () => {
    const body = streamOf([new Uint8Array([...enc.encode('data: {"type":"text","text":"a'), 0xff, ...enc.encode('b"}\n\n')])]);
    expect(await collect(parseSse(body))).toEqual([text('a�b')]);
  });
});

describe('parseSse: recorded transcripts at every split point', () => {
  for (const name of FIXTURES) {
    describe(name, () => {
      const data = new Uint8Array(fixture(name));
      const want = expected(name);

      it('unsplit', async () => {
        expect(await collect(parseSse(streamOf([data])))).toEqual(want);
        expect(want.at(-1)?.type).toBe('done');
      });

      it('every 2-way split point', async () => {
        for (let at = 1; at < data.length; at++) {
          expect(await collect(parseSse(streamOf(splitAt(data, [at]))))).toEqual(want);
        }
      });

      it('1-byte chunks', async () => {
        const ones = Array.from({ length: data.length }, (_, i) => data.subarray(i, i + 1));
        expect(await collect(parseSse(streamOf(ones)))).toEqual(want);
      });

      it('random chunk sizes (fixed seeds)', async () => {
        for (let seed = 1; seed <= 60; seed++) {
          const rand = seeded(seed);
          const chunks = randomChunks(data, rand, 1 + Math.floor(rand() * 90));
          expect(await collect(parseSse(streamOf(chunks)))).toEqual(want);
        }
      });
    });
  }
});

describe('parseSse: byte-level hooks', () => {
  it('calls onChunk for every chunk with its byte length, comment-only chunks included', async () => {
    const onChunk = vi.fn();
    const body = streamOf([': ping\n\n', frame(text('a')), ': ping\n\n']);
    await collect(parseSse(body, { onChunk }));
    expect(onChunk.mock.calls).toEqual([[8], [enc.encode(frame(text('a'))).length], [8]]);
  });

  it('stops reading when the consumer stops (return cancels the reader)', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(enc.encode(frame(text('a'))));
      },
      cancel,
    });
    for await (const ev of parseSse(body)) {
      expect(ev).toEqual(text('a'));
      break;
    }
    expect(cancel).toHaveBeenCalled();
  });

  it('ends cleanly when the signal aborts while a read is pending', async () => {
    const ac = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const pending = collect(parseSse(body, { signal: ac.signal }));
    await Promise.resolve();
    ac.abort();
    expect(await pending).toEqual([]);
    expect(cancel).toHaveBeenCalled();
  });

  it('ends cleanly when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await collect(parseSse(new ReadableStream<Uint8Array>(), { signal: ac.signal }))).toEqual([]);
  });

  it('propagates a stream error to the consumer', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(frame(text('a'))));
        c.error(new TypeError('network'));
      },
    });
    const seen: ChatEvent[] = [];
    await expect(
      (async () => {
        for await (const ev of parseSse(body)) seen.push(ev);
      })(),
    ).rejects.toThrow('network');
    expect(seen.length).toBeLessThanOrEqual(1);
  });
});

describe('parseSse: frame size cap', () => {
  it('exports a 64 KB cap', () => {
    expect(MAX_FRAME_CHARS).toBe(64 * 1024);
  });

  it('aborts on a single frame over the cap, even when it never ends', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(enc.encode('data: ' + 'x'.repeat(8192)));
      },
      cancel,
    });
    await expect(collect(parseSse(body))).rejects.toBeInstanceOf(SseFrameTooLargeError);
    expect(cancel).toHaveBeenCalled();
  });

  it('aborts on a frame made of many data lines whose sum is over the cap', async () => {
    const line = 'data: ' + 'x'.repeat(1000) + '\n';
    const body = streamOf([line.repeat(80) + '\n']);
    await expect(collect(parseSse(body))).rejects.toBeInstanceOf(SseFrameTooLargeError);
  });

  it('accepts a frame just under the cap', async () => {
    const big = text('y'.repeat(MAX_FRAME_CHARS - 200));
    expect(await collect(parseSse(streamOf([frame(big)])))).toEqual([big]);
  });
});
