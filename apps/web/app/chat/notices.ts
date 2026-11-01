import type { ServerNotice } from '@portfolio/shared';
import { UI, noticeTexts } from '../copy';

export type NoticeCopy = {
  text: string;
  /** The text points the visitor at the owner (the hand-off card carries the means). */
  contact: boolean;
};

/** D16: a retry sends the question again and the server counts every turn, failed or not. */
export const RETRY_HINT = UI.chat.retryHint;

/**
 * The assistant's own third-person voice (D2): short, honest, no blame. The text is content/assistant/ui-copy.yaml. Exhaustive
 * over ServerNotice (the type forces a decision for a new notice kind; notices.test.ts checks it against the runtime list).
 */
export function noticeCopy(kind: ServerNotice, first: string, opts: { retryable?: boolean } = {}): NoticeCopy {
  const text = noticeTexts(first);
  switch (kind) {
    case 'nudge':
      return { text: text.nudge, contact: true };
    case 'session_limit':
      return { text: text.session_limit, contact: true };
    case 'spend_cap':
      return { text: text.spend_cap, contact: true };
    case 'rate_limited':
      return { text: text.rate_limited, contact: true };
    case 'too_long':
      return { text: text.too_long, contact: false };
    case 'empty':
      return { text: text.empty, contact: false };
    case 'busy':
      return { text: text.busy, contact: false };
    case 'unavailable':
      return { text: opts.retryable ? text.unavailable_retry : text.unavailable, contact: true };
    case 'not_ready':
      return { text: text.not_ready, contact: true };
  }
}
