// Pure reducer: chat events and client-side outcomes -> UI state. No React, no timers, no I/O.
import type { ChatEvent, HandoffReason, ServerNotice } from '@portfolio/shared';

export type Citation = Extract<ChatEvent, { type: 'citation' }>;

export type UiMessage = {
  id: string; // React key
  role: 'user' | 'assistant';
  text: string; // plain text, always rendered as a text node (never as HTML)
  citations: Citation[];
  complete: boolean; // false while streaming and for a partial answer
};

export type ChatStatus = 'idle' | 'streaming' | 'closed';

export type ChatState = {
  messages: UiMessage[];
  status: ChatStatus;
  /** The most recent notice of the current exchange (cleared on every send). `nudge` has its own flag. */
  lastNotice: ServerNotice | null;
  /** A handoff was offered at some point in this session (sticky: the card stays). */
  handoff: boolean;
  handoffReason: HandoffReason | 'safety_net' | null;
  /** The soft nudge arrived (the server sends it once, on the 6th message); sticky so the line stays. */
  nudge: boolean;
  /** The last turn ended `unavailable` and the server (or the transport) says a retry makes sense. */
  unavailableRetryable: boolean;
  /** The visitor's latest question: the mailto body, the retry payload and the text to put back after a rejection. */
  lastQuestion: string | null;
  /** True between send and done/failed/cancelled. Internal: events outside a turn are ignored. */
  turnOpen: boolean;
};

export type ChatAction =
  | { type: 'sent'; text: string; userId: string; assistantId: string }
  | { type: 'event'; event: ChatEvent }
  | { type: 'failed'; retryable: boolean } // timeout, network/HTTP error, or a stream that ended without `done`
  | { type: 'cancelled' } // the visitor (or unmount) aborted the request
  | { type: 'blocked'; kind: 'too_long' } // refused locally, nothing was sent
  | { type: 'retry_reset' }; // drop the failed exchange before the question is sent again

// The server did not process the message and the visitor re-submits it: showing the old bubble would duplicate it.
const DROPS_QUESTION: readonly ServerNotice[] = ['busy', 'rate_limited', 'too_long', 'empty'];
const CLOSES_CHAT: readonly ServerNotice[] = ['session_limit', 'spend_cap'];

export function initialState(messages: UiMessage[] = []): ChatState {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  return {
    messages,
    status: 'idle',
    lastNotice: null,
    handoff: false,
    handoffReason: null,
    nudge: false,
    unavailableRetryable: false,
    lastQuestion: lastUser?.text ?? null,
    turnOpen: false,
  };
}

function updateLast(messages: UiMessage[], fn: (m: UiMessage) => UiMessage): UiMessage[] {
  const i = messages.length - 1;
  const m = messages[i];
  if (!m || m.role !== 'assistant') return messages;
  return [...messages.slice(0, i), fn(m)];
}

/** Ends the open turn: finalises the assistant message (an empty one is dropped) and picks the resting status. */
function endTurn(state: ChatState, complete: boolean): ChatState {
  let messages = state.messages;
  const lastMsg = messages[messages.length - 1];
  if (lastMsg?.role === 'assistant') {
    if (lastMsg.text === '' && lastMsg.citations.length === 0) {
      messages = messages.slice(0, -1);
      const q = messages[messages.length - 1];
      if (q?.role === 'user' && state.lastNotice && DROPS_QUESTION.includes(state.lastNotice)) messages = messages.slice(0, -1);
    } else {
      messages = updateLast(messages, (m) => ({ ...m, complete }));
    }
  }
  return { ...state, messages, turnOpen: false, status: state.status === 'closed' ? 'closed' : 'idle' };
}

function applyEvent(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case 'text':
      return { ...state, messages: updateLast(state.messages, (m) => ({ ...m, text: m.text + event.text })) };
    case 'citation':
      return {
        ...state,
        messages: updateLast(state.messages, (m) => (m.citations.some((c) => c.n === event.n) ? m : { ...m, citations: [...m.citations, event] })),
      };
    case 'handoff':
      return { ...state, handoff: true, handoffReason: event.reason };
    case 'notice':
      if (event.kind === 'nudge') return { ...state, nudge: true };
      return { ...state, lastNotice: event.kind, status: CLOSES_CHAT.includes(event.kind) ? 'closed' : state.status };
    case 'done':
      return { ...endTurn(state, event.complete), unavailableRetryable: state.lastNotice === 'unavailable' && event.retryable };
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'sent':
      return {
        ...state,
        messages: [
          ...state.messages,
          { id: action.userId, role: 'user', text: action.text, citations: [], complete: true },
          { id: action.assistantId, role: 'assistant', text: '', citations: [], complete: false },
        ],
        status: 'streaming',
        lastNotice: null,
        unavailableRetryable: false,
        lastQuestion: action.text,
        turnOpen: true,
      };
    case 'event':
      return state.turnOpen ? applyEvent(state, action.event) : state;
    case 'failed': {
      if (!state.turnOpen) return state;
      const closed = state.status === 'closed'; // a limit notice already arrived: that is the story, not "unavailable"
      return endTurn(
        { ...state, lastNotice: closed ? state.lastNotice : 'unavailable', unavailableRetryable: closed ? false : action.retryable },
        false,
      );
    }
    case 'cancelled':
      return state.turnOpen ? endTurn(state, false) : state;
    case 'blocked':
      return { ...state, lastNotice: action.kind };
    case 'retry_reset': {
      const i = state.messages.map((m) => m.role).lastIndexOf('user');
      return { ...state, messages: i === -1 ? state.messages : state.messages.slice(0, i), lastNotice: null, unavailableRetryable: false };
    }
  }
}
