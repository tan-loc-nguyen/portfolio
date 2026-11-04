// Run state and the ending (D25, D31, D10): pure functions over an immutable RunState; `now` is injected.
// Facts are dealt per STABLE collectible id up front; N = ids dealt.

export type RunPhase = 'playing' | 'entering' | 'fireworks' | 'cleared';
export type RunState = {
  phase: RunPhase;
  /** Collected ids, in collection order. */
  collected: string[];
  /** One fact per collectible id; its key count is N. */
  facts: Record<string, string>;
  startedAt: number;
  /** Set at the castle: run time stops here. */
  endedAt?: number;
};

/** The walk into the castle. */
export const ENTER_MS = 900;
/** D31: about 3 s. */
export const FIREWORKS_MS = 3000;
/** Used when the fact pool is smaller than the collectible count. */
export const FALLBACK_FACT = 'Nothing to see here, but nice find.';
export const BEST_TIME_KEY = 'portfolio:game-best';

const clean = (pool: string[]): string[] => {
  const seen = new Set<string>();
  for (const f of pool) if (typeof f === 'string' && f.trim() !== '') seen.add(f);
  return [...seen];
};

const cleanIds = (ids: readonly string[]): string[] => {
  const seen = new Set<string>();
  for (const id of ids) if (typeof id === 'string' && id.trim() !== '' && id !== '__proto__') seen.add(id);
  return [...seen];
};

/** New run: one distinct fact per id (partial Fisher-Yates, injected rng); extras get FALLBACK_FACT. */
export function startRun(facts: string[], rng: () => number, now: number, ids: readonly string[]): RunState {
  const keys = cleanIds(ids);
  const pool = clean(facts);
  const take = Math.min(keys.length, pool.length);
  for (let i = 0; i < take; i++) {
    const r = rng();
    const j = i + Math.min(pool.length - i - 1, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * (pool.length - i))));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const dealt: Record<string, string> = {};
  keys.forEach((id, i) => {
    dealt[id] = i < take ? pool[i]! : FALLBACK_FACT;
  });
  return { phase: 'playing', collected: [], facts: dealt, startedAt: Number.isFinite(now) ? now : 0 };
}

/** Returns the fact for an id; undealt, already collected, or non-'playing' is a no-op (same state, `''`). */
export function collect(state: RunState, id: string): { state: RunState; fact: string } {
  if (state.phase !== 'playing' || typeof id !== 'string' || !Object.hasOwn(state.facts, id) || state.collected.includes(id)) return { state, fact: '' };
  return { state: { ...state, collected: [...state.collected, id] }, fact: state.facts[id]! };
}

/** Found facts in collection order. */
export function foundFacts(state: RunState): string[] {
  return state.collected.map((id) => state.facts[id]!);
}

/** playing -> entering and the run time stops; any other phase is unchanged. */
export function reachCastle(state: RunState, now: number): RunState {
  if (state.phase !== 'playing') return state;
  const t = Number.isFinite(now) ? Math.max(now, state.startedAt) : state.startedAt;
  return { ...state, phase: 'entering', endedAt: t };
}

/** entering -> fireworks -> cleared by elapsed time; reduced motion skips to cleared. */
export function tickEnding(state: RunState, now: number, reducedMotion: boolean): RunState {
  if (state.phase === 'playing' || state.phase === 'cleared') return state;
  if (reducedMotion) return { ...state, phase: 'cleared' };
  const elapsed = now - (state.endedAt ?? state.startedAt);
  if (!(elapsed >= ENTER_MS)) return state;
  if (elapsed >= ENTER_MS + FIREWORKS_MS) return { ...state, phase: 'cleared' };
  return state.phase === 'entering' ? { ...state, phase: 'fireworks' } : state;
}

/** Run time in ms; 0 while running. */
export function runMs(state: RunState): number {
  return state.endedAt === undefined ? 0 : state.endedAt - state.startedAt;
}

type BestStorage = Pick<Storage, 'getItem' | 'setItem'>;

const validTime = (n: number) => Number.isSafeInteger(n) && n > 0;

/** Records a run time and returns the best; ties write nothing, bad or missing storage is tolerated. */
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
    /* still best for this screen */
  }
  return time;
}
