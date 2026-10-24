import { Component, lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from '../ui/button';
import { HandoffCard } from './HandoffCard';
import { ChatPlaceholder } from './ChatPlaceholder';
import { chatCopy } from './copy';
import { loadChatRoot } from './prefetch';
import { openStore } from './openStore';
import { useIsDesktop } from './useIsDesktop';

export type ChatInfo = { first: string; email: string; linkedin: string };

/** The chunk could not be downloaded (offline, blocked, a deploy replaced it): say so and keep the contact route open. */
class LoadBoundary extends Component<{ info: ChatInfo; open: boolean; onRetry: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    const { info, open, onRetry } = this.props;
    if (!open) return null;
    return (
      <aside aria-label={chatCopy(info.first).asideLabel} className="chat-aside" data-state="open" data-mode="aside" data-instant="">
        <header className="chat-header">
          <h2 className="chat-title">{chatCopy(info.first).asideLabel}</h2>
          <Button size="icon" aria-label="Close chat" className="ml-auto shrink-0" onClick={() => openStore.close()}>
            <PixelIcon name="x" />
          </Button>
        </header>
        <div className="chat-log">
          <p className="chat-notice" role="alert">
            The chat could not be loaded. Check your connection and try again, or reach {info.first} directly.
          </p>
          <p>
            <Button onClick={onRetry}>Try again</Button>
          </p>
          <HandoffCard first={info.first} email={info.email} linkedin={info.linkedin} question={null} />
        </div>
      </aside>
    );
  }
}

/**
 * Static (initial chunk). Mounts the lazy chat from the first open on and keeps it mounted when the panel is closed
 * (D8: the conversation, and a running answer, survive a close: closing hides, it never unmounts). Also tells the
 * stylesheet whether the panel is open (the page is pushed at >= 1024px).
 */
export function ChatHost({ info }: { info: ChatInfo }) {
  const { open, everOpened, pending } = useSyncExternalStore(openStore.subscribe, openStore.getSnapshot, openStore.getServerSnapshot);
  const desktop = useIsDesktop();
  const [attempt, setAttempt] = useState(0);
  const [coldStart, setColdStart] = useState(false); // the placeholder was shown: the real panel appears without replaying the slide
  const [Root, setRoot] = useState(() => lazy(loadChatRoot)); // a retry makes a new lazy component (a settled one never loads again)
  const onShown = useCallback(() => setColdStart(true), []);

  useEffect(() => {
    if (open) document.documentElement.dataset['chat'] = 'open';
    else delete document.documentElement.dataset['chat'];
    return () => void delete document.documentElement.dataset['chat'];
  }, [open]);

  if (!everOpened) return null;
  return (
    <LoadBoundary key={attempt} info={info} open={open} onRetry={() => {
        setRoot(() => lazy(loadChatRoot));
        setAttempt((n) => n + 1);
      }}
    >
      <Suspense fallback={open ? <ChatPlaceholder first={info.first} pending={pending} desktop={desktop} onShown={onShown} /> : null}>
        <Root info={info} instant={coldStart} />
      </Suspense>
    </LoadBoundary>
  );
}
