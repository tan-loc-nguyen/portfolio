import type { KeyboardEvent } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from '../ui/button';
import { ChatBody } from './ChatBody';
import { useChatApi } from './ChatContext';
import { chatCopy } from './copy';

/**
 * D4/D8 desktop (>= 1024px): a NON-modal <aside>. The page is pushed left by chat.css and stays fully usable: no focus
 * trap, no scroll lock, no aria-hidden page. Closed, it is slid out, `inert` (out of the tab order and the a11y tree).
 */
export function ChatPanel({ open, instant, noPing }: { open: boolean; instant: boolean; noPing: boolean }) {
  const chat = useChatApi();
  const c = chatCopy(chat.info.first);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
    e.stopPropagation();
    if (!chat.dismissQuote()) chat.requestClose(); // an open source quote closes first
  }

  return (
    <aside
      aria-label={c.asideLabel}
      data-state={open ? 'open' : 'closed'}
      data-mode="aside"
      {...(instant ? { 'data-instant': '' } : {})}
      {...(noPing ? { 'data-no-ping': '' } : {})}
      inert={!open}
      className="chat-aside"
      onKeyDown={onKeyDown}
    >
      <header className="chat-header">
        <h2 className="chat-title">{c.asideLabel}</h2>
        <Button size="icon" aria-label={c.closeLabel} className="ml-auto shrink-0" onClick={chat.requestClose}>
          <PixelIcon name="x" />
        </Button>
      </header>
      <ChatBody />
    </aside>
  );
}
