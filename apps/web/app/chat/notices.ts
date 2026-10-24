import { LIMITS, type ServerNotice } from '@portfolio/shared';

export type NoticeCopy = {
  text: string;
  /** The text points the visitor at the owner (the hand-off card carries the means). */
  contact: boolean;
};

/** D16: a retry sends the question again and the server counts every turn, failed or not. */
export const RETRY_HINT = 'A retry counts as one of your messages.';

/**
 * The assistant's own third-person voice (D2): short, honest, no blame. Exhaustive over ServerNotice (the type forces
 * a decision for a new notice kind; notices.test.ts checks it against the runtime list).
 */
export function noticeCopy(kind: ServerNotice, first: string, opts: { retryable?: boolean } = {}): NoticeCopy {
  switch (kind) {
    case 'nudge':
      return { text: `For anything deeper, ${first} is happy to chat directly.`, contact: true };
    case 'session_limit':
      return { text: `This chat has reached its limit. Please reach ${first} directly.`, contact: true };
    case 'spend_cap':
      return { text: `The chat has paused for now. Please reach ${first} directly.`, contact: true };
    case 'rate_limited':
      return { text: `There have been too many questions from your network recently. Try again later, or reach ${first} directly.`, contact: true };
    case 'too_long':
      return { text: `That question is too long. Please keep it to ${LIMITS.maxMessageChars} characters or fewer.`, contact: false };
    case 'empty':
      return { text: 'Type a question first.', contact: false };
    case 'busy':
      return { text: 'Still answering your last question…', contact: false };
    case 'unavailable':
      return {
        text: opts.retryable
          ? `The assistant could not answer that just now. You can try again, or reach ${first} directly.`
          : `The assistant could not answer that just now. Please reach ${first} directly.`,
        contact: true,
      };
    case 'not_ready':
      return { text: `The assistant is not ready yet. Please try again later, or reach ${first} directly.`, contact: true };
  }
}
