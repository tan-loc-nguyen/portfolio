// D8: closing the chat returns focus to what opened it. The opener can be gone: the ask section swaps its content while
// the panel is open (a chip is hidden, "go to chat" replaces it), so the first usable element of the list wins and the
// last resorts are the ask prompt and the nav ask button, never <body>.
export type FocusCandidate = Pick<HTMLElement, 'isConnected' | 'getClientRects' | 'focus'>;

const usable = (el: FocusCandidate | null | undefined): el is FocusCandidate => !!el && el.isConnected && el.getClientRects().length > 0;

export function pickFocusTarget(candidates: (FocusCandidate | null | undefined)[]): FocusCandidate | null {
  return candidates.find(usable) ?? null;
}

/** `preventScroll`: the close was a citation jump, the page is already scrolling to the cited section - do not scroll back to the opener. */
export function restoreFocus(opener: HTMLElement | null, preventScroll = false): void {
  const target = pickFocusTarget([
    opener,
    document.querySelector<HTMLElement>('[data-chat-opener="ask"]'),
    document.querySelector<HTMLElement>('[data-chat-opener="nav"]'),
  ]);
  target?.focus({ preventScroll });
}
