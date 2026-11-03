import type { ServerNotice } from '@portfolio/shared';
import type { ChatStatus, UiMessage } from './chatReducer';
import { noticeCopy } from './notices';

/** What the live region saw the last time something changed; `lastId` is the last message's id. */
export type AnnounceSeen = { status: ChatStatus; nudge: boolean; notice: ServerNotice | null; lastId: string | undefined };
export type AnnounceNow = { status: ChatStatus; nudge: boolean; notice: ServerNotice | null; messages: readonly UiMessage[]; unavailableRetryable: boolean };

/** The text to announce for a change (null = nothing). The answer is read only if this turn's own message survived (same id as in flight). */
export function announcementFor(seen: AnnounceSeen, now: AnnounceNow, first: string): string | null {
  const last = now.messages[now.messages.length - 1];
  const parts: string[] = [];
  if (seen.status === 'streaming' && now.status !== 'streaming' && last?.role === 'assistant' && last.text && last.id === seen.lastId) parts.push(last.text);
  if (now.notice && now.notice !== seen.notice) parts.push(noticeCopy(now.notice, first, { retryable: now.unavailableRetryable }).text);
  if (now.nudge && !seen.nudge) parts.push(noticeCopy('nudge', first).text);
  return parts.length > 0 ? parts.join(' ') : null;
}

/** The live region speaks only when its text changes: an identical repeat gets an invisible suffix (and loses it on the next). */
export const repeatable = (previous: string, text: string): string => (previous === text ? `${text}\u200b` : text);
