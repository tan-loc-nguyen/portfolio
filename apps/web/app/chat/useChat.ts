import { useEffect, useState, useSyncExternalStore } from 'react';
import { ChatController, type ChatSnapshot } from './ChatController';

// Server render / hydration: an empty chat; the real state (sessionStorage) shows after hydration.
const SERVER_SNAPSHOT: ChatSnapshot = {
  messages: [], status: 'idle', lastNotice: null, handoff: false, handoffReason: null, nudge: false, unavailableRetryable: false, lastQuestion: null, sessionId: '',
};

/** The endpoint is read once, when the hook mounts. Unmounting aborts the request in flight. */
export function useChat(endpoint: string | undefined = import.meta.env.VITE_CHAT_ENDPOINT) {
  const [chat] = useState(() => new ChatController({ endpoint }));
  const snapshot = useSyncExternalStore(chat.subscribe, chat.getSnapshot, () => SERVER_SNAPSHOT);
  useEffect(() => () => chat.cancel(), [chat]);
  return { ...snapshot, send: chat.send, retry: chat.retry, cancel: chat.cancel };
}
