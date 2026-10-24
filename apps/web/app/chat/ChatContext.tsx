import { createContext, use } from 'react';
import type { Citation } from './chatReducer';
import type { ChatInfo } from './ChatHost';
import type { useChat } from './useChat';

/** What every part of the panel reads: the ONE chat instance (D8) plus the shared panel state. */
export type ChatApi = ReturnType<typeof useChat> & {
  info: ChatInfo;
  draft: string;
  setDraft: (value: string) => void;
  /** Text for the polite live region: set once when an answer or a notice arrives, never per token. */
  announcement: string;
  /** Close the panel (mobile: also pops the history entry, so Back and the close button end in the same place). */
  requestClose: () => void;
  /** Give focus back to the opener (the sheet calls it from onCloseAutoFocus; a citation jump keeps the page where it scrolled). */
  restoreFocus: () => void;
  /** Scroll the page to the cited section and flash it. False = nothing on the page to point at (show the text). */
  goToCitation: (c: Citation) => boolean;
  /** The citation whose text is shown (a source with no place on the page); one at a time, Esc closes it first. */
  openQuote: string | null;
  toggleQuote: (key: string) => void;
  dismissQuote: () => boolean;
};

export const ChatContext = createContext<ChatApi | null>(null);

export function useChatApi(): ChatApi {
  const api = use(ChatContext);
  if (!api) throw new Error('useChatApi outside <ChatRoot>');
  return api;
}
