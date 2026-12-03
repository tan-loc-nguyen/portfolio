import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ServerNotice } from '@portfolio/shared';
import { announcementFor, repeatable } from './announce';
import { findAnchorElement } from './anchor';
import { ChatContext, type ChatApi } from './ChatContext';
import { ChatPanel } from './ChatPanel';
import { ChatSheet } from './ChatSheet';
import type { Citation } from './chatReducer';
import type { ChatInfo } from './ChatHost';
import { restoreFocus } from './focus';
import { modeFor } from './mode';
import { openStore } from './openStore';
import { useChat } from './useChat';
import { useIsDesktop } from './useIsDesktop';
import { useBackToClose } from '../ui/useBackToClose';

/** The history entry the mobile sheet pushes so the Back gesture closes it: the hash for the visitor, the state marker for us. */
const HISTORY_HASH = '#chat';
const HISTORY_MARKER = 'chatOpen';

/** A rejected message the server never processed: its text goes back into the input (the visitor re-submits it). */
const REFILL: readonly (ServerNotice | null)[] = ['busy', 'rate_limited', 'too_long', 'empty'];

const FLASH_MS = 1600;

function scrollAndFlash(el: HTMLElement) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // `scroll-margin-top` / `scroll-padding-top` (app.css) keep the target clear of the sticky header
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  el.removeAttribute('data-chat-flash');
  void el.offsetWidth; // restart the animation when it is clicked twice
  el.setAttribute('data-chat-flash', '');
  window.setTimeout(() => el.removeAttribute('data-chat-flash'), FLASH_MS);
}

/**
 * The chat chunk's root (loaded with React.lazy on first open, see ChatHost). Holds the ONE `useChat` instance for the
 * whole page session and stays mounted when the panel is closed: unmounting would cancel() a running answer (the
 * conversation persists). Everything below reads it from context.
 */
export default function ChatRoot({ info, instant }: { info: ChatInfo; instant: boolean }) {
  const chat = useChat();
  const { open, pending } = useSyncExternalStore(openStore.subscribe, openStore.getSnapshot, openStore.getServerSnapshot);
  const mode = modeFor(useIsDesktop());

  const [draft, setDraft] = useState('');
  const [openQuote, setOpenQuote] = useState<string | null>(null);
  // After a cold open the real panel appears without replaying the slide (the placeholder already played it) - once; it still blinks.
  const [firstOpen, setFirstOpen] = useState(true);
  if (!open && firstOpen) setFirstOpen(false);
  // Crossing 1024px while open remounts the panel in the other mode: no new slide, no new ping, no focus grab.
  const [seenMode, setSeenMode] = useState(mode);
  const [switchedOpen, setSwitchedOpen] = useState(false);
  if (seenMode !== mode) {
    setSeenMode(mode);
    setSwitchedOpen(open);
  }
  if (!open && switchedOpen) setSwitchedOpen(false);
  const pendingAnchor = useRef<string | null>(null);
  const citationClose = useRef(false); // the sheet is closing for a citation jump

  // ---- send the chip's question: once, from the one-shot take() (never from a bare mount effect) ----
  // While an answer is still streaming (the panel was closed meanwhile) the question stays parked and goes out when it ends.
  // StrictMode (dev) safety is useChat's job: its cleanup cancels on a macrotask only if it did not mount again.
  const { status, send } = chat;
  useEffect(() => {
    if (!open || !pending || status === 'streaming') return;
    const question = openStore.take(); // atomic: a second run gets null
    if (question !== null) send(question); // closed chat: send() ignores it, the limit notice explains why
  }, [open, pending, status, send]);

  // ---- refill the input after a rejection (busy, rate_limited, too_long, empty), without losing a newer draft ----
  const [seenNotice, setSeenNotice] = useState(chat.lastNotice);
  if (seenNotice !== chat.lastNotice) {
    setSeenNotice(chat.lastNotice);
    if (REFILL.includes(chat.lastNotice) && chat.lastQuestion && draft.trim() === '') setDraft(chat.lastQuestion);
  }

  // ---- announce an answer or a notice ONCE, when the turn ends (a polite live region, never per token) ----
  const [announcement, setAnnouncement] = useState('');
  const [seenStatus, setSeenStatus] = useState(chat.status);
  const [seenNudge, setSeenNudge] = useState(chat.nudge);
  const [seenLastId, setSeenLastId] = useState(chat.messages[chat.messages.length - 1]?.id);
  if (seenStatus !== chat.status || seenNudge !== chat.nudge || seenNotice !== chat.lastNotice) {
    setSeenStatus(chat.status);
    setSeenNudge(chat.nudge);
    setSeenLastId(chat.messages[chat.messages.length - 1]?.id);
    const text = announcementFor({ status: seenStatus, nudge: seenNudge, notice: seenNotice, lastId: seenLastId }, { status: chat.status, nudge: chat.nudge, notice: chat.lastNotice, messages: chat.messages, unavailableRetryable: chat.unavailableRetryable }, info.first);
    if (text) setAnnouncement((previous) => repeatable(previous, text));
  }

  // ---- mobile: a history entry per open sheet, so the Back gesture closes it ----
  const requestClose = useBackToClose({ push: open && mode === 'sheet', hash: HISTORY_HASH, marker: HISTORY_MARKER, close: openStore.close });

  // ---- desktop: closing returns focus to the opener (the sheet does it in onCloseAutoFocus) ----
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && mode === 'aside') restoreFocus(openStore.getOpener());
    if (open) citationClose.current = false;
    wasOpen.current = open;
  }, [open, mode]);

  // ---- a citation scroll that had to wait for the sheet to close (the page behind a modal cannot scroll) ----
  useEffect(() => {
    if (open || !pendingAnchor.current) return;
    const el = findAnchorElement(pendingAnchor.current);
    pendingAnchor.current = null;
    if (el) requestAnimationFrame(() => scrollAndFlash(el));
  }, [open]);

  const goToCitation = useCallback(
    (c: Citation) => {
      const el = findAnchorElement(c.anchor);
      if (!el) return false;
      if (mode === 'sheet') {
        // On mobile the modal sheet blocks scrolling the page behind it: close it first, then scroll.
        pendingAnchor.current = el.id;
        citationClose.current = true;
        requestClose();
      } else {
        scrollAndFlash(el);
      }
      return true;
    },
    [mode, requestClose],
  );

  const doRestoreFocus = useCallback(() => restoreFocus(openStore.getOpener(), citationClose.current), []);

  const toggleQuote = useCallback((key: string) => setOpenQuote((cur) => (cur === key ? null : key)), []);
  const dismissQuote = useCallback(() => {
    if (openQuote === null) return false;
    const key = openQuote;
    setOpenQuote(null);
    document.querySelector<HTMLElement>(`[data-cite-key="${CSS.escape(key)}"]`)?.focus();
    return true;
  }, [openQuote]);

  const api: ChatApi = { ...chat, info, draft, setDraft, announcement, requestClose, restoreFocus: doRestoreFocus, goToCitation, openQuote, toggleQuote, dismissQuote };

  return <ChatContext value={api}>{mode === 'aside' ? <ChatPanel open={open} instant={(instant && firstOpen) || switchedOpen} noPing={switchedOpen} /> : <ChatSheet open={open} instant={(instant && firstOpen) || switchedOpen} noPing={switchedOpen} />}</ChatContext>;
}
