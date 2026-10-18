import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from './log';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('log', () => {
  it('writes one JSON line with the event and allowed fields only', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    log('chat.done', {
      sessionId: 's1',
      versionId: 'v1',
      complete: true,
      costUsd: 0.0012,
      ms: 1200,
      ttftMs: 300,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 0,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = spy.mock.calls[0]?.[0] as string;
    expect(line).not.toContain('\n');
    expect(JSON.parse(line)).toEqual({
      event: 'chat.done',
      sessionId: 's1',
      versionId: 'v1',
      complete: true,
      costUsd: 0.0012,
      ms: 1200,
      ttftMs: 300,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 0,
    });
  });

  it('accepts a notice, step and kind', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    log('chat.rejected', { notice: 'busy', step: 'begin_turn', kind: 'x' });
    expect(JSON.parse(spy.mock.calls[0]?.[0] as string)).toEqual({
      event: 'chat.rejected',
      notice: 'busy',
      step: 'begin_turn',
      kind: 'x',
    });
  });

  it('throws on unknown keys under test and writes nothing', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => log('chat.done', { question: 'x' } as any)).toThrow(/question/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('drops unknown keys in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    log('chat.done', { sessionId: 's1', question: 'x', ip: '1.2.3.4' } as any);
    expect(JSON.parse(spy.mock.calls[0]?.[0] as string)).toEqual({ event: 'chat.done', sessionId: 's1' });
  });

  it('throws under test on string values that look like free text', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(() => log('chat.db_error', { step: 'connection refused for tan@example.com' })).toThrow(/step/);
    expect(() => log('chat.db_error', { kind: 'x'.repeat(65) })).toThrow(/kind/);
    expect(() => log('chat.db_error', { step: '' })).toThrow(/step/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('accepts identifier-like strings, including uuids', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    log('chat.db_error', { sessionId: '3f2b8c1e-9d4a-4e6b-8f10-2a7c5d9e1b34', step: 'begin_turn', kind: 'db.timeout:retry' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('throws under test on non-primitive or non-finite values', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => log('chat.done', { ms: { nested: 'x' } } as any)).toThrow(/ms/);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => log('chat.done', { sessionId: ['a'] } as any)).toThrow(/sessionId/);
    expect(() => log('chat.done', { costUsd: Number.NaN })).toThrow(/costUsd/);
  });

  it('drops invalid values (not the whole line) in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    log('chat.db_error', { sessionId: 's1', step: 'free text with spaces', ms: { a: 1 } } as any);
    expect(JSON.parse(spy.mock.calls[0]?.[0] as string)).toEqual({ event: 'chat.db_error', sessionId: 's1' });
  });

  it('drops unknown keys and does not throw when process is unavailable', () => {
    vi.stubGlobal('process', undefined);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(() => log('chat.done', { sessionId: 's1', question: 'x' } as any)).not.toThrow();
    expect(JSON.parse(spy.mock.calls[0]?.[0] as string)).toEqual({ event: 'chat.done', sessionId: 's1' });
  });

  it('accepts the shutdown and startup_error events with identifier-like fields only', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    log('chat.shutdown', { kind: 'WallClockTime' });
    log('chat.startup_error', { step: 'env', kind: 'IP_HASH_SALT' });
    expect(spy.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([
      { event: 'chat.shutdown', kind: 'WallClockTime' },
      { event: 'chat.startup_error', step: 'env', kind: 'IP_HASH_SALT' },
    ]);
    expect(() => log('chat.shutdown', { kind: 'free text reason' })).toThrow(/kind/);
  });
});
