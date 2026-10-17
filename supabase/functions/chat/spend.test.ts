import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { CHAT_MODEL, LIMITS, estimateTokens, worstCaseUsd } from '@portfolio/shared/chat';
import { SAFETY_FACTOR, ceilUsd, knownCostUsd, reservationUsd, withSpendReservation } from './spend.ts';
import { makeFakeDb } from './testkit.ts';

let logSpy: MockInstance<typeof console.log>;
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
const logged = () => logSpy.mock.calls.map((c) => String(c[0]));

const ok = { value: 'v', costUsd: 0.0123456 as number | null, billable: true };

describe('ceilUsd', () => {
  it('rounds up to 6 decimals and never down', () => {
    expect(ceilUsd(0.5)).toBe(0.5);
    expect(ceilUsd(0.0000011)).toBe(0.000002);
    expect(ceilUsd(0.0123456)).toBe(0.012346);
    expect(ceilUsd(0)).toBe(0);
    for (const x of [0.000001, 0.1234567, 1.999999, 3.0000001, 0.056123]) expect(ceilUsd(x)).toBeGreaterThanOrEqual(x);
  });
});

describe('knownCostUsd: the cost is only known when the usage is final and no fallback was involved', () => {
  const base = { usage: { input_tokens: 1, output_tokens: 1 }, usageFinal: true, fallbackSeen: false, costUsd: 0.01 };
  it('known', () => expect(knownCostUsd(base)).toBe(0.01));
  it.each([
    ['no result', null],
    ['usage null', { ...base, usage: null }],
    ['usage not final', { ...base, usageFinal: false }],
    ['fallback seen', { ...base, fallbackSeen: true }],
    ['costUsd null', { ...base, costUsd: null }],
    ['costUsd NaN', { ...base, costUsd: Number.NaN }],
    ['costUsd negative', { ...base, costUsd: -1 }],
    ['costUsd infinite', { ...base, costUsd: Number.POSITIVE_INFINITY }],
  ])('unknown: %s', (_n, r) => expect(knownCostUsd(r)).toBeNull());
});

describe('reservationUsd', () => {
  it('doubles the token estimate (citations-enabled documents cost ~1.6x what len/3 suggests) and reserves the worst case', () => {
    const text = 'x'.repeat(3000);
    const naive = worstCaseUsd(CHAT_MODEL, estimateTokens(text), LIMITS.maxTokens);
    const got = reservationUsd(CHAT_MODEL, text, LIMITS.maxTokens);
    expect(SAFETY_FACTOR).toBe(2);
    expect(got).toBe(ceilUsd(worstCaseUsd(CHAT_MODEL, Math.ceil(estimateTokens(text) * 2), LIMITS.maxTokens)));
    expect(got).toBeGreaterThan(naive);
  });

  it('throws for a Haiku prompt whose DOUBLED estimate is over 100K tokens (worstCaseUsd refuses to under-reserve)', () => {
    const justUnder = 'x'.repeat(3 * 50_000); // estimate 50,000 -> doubled 100,000: allowed
    expect(() => reservationUsd('claude-haiku-5-5', justUnder, LIMITS.maxTokens)).not.toThrow();
    const over = 'x'.repeat(3 * 50_001); // doubled 100,002
    expect(() => reservationUsd('claude-haiku-5-5', over, LIMITS.maxTokens)).toThrow();
    expect(() => reservationUsd('claude-sonnet-5-5', over, LIMITS.maxTokens)).not.toThrow();
  });
});

describe('withSpendReservation', () => {
  it('reserves the rounded amount against the monthly cap, runs fn, settles ONCE at the computed cost (rounded up)', async () => {
    const db = makeFakeDb({ reserve: async () => 'res-1' });
    const result = await withSpendReservation(db, 0.05, async () => ok);
    expect(result).toEqual({ reserved: true, value: 'v', settledUsd: 0.012346 });
    expect(db.calls.map((c) => c.method)).toEqual(['reserve', 'settle']);
    expect(db.calls[0]?.args).toEqual([0.05, LIMITS.spendCapUsd]);
    expect(db.calls[1]?.args).toEqual(['res-1', 0.012346]);
  });

  it('rounds the reservation up to 6 decimals before calling reserve', async () => {
    const db = makeFakeDb();
    await withSpendReservation(db, 0.0123451, async () => ({ value: 1, costUsd: null, billable: true }));
    expect(db.calls[0]?.args[0]).toBe(0.012346);
    expect(db.calls[1]?.args).toEqual(['reservation-1', 0.012346]); // unknown cost -> the reserved (rounded) amount
  });

  it('a computed cost ABOVE the reservation is settled at the computed cost (never capped to the reservation)', async () => {
    const db = makeFakeDb();
    const result = await withSpendReservation(db, 0.05, async () => ({ value: 'v', costUsd: 0.2, billable: true }));
    expect(result).toMatchObject({ reserved: true, settledUsd: 0.2 });
    expect(db.calls[1]?.args).toEqual(['reservation-1', 0.2]);
  });

  it('a call that may have been billed but whose cost is unknown settles at the RESERVED amount and never releases', async () => {
    const db = makeFakeDb();
    const result = await withSpendReservation(db, 0.05, async () => ({ value: 'v', costUsd: null, billable: true }));
    expect(result).toMatchObject({ reserved: true, settledUsd: 0.05 });
    expect(db.count('settle')).toBe(1);
    expect(db.count('release')).toBe(0);
    expect(db.calls.find((c) => c.method === 'settle')?.args).toEqual(['reservation-1', 0.05]);
  });

  it.each([Number.NaN, -0.01, Number.POSITIVE_INFINITY])('an unusable cost (%s) counts as unknown: settled at the reserved amount', async (costUsd) => {
    const db = makeFakeDb();
    await withSpendReservation(db, 0.05, async () => ({ value: 'v', costUsd, billable: true }));
    expect(db.calls.find((c) => c.method === 'settle')?.args).toEqual(['reservation-1', 0.05]);
    expect(db.count('release')).toBe(0);
  });

  it('releases ONCE, and does not settle, only when the model call was provably never made', async () => {
    const db = makeFakeDb();
    const result = await withSpendReservation(db, 0.05, async () => ({ value: 'v', costUsd: null, billable: false }));
    expect(result).toEqual({ reserved: true, value: 'v', settledUsd: null });
    expect(db.calls.map((c) => c.method)).toEqual(['reserve', 'release']);
    expect(db.calls[1]?.args).toEqual(['reservation-1']);
  });

  it('when fn throws, the call may have been billed: settle ONCE at the reserved amount (never release), then rethrow', async () => {
    const db = makeFakeDb();
    await expect(withSpendReservation(db, 0.05, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(db.calls.map((c) => c.method)).toEqual(['reserve', 'settle']);
    expect(db.calls[1]?.args).toEqual(['reservation-1', 0.05]);
  });

  it('not reserved (over the cap, reserve returned null): fn is never run and nothing is settled or released', async () => {
    const db = makeFakeDb({ reserve: async () => null });
    const fn = vi.fn(async () => ok);
    expect(await withSpendReservation(db, 0.05, fn)).toEqual({ reserved: false });
    expect(fn).not.toHaveBeenCalled();
    expect(db.calls.map((c) => c.method)).toEqual(['reserve']);
  });

  it('a throwing reserve propagates; fn never runs; nothing is settled or released', async () => {
    const db = makeFakeDb({ reserve: async () => { throw new Error('db down'); } });
    const fn = vi.fn(async () => ok);
    await expect(withSpendReservation(db, 0.05, fn)).rejects.toThrow('db down');
    expect(fn).not.toHaveBeenCalled();
    expect(db.calls.map((c) => c.method)).toEqual(['reserve']);
  });

  it.each([[''], [undefined], [42], [{}]])('a reserve result that is neither null nor an id (%j) fails closed: fn never runs, settle/release never get a bad id', async (bad) => {
    const db = makeFakeDb({ reserve: async () => bad as unknown as string });
    const fn = vi.fn(async () => ok);
    await expect(withSpendReservation(db, 0.05, fn)).rejects.toThrow();
    expect(fn).not.toHaveBeenCalled();
    expect(db.count('settle') + db.count('release')).toBe(0);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('an unusable amount (%s) throws before reserve is called', async (amount) => {
    const db = makeFakeDb();
    await expect(withSpendReservation(db, amount, async () => ok)).rejects.toThrow();
    expect(db.calls).toHaveLength(0);
  });

  it('a settle error is swallowed and logged as chat.db_error{step:settle}; the value is still returned; settle is not retried', async () => {
    const db = makeFakeDb({ settle: async () => { throw new Error('secret db text'); } });
    const result = await withSpendReservation(db, 0.05, async () => ok);
    expect(result).toMatchObject({ reserved: true, value: 'v' });
    expect(db.count('settle')).toBe(1);
    const out = logged().join('\n');
    expect(out).toContain('"chat.db_error"');
    expect(out).toContain('"step":"settle"');
    expect(out).not.toContain('secret db text');
  });

  it('a release error is swallowed and logged; release is not retried', async () => {
    const db = makeFakeDb({ release: async () => { throw new Error('secret db text'); } });
    const result = await withSpendReservation(db, 0.05, async () => ({ value: 'v', costUsd: null, billable: false }));
    expect(result).toMatchObject({ reserved: true, value: 'v' });
    expect(db.count('release')).toBe(1);
    expect(logged().join('\n')).toContain('"step":"release"');
  });

  it('a settle error after fn threw still rethrows the original error', async () => {
    const db = makeFakeDb({ settle: async () => { throw new Error('settle down'); } });
    await expect(withSpendReservation(db, 0.05, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(db.count('settle')).toBe(1);
  });
});
