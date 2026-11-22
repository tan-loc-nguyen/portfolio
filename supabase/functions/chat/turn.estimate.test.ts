// Task 6.2: when the worst case cannot be priced, the model is not called and nothing is reserved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

vi.mock('@portfolio/shared/chat', async (importOriginal) => {
  const real = await importOriginal<typeof import('@portfolio/shared/chat')>();
  return {
    ...real,
    worstCaseUsd: () => {
      throw new Error('not priced');
    },
  };
});

const { createHandler } = await import('./handler.ts');
const { ADMITTED, TEST_ENV, chatRequest, fakeModel, makeFakeDb, rawAnswer, readEvents } = await import('./testkit.ts');

let logSpy: MockInstance<typeof console.log>;
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('an estimate that fails', () => {
  it('-> unavailable + retryable done; no reservation, no model call, nothing to release, lock released', async () => {
    const db = makeFakeDb({}, ADMITTED);
    const model = fakeModel(rawAnswer());
    const handler = createHandler({ db, provider: model.provider, now: () => new Date('2026-11-17T10:00:00Z'), env: TEST_ENV });
    const { events } = await readEvents(await handler(chatRequest()));
    expect(events).toEqual([{ type: 'notice', kind: 'unavailable' }, { type: 'done', complete: false, retryable: true, visitorMessages: 1 }]);
    expect(model.calls).toHaveLength(0);
    expect(db.count('reserve')).toBe(0);
    expect(db.count('settle') + db.count('release')).toBe(0);
    expect(db.count('finish')).toBe(1);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('"step":"estimate"');
  });
});
