// Pure reducer: chat events and client-side outcomes -> UI state. No React, no timers, no I/O.
import type { ChatEvent, HandoffReason, ServerNotice } from '@portfolio/shared';
import { cardKindFor, type CardKind } from './cardLogic';

export type Citation = Extract<ChatEvent, { type: 'citation' }>;

export type UiMessage = {
  id: string; // React key
  role: 'user' | 'assistant';
  text: string; // plain text, always rendered as a text node (never as HTML)
  citations: Citation[];
  complete: boolean; // false while streaming and for a partial answer
};

/**
 * A hand-off card belongs to the TURN that triggered it (D16): it is shown under that turn's answer, carries that turn's
 * (unanswered) question for the mailto, and a later normal answer neither moves it nor changes its question.
 */
export type TurnCard = {
  /** The turn: the id of its assistant message (stable even when the placeholder is dropped). */
  turnId: string;
  userId: string;
  /** Render the card after this message; null = after the last message (the turn left nothing of its own). */
  afterId: string | null;
  question: string;
  kind: CardKind;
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
  /** The soft nudge arrived (the server sends it once, on the LIMITS.nudgeAt-th message); sticky so the line stays. */
  nudge: boolean;
  /** The last turn ended `unavailable` and the server (or the transport) says a retry makes sense. */
  unavailableRetryable: boolean;
  /** The visitor's latest question: the mailto body, the retry payload and the text to put back after a rejection. */
  lastQuestion: string | null;
  /** True between send and done/failed/cancelled. Internal: events outside a turn are ignored. */
  turnOpen: boolean;
  /** The turn in flight (internal): which messages and which question the cards of this turn belong to. */
  turn: { userId: string; assistantId: string; question: string } | null;
  cards: TurnCard[];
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

/** `closedBy`: a reload after the chat ended for good (session_limit): back to closed, with its notice and a card under the last message. `cards`: the restored ones. */
export function initialState(messages: UiMessage[] = [], closedBy: ServerNotice | null = null, cards: TurnCard[] = []): ChatState {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const question = lastUser?.text ?? null;
  const lastId = messages[messages.length - 1]?.id ?? null;
  const needsClosedCard = closedBy && !cards.some((c) => c.afterId === lastId);
  return {
    messages,
    status: closedBy ? 'closed' : 'idle',
    lastNotice: closedBy,
    handoff: false,
    handoffReason: null,
    nudge: cards.some((c) => c.kind === 'nudge'),
    unavailableRetryable: false,
    lastQuestion: question,
    turnOpen: false,
    turn: null,
    cards: needsClosedCard ? [...cards, { turnId: 'restored', userId: lastUser?.id ?? '', afterId: lastId, question: question ?? '', kind: 'notice' }] : cards,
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
  // a card goes under the answer, else under the visitor's line, else under the last message that exists (so later answers stay below it),
  // else (an empty conversation) at the top
  const turn = state.turn;
  const cards = turn
    ? state.cards.map((c) =>
        c.turnId === turn.assistantId
          ? { ...c, afterId: messages.some((m) => m.id === turn.assistantId) ? turn.assistantId : messages.some((m) => m.id === turn.userId) ? turn.userId : (messages[messages.length - 1]?.id ?? null) }
          : c,
      )
    : state.cards;
  return { ...state, messages, cards, turn: null, turnOpen: false, status: state.status === 'closed' ? 'closed' : 'idle' };
}

/** At most one card per turn: the first reason wins. */
function withCard(state: ChatState, kind: CardKind): ChatState {
  const turn = state.turn;
  if (!turn || state.cards.some((c) => c.turnId === turn.assistantId)) return state;
  return { ...state, cards: [...state.cards, { turnId: turn.assistantId, userId: turn.userId, afterId: turn.assistantId, question: turn.question, kind }] };
}

function applyEvent(state: ChatState, event: ChatEvent): ChatState {
  const kind = cardKindFor(event);
  return kind ? withCard(applyEventState(state, event), kind) : applyEventState(state, event);
}

function applyEventState(state: ChatState, event: ChatEvent): ChatState {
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
        turn: { userId: action.userId, assistantId: action.assistantId, question: action.text },
      };
    case 'event':
      return state.turnOpen ? applyEvent(state, action.event) : state;
    case 'failed': {
      if (!state.turnOpen) return state;
      const closed = state.status === 'closed'; // a limit notice already arrived: that is the story, not "unavailable"
      const base = { ...state, lastNotice: closed ? state.lastNotice : 'unavailable', unavailableRetryable: closed ? false : action.retryable } as ChatState;
      return endTurn(closed ? base : withCard(base, 'notice'), false);
    }
    case 'cancelled':
      return state.turnOpen ? endTurn(state, false) : state;
    case 'blocked':
      return { ...state, lastNotice: action.kind };
    case 'retry_reset': {
      const i = state.messages.map((m) => m.role).lastIndexOf('user');
      const dropped = i === -1 ? undefined : state.messages[i];
      return {
        ...state,
        messages: i === -1 ? state.messages : state.messages.slice(0, i),
        cards: dropped ? state.cards.filter((c) => c.userId !== dropped.id) : state.cards,
        lastNotice: null,
        unavailableRetryable: false,
      };
    }
  }
}
