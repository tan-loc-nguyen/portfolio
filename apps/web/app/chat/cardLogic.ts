import { CARD_NOTICES, type ChatEvent, type ServerNotice } from '@portfolio/shared';

/**
 * D16: does this notice put a hand-off card on the turn it arrived in? The shared list marks nudge, session_limit,
 * spend_cap, unavailable and not_ready as cards; `rate_limited` is not in it (the visitor can try again later) but gets
 * the contact line too. busy, too_long and empty are inline only.
 */
export function noticeShowsCard(kind: ServerNotice): boolean {
  return CARD_NOTICES.includes(kind) || kind === 'rate_limited';
}

/** handoff = the model offered one; nudge = the soft nudge (LIMITS.nudgeAt); notice = a card notice or a transport failure. */
export const CARD_KINDS = ['handoff', 'nudge', 'notice'] as const;
export type CardKind = (typeof CARD_KINDS)[number];

export function cardKindFor(event: ChatEvent): CardKind | null {
  if (event.type === 'handoff') return 'handoff';
  if (event.type === 'notice' && noticeShowsCard(event.kind)) return event.kind === 'nudge' ? 'nudge' : 'notice';
  return null;
}
