// Task 6.2: a Haiku deployment whose doubled estimate passes 100K tokens must not call the model (worstCaseUsd refuses it).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

vi.mock('@portfolio/shared/chat', async (importOriginal) => {
  const real = await importOriginal<typeof import('@portfolio/shared/chat')>();
  return { ...real, CHAT_MODEL: 'claude-haiku-5-5', CHAT_CONFIG: { ...real.CHAT_CONFIG, model: 'claude-haiku-5-5' } };
});

const { createHandler } = await import('./handler.ts');
const { ADMITTED, TEST_ENV, chatRequest, fakeModel, makeFakeDb, rawAnswer, readEvents, testDocs } = await import('./testkit.ts');

let logSpy: MockInstance<typeof console.log>;
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('estimate over the Haiku limit', () => {
  it('-> unavailable + retryable done; no reservation, no model call, nothing to release, lock released', async () => {
    const big = testDocs().map((d) => ({ ...d, body: 'word '.repeat(70_000) })); // ~350K chars -> ~117K tokens estimated, doubled
    const db = makeFakeDb({ docs: async () => big }, ADMITTED);
    const model = fakeModel(rawAnswer());
    const handler = createHandler({ db, anthropic: model.client, now: () => new Date('2026-11-17T10:00:00Z'), env: TEST_ENV });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([{ type: 'notice', kind: 'unavailable' }, { type: 'done', complete: false, retryable: true, visitorMessages: 1 }]);
    expect(model.calls).toHaveLength(0);
    expect(db.count('reserve')).toBe(0);
    expect(db.count('settle') + db.count('release')).toBe(0);
    expect(db.count('finish')).toBe(1);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('"step":"estimate"');
  });

  it('a corpus under the limit still works with the Haiku config', async () => {
    const db = makeFakeDb({}, ADMITTED);
    const model = fakeModel(rawAnswer({ cite: 0 }));
    const handler = createHandler({ db, anthropic: model.client, now: () => new Date('2026-11-17T10:00:00Z'), env: TEST_ENV });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events.at(-1)).toMatchObject({ type: 'done', complete: true });
    expect(model.calls).toHaveLength(1);
  });
});
