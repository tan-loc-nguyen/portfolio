// Run state and the ending (Task 9.3, D25 + D31 + D10): pure functions over an immutable RunState, driven by a `now` that
// the caller passes in (performance.now() in 9.4); no timers, no DOM, no storage except the injected one in `bestTime`.
//
// Collectible ids are the INDEX of the collectible in the RESOLVED list (world.collectibles after ensureClimbable), as a string:
// collectibleId(0) === '0'. The run holds exactly one fact per collectible, drawn up front with the injected rng, so the same
// collectible always shows the same fact in a run and no fact can repeat.

export type RunPhase = 'playing' | 'entering' | 'fireworks' | 'cleared';
export type RunState = {
  phase: RunPhase;
  /** Collected ids, in collection order. */
  collected: string[];
  /** One fact per collectible, indexed by id (so `facts.length` is the resolved collectible count, x/N on the end screen). */
  facts: string[];
  startedAt: number;
  /** Set when the slime reaches the castle: the run time stops here, and the ending phases are timed from it. */
  endedAt?: number;
};

/** The walk into the castle and the door closing, from the moment the castle is reached. */
export const ENTER_MS = 900;
/** The fireworks (D31: about 3 s). */
export const FIREWORKS_MS = 3000;
export const DEFAULT_COLLECTIBLES = 5;
/** Shown when the fact pool has fewer entries than the run has collectibles (never with the shipped list of 30+). */
export const FALLBACK_FACT = 'Nothing to see here, but nice find.';
export const BEST_TIME_KEY = 'portfolio:game-best';

export const collectibleId = (index: number): string => String(index);

const clean = (pool: string[]): string[] => {
  const seen = new Set<string>();
  for (const f of pool) if (typeof f === 'string' && f.trim() !== '') seen.add(f);
  return [...seen];
};

/**
 * A new run: `count` distinct facts from `facts` (a partial Fisher-Yates over a copy with the injected rng; a seeded rng gives
 * the same run). `count` = the number of RESOLVED collectibles (normally 5, fewer when sections are missing or the safety net
 * dropped some). Blank and duplicate pool entries are ignored; when the pool is smaller than `count` the rest is FALLBACK_FACT.
 * `now` is the start time (default 0 for tests; 9.4 passes performance.now()).
 */
export function startRun(facts: string[], rng: () => number, now: number = 0, count: number = DEFAULT_COLLECTIBLES): RunState {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const pool = clean(facts);
  const take = Math.min(n, pool.length);
  for (let i = 0; i < take; i++) {
    const r = rng();
    const j = i + Math.min(pool.length - i - 1, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * (pool.length - i))));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const dealt = pool.slice(0, take);
  while (dealt.length < n) dealt.push(FALLBACK_FACT);
  return { phase: 'playing', collected: [], facts: dealt, startedAt: Number.isFinite(now) ? now : 0 };
}

const validId = (state: RunState, id: string): boolean => {
  if (!/^(0|[1-9]\d*)$/.test(id)) return false;
  return Number(id) < state.facts.length;
};

/**
 * Collecting: returns the fact for this collectible. An unknown id, an id already collected, or any call outside the 'playing'
 * phase (input is locked from the castle on) is a no-op: the SAME state object and an empty fact (`''` = nothing new to show).
 */
export function collect(state: RunState, id: string): { state: RunState; fact: string } {
  if (state.phase !== 'playing' || typeof id !== 'string' || !validId(state, id) || state.collected.includes(id)) return { state, fact: '' };
  return { state: { ...state, collected: [...state.collected, id] }, fact: state.facts[Number(id)]! };
}

/** The facts the visitor found, in collection order (the end screen's list). */
export function foundFacts(state: RunState): string[] {
  return state.collected.map((id) => state.facts[Number(id)]!);
}

/** The slime reached the castle (whether or not everything was collected): playing -> entering, the run time stops. Any other phase: the same state. */
export function reachCastle(state: RunState, now: number): RunState {
  if (state.phase !== 'playing') return state;
  const t = Number.isFinite(now) ? Math.max(now, state.startedAt) : state.startedAt;
  return { ...state, phase: 'entering', endedAt: t };
}

/**
 * Time-driven ending: entering -> fireworks once ENTER_MS have passed since the castle was reached -> cleared after FIREWORKS_MS more.
 * A long gap between ticks skips ahead (a background tab goes straight to cleared). Reduced motion: no fireworks, straight to
 * cleared on the next tick. Phases only move forward; 'playing' and 'cleared' come back unchanged (same object).
 */
export function tickEnding(state: RunState, now: number, reducedMotion: boolean): RunState {
  if (state.phase === 'playing' || state.phase === 'cleared') return state;
  if (reducedMotion) return { ...state, phase: 'cleared' };
  const elapsed = now - (state.endedAt ?? state.startedAt);
  if (!(elapsed >= ENTER_MS)) return state;
  if (elapsed >= ENTER_MS + FIREWORKS_MS) return { ...state, phase: 'cleared' };
  return state.phase === 'entering' ? { ...state, phase: 'fireworks' } : state;
}

/** Run time in ms (castle time minus start); 0 while the run is still going. */
export function runMs(state: RunState): number {
  return state.endedAt === undefined ? 0 : state.endedAt - state.startedAt;
}

type BestStorage = Pick<Storage, 'getItem' | 'setItem'>;

const validTime = (n: number) => Number.isSafeInteger(n) && n > 0;

/**
 * Records a finished run's time (whole ms) and returns the best (smallest) time. Garbage in storage (anything but a positive
 * integer string) is ignored and replaced; an invalid `ms` (NaN, <= 0, infinite) changes nothing and returns the stored best,
 * or NaN when there is none; a storage that throws (private mode, quota) or is missing just means this run counts as the best.
 * Nothing is written unless the time improves.
 */
export function bestTime(storage: BestStorage | null | undefined, ms: number): number {
  let stored: number | null = null;
  try {
    const raw = storage?.getItem(BEST_TIME_KEY) ?? null;
    if (raw !== null && /^\d+$/.test(raw) && validTime(Number(raw))) stored = Number(raw);
  } catch {
    stored = null;
  }
  if (!Number.isFinite(ms) || ms <= 0) return stored ?? NaN;
  const time = Math.max(1, Math.round(ms));
  if (!validTime(time)) return stored ?? NaN;
  if (stored !== null && stored <= time) return stored;
  try {
    storage?.setItem(BEST_TIME_KEY, String(time));
  } catch {
    /* the run still counts as the best for this screen */
  }
  return time;
}
