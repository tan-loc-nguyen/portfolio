import { useEffect, useState, useSyncExternalStore } from 'react';
import { ChatController, type ChatSnapshot } from './ChatController';
import { chatEndpoint } from './config';
import { createCancelOnUnmount } from './unmountCancel';

// Server render / hydration: an empty chat; the real state (sessionStorage) shows after hydration.
const SERVER_SNAPSHOT: ChatSnapshot = {
  messages: [], status: 'idle', lastNotice: null, handoff: false, handoffReason: null, nudge: false, cards: [], unavailableRetryable: false, lastQuestion: null, sessionId: '',
};

/** The endpoint is read once, when the hook mounts. Unmounting aborts the request in flight (StrictMode-safe: see unmountCancel.ts). */
export function useChat(endpoint: string | undefined = chatEndpoint()) {
  const [chat] = useState(() => new ChatController({ endpoint }));
  const snapshot = useSyncExternalStore(chat.subscribe, chat.getSnapshot, () => SERVER_SNAPSHOT);
  const [lifecycle] = useState(() => createCancelOnUnmount(chat.cancel));
  useEffect(() => lifecycle.mount(), [lifecycle]);
  return { ...snapshot, send: chat.send, retry: chat.retry, cancel: chat.cancel };
}
