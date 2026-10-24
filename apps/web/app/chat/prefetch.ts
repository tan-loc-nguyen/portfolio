// The chat is its own chunk (ChatRoot and everything below it: useChat, zod, the dialog library). The page starts the
// download on the first sign of intent (pointer over, focus, touch start on an ask button or a chip) and React.lazy
// uses the same promise when the chat opens, so a prefetched chat opens without a placeholder.

let loading: Promise<typeof import('./ChatRoot')> | null = null;

/** Starts (or joins) the download. A failed download is forgotten, so the next open tries again. */
export function loadChatRoot(): Promise<typeof import('./ChatRoot')> {
  loading ??= import('./ChatRoot').catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function prefetchChat(): void {
  loadChatRoot().catch(() => undefined);
}

/** Spread on every opener: hover, keyboard focus and touch all start the download once (the promise is shared). */
export const prefetchProps = {
  onPointerEnter: prefetchChat,
  onFocus: prefetchChat,
  onTouchStart: prefetchChat,
} as const;
