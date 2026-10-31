// The ONE thing the prerendered page and the lazy game chunk share (Task 9.4), like chat/openStore.ts: tiny, in the initial
// chunk, no game code. The idle slime button and the footer link call `start`; GameHost mounts the lazy game while `running`;
// the game announces through `announce` (the live region lives in GameHost so it exists before anything is said).

export type GameSnapshot = {
  running: boolean;
  /** The polite live region's text. */
  announcement: string;
  /** Which entry point shows "This one needs a keyboard": touch-only devices never start the game. */
  note: 'ask' | 'footer' | null;
};

export type EntryPoint = 'ask' | 'footer';

/** `(hover: none) and (pointer: coarse)`: a phone or tablet without a pointer or keyboard (D24: desktop only). */
export const TOUCH_ONLY_QUERY = '(hover: none) and (pointer: coarse)';
export const isTouchOnly = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(TOUCH_ONLY_QUERY).matches;

/** Shown (and announced through the live region) on a touch-only device. */
export const TOUCH_NOTE = 'This one needs a keyboard. Try it on desktop!';

const INITIAL: GameSnapshot = { running: false, announcement: '', note: null };

export function createGameStore(touchOnly: () => boolean = isTouchOnly) {
  let state: GameSnapshot = INITIAL;
  let opener: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const set = (next: GameSnapshot) => {
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };
  return {
    getSnapshot: (): GameSnapshot => state,
    getServerSnapshot: (): GameSnapshot => INITIAL,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Start the game, or (touch-only devices) show the keyboard note and load nothing. `from` is where focus returns on exit. */
    start(from: HTMLElement | null, entry: EntryPoint): void {
      if (state.running) return;
      if (touchOnly()) {
        set({ ...state, note: entry, announcement: TOUCH_NOTE }); // spoken by the live region that exists since first paint
        return;
      }
      opener = from;
      set({ ...state, running: true, note: null });
    },
    stop(): void {
      if (!state.running) return;
      set({ ...state, running: false });
    },
    announce(text: string): void {
      set({ ...state, announcement: text });
    },
    getOpener: (): HTMLElement | null => opener,
  };
}

export const gameStore = createGameStore();
