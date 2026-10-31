import { useEffect, useRef, type KeyboardEvent } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from '../ui/button';
import { Textarea } from '../ui/input';
import { HandoffCard } from './HandoffCard';
import { chatCopy } from './copy';
import { restoreFocus } from './focus';
import { inertSiblings } from './inertPage';
import { openStore } from './openStore';

/** Below 1024px the placeholder and the failure view cover the screen like the sheet does: then they ARE modal (page inert). */
function useModalPage(active: boolean, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!active || !ref.current) return;
    return inertSiblings(document.body, ref.current);
  }, [active, ref]);
}

/**
 * Close, and give the focus back to what opened the chat (D8): the real panel does it in ChatRoot, these two views have no ChatRoot.
 * After the next frame: the view has unmounted by then and the page is no longer inert (below 1024 px these views are modal).
 */
function closeAndRestoreFocus() {
  openStore.close();
  requestAnimationFrame(() => restoreFocus(openStore.getOpener()));
}

function closeOnEscape(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeAndRestoreFocus();
  }
}

function PendingQuestion({ text }: { text: string }) {
  return (
    <p className="chat-msg chat-user">
      <span className="chat-user-glyph" aria-hidden="true">
        &gt;
      </span>
      <span>{text}</span>
    </p>
  );
}

/**
 * Shown for the moment the chat chunk is still loading (a cold open: nothing prefetched it). Same frame, same size,
 * same slots as the real panel, so nothing jumps when it arrives; the chip's question is already there as pending.
 * Static code: no chat library.
 */
export function ChatPlaceholder({ first, pending, desktop, onShown }: { first: string; pending: string | null; desktop: boolean; onShown: () => void }) {
  const c = chatCopy(first);
  const ref = useRef<HTMLElement>(null);
  useModalPage(!desktop, ref);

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
      onKeyDown={closeOnEscape}
      {...(desktop ? {} : { role: 'dialog', 'aria-modal': true })}
    >
      <header className="chat-header">
        <h2 className="chat-title">{c.asideLabel}</h2>
        <Button size="icon" aria-label="Close chat" className="ml-auto shrink-0" onClick={closeAndRestoreFocus}>
          <PixelIcon name="x" />
        </Button>
      </header>
      <div className="chat-body">
        <div className="chat-log" aria-busy="true">
          {pending ? <PendingQuestion text={pending} /> : null}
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

/**
 * The chunk could not be downloaded (offline, blocked, a deploy replaced it). Focus goes to "Try again", Esc and the
 * close button close it, the question that was asked stays visible (and is sent after a successful retry), and the
 * contact route stays open.
 */
export function ChatLoadFailed({
  first,
  email,
  linkedin,
  pending,
  desktop,
  onRetry,
}: {
  first: string;
  email: string;
  linkedin: string;
  pending: string | null;
  desktop: boolean;
  onRetry: () => void;
}) {
  const c = chatCopy(first);
  const ref = useRef<HTMLElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  useModalPage(!desktop, ref);
  useEffect(() => retryRef.current?.focus({ preventScroll: true }), []);

  return (
    <aside
      ref={ref}
      aria-label={c.asideLabel}
      data-chat-failed=""
      data-mode={desktop ? 'aside' : 'sheet'}
      data-state="open"
      data-instant=""
      className="chat-aside"
      onKeyDown={closeOnEscape}
      {...(desktop ? {} : { role: 'dialog', 'aria-modal': true })}
    >
      <header className="chat-header">
        <h2 className="chat-title">{c.asideLabel}</h2>
        <Button size="icon" aria-label="Close chat" className="ml-auto shrink-0" onClick={closeAndRestoreFocus}>
          <PixelIcon name="x" />
        </Button>
      </header>
      <div className="chat-log">
        {pending ? <PendingQuestion text={pending} /> : null}
        <p className="chat-notice" role="alert">
          The chat could not be loaded. Check your connection and try again, or reach {first} directly.
        </p>
        <p>
          <Button ref={retryRef} onClick={onRetry}>
            Try again
          </Button>
        </p>
        <HandoffCard first={first} email={email} linkedin={linkedin} question={pending} />
      </div>
    </aside>
  );
}
