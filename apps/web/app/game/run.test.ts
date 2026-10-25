import { describe, expect, it } from 'vitest';
import {
  BEST_TIME_KEY,
  ENTER_MS,
  FALLBACK_FACT,
  FIREWORKS_MS,
  bestTime,
  collect,
  collectibleId,
  foundFacts,
  reachCastle,
  runMs,
  startRun,
  tickEnding,
  type RunState,
} from './run';
import FACTS from './fun-facts.json';

/** mulberry32: a small seeded PRNG so the property tests are reproducible. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const POOL = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

describe('startRun', () => {
  it('starts playing, nothing collected, with `count` distinct facts from the pool and the start time', () => {
    const s = startRun(POOL, seeded(1), 1234, 5);
    expect(s.phase).toBe('playing');
    expect(s.collected).toEqual([]);
    expect(s.startedAt).toBe(1234);
    expect(s.endedAt).toBeUndefined();
    expect(s.facts).toHaveLength(5);
    expect(new Set(s.facts).size).toBe(5);
    for (const f of s.facts) expect(POOL).toContain(f);
  });
  it('defaults to five collectibles and a start time of 0', () => {
    const s = startRun(POOL, seeded(1));
    expect(s.facts).toHaveLength(5);
    expect(s.startedAt).toBe(0);
  });
  it('is deterministic for a seeded rng and varies between seeds', () => {
    expect(startRun(POOL, seeded(42), 0, 5)).toEqual(startRun(POOL, seeded(42), 0, 5));
    const seen = new Set(Array.from({ length: 30 }, (_, i) => startRun(POOL, seeded(i), 0, 5).facts.join('|')));
    expect(seen.size).toBeGreaterThan(20);
  });
  it('does not mutate the pool', () => {
    const pool = [...POOL];
    startRun(pool, seeded(3), 0, 5);
    expect(pool).toEqual(POOL);
  });
  it('is uniform enough: every pool fact is drawn first at least once over many seeds', () => {
    const first = new Set(Array.from({ length: 400 }, (_, i) => startRun(POOL, seeded(i), 0, 5).facts[0]));
    expect(first.size).toBe(POOL.length);
  });
  it('honours the count (the RESOLVED collectible count: 0, 2, 5, 8)', () => {
    for (const n of [0, 2, 5, 8]) expect(startRun(POOL, seeded(5), 0, n).facts).toHaveLength(n);
  });
  it('never repeats a fact in one run, across 300 seeds, for the real pool', () => {
    for (let seed = 0; seed < 300; seed++) {
      const s = startRun(FACTS, seeded(seed), 0, 5);
      expect(new Set(s.facts).size, `seed ${seed}`).toBe(5);
    }
  });
  it('a pool smaller than the count falls back gracefully: every pool fact once, then the fallback line', () => {
    const s = startRun(['x', 'y'], seeded(1), 0, 5);
    expect(s.facts).toHaveLength(5);
    expect([...s.facts.slice(0, 2)].sort()).toEqual(['x', 'y']);
    expect(s.facts.slice(2)).toEqual([FALLBACK_FACT, FALLBACK_FACT, FALLBACK_FACT]);
    expect(startRun([], seeded(1), 0, 2).facts).toEqual([FALLBACK_FACT, FALLBACK_FACT]);
  });
  it('drops duplicates and blanks from the pool before drawing', () => {
    const s = startRun(['a', 'a', '', '  ', 'b', 'b'], seeded(1), 0, 2);
    expect([...s.facts].sort()).toEqual(['a', 'b']);
  });
  it('survives a rng that returns 0, 1 or NaN (no out-of-range pick, no repeats)', () => {
    for (const r of [() => 0, () => 1, () => NaN, () => 0.999999999]) {
      const s = startRun(POOL, r, 0, 5);
      expect(s.facts).toHaveLength(5);
      expect(new Set(s.facts).size).toBe(5);
      for (const f of s.facts) expect(POOL).toContain(f);
    }
  });
  it('a negative, fractional or NaN count is treated as a whole number >= 0', () => {
    expect(startRun(POOL, seeded(1), 0, -3).facts).toHaveLength(0);
    expect(startRun(POOL, seeded(1), 0, 2.9).facts).toHaveLength(2);
    expect(startRun(POOL, seeded(1), 0, NaN).facts).toHaveLength(0);
  });
});

describe('collect', () => {
  const fresh = () => startRun(POOL, seeded(9), 0, 5);
  it('returns the fact tied to the collectible and records the id', () => {
    const s = fresh();
    const r = collect(s, collectibleId(2));
    expect(r.fact).toBe(s.facts[2]);
    expect(r.state.collected).toEqual(['2']);
    expect(s.collected).toEqual([]); // immutable
  });
  it('collecting the same id twice is a no-op: same state, no new fact, no duplicate', () => {
    const once = collect(fresh(), '1');
    const twice = collect(once.state, '1');
    expect(twice.state).toBe(once.state);
    expect(twice.fact).toBe('');
    expect(twice.state.collected).toEqual(['1']);
  });
  it.each(['', '5', '-1', '1.5', '01', 'abc', ' 1', '1e0', 'NaN', '99'])('an unknown id %j is a no-op', (id) => {
    const s = fresh();
    const r = collect(s, id);
    expect(r.state).toBe(s);
    expect(r.fact).toBe('');
  });
  it('five different ids give five different facts, in any order, never repeating', () => {
    for (let seed = 0; seed < 50; seed++) {
      let s = startRun(FACTS, seeded(seed), 0, 5);
      const order = ['3', '0', '4', '1', '2'];
      const got: string[] = [];
      for (const id of order) {
        const r = collect(s, id);
        got.push(r.fact);
        s = r.state;
      }
      expect(new Set(got).size).toBe(5);
      expect(s.collected).toEqual(order);
    }
  });
  it('is a no-op once the run has left the playing phase (input is locked)', () => {
    const e = reachCastle(fresh(), 5000);
    const r = collect(e, '0');
    expect(r.state).toBe(e);
    expect(r.fact).toBe('');
  });
  it('foundFacts lists the facts of the collected ids in collection order', () => {
    let s = fresh();
    s = collect(s, '4').state;
    s = collect(s, '1').state;
    expect(foundFacts(s)).toEqual([s.facts[4], s.facts[1]]);
    expect(foundFacts(fresh())).toEqual([]);
  });
});

describe('reachCastle / tickEnding', () => {
  const playing = (n = 5) => startRun(POOL, seeded(2), 1000, n);

  it('reaching the castle with 2 of 5 collected still ends the run: collected stays 2, endedAt is set, input locked', () => {
    let s = playing();
    s = collect(s, '0').state;
    s = collect(s, '3').state;
    const e = reachCastle(s, 7000);
    expect(e.phase).toBe('entering');
    expect(e.collected).toHaveLength(2);
    expect(e.endedAt).toBe(7000);
    expect(runMs(e)).toBe(6000);
  });
  it('reachCastle is idempotent: a second call (any phase) returns the same state, endedAt unchanged', () => {
    const e = reachCastle(playing(), 3000);
    expect(reachCastle(e, 9000)).toBe(e);
    const f = tickEnding(e, 3000 + ENTER_MS, false);
    expect(reachCastle(f, 20000)).toBe(f);
    const c = tickEnding(f, 1e9, false);
    expect(reachCastle(c, 2e9)).toBe(c);
    expect(c.endedAt).toBe(3000);
  });
  it('a clock that runs backwards or is NaN cannot make the run end before it started', () => {
    expect(reachCastle(playing(), 10).endedAt).toBe(1000);
    expect(reachCastle(playing(), NaN).endedAt).toBe(1000);
  });
  it('tickEnding does nothing while playing', () => {
    const s = playing();
    expect(tickEnding(s, 1e9, false)).toBe(s);
    expect(tickEnding(s, 1e9, true)).toBe(s);
  });
  it('entering -> fireworks after ENTER_MS -> cleared after FIREWORKS_MS more (time-based, from the castle time)', () => {
    expect(ENTER_MS).toBe(900);
    expect(FIREWORKS_MS).toBe(3000);
    const e = reachCastle(playing(), 5000);
    expect(tickEnding(e, 5000, false)).toBe(e);
    expect(tickEnding(e, 5000 + ENTER_MS - 1, false)).toBe(e);
    const f = tickEnding(e, 5000 + ENTER_MS, false);
    expect(f.phase).toBe('fireworks');
    expect(tickEnding(f, 5000 + ENTER_MS + FIREWORKS_MS - 1, false)).toBe(f);
    const c = tickEnding(f, 5000 + ENTER_MS + FIREWORKS_MS, false);
    expect(c.phase).toBe('cleared');
    expect(c.endedAt).toBe(5000);
    expect(c.collected).toEqual(e.collected);
    expect(c.facts).toEqual(e.facts);
  });
  it('a long gap between ticks (a background tab) goes straight to cleared', () => {
    const e = reachCastle(playing(), 5000);
    expect(tickEnding(e, 5000 + 60_000, false).phase).toBe('cleared');
    expect(tickEnding(tickEnding(e, 5000 + ENTER_MS, false), 5000 + 60_000, false).phase).toBe('cleared');
  });
  it('reduced motion skips the fireworks: entering -> cleared on the next tick, whatever the time', () => {
    const e = reachCastle(playing(), 5000);
    expect(tickEnding(e, 5000, true).phase).toBe('cleared');
    const f = tickEnding(e, 5000 + ENTER_MS, false);
    expect(tickEnding(f, 5000 + ENTER_MS + 1, true).phase).toBe('cleared');
  });
  it('cleared is final: no tick or reachCastle changes it', () => {
    const c = tickEnding(reachCastle(playing(), 5000), 1e9, false);
    expect(tickEnding(c, 2e9, false)).toBe(c);
    expect(tickEnding(c, 0, true)).toBe(c);
    expect(collect(c, '0').state).toBe(c);
  });
  it('phases only move forward, under random ticks (property)', () => {
    const order: RunState['phase'][] = ['playing', 'entering', 'fireworks', 'cleared'];
    const rng = seeded(77);
    for (let trial = 0; trial < 100; trial++) {
      let s = playing();
      let now = 1000;
      let rank = 0;
      for (let i = 0; i < 40; i++) {
        now += Math.floor(rng() * 1500) - 200; // sometimes backwards
        const op = rng();
        s = op < 0.2 ? reachCastle(s, now) : tickEnding(s, now, rng() < 0.2);
        const r = order.indexOf(s.phase);
        expect(r).toBeGreaterThanOrEqual(rank);
        rank = r;
      }
    }
  });
  it('a clock that goes backwards does not undo anything', () => {
    const f = tickEnding(reachCastle(playing(), 5000), 5000 + ENTER_MS, false);
    expect(tickEnding(f, 100, false)).toBe(f);
  });
  it('does not mutate its input', () => {
    const s = playing();
    const copy = structuredClone(s);
    reachCastle(s, 5000);
    expect(s).toEqual(copy);
  });
});

describe('bestTime', () => {
  const fake = (initial?: string) => {
    const data = new Map<string, string>();
    if (initial !== undefined) data.set(BEST_TIME_KEY, initial);
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
  };
  it('the first run becomes the best and is stored', () => {
    const s = fake();
    expect(bestTime(s, 42_000)).toBe(42_000);
    expect(s.data.get(BEST_TIME_KEY)).toBe('42000');
  });
  it('keeps the minimum', () => {
    const s = fake();
    bestTime(s, 42_000);
    expect(bestTime(s, 50_000)).toBe(42_000);
    expect(bestTime(s, 30_000)).toBe(30_000);
    expect(bestTime(s, 30_000)).toBe(30_000);
    expect(s.data.get(BEST_TIME_KEY)).toBe('30000');
  });
  it('does not write when the run is not a new best', () => {
    let writes = 0;
    const s = { getItem: () => '1000', setItem: () => void writes++ };
    expect(bestTime(s, 2000)).toBe(1000);
    expect(writes).toBe(0);
  });
  it.each([NaN, -5, 0, Infinity, -Infinity])('ignores an invalid run time (%s): the stored best stays, nothing is written', (bad) => {
    const s = fake('9000');
    expect(bestTime(s, bad)).toBe(9000);
    expect(s.data.get(BEST_TIME_KEY)).toBe('9000');
  });
  it('an invalid run time with no stored best returns NaN (nothing to show)', () => {
    expect(bestTime(fake(), NaN)).toBeNaN();
  });
  it.each(['abc', '', '-100', '0', '1e3', 'NaN', 'Infinity', '12.5.1', ' 500', '99999999999999999999999'])('a garbage stored value %j is ignored and replaced', (raw) => {
    const s = fake(raw);
    expect(bestTime(s, 8000)).toBe(8000);
    expect(s.data.get(BEST_TIME_KEY)).toBe('8000');
  });
  it('rounds to whole milliseconds', () => {
    expect(bestTime(fake(), 1234.6)).toBe(1235);
    expect(bestTime(fake(), 0.2)).toBe(1);
  });
  it('survives a storage that throws on read and/or write: still returns this run as the best', () => {
    const readFails = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => undefined };
    const writeFails = { getItem: () => '5000', setItem: () => { throw new Error('QuotaExceededError'); } };
    const bothFail = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('y'); } };
    expect(bestTime(readFails, 7000)).toBe(7000);
    expect(bestTime(writeFails, 3000)).toBe(3000);
    expect(bestTime(writeFails, 9000)).toBe(5000);
    expect(bestTime(bothFail, 4000)).toBe(4000);
  });
  it('survives no storage (null / undefined)', () => {
    expect(bestTime(null, 4000)).toBe(4000);
    expect(bestTime(undefined, 4000)).toBe(4000);
  });
});

describe('runMs', () => {
  it('is endedAt - startedAt, and 0 while the run is still going', () => {
    const s = startRun(POOL, seeded(1), 100, 5);
    expect(runMs(s)).toBe(0);
    expect(runMs(reachCastle(s, 1100))).toBe(1000);
  });
});
