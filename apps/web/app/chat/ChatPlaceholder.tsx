import { useEffect, useRef } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from '../ui/button';
import { Textarea } from '../ui/input';
import { chatCopy } from './copy';
import { openStore } from './openStore';

/**
 * Shown for the moment the chat chunk is still loading (a cold open: nothing prefetched it). Same frame, same size,
 * same slots as the real panel, so nothing jumps when it arrives; the chip's question is already there as pending.
 * Static code: no chat library.
 */
export function ChatPlaceholder({ first, pending, desktop, onShown }: { first: string; pending: string | null; desktop: boolean; onShown: () => void }) {
  const c = chatCopy(first);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true }); // keyboard focus moves into the panel at once, the input takes it on arrival
    onShown();
  }, [onShown]);

  return (
    <aside
      ref={ref}
      tabIndex={-1}
      aria-label={c.asideLabel}
      data-chat-placeholder=""
      data-mode={desktop ? 'aside' : 'sheet'}
      data-state="open"
      className="chat-aside"
      {...(desktop ? {} : { role: 'dialog', 'aria-modal': true })}
    >
      <header className="chat-header">
        <h2 className="chat-title">{c.asideLabel}</h2>
        <Button size="icon" aria-label="Close chat" className="ml-auto shrink-0" onClick={() => openStore.close()}>
          <PixelIcon name="x" />
        </Button>
      </header>
      <div className="chat-body">
        <div className="chat-log" aria-busy="true">
          {pending ? (
            <p className="chat-msg chat-user">
              <span className="chat-user-glyph" aria-hidden="true">
                &gt;
              </span>
              <span>{pending}</span>
            </p>
          ) : null}
          <p className="chat-small" role="status">
            {pending ? <span className="chat-cursor" aria-hidden="true" /> : null} Opening the chat…
          </p>
        </div>
        <div className="chat-composer">
          <Textarea aria-label={c.inputLabel} disabled placeholder={c.placeholder} rows={2} wrapperClassName="flex-1" />
          <Button variant="primary" disabled>
            ask
          </Button>
        </div>
      </div>
    </aside>
  );
}
