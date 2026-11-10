// The "Say hello?" copy logic, DOM-free so it can be unit tested with a fake clipboard.
export type CopyStatus = 'ready' | 'copied' | 'failed';

/** How long the address and the copied bubble stay before the button returns. */
export const HOLD_MS = 3500;

type Clipboard = { writeText(text: string): Promise<void> };

/** Calls writeText synchronously (so it stays inside the click's user gesture); false when there is no clipboard or it rejects. */
export async function writeToClipboard(text: string, clipboard: Clipboard | undefined): Promise<boolean> {
  try {
    if (!clipboard) return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

type Deps = {
  text: string;
  getClipboard: () => Clipboard | undefined;
  onStatus: (status: CopyStatus) => void;
};

/** `copied` settles back to `ready` after HOLD_MS (the cue to start the return); copying again restarts that; `failed` stays until the next try. */
export function createCopier({ text, getClipboard, onStatus }: Deps) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  return {
    async copy() {
      const done = writeToClipboard(text, getClipboard());
      clearTimeout(timer);
      const ok = await done;
      if (disposed) return;
      clearTimeout(timer); // another copy may have started its hold while this one was in flight
      onStatus(ok ? 'copied' : 'failed');
      if (ok) timer = setTimeout(() => onStatus('ready'), HOLD_MS);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

export type Phase = 'idle' | 'open' | 'deleting' | 'retyping';

/** The `--frame` token ("40ms", "0.04s") as milliseconds; 0 for anything else. */
export function parseFrameMs(value: string): number {
  const m = /^\s*([\d.]+)(ms|s)\s*$/.exec(value);
  return m ? parseFloat(m[1]!) * (m[2] === 's' ? 1000 : 1) : 0;
}

type ReturnDeps = { addressLength: number; labelLength: number; frameMs: () => number; onPhase: (phase: Phase) => void };

/** The stepped return: one frame per deleted character, then one per typed label character (a frame of slack each, so the CSS steps have finished). */
export function createReturner({ addressLength, labelLength, frameMs, onPhase }: ReturnDeps) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    start() {
      clearTimeout(timer);
      const frame = frameMs();
      onPhase('deleting');
      timer = setTimeout(() => {
        onPhase('retyping');
        timer = setTimeout(() => onPhase('idle'), (labelLength + 1) * frame);
      }, (addressLength + 1) * frame);
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

/** What the polite live region says. */
export const statusText = (status: CopyStatus, copied: string, failed: string): string =>
  status === 'copied' ? copied : status === 'failed' ? failed : '';
