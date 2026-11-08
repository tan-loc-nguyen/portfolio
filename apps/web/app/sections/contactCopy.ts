// The "Say hello?" copy logic, DOM-free so it can be unit tested with a fake clipboard.
export type CopyStatus = 'ready' | 'copied' | 'failed';

export const COPIED_MS = 2000;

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

/** `copied` settles back to `ready` after COPIED_MS; copying again restarts that; `failed` stays until the next try. */
export function createCopier({ text, getClipboard, onStatus }: Deps) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  return {
    async copy() {
      const done = writeToClipboard(text, getClipboard());
      clearTimeout(timer);
      const ok = await done;
      if (disposed) return;
      onStatus(ok ? 'copied' : 'failed');
      if (ok) timer = setTimeout(() => onStatus('ready'), COPIED_MS);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

/** What the polite live region says. */
export const statusText = (status: CopyStatus, copied: string, failed: string): string =>
  status === 'copied' ? copied : status === 'failed' ? failed : '';
