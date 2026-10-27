import { describe, expect, it } from 'vitest';
import {
  BEST_TIME_KEY,
  ENTER_MS,
  FALLBACK_FACT,
  FIREWORKS_MS,
  bestTime,
  collect,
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

/** Stable ids as the placement sets give them: `${set.id}:${index in the set}`. */
const ids = (n: number, set = 'A') => Array.from({ length: n }, (_, i) => `${set}:${i}`);
const factsOf = (s: RunState) => Object.values(s.facts);

describe('startRun', () => {
  it('starts playing, nothing collected, one distinct fact per id from the pool, and the start time', () => {
    const s = startRun(POOL, seeded(1), 1234, ids(5));
    expect(s.phase).toBe('playing');
    expect(s.collected).toEqual([]);
    expect(s.startedAt).toBe(1234);
    expect(s.endedAt).toBeUndefined();
    expect(Object.keys(s.facts)).toEqual(ids(5));
    expect(new Set(factsOf(s)).size).toBe(5);
    for (const f of factsOf(s)) expect(POOL).toContain(f);
  });
  it('RunState stays JSON-simple (a round trip through JSON changes nothing)', () => {
    const s = collect(startRun(POOL, seeded(1), 10, ids(5)), 'A:2').state;
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
  it('is deterministic for a seeded rng and varies between seeds', () => {
    expect(startRun(POOL, seeded(42), 0, ids(5))).toEqual(startRun(POOL, seeded(42), 0, ids(5)));
    const seen = new Set(Array.from({ length: 30 }, (_, i) => factsOf(startRun(POOL, seeded(i), 0, ids(5))).join('|')));
    expect(seen.size).toBeGreaterThan(20);
  });
  it('does not mutate the pool or the id list', () => {
    const pool = [...POOL];
    const list = ids(5);
    startRun(pool, seeded(3), 0, list);
    expect(pool).toEqual(POOL);
    expect(list).toEqual(ids(5));
  });
  it('is uniform enough: every pool fact is dealt to the first id at least once over many seeds', () => {
    const first = new Set(Array.from({ length: 400 }, (_, i) => startRun(POOL, seeded(i), 0, ids(5)).facts['A:0']));
    expect(first.size).toBe(POOL.length);
  });
  it('deals one fact per id, however many ids (the RESOLVED collectibles: 0, 2, 5, 8)', () => {
    for (const n of [0, 2, 5, 8]) expect(Object.keys(startRun(POOL, seeded(5), 0, ids(n)).facts)).toEqual(ids(n));
  });
  it('ids may be any strings (the set id and index), duplicates in the list count once', () => {
    const s = startRun(POOL, seeded(5), 0, ['C:1', 'C:4', 'C:1']);
    expect(Object.keys(s.facts).sort()).toEqual(['C:1', 'C:4']);
  });
  it('never repeats a fact in one run, across 300 seeds, for the real pool', () => {
    for (let seed = 0; seed < 300; seed++) {
      const s = startRun(FACTS, seeded(seed), 0, ids(5));
      expect(new Set(factsOf(s)).size, `seed ${seed}`).toBe(5);
    }
  });
  it('a pool smaller than the id list falls back gracefully: every pool fact once, then the fallback line', () => {
    const s = startRun(['x', 'y'], seeded(1), 0, ids(5));
    const f = ids(5).map((id) => s.facts[id]);
    expect([...f.slice(0, 2)].sort()).toEqual(['x', 'y']);
    expect(f.slice(2)).toEqual([FALLBACK_FACT, FALLBACK_FACT, FALLBACK_FACT]);
    expect(factsOf(startRun([], seeded(1), 0, ids(2)))).toEqual([FALLBACK_FACT, FALLBACK_FACT]);
  });
  it('drops duplicates and blanks from the pool before drawing', () => {
    const s = startRun(['a', 'a', '', '  ', 'b', 'b'], seeded(1), 0, ids(2));
    expect(factsOf(s).sort()).toEqual(['a', 'b']);
  });
  it('survives a rng that returns 0, 1 or NaN (no out-of-range pick, no repeats)', () => {
    for (const r of [() => 0, () => 1, () => NaN, () => 0.999999999]) {
      const s = startRun(POOL, r, 0, ids(5));
      expect(factsOf(s)).toHaveLength(5);
      expect(new Set(factsOf(s)).size).toBe(5);
      for (const f of factsOf(s)) expect(POOL).toContain(f);
    }
  });
  it('ignores non-string and blank ids', () => {
    expect(Object.keys(startRun(POOL, seeded(1), 0, ['A:0', '', 7 as unknown as string]).facts)).toEqual(['A:0']);
  });
});

describe('collect (facts are keyed by stable collectible id)', () => {
  const fresh = () => startRun(POOL, seeded(9), 0, ids(5));
  it('returns the fact tied to the collectible and records the id', () => {
    const s = fresh();
    const r = collect(s, 'A:2');
    expect(r.fact).toBe(s.facts['A:2']);
    expect(r.state.collected).toEqual(['A:2']);
    expect(s.collected).toEqual([]); // immutable
  });
  it('collecting the same id twice is a no-op: same state, no new fact, no duplicate', () => {
    const once = collect(fresh(), 'A:1');
    const twice = collect(once.state, 'A:1');
    expect(twice.state).toBe(once.state);
    expect(twice.fact).toBe('');
    expect(twice.state.collected).toEqual(['A:1']);
  });
  it.each(['', 'A:5', 'B:0', '2', 'a:0', '-1', 'abc', ' A:1', 'A:01', '__proto__', 'constructor', 'toString', 'hasOwnProperty'])('an unknown id %j is a no-op', (id) => {
    const s = fresh();
    const r = collect(s, id);
    expect(r.state).toBe(s);
    expect(r.fact).toBe('');
  });
  it('five different ids give five different facts, in any order, never repeating', () => {
    for (let seed = 0; seed < 50; seed++) {
      let s = startRun(FACTS, seeded(seed), 0, ids(5));
      const order = ['A:3', 'A:0', 'A:4', 'A:1', 'A:2'];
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
    const r = collect(e, 'A:0');
    expect(r.state).toBe(e);
    expect(r.fact).toBe('');
  });
  it('foundFacts lists the facts of the collected ids in collection order', () => {
    let s = fresh();
    s = collect(s, 'A:4').state;
    s = collect(s, 'A:1').state;
    expect(foundFacts(s)).toEqual([s.facts['A:4'], s.facts['A:1']]);
    expect(foundFacts(fresh())).toEqual([]);
  });
  it('stable ids: a re-resolve mid-run that drops or re-adds collectibles never moves a fact to another id', () => {
    const start = startRun(FACTS, seeded(11), 0, ['B:0', 'B:1', 'B:2', 'B:3', 'B:4']);
    const dealt = { ...start.facts };
    // The first resolve; B:1 is collected.
    let s = collect(start, 'B:1').state;
    // After a resize B:2 and B:3 are dropped (not in the new list), later B:3 is back: the run only ever sees ids.
    for (const present of [['B:0', 'B:1', 'B:4'], ['B:0', 'B:1', 'B:3', 'B:4'], ['B:4']]) {
      for (const id of present) {
        const r = collect(s, id);
        if (r.fact !== '') {
          expect(r.fact, id).toBe(dealt[id]);
          s = r.state;
        }
      }
    }
    expect(s.facts).toEqual(dealt);
    expect(s.collected).toEqual(['B:1', 'B:0', 'B:4', 'B:3']);
    expect(foundFacts(s)).toEqual(['B:1', 'B:0', 'B:4', 'B:3'].map((id) => dealt[id]));
  });
  it('N is fixed at the start: an id that was dealt but is never collected (dropped by a later resize) leaves collected < N and the run still ends normally', () => {
    let s = startRun(POOL, seeded(4), 0, ids(5));
    s = collect(s, 'A:0').state;
    const e = tickEnding(reachCastle(s, 3000), 1e9, false);
    expect(e.phase).toBe('cleared');
    expect(e.collected).toEqual(['A:0']);
    expect(Object.keys(e.facts)).toHaveLength(5);
  });
});

describe('reachCastle / tickEnding', () => {
  const playing = (n = 5) => startRun(POOL, seeded(2), 1000, ids(n));

  it('reaching the castle with 2 of 5 collected still ends the run: collected stays 2, endedAt is set, input locked', () => {
    let s = playing();
    s = collect(s, 'A:0').state;
    s = collect(s, 'A:3').state;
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
    expect(collect(c, 'A:0').state).toBe(c);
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
  it('rounds to whole milliseconds INSIDE (callers pass the raw ms); the rounded values are compared, so ties are safe', () => {
    expect(bestTime(fake(), 1234.6)).toBe(1235);
    expect(bestTime(fake(), 0.2)).toBe(1);
    const s = fake();
    expect(bestTime(s, 1234.4)).toBe(1234);
    expect(s.data.get(BEST_TIME_KEY)).toBe('1234');
    let writes = 0;
    const counting = { getItem: (k: string) => s.getItem(k), setItem: () => void writes++ };
    expect(bestTime(counting, 1233.6)).toBe(1234); // rounds to 1234: a tie, not a new best, no write
    expect(bestTime(counting, 1234.49)).toBe(1234);
    expect(writes).toBe(0);
    expect(bestTime(counting, 1233.4)).toBe(1233); // rounds to 1233: better
    expect(writes).toBe(1);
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
    const s = startRun(POOL, seeded(1), 100, ids(5));
    expect(runMs(s)).toBe(0);
    expect(runMs(reachCastle(s, 1100))).toBe(1000);
  });
});
