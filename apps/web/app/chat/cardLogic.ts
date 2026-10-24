import { CARD_NOTICES, type ServerNotice } from '@portfolio/shared';
import type { ChatSnapshot } from './ChatController';

/**
 * D16: is the hand-off card on screen? Any handoff event (sticky), the nudge, a closed chat, and the notices the shared
 * list marks as cards. `rate_limited` is not in that list (the visitor can try again later) but gets the contact line.
 * One boolean, so a handoff event and an `unavailable` notice in the same turn still show ONE card.
 */
export function shouldShowCard(s: Pick<ChatSnapshot, 'handoff' | 'nudge' | 'status' | 'lastNotice'>): boolean {
  const notice: ServerNotice | null = s.lastNotice;
  return s.handoff || s.nudge || s.status === 'closed' || (notice !== null && (CARD_NOTICES.includes(notice) || notice === 'rate_limited'));
}
