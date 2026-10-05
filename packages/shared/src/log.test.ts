import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from './log';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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
});
