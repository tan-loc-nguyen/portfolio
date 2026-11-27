// TEST ONLY (Task 6.4): the harness's teardown as a pure, testable unit (fakes in teardown.test.ts), plus signal cleanup.
//
// A `Rig` is filled in AS resources are created, so a teardown that runs at any moment (afterAll after a hook timeout,
// SIGINT/SIGTERM, a failed start) stops exactly what exists.

export type Rig = {
  /** True once this run started the stack (set BEFORE `db:start` runs: a half-started stack must still be stopped). */
  startedStack: boolean;
  /** Set by the teardown; the start sequence checks it between steps and stops. */
  cancelled: boolean;
  serve?: { pid?: number | undefined };
  fake?: { close(): Promise<void> };
  envDir?: string;
  /** Puts the clone's own generated model config back; set once the test one is written. */
  restoreModel?: () => void;
  /** Names of the bridge containers, set BEFORE each is started. */
  bridges?: string[];
};

export type TeardownOps = {
  killInFlight(): void;
  killServe(serve: NonNullable<Rig['serve']>): Promise<void>;
  removeDir(dir: string): void;
  removeContainers(names: string[]): Promise<void>;
  stopStack(): Promise<void>;
};

/** Idempotent: every call (also concurrent ones) returns the same promise. A failing step never skips the next one. */
export function createTeardown(rig: Rig, ops: TeardownOps): () => Promise<void> {
  let running: Promise<void> | undefined;
  const attempt = async (step: () => unknown): Promise<void> => {
    try {
      await step();
    } catch {
      // best effort: the remaining steps must still run
    }
  };
  return () => {
    running ??= (async () => {
      rig.cancelled = true;
      await attempt(() => ops.killInFlight());
      if (rig.bridges !== undefined) await attempt(() => ops.removeContainers(rig.bridges as string[]));
      if (rig.serve !== undefined) await attempt(() => ops.killServe(rig.serve as NonNullable<Rig['serve']>));
      // after the function, which watches the files it was built from
      if (rig.restoreModel !== undefined) await attempt(() => (rig.restoreModel as () => void)());
      if (rig.fake !== undefined) await attempt(() => (rig.fake as NonNullable<Rig['fake']>).close());
      if (rig.envDir !== undefined) await attempt(() => ops.removeDir(rig.envDir as string));
      if (rig.startedStack) await attempt(() => ops.stopStack());
    })();
    return running;
  };
}

type SignalHost = {
  pid: number;
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  removeListener(signal: NodeJS.Signals, listener: () => void): unknown;
  kill(pid: number, signal: NodeJS.Signals): unknown;
};

/**
 * On SIGINT / SIGTERM: run the teardown, then re-raise the same signal with our handlers removed (so the process ends the way
 * it would have). The detached children never see the terminal's Ctrl-C, and Node emits no 'exit' for a signal death, so this
 * is the only place they can be stopped. Returns a function that removes the handlers.
 */
export function installSignalCleanup(teardown: () => Promise<void>, host: SignalHost = process, signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM']): () => void {
  const listeners = new Map<NodeJS.Signals, () => void>();
  const uninstall = () => {
    for (const [signal, listener] of listeners) host.removeListener(signal, listener);
    listeners.clear();
  };
  let handling = false;
  for (const signal of signals) {
    const listener = () => {
      if (handling) return;
      handling = true;
      void teardown().finally(() => {
        uninstall();
        host.kill(host.pid, signal);
      });
    };
    listeners.set(signal, listener);
    host.on(signal, listener);
  }
  return uninstall;
}
