import { describe, expect, it } from 'vitest';
import type { ChatEvent, ServerNotice } from '@portfolio/shared';
import { chatReducer, initialState, type ChatAction, type ChatState } from './chatReducer';

// Task 8.2 fix round 1 (D16): the hand-off card belongs to the TURN that triggered it, and its mailto question is the
// question of THAT turn (the unanswered one), never a later one.
const done = (complete = true, retryable = false): ChatEvent => ({ type: 'done', complete, retryable, visitorMessages: 1 });
const notice = (kind: ServerNotice): ChatEvent => ({ type: 'notice', kind });
const text = (t: string): ChatEvent => ({ type: 'text', text: t });
const ev = (event: ChatEvent): ChatAction => ({ type: 'event', event });
const sent = (q: string, n: number): ChatAction => ({ type: 'sent', text: q, userId: `u${n}`, assistantId: `a${n}` });
const run = (state: ChatState, ...actions: ChatAction[]) => actions.reduce(chatReducer, state);

const handoffTurn = (s: ChatState, q: string, n: number) =>
  run(s, sent(q, n), ev(text('I do not have that.')), ev({ type: 'handoff', reason: 'not_in_corpus' }), ev(done()));
const plainTurn = (s: ChatState, q: string, n: number) => run(s, sent(q, n), ev(text('Alex worked at Acme.')), ev(done()));

describe('per-turn hand-off cards', () => {
  it('a plain turn has no card', () => {
    expect(plainTurn(initialState(), 'Q1', 1).cards).toEqual([]);
  });

  it('a handoff event creates a card for that turn, with that turn\'s question, under that turn\'s answer', () => {
    const s = handoffTurn(initialState(), 'Does Alex know Rust?', 1);
    expect(s.cards).toEqual([{ turnId: 'a1', userId: 'u1', afterId: 'a1', question: 'Does Alex know Rust?', kind: 'handoff' }]);
  });

  it('Q1 handoff, then Q2 answered normally: the card stays with Q1 and still carries Q1 (never Q2)', () => {
    const s = plainTurn(handoffTurn(initialState(), 'Q1 not in corpus', 1), 'Q2 normal', 2);
    expect(s.cards).toHaveLength(1);
    expect(s.cards[0]).toMatchObject({ afterId: 'a1', question: 'Q1 not in corpus' });
    expect(s.lastQuestion).toBe('Q2 normal'); // the retry / refill value is untouched
  });

  it('a new handoff in a later turn gets its own card; each turn has at most ONE', () => {
    const s = handoffTurn(handoffTurn(initialState(), 'Q1', 1), 'Q2', 2);
    expect(s.cards.map((c) => [c.afterId, c.question])).toEqual([['a1', 'Q1'], ['a2', 'Q2']]);
  });

  it('a handoff event AND an unavailable notice in one turn make ONE card', () => {
    const s = run(initialState(), sent('Q', 1), ev({ type: 'handoff', reason: 'judgement' }), ev(notice('unavailable')), ev(done(false, true)));
    expect(s.cards).toHaveLength(1);
  });

  it('card notices (unavailable, not_ready, session_limit, spend_cap, rate_limited) each create a card for the turn', () => {
    for (const kind of ['unavailable', 'not_ready', 'session_limit', 'spend_cap', 'rate_limited'] as const) {
      const s = run(initialState(), sent('Q', 1), ev(notice(kind)), ev(done(false)));
      expect(s.cards, kind).toHaveLength(1);
      expect(s.cards[0]!.question, kind).toBe('Q');
    }
  });

  it('inline-only notices (busy, too_long, empty) create none', () => {
    for (const kind of ['busy', 'too_long', 'empty'] as const) expect(run(initialState(), sent('Q', 1), ev(notice(kind)), ev(done(false))).cards, kind).toEqual([]);
    expect(run(initialState(), { type: 'blocked', kind: 'too_long' }).cards).toEqual([]);
  });

  it('the nudge adds a card (kind nudge) to the turn that was answered, answers continue', () => {
    const s = run(initialState(), sent('sixth', 6), ev(text('A.')), ev(notice('nudge')), ev(done()));
    expect(s.cards).toEqual([{ turnId: 'a6', userId: 'u6', afterId: 'a6', question: 'sixth', kind: 'nudge' }]);
    expect(s.nudge).toBe(true);
    expect(s.status).toBe('idle');
  });

  it('a turn whose answer text is empty (placeholder dropped) puts the card under the visitor line; a dropped visitor line puts it under the last message that exists (top when there is none)', () => {
    const closed = run(initialState(), sent('Q', 1), ev(notice('session_limit')), ev(done(false)));
    expect(closed.messages.map((m) => m.id)).toEqual(['u1']);
    expect(closed.cards[0]).toMatchObject({ afterId: 'u1', question: 'Q' });
    expect(closed.status).toBe('closed'); // still sticky: the chat stays closed
    const limited = run(initialState(), sent('Q', 1), ev(notice('rate_limited')), ev(done(false)));
    expect(limited.messages).toEqual([]);
    expect(limited.cards[0]).toMatchObject({ afterId: null, question: 'Q' });
  });

  it('a rate-limited turn after an answer anchors its card to that answer, so later answers stay below the card (no drift)', () => {
    const one = plainTurn(initialState(), 'Q1', 1);
    const limited = run(one, sent('Q2', 2), ev(notice('rate_limited')), ev(done(false)));
    expect(limited.messages.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(limited.cards).toEqual([expect.objectContaining({ turnId: 'a2', afterId: 'a1', question: 'Q2' })]);
    const later = plainTurn(limited, 'Q3', 3);
    expect(later.cards[0]!.afterId).toBe('a1'); // still under the first answer, not after the third
  });

  it('a transport failure (unavailable) makes a card for that turn', () => {
    const s = run(initialState(), sent('Q', 1), { type: 'failed', retryable: true });
    expect(s.cards).toEqual([expect.objectContaining({ afterId: 'u1', question: 'Q', kind: 'notice' })]);
  });

  it('retry drops the failed exchange together with its card (the resend can make a new one)', () => {
    const failed = run(initialState(), sent('Q', 1), { type: 'failed', retryable: true });
    const retried = chatReducer(failed, { type: 'retry_reset' });
    expect(retried.cards).toEqual([]);
    expect(retried.messages).toEqual([]);
  });

  it('cancelling a turn that already had a handoff event keeps its card', () => {
    const s = run(initialState(), sent('Q', 1), ev(text('x')), ev({ type: 'handoff', reason: 'contact_request' }), { type: 'cancelled' });
    expect(s.cards).toHaveLength(1);
  });

  it('a card from an earlier turn survives later turns that fail or get rejected', () => {
    const s = run(handoffTurn(initialState(), 'Q1', 1), sent('Q2', 2), ev(notice('busy')), ev(done(false)));
    expect(s.cards.map((c) => c.question)).toEqual(['Q1']);
  });
});
