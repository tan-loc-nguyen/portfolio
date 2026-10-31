import { Fragment, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { LIMITS } from '@portfolio/shared';
import { Button } from '../ui/button';
import { Textarea } from '../ui/input';
import { useChatApi } from './ChatContext';
import { chatCopy } from './copy';
import { HandoffCard } from './HandoffCard';
import { Message } from './Message';
import { noticeCopy, RETRY_HINT } from './notices';
import { openStore } from './openStore';

const codePoints = (s: string) => Array.from(s).length;

/** The conversation, the notices, the hand-off card and the composer: what the aside and the sheet both hold. */
export function ChatBody() {
  const chat = useChatApi();
  const { first } = chat.info;
  const c = chatCopy(first);
  const { open, focusSeq, pending } = useSyncExternalStore(openStore.subscribe, openStore.getSnapshot, openStore.getServerSnapshot);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true); // follow the newest text unless the visitor scrolled up to read

  const streaming = chat.status === 'streaming';
  const closed = chat.status === 'closed';
  const trimmed = chat.draft.trim();
  const length = codePoints(trimmed);
  const notice = chat.lastNotice ? noticeCopy(chat.lastNotice, first, { retryable: chat.unavailableRetryable }) : null;
  const lastId = chat.messages[chat.messages.length - 1]?.id;
  // D16: a card belongs to the turn that triggered it (reducer) and is shown under that turn's answer.
  const cardFor = (afterId: string | null) =>
    chat.cards
      .filter((c) => c.afterId === afterId)
      .map((c) => (
        <HandoffCard
          key={c.turnId}
          first={first}
          email={chat.info.email}
          linkedin={chat.info.linkedin}
          question={c.question}
          {...(c.kind === 'nudge' ? { lead: noticeCopy('nudge', first).text } : {})}
        />
      ));
  const noticeBlock = notice ? (
    <div className="chat-notice" data-notice={chat.lastNotice}>
      <p>{notice.text}</p>
      {chat.unavailableRetryable ? (
        <div className="chat-retry">
          <p className="text-sm">{RETRY_HINT}</p>
          <Button onClick={chat.retry} disabled={streaming}>
            Retry (uses one message)
          </Button>
        </div>
      ) : null}
    </div>
  ) : null;

  // D8: focus moves to the input on open (and again on every "open" while already open). Never steals it otherwise.
  useEffect(() => {
    if (!open || !openStore.takeFocus()) return; // only a user's open moves the focus: a remount (resize) must not
    const input = inputRef.current;
    // a closed chat has no usable input: the conversation takes the focus, so it never falls back to <body>
    (input && !input.disabled ? input : logRef.current)?.focus({ preventScroll: true });
  }, [open, focusSeq]);

  // The chat just ended (session_limit, spend_cap): a disabled input keeps no focus, hand it to the conversation.
  useEffect(() => {
    if (closed && open && (document.activeElement === inputRef.current || document.activeElement === document.body)) logRef.current?.focus({ preventScroll: true });
  }, [closed, open]);

  // Scroll to the latest, without touching focus; if the visitor scrolled up, leave them where they are.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  function onScroll() {
    const el = logRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!trimmed || streaming || closed) return;
    stick.current = true;
    chat.send(trimmed);
    // too long: the controller shows the notice and the text stays; otherwise the question moved into the conversation
    if (length <= LIMITS.maxMessageChars) chat.setDraft('');
    inputRef.current?.focus({ preventScroll: true });
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter is a new line; Enter while an IME composes a character is not "send".
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
  }

  return (
    <div className="chat-body">
      <div
        ref={logRef}
        className="chat-log"
        role="region"
        aria-label="Conversation"
        aria-busy={streaming}
        data-chat-log=""
        tabIndex={0}
        onScroll={onScroll}
      >
        <p className="chat-small">{c.disclosure}</p>
        {chat.messages.length === 0 && !pending ? <p className="chat-small">{c.emptyChat}</p> : null}
        {/* the conversation was empty when a turn ended without messages (rate limited): its notice and card come first, answers follow */}
        {lastId === undefined ? noticeBlock : null}
        {cardFor(null)}
        {chat.messages.map((m, i) => (
          <Fragment key={m.id}>
            <Message message={m} streaming={streaming && i === chat.messages.length - 1} />
            {/* the notice of the latest exchange sits under the latest message, above that turn's card */}
            {m.id === lastId ? noticeBlock : null}
            {cardFor(m.id)}
          </Fragment>
        ))}
        {pending ? (
          <div className="chat-msg chat-user">
            <span className="chat-user-glyph" aria-hidden="true">
              &gt;
            </span>
            <p className="m-0">{pending}</p>
          </div>
        ) : null}
      </div>
      <form className="chat-composer" onSubmit={submit}>
        <Textarea
          ref={inputRef}
          data-chat-input=""
          aria-label={c.inputLabel}
          placeholder={closed ? 'this chat has ended' : c.placeholder}
          rows={2}
          maxLength={LIMITS.maxMessageChars}
          value={chat.draft}
          disabled={closed}
          onChange={(e) => chat.setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest' })}
          counter={`${length}/${LIMITS.maxMessageChars}`}
          wrapperClassName="flex-1"
        />
        <Button type="submit" variant="primary" disabled={closed || streaming || !trimmed}>
          ask
        </Button>
      </form>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {chat.announcement}
      </div>
    </div>
  );
}
