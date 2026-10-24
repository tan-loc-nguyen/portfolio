// The ONE thing the prerendered page and the lazily loaded chat share (Task 8.2, ruling 1). The ask section, the ask
// buttons and the chips are static and tiny: they only talk to this store (no useChat, no zod, no dialog library in
// the initial chunk). The lazy chat chunk reads it to open, to send the chip's question, and to close.
//
// A chip click is never lost: `request(question)` opens at once and parks the question in `pending`; whoever mounts
// first and is ready to send calls `take()`, which hands it out exactly once (React StrictMode runs effects twice).

export type OpenSnapshot = {
  open: boolean;
  /** True from the first open on: the lazy chat chunk is mounted from then on and stays mounted when closed (D8). */
  everOpened: boolean;
  /** A question waiting to be sent (a chip click). */
  pending: string | null;
  /** Bumped by every open()/request(): "put the focus in the input" re-runs even when the chat is already open. */
  focusSeq: number;
};

export type OpenStore = ReturnType<typeof createOpenStore>;

const INITIAL: OpenSnapshot = { open: false, everOpened: false, pending: null, focusSeq: 0 };

export function createOpenStore() {
  let state: OpenSnapshot = INITIAL;
  let opener: HTMLElement | null = null;
  let focusHandled = 0;
  const listeners = new Set<() => void>();

  const set = (next: OpenSnapshot) => {
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  };

  return {
    getSnapshot: (): OpenSnapshot => state,
    getServerSnapshot: (): OpenSnapshot => INITIAL,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Open the chat. `from` is the element to give focus back to on close (an opener-less call keeps the old one). */
    open(from?: HTMLElement | null): void {
      if (from) opener = from;
      set({ ...state, open: true, everOpened: true, focusSeq: state.focusSeq + 1 });
    },

    /** Open and send `question` once the chat is ready. A second request while one is parked is ignored (double click). */
    request(question?: string, from?: HTMLElement | null): void {
      if (from) opener = from;
      const text = question?.trim();
      const pending = text && state.pending === null ? text : state.pending;
      set({ ...state, open: true, everOpened: true, pending, focusSeq: state.focusSeq + 1 });
    },

    /** The parked question, once: a second call (StrictMode's second effect run) gets null. */
    take(): string | null {
      const q = state.pending;
      if (q !== null) set({ ...state, pending: null });
      return q;
    },

    /** Close. A question nobody took is dropped: the visitor closed before it was sent. */
    close(): void {
      if (!state.open && state.pending === null) return;
      set({ ...state, open: false, pending: null });
    },

    /**
     * True once per open()/request(): "move focus into the panel" is a reaction to a user action. A panel that only
     * remounts (the viewport crossed 1024px while it was open) must not take the focus again.
     */
    takeFocus(): boolean {
      if (state.focusSeq === focusHandled) return false;
      focusHandled = state.focusSeq;
      return true;
    },

    getOpener: (): HTMLElement | null => opener,
  };
}

export const openStore = createOpenStore();
